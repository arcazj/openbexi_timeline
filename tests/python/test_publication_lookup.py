"""Descriptor lookup verifies selected immutable parts, including nested IDs."""
import hashlib
import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import mock_open, patch

from openbexi_timeline_server import publication
from openbexi_timeline_server.config import Source
from openbexi_timeline_server.storage import Storage, atomic_json


class PublicationLookupTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.state = self.root / '.timeline-collector'
        (self.state / 'parts').mkdir(parents=True)
        self.parts = []
        for identity in ('first', 'second', 'third'):
            records = [dict(id=identity, activities=[dict(id=identity + '-child')])]
            raw = json.dumps(dict(events=records)).encode()
            digest = hashlib.sha256(raw).hexdigest()
            name = f'parts/{digest}.json'
            (self.state / name).write_bytes(raw)
            self.parts.append(dict(path=name, sha256=digest, bytes=len(raw), records=1,
                                   ids=[identity, identity + '-child']))
        self.save()

    def save(self, **extra):
        (self.state / 'publication.json').write_text(json.dumps(dict(
            version=2, event_parts=self.parts, record_count=3, **extra)))

    def test_nested_lookup_reads_only_matching_part(self):
        with patch.object(publication, 'read_part', wraps=publication.read_part) as read:
            self.assertEqual(publication.descriptor(self.root, 'third-child'), dict(id='third-child'))
        self.assertEqual(read.call_count, 1)
        self.assertEqual(read.call_args.args[1]['path'], self.parts[2]['path'])

    def test_event_only_publication_uses_ownership_for_a_cold_dated_lookup(self):
        records = [{'id': 'published', 'start': '2026-12-01T10:00:00Z'}]
        raw = json.dumps({'events': records}).encode()
        digest = hashlib.sha256(raw).hexdigest()
        name = f'parts/{digest}.json'
        (self.state / name).write_bytes(raw)
        part = dict(path=name, sha256=digest, bytes=len(raw), records=1, ids=[])
        manifest = dict(version=2, event_parts=[part], record_count=1, ownership_format='ids-v1',
                        sources={'input': {'record_ids': ['published']}}, retained_ids=[],
                        report_layout='namespace-hour-v1', reports=['2026/12/01/ops_0_1_2026-12-01T10Z.json'])
        atomic_json(self.state / 'publication.json', manifest)
        source = Source(1, 'ops', str(self.root / 'yyyy/mm/dd'), self.root)
        storage = Storage(SimpleNamespace(config=SimpleNamespace(sources=[source])))
        atomic_json(self.root / '2026/12/03/descriptors/independent.json',
                    {'event_descriptor': [{'id': 'independent', 'data': {'description': 'Full dated report'}}]})
        with patch.object(publication, 'read_part', wraps=publication.read_part) as read:
            body, status = storage.descriptor(dict(event_id='independent', start='2026-12-03', namespace='ops'))
            self.assertEqual(status, 200)
            self.assertEqual(body['event_descriptor'][0]['description'], 'Full dated report')
            read.assert_not_called()
            self.assertEqual(publication.descriptor(self.root, 'published'), records[0])
            self.assertEqual(read.call_count, 1)

    def test_old_and_incorrect_hints_fall_back_without_hiding_records(self):
        for hints in (None, ['wrong']):
            for part in self.parts:
                part.pop('ids', None)
                if hints is not None: part['ids'] = hints
            self.save(ownership_format='ids-v1', retained_ids=['first', 'second', 'third'], sources={},
                      report_layout='namespace-hour-v1', reports=['ops_3_0_2026-12-01T10Z.json'])
            self.assertEqual(publication.descriptor(self.root, 'third-child'), dict(id='third-child'))
            self.assertIsNone(publication.descriptor(self.root, 'absent'))

    def test_incomplete_hourly_counts_preserve_unlisted_activity_lookup(self):
        for part in self.parts:
            part.pop('ids')
        self.save(ownership_format='ids-v1', retained_ids=['first', 'second', 'third'], sources={},
                  report_layout='namespace-hour-v1', reports=['ops_0_2_2026-12-01T10Z.json'])
        self.assertEqual(publication.descriptor(self.root, 'third-child'), dict(id='third-child'))

    def test_dated_descriptors_do_not_rescan_parts_verified_by_the_indexer(self):
        source = Source(1, 'operations', str(self.root / 'yyyy/mm/dd'), self.root)
        storage = Storage(SimpleNamespace(config=SimpleNamespace(sources=[source])))
        for _ in publication.part_payloads(self.root, publication.snapshot(self.root, expand=False)):
            pass
        directory = self.root / '2026/12/03/descriptors'
        with patch.object(publication, 'read_part', wraps=publication.read_part) as read:
            for identity in ('new-event', 'another-event'):
                atomic_json(directory / (identity + '.json'), {'event_descriptor': [
                    {'id': identity, 'data': {'namespace': 'operations', 'description': 'Full dated report'}}]})
                body, status = storage.descriptor(dict(event_id=identity, start='2026-12-03', namespace='operations'))
                self.assertEqual(status, 200)
                self.assertEqual(body['event_descriptor'][0]['description'], 'Full dated report')
            read.assert_not_called()

    def test_cold_read_uses_declared_size_and_detects_extra_bytes(self):
        part = self.parts[0]
        path = self.state / part['path']
        with patch.object(Path, 'open', mock_open(read_data=path.read_bytes())) as opened:
            publication.read_part(self.root, part)
            opened.return_value.read.assert_called_once_with(part['bytes'] + 1)
        with self.assertRaisesRegex(ValueError, 'integrity'):
            publication.read_part(self.root, {**part, 'bytes': part['bytes'] - 1})

    def test_cached_miss_rechecks_a_changed_part(self):
        self.assertIsNone(publication.descriptor(self.root, 'independent'))
        (self.state / self.parts[0]['path']).write_bytes(b'changed')
        with self.assertRaisesRegex(ValueError, 'integrity'):
            publication.descriptor(self.root, 'independent')

    def test_selected_part_integrity_and_retired_identity(self):
        (self.state / self.parts[2]['path']).write_bytes(b'corrupt')
        with self.assertRaisesRegex(ValueError, 'integrity'):
            publication.descriptor(self.root, 'third')
        self.save(retired_ids=['third'])
        self.assertIs(publication.descriptor(self.root, 'third'), False)

    def test_collector_commit_during_lookup_preserves_pinned_part(self):
        original = publication.read_part
        replacement = dict(id='third-child', data=dict(description='new evidence'))
        raw = json.dumps(dict(events=[dict(id='third', activities=[replacement])])).encode()
        digest = hashlib.sha256(raw).hexdigest()
        name = f'parts/{digest}.json'
        (self.state / name).write_bytes(raw)
        def publish_while_reading(root, part):
            parts = self.parts[:2] + [dict(path=name, sha256=digest, bytes=len(raw), records=1,
                                         ids=['third', 'third-child'])]
            atomic_json(self.state / 'publication.json', dict(version=2, event_parts=parts, record_count=3))
            return original(root, part)
        with patch.object(publication, 'read_part', side_effect=publish_while_reading):
            self.assertEqual(publication.descriptor(self.root, 'third-child'), dict(id='third-child'))
        self.assertEqual(publication.descriptor(self.root, 'third-child'), replacement)


if __name__ == '__main__':
    unittest.main()
