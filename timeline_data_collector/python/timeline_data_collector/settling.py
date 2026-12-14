"""Persistent metadata observations; active inputs never need to be read to poll them."""
from contextlib import closing
import os
import sqlite3
import time
from pathlib import Path
from .publication import unpack_scope


class HistoryRevisions:
    """Compare only dates actually encountered by the current reader.

    Each saved correlation window can include several adjacent days. Walking
    every window on restart and after every backfill commit duplicates most
    of that work, even when today's source directory is empty.
    """
    def __init__(self, source, scopes):
        self.source = {'execution': source.get('execution', {}), 'source_path': source.get('source_path')}
        self.scopes = scopes
        self.revisions = {}

    def get(self, day):
        if day not in self.revisions:
            saved = unpack_scope(self.scopes.get('history:' + day, {}))
            revision = source_date_revisions(self.source, saved.get('files', {})).get(day)
            self.revisions[day] = revision['revision'] if revision else None
        return self.revisions[day]


def source_date_revisions(source, manifest):
    """Summarize an already observed manifest without another filesystem scan."""
    model = source.get('execution', {}).get('source_date_layout')
    if not model or not source.get('source_path'): return {}
    from .source_cleanup import DateLayout
    from .io import identity
    layout, root = DateLayout(model), Path(source['source_path']).resolve()
    groups, parents = {}, {}
    for path, stamp in manifest.items():
        # Generic readers persist content hashes, optimized readers persist stat
        # fingerprints. Only the latter can compare an already scanned revision.
        if not isinstance(stamp, str) or stamp.count(':') != 4: continue
        parent = os.path.dirname(path)
        if parent not in parents:
            try: located = layout.locate(Path(path).relative_to(root))
            except ValueError: located = None
            parents[parent] = located[0] if located else None
        day = parents[parent]
        if day: groups.setdefault(day, {})[path] = stamp
    return {day: {'revision': identity(files), 'modified_ns': max(int(stamp.split(':')[3]) for stamp in files.values())}
            for day, files in groups.items()}


def fingerprint(stat):
    return ':'.join(str(getattr(stat, name)) for name in ('st_dev', 'st_ino', 'st_size', 'st_mtime_ns', 'st_ctime_ns'))


def quiet_seconds(context):
    continuous = context.source.get('_continuous', False)
    if not continuous and context.mode not in {'watch', 'interval'}: return 0
    return context.source.get('execution', {}).get('settle_seconds', 10 if continuous else 0)


def remember_settled(context, manifest):
    """An internally verified rename inherits the original file's quiet period."""
    if not quiet_seconds(context): return
    context.workdir.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(context.workdir / 'settling.sqlite3', timeout=30)) as db, db:
        db.execute('CREATE TABLE IF NOT EXISTS observations (path TEXT PRIMARY KEY, stamp TEXT NOT NULL, since REAL NOT NULL)')
        db.executemany('INSERT OR REPLACE INTO observations VALUES (?,?,?)',
                       [(str(path), stamp, time.time()-quiet_seconds(context)) for path, stamp in manifest.items()])


def settled_manifest(context, manifest):
    seconds = quiet_seconds(context)
    if not seconds: return dict(manifest)
    context.workdir.mkdir(parents=True, exist_ok=True)
    now = time.time()
    ready = {}
    with closing(sqlite3.connect(context.workdir / 'settling.sqlite3', timeout=30)) as db, db:
        db.execute('CREATE TABLE IF NOT EXISTS observations (path TEXT PRIMARY KEY, stamp TEXT NOT NULL, since REAL NOT NULL)')
        # Serialize observers in the discovery and live-input threads.
        db.execute('BEGIN IMMEDIATE')
        # A live poll may select a handful of files from years of observations.
        observations = {}
        names = list(map(str, manifest))
        for offset in range(0, len(names), 500):
            selected = names[offset:offset+500]
            rows = db.execute('SELECT path,stamp,since FROM observations WHERE path IN ('
                              + ','.join('?' for _ in selected) + ')', selected)
            observations.update((path, (stamp, since)) for path, stamp, since in rows)
        for path, stamp in manifest.items():
            old = observations.get(str(path))
            if old is None or old[0] != stamp or old[1] > now:
                db.execute('INSERT OR REPLACE INTO observations VALUES (?,?,?)', (str(path), stamp, now))
            elif now - old[1] >= seconds:
                ready[path] = stamp
    context.metrics.update(waiting_files=len(manifest)-len(ready), settled_files=len(ready))
    if len(ready) != len(manifest):
        report = getattr(context, 'progress', context.logger.debug)
        report('%s/%s: %d inputs settled; %d waiting for %.1f seconds without writes',
               context.namespace, context.source['id'], len(ready), len(manifest)-len(ready), seconds)
    return ready
