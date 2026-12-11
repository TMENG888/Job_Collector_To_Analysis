import hashlib,json,socket,tempfile,unittest,zipfile
from pathlib import Path
from unittest.mock import patch
import sys
sys.path.insert(0,str(Path(__file__).parent))
import repair,backup,protect

class RepairTests(unittest.TestCase):
    def temporary(self):return tempfile.TemporaryDirectory(dir='E:/Codex/temp/migration-repair')
    def test_only_missing_paths_are_repaired_and_valid_custom_storage_is_kept(self):
        with self.temporary() as directory:
            root=Path(directory);data=root/'runtime/preview/data';data.mkdir(parents=True)
            (root/'runtime/service/处理缓存').mkdir(parents=True);(root/'runtime/service/服务库').mkdir();(root/'runtime/service/服务库/岗位服务库.sqlite').touch()
            custom=root/'custom-cache';custom.mkdir();repair.save(data/'processing-storage.json',{'directory':str(custom)})
            repair.save(data/'knowledge-storage.json',{'database':'Q:/missing-original-machine/jobs.sqlite','source_revision':'keep'})
            plan=repair.plan_configs(root)
            self.assertEqual(len(plan),1);self.assertEqual(plan[0][0].name,'knowledge-storage.json');self.assertEqual(plan[0][1]['source_revision'],'keep')
            self.assertEqual(repair.read(data/'knowledge-storage.json')['database'],'Q:/missing-original-machine/jobs.sqlite')
    def test_wrong_package_hash_is_refused(self):
        with self.temporary() as directory:
            root=Path(directory);(root/'part').write_bytes(b'actual')
            repair.save(root/'repair-manifest.json',{'complete':True,'assets':[{'name':'part','size':6,'sha256':'0'*64}]})
            with self.assertRaisesRegex(RuntimeError,'checksum'):repair.verify_package(root)
    def test_official_runtime_verification_checks_every_file_and_inventory(self):
        with self.temporary() as directory:
            file=Path(directory)/'runtime.zip'
            with zipfile.ZipFile(file,'w') as archive:archive.writestr('electron.exe',b'fixture');archive.writestr('locales/nl.pak',b'locale')
            integrity={'zipSha256':repair.sha(file),'files':{'electron.exe':hashlib.sha256(b'fixture').hexdigest(),'locales/nl.pak':hashlib.sha256(b'locale').hexdigest()}}
            repair.verify_runtime_zip(file,integrity)
            integrity['files']['locales/nl.pak']='0'*64
            with self.assertRaisesRegex(RuntimeError,'file checksum'):repair.verify_runtime_zip(file,integrity)
            integrity['files'].pop('locales/nl.pak')
            with self.assertRaisesRegex(RuntimeError,'inventory'):repair.verify_runtime_zip(file,integrity)
    def test_open_service_port_blocks_repair(self):
        probe=unittest.mock.MagicMock();probe.__enter__.return_value=probe;probe.connect_ex.return_value=0
        with patch.object(repair.socket,'socket',return_value=probe):
            with self.assertRaisesRegex(RuntimeError,'Stop the 8789'):repair.stopped(Path('E:/unused'))
    def test_official_files_ignore_generic_symbols_but_never_exact_credentials(self):
        sample=b'symbol-sk-'+b'x'*25;scanner=protect.Filter([])
        self.assertTrue(scanner.contains(sample));self.assertFalse(scanner.contains_known(sample))
        scanner.values=[b'sk-'+b'x'*25];self.assertTrue(scanner.contains_known(sample))
        with self.temporary() as directory:
            file=Path(directory)/'electron.exe';file.write_bytes(sample);entry={'path':'dependencies/electron/electron.exe','source':str(file)}
            with patch.object(backup.json,'loads',return_value={'files':{'electron.exe':hashlib.sha256(sample).hexdigest()}}):
                self.assertTrue(backup.verified_electron(entry));file.write_bytes(sample+b'tampered')
                with self.assertRaisesRegex(RuntimeError,'differs from verified'):backup.verified_electron(entry)
    def test_package_and_zip_path_escape_is_refused(self):
        with self.temporary() as directory:
            with self.assertRaises(ValueError):repair.safe(Path(directory),'../escape')
            with self.assertRaises(ValueError):repair.safe(Path(directory),'C:/escape')

if __name__=='__main__':unittest.main()
