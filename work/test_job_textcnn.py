import unittest,json,sqlite3,tempfile,sys,shutil,hashlib
from pathlib import Path
from job_textcnn_worker import Extractor,identity,VERSION
from job_textcnn_background import Store,unpack
ROOT=Path('E:/Codex/work/20261203-textcnn-production');MODEL=ROOT/'model'
class TextcnnTests(unittest.TestCase):
 @classmethod
 def setUpClass(cls):cls.worker=Extractor(MODEL,2,256)
 def test_frozen_predictions_parity(self):
  original=Path('E:/Codex/work/20261203-jd-three-models');jobs=json.loads((original/'test.json').read_text('utf-8'));pred=json.loads(Path('E:/Codex/outputs/2026-12-03-JD三模型训练/textcnn-predictions.json').read_text('utf-8'))
  results=self.worker.extract([{'key':j['id'],'title':j['title'],'text':j['text']} for j in jobs])
  for j,result in zip(jobs,results):
   rows=[r for r in pred if r['job_id']==j['id']]
   for i,field in enumerate(['tasks','skills','education']):self.assertEqual([s['text'] for s in result['profile'][field]],[r['text'] for r in rows if r['predicted'][i]],(j['id'],field))
 def test_unicode_crlf_offsets(self):
  text='岗位职责：\r\n负责😀数据分析，维护 Python 程序。\r\n任职要求：本科以上学历，掌握 SQL。'
  result=self.worker.extract([{'key':'emoji','title':'数据分析师','text':text}])[0]['profile'];self.assertTrue(result['tasks'])
  raw=text.encode('utf-16-le')
  for field in ['tasks','skills','education']:
   for item in result[field]:self.assertEqual(raw[item['start']*2:item['end']*2].decode('utf-16-le'),item['text'])
 def test_store_recovery_and_increment(self):
  with tempfile.TemporaryDirectory(dir=ROOT/'tests') as folder:
   d=Path(folder);source=sqlite3.connect(d/'source.sqlite');source.execute('CREATE TABLE jobs(job_key TEXT PRIMARY KEY,content_hash TEXT,raw TEXT)')
   raw=lambda title,text:json.dumps({'job_name':title,'job_description':text},ensure_ascii=False)
   source.executemany('INSERT INTO jobs VALUES(?,?,?)',[('a','1',raw('开发','负责开发，掌握Python，本科学历。')),('b','1',raw('开发','负责开发，掌握Python，本科学历。')),('c','1',raw('销售','负责开发，掌握Python，本科学历。')),('empty','1',raw('开发',''))]);source.commit()
   s=Store(d/'profiles.sqlite',identity(MODEL));s.scan(d/'source.sqlite');self.assertEqual(s.status()['total'],4);self.assertEqual(sum(s.status()['unique_documents'].values()),3)
   docs=s.claim(10);self.assertEqual(len(docs),2);s.db.close();s=Store(d/'profiles.sqlite',identity(MODEL));self.assertEqual(s.status()['unique_documents'].get('processing',0),0);s.save(self.worker.extract(s.claim(10)))
   self.assertEqual(s.claim(10),[]);self.assertEqual(s.status()['jobs']['empty_source'],1)
   source.execute('UPDATE jobs SET content_hash=?,raw=? WHERE job_key=?',('2',raw('开发','负责Java开发，大专以上。'),'a'));source.execute("DELETE FROM jobs WHERE job_key='b'");source.commit();s.scan(d/'source.sqlite');self.assertEqual(s.status()['total'],3);self.assertEqual(len(s.claim(10)),1);s.db.close();source.close()
 def test_fixture_export(self):
  d=ROOT/'tests'/'node-fixture';d.mkdir(exist_ok=True);source=sqlite3.connect(d/'source.sqlite');source.execute('CREATE TABLE IF NOT EXISTS jobs(job_key TEXT PRIMARY KEY,content_hash TEXT,raw TEXT)')
  jobs=[{'key':'sample','title':'数据开发','text':'岗位职责：\n负责😀数据分析，开发数据管道。任职要求：\n本科学历，熟悉Python，有三年开发经验。'},{'key':'empty','title':'测试','text':''}]
  source.executemany('INSERT OR REPLACE INTO jobs VALUES(?,?,?)',[(j['key'],'fixture-v1',json.dumps({'job_name':j['title'],'job_description':j['text']},ensure_ascii=False)) for j in jobs]);source.commit();source.close()
  s=Store(d/'profiles.sqlite',identity(MODEL));s.scan(d/'source.sqlite');s.save(self.worker.extract(s.claim(10)));s.db.close()
  (d/'inputs.json').write_text(json.dumps({'identity':identity(MODEL),'jobs':jobs},ensure_ascii=False),encoding='utf-8')
if __name__=='__main__':unittest.main()
