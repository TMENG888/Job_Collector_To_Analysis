import json,gzip,zlib,tempfile,unittest,urllib.error
from pathlib import Path
from unittest.mock import patch,MagicMock
import sys
sys.path.insert(0,str(Path(__file__).parent))
import backup

class Guards(unittest.TestCase):
    def test_operational_state_is_outside_all_source_roots(self):
        for root in backup.ROOTS.values():
            self.assertFalse(backup.BASE.resolve().is_relative_to(Path(root).resolve()))

    def test_existing_empty_draft_is_reused(self):
        draft={'id':7,'draft':True}
        with patch.object(backup,'api',return_value=draft) as api,patch.object(backup,'uploaded_assets',return_value={'preflight.txt':{}}):
            self.assertEqual(backup.snapshot_release(),draft)
            self.assertEqual(api.call_count,1)

    def test_partial_or_published_snapshots_are_not_overwritten(self):
        for draft,assets in [(False,{}),(True,{'files.tar.gz.part0000':{}}),(True,{'database-0001.sql.gz.part0000':{}}),(True,{'migration-manifest.json':{}})]:
            with self.subTest(draft=draft,assets=assets),patch.object(backup,'api',return_value={'id':7,'draft':draft}),patch.object(backup,'uploaded_assets',return_value=assets):
                with self.assertRaises(RuntimeError):backup.snapshot_release()

    def test_missing_release_is_created_only_on_404(self):
        for code in [403,404,500]:
            with self.subTest(code=code),patch.object(backup,'api',side_effect=[urllib.error.HTTPError('https://api.github.com',code,'fixture',{},None),{'id':8}]) as api:
                if code==404:
                    self.assertEqual(backup.snapshot_release(),{'id':8})
                    self.assertTrue(api.call_args.kwargs['body']['draft'])
                else:
                    with self.assertRaises(urllib.error.HTTPError):backup.snapshot_release()
                    self.assertEqual(api.call_count,1)

    def test_inventory_changes_abort_before_upload(self):
        with tempfile.TemporaryDirectory(dir='E:/Codex/temp') as directory:
            source=Path(directory)/'sample';source.write_bytes(b'before')
            st=source.stat();entry={'source':str(source),'path':'project/sample','bytes':st.st_size,'mtime_ns':st.st_mtime_ns}
            backup.verify_entry(entry)
            source.write_bytes(b'after changed')
            with self.assertRaises(RuntimeError):backup.verify_entry(entry)

    def test_sqlite_sidecars_do_not_change_frozen_inventory(self):
        with tempfile.TemporaryDirectory(dir='E:/Codex/temp') as directory:
            root=Path(directory);(root/'db.sqlite').write_bytes(b'SQLite format 3\0fixture')
            service=MagicMock();service.execute.return_value=[]
            with patch.object(backup,'ROOTS',{'project':directory}),patch.object(backup.sqlite3,'connect',return_value=service):
                before,_=backup.inventory()
                (root/'db.sqlite-wal').write_bytes(b'committed data included by SQL dump')
                (root/'db.sqlite-shm').write_bytes(b'reader coordination')
                after,skipped=backup.inventory()
            self.assertEqual(backup.fingerprint(before),backup.fingerprint(after))
            self.assertEqual(len(skipped),2)

    def test_locked_payload_is_rejected_before_network(self):
        with tempfile.TemporaryDirectory(dir='E:/Codex/temp') as directory:
            base=Path(directory);(base/'quiesced.json').write_text(json.dumps({'snapshotId':'fixture','writersStopped':True}))
            rows=[{'path':'project/Cookies','source':str(base/'Cookies'),'bytes':8,'sqlite':False,'locked':True}]
            with patch.object(backup,'BASE',base),patch.object(backup,'OUT',base),patch.object(backup,'inventory',return_value=(rows,[])),patch.object(backup,'credential') as credential,patch.object(sys,'argv',['backup.py']):
                with self.assertRaisesRegex(RuntimeError,'still locked'):backup.main()
                credential.assert_not_called()

    def test_compressed_binary_probe_preserves_payload_and_scans_decoded_content(self):
        payload=b'fixture-'+b'sk-'+b'x'*40
        encoded=zlib.compress(payload)
        header=b'ZF'+hex(len(payload)).encode().ljust(len(hex(2**64)))
        with tempfile.TemporaryDirectory(dir='E:/Codex/temp') as directory:
            for name,raw in [('gzip',gzip.compress(payload)),('zlib',encoded),('legacy',header+encoded),('legacy-padding',header+b' '+encoded)]:
                with self.subTest(name=name):
                    path=Path(directory)/(name+'.gz');path.write_bytes(raw)
                    with backup.open_binary_probe(path) as stream:decoded=stream.read()
                    self.assertEqual(decoded,payload)
                    self.assertTrue(backup.Filter([]).contains(decoded))
                    self.assertEqual(path.read_bytes(),raw)
            path=Path(directory)/'invalid.gz';path.write_bytes(b'not compressed')
            with self.assertRaises((ValueError,zlib.error)):backup.open_binary_probe(path)
            path=Path(directory)/'plain.bin';path.write_bytes(payload)
            with backup.open_binary_probe(path) as stream:self.assertEqual(stream.read(),payload)

if __name__=='__main__':unittest.main()
