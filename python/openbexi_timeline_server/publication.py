"""Read the collector's committed snapshot without importing or running plugins."""
from collections import OrderedDict
from pathlib import Path
import base64
import json
import re
import os
import sys
import threading
import time
import hashlib
from functools import lru_cache

REPORT = re.compile(r'(?:timeline_[a-f0-9]{12}_report|[^/\\]+_(?P<sessions>\d+)_(?P<events>\d+)_\d{4}-\d{2}-\d{2}T\d{2}Z)\.json$')


def _record_tree(records):
    for record in records:
        if isinstance(record, dict):
            yield str(record.get('id', record.get('ID', ''))), record
            children = record.get('activities')
            if isinstance(children, list):
                yield from _record_tree(children)


class _VerifiedPartIds:
    """Keep only IDs from checksum-verified parts, shared by indexing and lookup."""
    MAX_BYTES = 32 * 1024 * 1024

    def __init__(self):
        self.entries = OrderedDict()
        self.bytes = 0
        self.lock = threading.Lock()

    def remember(self, key, stamp, records):
        with self.lock:
            entry = self.entries.get(key)
            if entry and entry[0] == stamp:
                return
        ids = frozenset(identity for identity, _ in _record_tree(records))
        size = sys.getsizeof(ids) + sum(map(sys.getsizeof, ids))
        with self.lock:
            previous = self.entries.pop(key, None)
            if previous:
                self.bytes -= previous[2]
            if size <= self.MAX_BYTES:
                self.entries[key] = (stamp, ids, size)
                self.bytes += size
            while self.bytes > self.MAX_BYTES or len(self.entries) > 4096:
                self.bytes -= self.entries.popitem(last=False)[1][2]

    def excludes(self, root, part, identity):
        key = _part_key(root, part)
        with self.lock:
            entry = self.entries.get(key)
            if entry is None or identity in entry[1]:
                return False
            self.entries.move_to_end(key)
        path = Path(root) / '.timeline-collector' / part['path']
        return _file_stamp(path.stat()) == entry[0]


def _part_key(root, part):
    return (Path(root), part['path'], part['sha256'], part['bytes'], part['records'])


def _file_stamp(stat):
    return stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns


_verified_ids = _VerifiedPartIds()


def snapshot(root, *, expand=True):
    path = Path(root) / '.timeline-collector/publication.json'
    try:
        if not path.resolve().is_relative_to(Path(root).resolve()): raise ValueError('Publication escapes its source')
        if path.stat().st_size > 64 * 1024 * 1024: raise ValueError('Collector publication exceeds the 64 MiB read budget')
        for attempt in range(6):
            try:
                # Close the Windows handle before parsing the potentially large
                # snapshot so a collector can atomically replace it meanwhile.
                raw = path.read_bytes()
                if len(raw) > 64 * 1024 * 1024: raise ValueError('Collector publication exceeds its read budget')
                value = json.loads(raw)
                break
            except PermissionError:
                if os.name != 'nt' or attempt == 5: raise
                time.sleep(.02 * (attempt + 1))
    except FileNotFoundError: return None
    if value.get('version') == 2 and expand:
        events = []
        for raw in part_payloads(root, value):
            records = json.loads(raw)['events']
            events.extend(records)
        if len(events) != value['record_count']: raise ValueError('Publication record count mismatch')
        value['events'] = events
    if value.get('version') not in (1, 2): raise ValueError('Invalid collector publication')
    if value['version'] == 1 or expand:
        if not isinstance(value.get('events'), list): raise ValueError('Invalid collector publication')
    elif not isinstance(value.get('event_parts'), list): raise ValueError('Invalid collector publication')
    return value


def read_part(root, part, limit=64 * 1024 * 1024):
    """Verify one immutable part before using any of its records."""
    base = (Path(root) / '.timeline-collector').resolve()
    name = part['path']
    if not re.fullmatch(r'parts/[a-f0-9]{64}\.json', name): raise ValueError('Invalid publication part path')
    target = (base / name).resolve()
    if not target.is_relative_to(base): raise ValueError('Publication part escapes its source')
    size = part['bytes']
    if type(size) is not int or not 0 <= size <= limit:
        raise ValueError('Publication part integrity check failed')
    stamp = _file_stamp(target.stat())
    with target.open('rb') as stream:
        raw = stream.read(size + 1)
    if len(raw) != size or hashlib.sha256(raw).hexdigest() != part['sha256']:
        raise ValueError('Publication part integrity check failed')
    records = json.loads(raw)['events']
    if len(records) != part['records']: raise ValueError('Publication part count mismatch')
    _verified_ids.remember(_part_key(root, part), stamp, records)
    return raw, records


