"""Indexed timeline queries and replayable cursors shared by all server workers."""
from __future__ import annotations

import json
import heapq
import sqlite3
import time
import uuid

from .matching import MIN_TIME, Search, annotate, compact, compile_filter, counts, digest, has_match, instant, iso


def overview_record(record, group):
    """Project only after namespace, source, filter and search evaluation."""
    keys = ("id", "ID", "sourceRecordKey", "namespace", "start", "end", "zone",
            "searchMatch", "deletedAt", "title", "kind", "color", "opacity")
    result = {name: record[name] for name in keys if name in record}
    data = record.get("data")
    if isinstance(data, dict):
        result["data"] = {k: data[k] for k in ("title", "kind", "namespace", group) if k in data}
    if group and group in record and group not in ("activities", "render", "data"):
        result[group] = record[group]
    render = record.get("render")
    if isinstance(render, dict):
        result["render"] = {k: render[k] for k in ("color", "opacity") if k in render}
    if isinstance(record.get("activities"), list):
        result["activities"] = [overview_record(child, group) for child in record["activities"]]
    return result


def envelope(params, events=None, **metadata):
    return {"dateTimeFormat": "iso8601", "scene": params.get("scene", "0"), "events": events or [],
            "timelineMatch": {"version": 1, "provider": "json_file", "query": params.get("search", ""),
                "searchMode": params.get("searchMode") or "legacy", "hasCondition": bool(params.get("search", "").strip()) and not (params.get("searchMode", "legacy") == "legacy" and params.get("search", "").strip() == "*"),
                "domain": {"from": iso(MIN_TIME if params.get("history") == "backward" else instant(params["startDate"])),
                           "to": iso(instant(params["endDate"]))}, "complete": False, **metadata}}


