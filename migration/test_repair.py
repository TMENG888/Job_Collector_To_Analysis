import hashlib,io,json,socket,tempfile,unittest,zipfile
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
    def test_large_asset_ranges_resume_and_verify_whole_file(self):
        payload=b'A'*262144+b'B'*262144+b'final';calls=[]
        def open_request(request,timeout):
            start,end=map(int,request.get_header('Range').removeprefix('bytes=').split('-'));calls.append(start)
            response=io.BytesIO(payload[start:end+1]);response.status=206;response.headers={'Content-Range':f'bytes {start}-{end}/{len(payload)}'};return response
        with self.temporary() as directory:
            target=Path(directory)/'runtime.zip';parts=target.with_name(target.name+'.parts');parts.mkdir();(parts/'00000000.part').write_bytes(payload[:262144])
            opener=unittest.mock.MagicMock();opener.open.side_effect=open_request
            with patch.object(repair.urllib.request,'build_opener',return_value=opener):repair.download_large({'size':len(payload),'url':'https://api.github.com/repos/test/assets/1'},'test-auth',target,hashlib.sha256(payload).hexdigest())
            self.assertEqual(target.read_bytes(),payload);self.assertEqual(set(calls),{262144,524288});self.assertFalse(parts.exists())
    def test_large_asset_corruption_is_never_committed(self):
        payload=b'wrong'
        def open_request(request,timeout):
            response=io.BytesIO(payload);response.status=206;response.headers={'Content-Range':'bytes 0-4/5'};return response
        with self.temporary() as directory:
            target=Path(directory)/'runtime.zip';opener=unittest.mock.MagicMock();opener.open.side_effect=open_request
            with patch.object(repair.urllib.request,'build_opener',return_value=opener):
                with self.assertRaisesRegex(RuntimeError,'checksum failed'):repair.download_large({'size':5,'url':'https://api.github.com/repos/test/assets/1'},'test-auth',target,'0'*64)
            self.assertFalse(target.exists());self.assertFalse(target.with_suffix('.zip.download').exists())
    def test_line_ending_repair_reuses_source_hash_without_changing_rule_content(self):
        with self.temporary() as directory:
            root=Path(directory);formats={};hashes={};source=[]
            for i,name in enumerate(repair.RULE_FILES):
                raw=('const example'+str(i)+'=1;\n// 中文\n').encode();desired=raw.replace(b'\n',b'\r\n') if i%2 else raw
                file=root/'project'/name;file.parent.mkdir(parents=True,exist_ok=True);file.write_bytes(raw)
                formats[name]={'normalizedSha256':hashlib.sha256(raw).hexdigest(),'newline':'crlf' if i%2 else 'lf'};hashes[name]=hashlib.sha256(desired).hexdigest();source.append(desired.decode())
            ref={'ruleFiles':hashes,'ruleFormats':formats,'rulesHash':hashlib.sha256('\n'.join(source).encode()).hexdigest()}
            before=repair.rules_hash(root/'project');plans=repair.plan_rule_line_endings(root,ref)
            self.assertEqual(len(plans),3);self.assertEqual(repair.rules_hash(root/'project'),before)
            for file,data in plans:file.write_bytes(data)
            self.assertEqual(repair.rules_hash(root/'project'),ref['rulesHash'])
            first=root/'project'/repair.RULE_FILES[0];first.write_bytes(first.read_bytes()+b'// semantic rule change\n')
            self.assertEqual(repair.plan_rule_line_endings(root,ref),[])
    def test_mixed_or_missing_rule_format_never_changes_rules(self):
        with self.temporary() as directory:
            root=Path(directory);first=root/'project'/repair.RULE_FILES[0];first.parent.mkdir(parents=True);first.write_bytes(b'line1\nline2\r\n')
            self.assertEqual(repair.plan_rule_line_endings(root,{'ruleFormats':{repair.RULE_FILES[0]:{'newline':'mixed'}}}),[])
    def test_slow_ranges_split_without_weakening_whole_asset_authentication(self):
        payload=b'Q'*262144;calls=[]
        def open_request(request,timeout):
            start,end=map(int,request.get_header('Range').removeprefix('bytes=').split('-'));calls.append((start,end))
            if end-start+1>65536:raise TimeoutError('fixture slow range')
            response=io.BytesIO(payload[start:end+1]);response.status=206;response.headers={'Content-Range':f'bytes {start}-{end}/{len(payload)}'};return response
        with self.temporary() as directory:
            target=Path(directory)/'runtime.zip';opener=unittest.mock.MagicMock();opener.open.side_effect=open_request
            with patch.object(repair.urllib.request,'build_opener',return_value=opener):repair.download_large({'size':len(payload),'url':'https://api.github.com/repos/test/assets/1'},'test-auth',target,hashlib.sha256(payload).hexdigest())
            self.assertEqual(target.read_bytes(),payload);self.assertEqual(len(calls),5)
    def test_unsupported_ranges_are_not_recursively_retried(self):
        def open_request(request,timeout):
            response=io.BytesIO(b'wrong');response.status=200;response.headers={};return response
        with self.temporary() as directory:
            target=Path(directory)/'runtime.zip';opener=unittest.mock.MagicMock();opener.open.side_effect=open_request
            with patch.object(repair.urllib.request,'build_opener',return_value=opener):
                with self.assertRaisesRegex(RuntimeError,'range download failed'):repair.download_large({'size':5,'url':'https://api.github.com/repos/test/assets/1'},'test-auth',target,'0'*64)
            self.assertEqual(opener.open.call_count,3);self.assertFalse(target.exists())

if __name__=='__main__':unittest.main()