def part_payloads(root, value, limit=64 * 1024 * 1024):
    """Read only parts named by the pinned index, never scan a parts directory."""
    total = 0
    for part in value['event_parts']:
        raw, records = read_part(root, part, limit)
        total += len(records)
        # The caller parses/streams these bytes; release the validation tree
        # first so large parts do not retain two decoded copies simultaneously.
        del records
        yield raw
    if total != value['record_count']: raise ValueError('Publication record count mismatch')


@lru_cache(maxsize=32)
def inventory_manifest(root, stamp):
    value = snapshot(root, expand=False)
    # Keep only exclusion metadata, never cache an entire inline event archive.
    return {'version': value['version'], 'baseline_reports': value.get('baseline_reports', [])} if value else None


def inventories(root):
    path = Path(root) / '.timeline-collector/publication.json'
    try:
        stat = path.stat()
        value = inventory_manifest(str(Path(root).resolve()), (stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns, stat.st_ino))
    except FileNotFoundError: value = None
    blocked = set(value.get('baseline_reports', [])) if value else set()
    active = value is not None or (Path(root) / '.timeline-collector/pending.json').exists()
    def excluded(path):
        return active and (bool(REPORT.fullmatch(path.name)) or path.relative_to(root).as_posix() in blocked)
    return value, excluded


def _absent_from_event_only_publication(value, identity):
    """Ownership lists cover every descriptor when all top-level records are counted as events."""
    if value.get('report_layout') != 'namespace-hour-v1' or value.get('ownership_format') != 'ids-v1':
        return False
    reports, sources = value.get('reports'), value.get('sources')
    if not isinstance(reports, list) or not isinstance(sources, dict):
        return False
    count = 0
    for path in reports:
        report = REPORT.fullmatch(path.replace('\\', '/').rsplit('/', 1)[-1]) if isinstance(path, str) else None
        if not report or report['sessions'] != '0':
            return False
        try:
            count += int(report['events'])
        except ValueError:
            return False
    # A zone is omitted from hourly counts. A session can own child IDs that
    # are absent from the top-level ownership lists. Both require verification.
    if count != value['record_count']:
        return False
    groups = [value.get('retained_ids')]
    for source in sources.values():
        if not isinstance(source, dict):
            return False
        groups.append(source.get('record_ids'))
    owned = set()
    for ids in groups:
        if not isinstance(ids, list) or not all(isinstance(key, str) for key in ids):
            return False
        owned.update(ids)
    return len(owned) == count and identity not in owned


def descriptor(root, identity):
    value = snapshot(root, expand=False)
    def find(records):
        return next((record for key, record in _record_tree(records) if key == identity), None)
    if value and identity in value.get('retired_ids', []): return False
    if not value: return None
    if value['version'] == 1: return find(value['events'])
    parts = value['event_parts']
    if sum(part['records'] for part in parts) != value['record_count']:
        raise ValueError('Publication record count mismatch')
    hinted = {part['path'] for part in parts if isinstance(part.get('ids'), list) and identity in part['ids']}
    if not hinted and _absent_from_event_only_publication(value, identity):
        return None
    # Hints prioritize candidates. Incomplete ownership or hints still allow
    # lookup in verified records, including nested activities.
    if hinted and all(isinstance(part.get('ids'), list) for part in parts):
        parts = sorted(parts, key=lambda part: part['path'] not in hinted)
    for part in parts:
        if _verified_ids.excludes(root, part, identity):
            continue
        _, records = read_part(root, part)
        found = find(records)
        if found is not None: return found
    return None


def previous_descriptor(root, path):
    """Pending compatibility exports are invisible until the snapshot commits."""
    pending = Path(root) / '.timeline-collector/pending.json'
    try: journal = json.loads(pending.read_text(encoding='utf-8'))
    except FileNotFoundError: return False, None
    value = snapshot(root, expand=False)
    if value and value.get('generation') == journal.get('generation'): return False, None
    relative = str(path.relative_to(root))
    for entry in journal.get('files', []):
        if entry['path'] == relative:
            return True, json.loads(base64.b64decode(entry['previous'])) if entry['previous'] is not None else None
    return False, None
