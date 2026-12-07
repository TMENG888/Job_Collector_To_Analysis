import unittest
from uie_domain_data import statements,checked_spans,domain_windows,decode_typed_corpus
from train_uie_domain import metrics,predictions
from matching_uie_worker import decode

class DomainTests(unittest.TestCase):
    def test_ignored_trailing_replacement_character_is_not_truncation(self):
        import tempfile
        from pathlib import Path
        import torch
        from transformers import BertTokenizerFast
        from matching_uie_worker import extract,extract_batched
        root=Path('E:/Codex/temp/20261202-uie-production-tests');root.mkdir(parents=True,exist_ok=True)
        with tempfile.TemporaryDirectory(dir=root) as folder:
            vocab=Path(folder)/'vocab.txt';vocab.write_text('[PAD]\n[UNK]\n[CLS]\n[SEP]\n[MASK]\n熟\n悉\n技\n能\n','utf8')
            tok=BertTokenizerFast(vocab_file=str(vocab),do_lower_case=True)
            class EmptyModel:
                def __call__(self,**inputs):
                    z=torch.zeros_like(inputs['input_ids'],dtype=torch.float32)
                    return z,z
            domain={'version':'uie-typed-domain-v1','kind':'jd','window':'statements-340','threshold':.7,'prompts':{'skills':'技能','tasks':'职责'}}
            text='熟悉Python�'
            encoded=tok('技能',text,return_offsets_mapping=True,truncation=False)
            self.assertLess(max(p[1] for p,sid in zip(encoded['offset_mapping'],encoded.sequence_ids()) if sid==1),len(text))
            self.assertEqual(extract(EmptyModel(),tok,text,'jd',domain),{'skills':[],'tasks':[]})
            self.assertEqual(extract_batched(EmptyModel(),tok,text,'jd',domain,['skills','tasks']),{'skills':[],'tasks':[]})
            domain['prompts']['skills']='技'*400
            with self.assertRaisesRegex(ValueError,'token limit'):extract(EmptyModel(),tok,text,'jd',domain)
            with self.assertRaisesRegex(ValueError,'token limit'):extract_batched(EmptyModel(),tok,text,'jd',domain,['skills'])
    def test_exported_utf16_spans_are_converted_before_training(self):
        doc={'id':'a','text':'😀Python','spans':{'skills':[{'text':'Python','start':2,'end':8}]}}
        result=decode_typed_corpus({'version':'matching-typed-spans-v1','offset_encoding':'UTF-16','documents':[doc]})
        self.assertEqual(result[0]['spans']['skills'][0]['start'],1)
        doc['spans']['skills'][0]['start']=1
        with self.assertRaises(ValueError):decode_typed_corpus({'version':'matching-typed-spans-v1','offset_encoding':'UTF-16','documents':[doc]})
    def test_original_offsets_with_invisible_characters_and_bullets(self):
        text='1. \u200c熟悉Python\u200b；\uf0b7参与维护服务。'
        rows=statements(text)
        self.assertEqual([r['text'] for r in rows],['熟悉Python','参与维护服务'])
        for r in rows:self.assertEqual(text[r['start']:r['end']],r['text'])

    def test_labels_use_original_ids_without_silent_remapping(self):
        doc={'text':'\u200c熟悉Python','statements':[{'id':'S7','text':'\u200c熟悉Python','start':0,'end':9}]}
        result=checked_spans(doc,{'skills':['S7'],'tasks':[]})
        self.assertEqual(result['skills'][0]['text'],'熟悉Python')
        with self.assertRaises(ValueError):checked_spans(doc,{'skills':['S1'],'tasks':[]})

    def test_windowing_never_cuts_a_statement_or_skips_a_real_clause(self):
        text='\n'.join(['熟悉Python和数据处理'+str(i)+'。' for i in range(70)])
        windows=domain_windows(text)
        for r in statements(text):self.assertTrue(any(lo<=r['start']<r['end']<=hi for lo,hi in windows))
        self.assertTrue(all(hi-lo<=340 for lo,hi in windows))

    def test_decode_ignores_prompt_and_preserves_offset(self):
        out=decode([.99,.9,0],[.99,0,.9],[(0,1),(0,1),(1,3)],[0,1,1],'前缀abc',2,.5)
        self.assertEqual(out[0]['text'],'abc');self.assertEqual(out[0]['start'],2)

    def test_exact_metrics_are_not_confused_with_overlap(self):
        docs=[{'id':'a','spans':{'skills':[{'start':0,'end':10}],'tasks':[]}}]
        pred={'a':{'skills':[{'start':1,'end':10},{'start':20,'end':25}],'tasks':[]}}
        result=metrics(pred,docs)
        self.assertEqual(result['skills']['exact']['tp'],0)
        self.assertEqual(result['skills']['overlap_iou_0.5']['tp'],1)
        self.assertEqual(result['skills']['overlap_iou_0.5']['fp'],1)

if __name__=='__main__':unittest.main()