class Queries:
    LOCK_WAIT_MS = 250
    def __init__(self, index):
        self.index, self.config = index, index.config
        self.source_filters = {}
        for source in self.config.sources:
            include = compile_filter(source.include if isinstance(source.include, str) else "")
            exclude = compile_filter(source.exclude) if isinstance(source.exclude, str) and source.exclude else lambda _: False
            self.source_filters[source.index] = (include, exclude)

    def identity(self, params):
        return digest([self.config.signature, {key: params.get(key, "") for key in (
            "startDate", "endDate", "scene", "namespace", "namespaces", "userName", "timelineName", "filter", "sortBy", "search", "searchMode", "history", "overview")}])

    def validate(self, params):
        lower, upper = instant(params.get("startDate")), instant(params.get("endDate"))
        if upper <= lower:
            raise ValueError("Invalid time range.")
        if params.get("history") not in (None, "", "backward"):
            raise ValueError("Unknown history direction.")
        return MIN_TIME if params.get("history") == "backward" else lower, upper

    @staticmethod
    def snapshot(db, identifier, lower, upper, source_indices=None):
        # Capture current versions that overlap the window, plus coverage warnings.
        # The global R-tree also contains retired versions. Traversing it for a
        # broad history request can spend the whole budget on obsolete payload
        # pages before the cursor is even created. This covering lookup stops at
        # the first overlapping record in each current version.
        if source_indices == []:
            return
        source_clause = " AND f.source IN (" + ",".join("?" for _ in source_indices) + ")" if source_indices is not None else ""
        db.execute("""INSERT OR IGNORE INTO cursor_files
            SELECT ?,f.key,f.version,f.source,f.warning FROM files f
            LEFT JOIN file_bounds b ON b.file_key=f.key AND b.version=f.version
            WHERE (f.warning!='[]' OR ((b.file_key IS NULL OR (b.first_start<=? AND b.last_end>=?)) AND EXISTS (
              SELECT 1 FROM records r INDEXED BY records_file_window
              WHERE r.file_key=f.key AND r.version=f.version AND r.start<=? AND r.end>=?)))""" + source_clause,
                   (identifier, upper, lower, upper, lower, *(source_indices or [])))

    def page(self, params):
        try:
            return self._page(params)
        except sqlite3.OperationalError as error:
            if (getattr(error, 'sqlite_errorcode', 0) & 255) != sqlite3.SQLITE_BUSY: raise
            # No cursor transaction committed. Preserve an existing token exactly;
            # a new scan uses a request-bound marker until its snapshot can be pinned.
            return envelope(params, progressive=True, reason='index_busy', retryAfterMs=500,
                            nextCursor=params.get('cursor') or 'pending:' + self.identity(params),
                            recordsExamined=0, recordsReturned=0, recordsExcluded=0,
                            revision=self.index.status()['revision'])

    @staticmethod
    def forward_rows(db, identifier, last_id, lower, upper):
        # The covering index is already in id order within a file version.
        # Read only to the page boundary, even for very dense windows. Bound
        # the number of live SQLite statements for multi-year requests.
        parts = db.execute("SELECT file_key,version,source FROM cursor_files WHERE cursor=? LIMIT 129",
                           (identifier,)).fetchall()
        if len(parts) > 128:
            yield from db.execute("""SELECT r.id,r.start,c.source FROM cursor_files c
                CROSS JOIN records r INDEXED BY records_file_window
                  ON r.file_key=c.file_key AND r.version=c.version
                WHERE c.cursor=? AND r.id>? AND r.start<=? AND r.end>=?
                ORDER BY r.id LIMIT 4097""", (identifier, last_id, upper, lower))
            return
        streams = []
        try:
            for part in parts:
                streams.append(db.execute("""SELECT id,start,? AS source FROM records INDEXED BY records_file_window
                    WHERE file_key=? AND version=? AND id>? AND start<=? AND end>=?
                    ORDER BY id LIMIT 4097""", (part["source"], part["file_key"], part["version"], last_id, upper, lower)))
            yield from heapq.merge(*streams, key=lambda row: row["id"])
        finally:
            for stream in streams:
                stream.close()

    @staticmethod
    def history_rows(db, identifier, last_start, last_id, lower, upper):
        """Merge ordered, pinned versions without visiting retired records."""
        streams = []
        try:
            for part in db.execute('SELECT file_key,version,source FROM cursor_files WHERE cursor=?', (identifier,)):
                streams.append(db.execute('''SELECT id,start,? AS source FROM records INDEXED BY records_file_history
                    WHERE file_key=? AND version=? AND (start,id)<(?,?) AND start<=? AND end>=?
                    ORDER BY start DESC,id DESC LIMIT 4097''',
                    (part['source'], part['file_key'], part['version'], last_start, last_id, upper, lower)))
            yield from heapq.merge(*streams, key=lambda row: (-row['start'], -row['id']))
        finally:
            for stream in streams: stream.close()

    def _page(self, params):
        started = time.monotonic()
        lower, upper = self.validate(params)
        predicate = compile_filter(params.get("filter", ""))
        try:
            search = Search(params.get("search"), params.get("searchMode"))
        except ValueError:
            return envelope(params, error="Invalid search expression.", revision=self.index.status()["revision"])
        identity = self.identity(params)
        requested_namespace = params.get("namespace", "")
        if requested_namespace == "0":
            requested_namespace = ""
        selected_namespaces = json.loads(params["namespaces"]) if "namespaces" in params else None
        if selected_namespaces is not None and (not isinstance(selected_namespaces, list) or not all(isinstance(name, str) for name in selected_namespaces)):
            raise ValueError("Invalid namespace selection.")
        source_indices = sorted({source.index for source in self.config.sources if source.namespace == requested_namespace}) if requested_namespace else None
        if selected_namespaces == []:
            source_indices = []
        token = params.get("cursor") or ""
        if token == 'pending:' + identity: token = ''
        with self.index.connect() as db:
            # One short transaction serializes consumption of the same cursor, including
            # requests arriving at different processes. Pages have a 250 ms work budget.
            db.execute("PRAGMA busy_timeout=" + str(self.LOCK_WAIT_MS))
            db.execute("BEGIN IMMEDIATE")
            slice_started = time.monotonic()
            status = self.index.get(db, "status")
            identifier, separator, raw_sequence = token.partition(":")
            row = db.execute("SELECT * FROM cursors WHERE id=?", (identifier,)).fetchone() if token else None
            valid = row and separator and raw_sequence.isdigit() and row["identity"] == identity and row["touched"] >= time.time() - self.config.cursor_ttl
            if params.get("cancel") == "1":
                if valid:
                    db.execute("DELETE FROM cursors WHERE id=?", (identifier,))
                    db.execute("DELETE FROM cursor_files WHERE cursor=?", (identifier,))
                return envelope(params, cancelled=True, progressive=True, nextCursor=None, revision=status["revision"])
            if token:
                if not valid or int(raw_sequence) not in (row["sequence"], row["sequence"] - 1):
                    return envelope(params, error="Loading cursor expired or unavailable. Retry the visible time window.", revision=status["revision"])
                if int(raw_sequence) == row["sequence"] - 1:
                    result = json.loads(row["last"])
                    result["timelineMatch"]["cache"] = "replay"
                    db.execute("UPDATE cursors SET touched=? WHERE id=?", (time.time(), identifier))
                    return result
                state, sequence = json.loads(row["state"]), row["sequence"]
                if state.get("done"):
                    return envelope(params, error="Loading cursor expired or unavailable. Retry the visible time window.", revision=status["revision"])
            else:
                self.index.expire_cursors(db)
                # Completed cursors are retained for retries unless capacity is needed.
                if db.execute("SELECT count(*) FROM cursors").fetchone()[0] >= self.config.max_cursors:
                    oldest = db.execute("SELECT id FROM cursors WHERE json_extract(state,'$.done')=1 ORDER BY touched LIMIT 1").fetchone()
                    if oldest:
                        db.execute("DELETE FROM cursors WHERE id=?", (oldest[0],))
                        db.execute("DELETE FROM cursor_files WHERE cursor=?", (oldest[0],))
                    else:
                        return envelope(params, error="The server is processing too many timeline scans. Retry shortly.", revision=status["revision"])
                identifier, sequence = uuid.uuid4().hex, 0
                state = {"last": 0, "sessions": 0, "events": 0, "examined": 0, "seconds": 0, "initial": status["indexing"],
                         "revision": status["revision"], "warnings": [warning for warning in status["warnings"]
                            if not requested_namespace or not warning.get("namespace") or warning["namespace"] == requested_namespace]}
                db.execute("INSERT INTO cursors VALUES(?,?,?,?,?,?)", (identifier, identity, 0, compact(state), "{}", time.time()))
                self.snapshot(db, identifier, lower, upper, source_indices)
            if state["initial"]:
                self.snapshot(db, identifier, lower, upper, source_indices)
                state["warnings"] = [warning for warning in status["warnings"]
                                     if not requested_namespace or not warning.get("namespace") or warning["namespace"] == requested_namespace]
                state["revision"] = status["revision"]
                state["initial"] = status["indexing"]
            warnings = list(state["warnings"])
            for row_warning in db.execute("SELECT warning FROM cursor_files WHERE cursor=?", (identifier,)):
                warnings.extend(json.loads(row_warning[0]))
                if len(warnings) >= 100:
                    break
            # Keep diagnostics bounded without silently declaring full coverage.
            warnings = warnings[:100]
            history = params.get("history") == "backward"
            overview = params.get("overview") == "1" and not history
            group = params.get("sortBy", "").removeprefix("data.").split(".")[0]
            if history:
                rows = self.history_rows(db, identifier, state.get("lastStart", upper+1), state["last"], lower, upper) if not state["initial"] else None
            else:
                rows = self.forward_rows(db, identifier, state["last"], lower, upper)
            events, examined, size, exhausted = [], 0, 0, True
            for row_record in rows or ():
                if examined and (examined >= 4096 or time.monotonic() - slice_started >= .25 or len(events) >= self.config.page_size or size >= 512 * 1024):
                    exhausted = False
                    break
                # Sort only IDs in SQLite. Fetch one payload at a time so broad
                # windows cannot materialize thousands of large records at once.
                record = json.loads(db.execute("SELECT payload FROM records WHERE id=?", (row_record["id"],)).fetchone()[0])
                include, exclude = self.source_filters.get(row_record["source"], (lambda _: True, lambda _: False))
                record_data = record.get("data", {})
                record_namespace = record.get("namespace", record_data.get("namespace", "") if isinstance(record_data, dict) else "")
                accepted = (not requested_namespace or record_namespace == requested_namespace) and (selected_namespaces is None or record_namespace in selected_namespaces) and include(record) and not exclude(record) and predicate(record)
                item = annotate(record, search, lower, upper, record["sourceRecordKey"]) if accepted else None
                if item is not None and params.get("history") == "backward" and search.active and not has_match(item):
                    item = None
                if item is not None:
                    if overview:
                        item = overview_record(item, group)
                    item_size = len(compact(item).encode("utf-8"))
                    if events and size + item_size > 512 * 1024:
                        exhausted = False
                        break
                    events.append(item)
                    size += item_size
                state["last"] = row_record["id"]
                state["lastStart"] = row_record["start"]
                examined += 1
            if rows is not None:
                rows.close()
            done = exhausted and not state["initial"]
            sessions, event_count = counts(events)
            state["sessions"] += sessions
            state["events"] += event_count
            state["examined"] += examined
            state["seconds"] += time.monotonic() - slice_started
            if not done and (state["examined"] >= self.config.max_records or state["seconds"] >= self.config.max_query_seconds):
                done = True
                warnings.append({"code": "scan_limit", "namespace": "", "reason": "The query reached its configured work limit; coverage is partial.",
                                 "action": "Narrow the time window or filter, or increase the server query limits."})
            state["done"] = done
            result = envelope(params, events, complete=done and not warnings, revision=state["revision"], progressive=True,
                              navigationVersion=1, overview=overview,
                              batch=sequence, nextCursor=None if done else f"{identifier}:{sequence + 1}",
                              recordsExamined=examined, recordsReturned=len(events), recordsExcluded=examined-len(events),
                              uniqueSessions=state["sessions"], uniqueEvents=state["events"], cache="index",
                              scanSlices=1, indexedFilesSkipped=0, charactersRead=0,
                              elapsedMillis=round((time.monotonic()-started)*1000), warnings=[w["reason"] for w in warnings], warningDetails=warnings,
                              indexing=state["initial"])
            metadata = result["timelineMatch"]
            if (not history and not status["indexing"] and state["revision"] == status["revision"]
                    and not status.get("warningCount") and not warnings and "indexedRange" in status):
                metadata["indexedRange"] = status["indexedRange"]
            if not events and not done:
                state["emptyPages"] = state.get("emptyPages", 0) + 1
                metadata["retryAfterMs"] = min(2000, 250 * 2**min(state["emptyPages"], 3)) if state["initial"] else 50
            else:
                state["emptyPages"] = 0
            if params.get("history") == "backward":
                metadata["history"] = {"direction": "backward", "supported": True, "exhausted": done,
                                       "incomplete": bool(warnings), "filesExamined": status["files"]}
            if done and sequence == 0:
                # No cursor was issued. There is no token to replay or snapshot to pin.
                db.execute("DELETE FROM cursor_files WHERE cursor=?", (identifier,))
                db.execute("DELETE FROM cursors WHERE id=?", (identifier,))
            else:
                db.execute("UPDATE cursors SET sequence=?,state=?,last=?,touched=? WHERE id=?",
                           (sequence + 1, compact(state), compact(result), time.time(), identifier))
            return result

    def query(self, params):
        if params.get("progressive") == "1" or params.get("cursor") or params.get("cancel"):
            return self.page(params)
        # Legacy finite-JSON clients still receive one response. The modern UI
        # uses progressive pages and can cancel or display initial-index progress.
        started, events, working, size, examined = time.monotonic(), [], dict(params), 0, 0
        while True:
            response = self.page(working)
            page_size = len(compact(response["events"]).encode("utf-8"))
            limited = size + page_size > 64 * 1024 * 1024
            if not limited:
                events.extend(response["events"])
                size += page_size
            metadata = response["timelineMatch"]
            examined += metadata.get("recordsExamined", 0)
            cursor = metadata.get("nextCursor")
            if not cursor or limited or time.monotonic()-started >= self.config.max_query_seconds:
                if cursor:
                    self.page({**working, "cursor": cursor, "cancel": "1"})
                    metadata.update(complete=False, error="The query is still indexing. Retry using progressive=1.", nextCursor=None)
                if limited:
                    metadata.update(complete=False, error="Finite response exceeds 64 MiB. Use progressive=1.", nextCursor=None)
                response["events"] = events
                metadata["progressive"] = False
                metadata.update(recordsReturned=len(events), recordsExamined=examined, recordsExcluded=examined-len(events))
                metadata["uniqueSessions"], metadata["uniqueEvents"] = counts(events)
                return response
            working["cursor"] = cursor
            if metadata.get("retryAfterMs"):
                time.sleep(metadata["retryAfterMs"]/1000)
