"""Incremental publication must be indistinguishable from the full merge."""
from datetime import date
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from test_collector import event
from timeline_data_collector.contracts import RecordBatch
from timeline_data_collector.publication import read_index, read_part, unpack_scope
from timeline_data_collector.publisher import Publisher
from timeline_data_collector.settling import HistoryRevisions, source_date_revisions
from timeline_data_collector.target_recovery import TargetRecovery


class HourlyUpdates(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.writer = Publisher(self.root / 'yyyy/mm/dd', 'DEMO', recovery=TargetRecovery())
        self.initial = [event('old', '2026-01-01'), event('move', '2026-01-02'),
                        event('last', '2026-01-03')]
        for record in self.initial: record['data']['description'] = 'x' * 4000
        with patch.object(Publisher, 'MAX_SNAPSHOT_BYTES', 8192):
            self.publish(self.initial)
        self.assertIsNotNone(self.writer.recovery.catalog)

    def publish(self, records, checkpoint=None, *, deleted=(), scope='current'):
        batch = RecordBatch(records, checkpoint or {}, deleted_ids=list(deleted))
        return self.writer.publish('key', 'source', 'test', batch, checkpoint_scope=scope)

    def test_restart_move_delete_and_checkpoint_only_touch_selected_hours(self):
        self.writer.recovery = TargetRecovery()
        self.writer.recovery.repair(self.writer)
        catalog = self.writer.recovery.catalog
        pinned = self.writer.state_path.read_bytes()
        original = catalog.parts['2026-01-01T12Z'][0]
        with patch('timeline_data_collector.hourly.read_part', wraps=read_part) as reads, \
                patch('timeline_data_collector.publisher.read_publication', side_effect=AssertionError('full merge')):
            second = date(2026, 1, 2)
            selected = catalog.date_records(self.writer.state_dir, second, second)
            self.assertEqual([r['id'] for r in selected], ['move'])
            result = self.publish([event('move', '2026-01-03'), event('new', '2026-01-04')])
            self.assertEqual((result['namespace_records'], result['records_updated'], result['records_created']), (4, 1, 1))
            self.assertEqual(len(result['reports']), 3)
            self.publish([], deleted=['last'])
            self.assertNotIn(original, [call.args[1] for call in reads.call_args_list])
            reads.reset_mock()
            self.publish([], {'cursor': 123})
            reads.assert_not_called()
        saved = self.writer.read_state()
        self.assertEqual([r['id'] for r in saved['events']], ['old', 'move', 'new'])
        self.assertEqual(saved['retired_ids'], ['last'])
        self.assertEqual(saved['event_parts'][0], original)
        self.assertEqual(saved['sources']['key']['record_ids'], ['move', 'new', 'old'])
        self.assertEqual(saved['sources']['key']['checkpoint']['_collector_scopes']['current'], {'cursor': 123})
        self.assertEqual(len(saved['reports']), 3)
        self.assertFalse((self.root / json.loads(pinned)['reports'][1]).exists())
        for name in saved['reports']: self.assertTrue((self.root / name).exists())
        descriptor = self.root / '2026/01/01/descriptors/old.json'
        descriptor.unlink()
        self.assertEqual(self.writer.recovery.repair(self.writer)['files_restored'], 1)
        self.assertTrue(descriptor.exists())

    def test_changed_historical_part_prevents_checkpoint_commit(self):
        before = self.writer.state_path.read_bytes()
        part = self.writer.state_dir / json.loads(before)['event_parts'][0]['path']
        part.write_bytes(b'changed')
        with self.assertRaisesRegex(ValueError, 'integrity'):
            self.publish([], {'cursor': 42})
        self.assertEqual(self.writer.state_path.read_bytes(), before)

    def test_losing_optional_hints_falls_back_without_losing_events(self):
        # Size the checkpoint to fit only after the descriptor hints are removed.
        size = self.writer.state_path.stat().st_size
        extra = 8192 - size
        with patch.object(Publisher, 'MAX_SNAPSHOT_BYTES', 8192):
            self.publish([], {'padding': 'x' * extra})
        self.assertIsNone(self.writer.recovery.catalog)
        self.assertEqual(self.publish([event('later')])['namespace_records'], 4)
        self.assertEqual([r['id'] for r in self.writer.read_state()['events']], ['later', 'old', 'move', 'last'])

    def test_failure_and_retry_keep_cached_generation_valid(self):
        before = self.writer.state_path.read_bytes()
        from timeline_data_collector.io import atomic_write
        def fail_index(path, payload):
            if path == self.writer.state_path: raise OSError('index failure')
            atomic_write(path, payload)
        with patch('timeline_data_collector.publisher.atomic_write', side_effect=fail_index):
            with self.assertRaisesRegex(OSError, 'index failure'):
                self.publish([event('retry')], {'cursor': 1})
        self.assertEqual(self.writer.state_path.read_bytes(), before)
        self.assertNotIn('retry', self.writer.recovery.catalog.by_id)
        self.assertEqual(self.publish([event('retry')])['records_created'], 1)

    def test_cross_hour_nested_conflict_and_external_write_use_full_validation(self):
        with self.assertRaisesRegex(ValueError, 'Conflicting session/activity'):
            self.publish([event('parent', '2026-01-04', activities=[event('old')])])
        external = Publisher(self.writer.target, 'DEMO')
        external.publish('second', 'other', 'test', RecordBatch([event('external')]))
        self.assertEqual(self.publish([event('new')])['namespace_records'], 5)
        self.assertIsNone(self.writer.recovery.catalog)
        self.assertIn('external', self.writer.read_state()['sources']['second']['records'])

    def test_history_files_round_trip_and_only_observed_dates_are_expanded(self):
        source = dict(source_path=str(self.root), execution={'source_date_layout': 'yyyy/yyyy_MM_dd'})
        files = {str(self.root / '2026/2026_01_01/logs' / str(i)): f'1:2:3:{i}:5' for i in range(2000)}
        saved = {'files': files, 'record_ids': {'original': 'old'}}
        self.publish([], saved, scope='history:2026-01-01')
        self.publish([event('new')], {'new': True})
        raw = json.loads(self.writer.state_path.read_bytes())
        scopes = raw['sources']['key']['checkpoint']['_collector_scopes']
        self.assertIn('_collector_files_zlib', scopes['history:2026-01-01'])
        self.assertEqual(unpack_scope(scopes['history:2026-01-01']), saved)
        self.assertEqual(read_index(self.writer.state_path)['sources']['key']['checkpoint']['_collector_scopes'],
                         {'current': {'new': True}, 'history:2026-01-01': saved})
        scopes['history:2025-01-01'] = {'_collector_files_zlib': 'broken'}
        history = HistoryRevisions(source, scopes)
        self.assertEqual(history.get('2026-01-01'), source_date_revisions(source, files)['2026-01-01']['revision'])
        self.assertIsNone(history.get('2026-01-02'))
        with self.assertRaisesRegex(ValueError, 'Invalid compressed'): history.get('2025-01-01')
        self.writer.recovery = TargetRecovery()
        self.writer.recovery.repair(self.writer)
        checkpoint, _ = self.writer.checkpoint_snapshot('key')
        self.assertEqual(checkpoint['_collector_scopes']['history:2026-01-01'], saved)
        self.assertEqual(self.writer.checkpoint('key'), checkpoint)


if __name__ == '__main__':
    unittest.main()
