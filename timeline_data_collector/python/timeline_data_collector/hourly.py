"""Reuse verified, independent UTC hours during progressive publication."""
from collections import defaultdict

from .io import timestamp
from .publication import PublicationFileCache, read_part


def hour(record):
    return timestamp(record['start']).isoformat(timespec='hours')[:13] + 'Z'


class HourlyIndex:
    """A projection of a verified generation, never a second source of truth.

    The ordinary full merge handles nested activities, shared ownership,
    legacy formats and metadata upgrades. Flat single-owner exports can be
    merged independently by hour, including both sides of a moved event.
    """
    def __init__(self, index, owner, parts, reports):
        self.index = {key: value for key, value in index.items() if key != 'events'}
        self.owner = owner
        self.parts, self.reports = parts, reports
        self.by_id = {key: slot for slot, group in parts.items() for part in group for key in part['ids']}

    @classmethod
    def build(cls, publisher, index, events, window=None):
        sources = index.get('sources', {})
        if (index.get('version') != 2 or index.get('ownership_format') != 'ids-v1'
                or index.get('report_layout') != 'namespace-hour-v1'
                or len(sources) != 1 or index.get('retained_ids')):
            return None
        owner = next(iter(sources))
        parts = defaultdict(list)
        reports = {}
        for relative in index['reports']:
            slot = relative.rsplit('_', 1)[-1].removesuffix('.json')
            if slot in reports: return None
            reports[slot] = relative
        # After a partial merge, events covers only the selected hours.
        offset = 0
        for part in index['event_parts']:
            # The encoder can drop hints on *all* parts to fit a growing index.
            if 'ids' not in part: return None
            if window and part['path'] in window.untouched:
                slot = window.untouched[part['path']]
            else:
                end = offset + part['records']
                records = events[offset:end]
                if not records or end > len(events): return None
                slot = hour(records[0])
                if any('activities' in r or r.get('data', {}).get('namespace') != publisher.namespace
                       or hour(r) != slot for r in records):
                    return None
                if part.get('ids') != sorted(r['id'] for r in records): return None
                offset = end
            parts[slot].append(part)
        if offset != len(events) or reports.keys() != parts.keys(): return None
        result = cls(index, owner, dict(parts), reports)
        if (len(result.by_id) != index['record_count']
                or result.by_id.keys() != set(sources[owner]['record_ids'])):
            return None
        return result

    def select(self, publisher, key, records, deleted_ids, stamps):
        if (key != self.owner or self.index.get('metadata_revision') != publisher.normalizer.revision
                or any('activities' in r for r in records)):
            return None
        slots = {hour(record) for record in records}
        for key in [r['id'] for r in records] + list(map(str, deleted_ids)):
            if key in self.by_id: slots.add(self.by_id[key])
        # Even an empty checkpoint update must detect a deleted/replaced
        # immutable part. A changed stamp requires full checksum validation.
        for path, stamp in stamps.items():
            if stamp[2] > publisher.MAX_SNAPSHOT_BYTES or PublicationFileCache.stamp(path) != stamp:
                return None
        return HourWindow(self, slots)

    def records(self, directory, slots):
        return [record for slot in sorted(slots) for part in self.parts.get(slot, ())
                for record in read_part(directory, part)]

    def date_records(self, directory, first, last):
        start, end = first.isoformat(), last.isoformat()
        return self.records(directory, (slot for slot in self.parts if start <= slot[:10] <= end))


class HourWindow:
    """Split off untouched hours and rejoin their references before commit."""
    def __init__(self, catalog, slots):
        self.catalog, self.slots = catalog, slots
        self.untouched = {part['path']: slot for slot, group in catalog.parts.items()
                          if slot not in slots for part in group}

    def read(self, directory):
        catalog = self.catalog
        events = catalog.records(directory, self.slots)
        parts = [part for slot in sorted(self.slots) for part in catalog.parts.get(slot, ())]
        reports = [catalog.reports[slot] for slot in self.slots if slot in catalog.reports]
        source = dict(catalog.index['sources'][catalog.owner], record_ids=[r['id'] for r in events])
        return dict(catalog.index, events=events, event_parts=parts, reports=reports,
                    sources={catalog.owner: source}, record_count=len(events))

    def complete(self, index, records):
        catalog = self.catalog
        parts = {slot: group for slot, group in catalog.parts.items() if slot not in self.slots}
        offset = 0
        for part in index['event_parts']:
            parts.setdefault(hour(records[offset]), []).append(part)
            offset += part['records']
        # Copy references before the encoder optionally drops lookup hints.
        index['event_parts'] = [dict(part) for slot in sorted(parts) for part in parts[slot]]
        index['reports'] = sorted(index['reports'] + [name for slot, name in catalog.reports.items()
                                                      if slot not in self.slots])
        source = index['sources'][catalog.owner]
        outside = [key for key, slot in catalog.by_id.items() if slot not in self.slots]
        source['record_ids'] = sorted(source['record_ids'] + outside)
        index['record_count'] += len(outside)
