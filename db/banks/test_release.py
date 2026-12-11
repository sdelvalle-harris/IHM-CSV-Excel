import importlib.util
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

HERE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location('wsfs_release',HERE/'release.py')
r=importlib.util.module_from_spec(spec)
spec.loader.exec_module(r)

class ReleaseTests(unittest.TestCase):
    def test_non_tls_server_rejected_before_authentication(self):
        calls=[]
        class FakeConnection:
            def __init__(self,**_kwargs):
                self.server_capabilities=0
                self._get_server_information()
                calls.append('authentication')
            def _get_server_information(self): calls.append('server-info')
        driver=SimpleNamespace(connections=SimpleNamespace(Connection=FakeConnection),
                               constants=SimpleNamespace(CLIENT=SimpleNamespace(SSL=0x800)))
        with self.assertRaisesRegex(RuntimeError,'does not offer TLS'):
            r.connect_with_required_tls(driver)
        self.assertEqual(calls,['server-info'])

    def test_candidate_hashes_match_manifest(self):
        for name in r.NAMES: self.assertTrue(r.candidate_body(name))

    def test_tampered_candidate_rejected(self):
        with tempfile.TemporaryDirectory() as folder:
            with mock.patch.object(r,'ROOT',Path(folder)):
                (Path(folder)/'loader-body.sql').write_text('tampered',encoding='utf8')
                with self.assertRaisesRegex(RuntimeError,'Candidate procedure has changed'):
                    r.candidate_body(r.NAMES[0])

    def test_failed_create_restores_dropped_routine(self):
        calls=[]
        def drop(n): calls.append(('drop',n))
        def create(n): calls.append(('create',n)); raise ConnectionError('simulated')
        def restore(n): calls.append(('restore',n))
        with self.assertRaisesRegex(RuntimeError,'restored from backup'):
            r.replace_all(['one','two'],drop,create,restore)
        self.assertEqual(calls,[('drop','one'),('create','one'),('restore','one')])

    def test_lost_drop_response_still_attempts_restore(self):
        calls=[]
        def drop(n): calls.append(('drop',n)); raise ConnectionError('lost response')
        with self.assertRaisesRegex(RuntimeError,'restored from backup'):
            r.replace_all(['one'],drop,lambda n:None,lambda n:calls.append(('restore',n)))
        self.assertEqual(calls,[('drop','one'),('restore','one')])

    def test_lost_connection_during_restore_preserves_backup_warning(self):
        def fail(_): raise ConnectionError('lost connection')
        with self.assertRaisesRegex(RuntimeError,'automatic rollback did not complete'):
            r.replace_all(['one'],lambda n:None,fail,fail)

    def test_dpapi_backup_round_trip(self):
        with tempfile.TemporaryDirectory() as folder:
            path=Path(folder)/'synthetic.dpapi'
            sample={'schema':'synthetic','value':'no personal data'}
            r.backup_write(path,sample)
            self.assertNotIn(b'no personal data',path.read_bytes())
            self.assertEqual(r.backup_read(path),sample)
            with self.assertRaises(FileExistsError): r.backup_write(path,sample)

    def test_recovery_can_restore_missing_routine(self):
        original={}
        for name in r.NAMES:
            original[name]={'name':name,'body':'baseline-'+name,'ddl':'safe synthetic ddl',
                            'definer':'sample@host','sql_mode':'strict','character_set_client':'utf8mb4',
                            'collation_connection':'utf8mb4_bin','database_collation':'utf8mb4_bin'}
        backup={'server_hash':'a'*64,'schema':'banks','routines':original}
        current={'server_hash':'a'*64,'schema':'banks','routines':{r.NAMES[0]:None,r.NAMES[1]:original[r.NAMES[1]]}}
        manifest={'schema':'banks','procedures':{name:{'baseline_body_sha256':r.sha(original[name]['body'])} for name in r.NAMES}}
        fake_cursor=mock.Mock()
        def one(_cur,sql,args=()): return {'executor_name':'sample@host'} if 'CURRENT_USER' in sql else {'acquired':1}
        with mock.patch.object(r,'MANIFEST',manifest), mock.patch.object(r,'backup_read',return_value=backup), \
             mock.patch.object(r,'preflight',return_value=current), mock.patch.object(r,'candidate_body',return_value='candidate'), \
             mock.patch.object(r,'one',side_effect=one), mock.patch.object(r,'drop') as drop, mock.patch.object(r,'create') as create:
            r.rollback(fake_cursor,Path('fake'), 'a'*64)
        drop.assert_called_once_with(fake_cursor,r.NAMES[0]);create.assert_called_once()

    def test_rollback_rechecks_under_lock(self):
        original={name:{'name':name,'body':'old-'+name,'ddl':'safe synthetic ddl','definer':'sample@host',
                        'sql_mode':'strict','character_set_client':'utf8mb4','collation_connection':'utf8mb4_bin',
                        'database_collation':'utf8mb4_bin'} for name in r.NAMES}
        backup={'server_hash':'b'*64,'schema':'banks','routines':original}
        current={'server_hash':'b'*64,'schema':'banks','routines':dict(original)}
        drift={'server_hash':'b'*64,'schema':'banks','routines':{**original,r.NAMES[0]:None}}
        manifest={'procedures':{name:{'baseline_body_sha256':r.sha(original[name]['body'])} for name in r.NAMES}}
        def one(_cur,sql,args=()): return {'executor_name':'sample@host'} if 'CURRENT_USER' in sql else {'acquired':1}
        with mock.patch.object(r,'MANIFEST',manifest), mock.patch.object(r,'backup_read',return_value=backup), \
             mock.patch.object(r,'preflight',side_effect=[current,drift]), mock.patch.object(r,'candidate_body',return_value='candidate'), \
             mock.patch.object(r,'one',side_effect=one), mock.patch.object(r,'drop') as drop:
            with self.assertRaisesRegex(RuntimeError,'Preflight changed'):
                r.rollback(mock.Mock(),Path('fake'),'b'*64)
        drop.assert_not_called()

if __name__=='__main__': unittest.main()
