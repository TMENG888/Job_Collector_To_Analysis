"""Evaluate frozen UIE artifacts; test data never chooses thresholds or epochs."""
import argparse,json,time,hashlib
from pathlib import Path
import torch
from transformers import BertTokenizerFast
from train_uie_domain import load_model,encode_documents,predict,predictions,metrics,write
import train_uie_domain as training

def main():
    p=argparse.ArgumentParser();p.add_argument('--model',required=True);p.add_argument('--test',required=True);p.add_argument('--output',required=True);p.add_argument('--threshold',type=float);p.add_argument('--threads',type=int,default=4);p.add_argument('--schema');args=p.parse_args()
    torch.set_num_threads(args.threads);torch.set_num_interop_threads(1)
    folder=Path(args.model);test_file=Path(args.test);docs=json.loads(test_file.read_text('utf-8'))
    config=json.loads((folder/'uie-domain.json').read_text('utf-8')) if (folder/'uie-domain.json').exists() else None
    if config:training.PROMPTS=config['prompts']
    elif args.schema:training.PROMPTS=json.loads(Path(args.schema).read_text('utf-8'))
    threshold=args.threshold if args.threshold is not None else config['threshold'] if config else .5
    if (folder/'training-summary.json').exists():
        summary=json.loads((folder/'training-summary.json').read_text('utf-8'))
        test_groups={d['group_id'] for d in docs}
        assert not set(summary['train_groups'])&test_groups, 'test overlaps training groups'
        dev_file=Path(summary['args']['dev'])
        assert hashlib.sha256(dev_file.read_bytes()).hexdigest()==config['dev_sha256'], 'validation data changed after training'
        dev=json.loads(dev_file.read_text('utf-8'))
        assert not {d['group_id'] for d in dev}&test_groups, 'test overlaps model-selection groups'
    start=time.monotonic();model=load_model(folder);tokenizer=BertTokenizerFast(vocab_file=str(folder/'vocab.txt'),do_lower_case=True)
    loaded=time.monotonic();examples=encode_documents(docs,tokenizer);scores=predict(model,examples);pred=predictions(scores,docs,threshold);elapsed=time.monotonic()-loaded
    result={'model':str(folder),'model_sha256':hashlib.sha256((folder/'model.safetensors').read_bytes()).hexdigest(),'test_sha256':hashlib.sha256(test_file.read_bytes()).hexdigest(),'threshold':threshold,'selection_source':'dev-only' if config else 'fixed baseline threshold','documents':len(docs),'windows':len(examples),'load_seconds':loaded-start,'inference_seconds':elapsed,'seconds_per_document':elapsed/len(docs),'metrics':metrics(pred,docs),'roles':{r:metrics(pred,[d for d in docs if d['role']==r]) for r in sorted({d['role'] for d in docs})},'predictions':[{**{k:d[k] for k in ['id','role','title','text']},'gold':d['spans'],'predicted':pred[d['id']]} for d in docs]}
    out=Path(args.output);out.parent.mkdir(parents=True,exist_ok=True);write(out,result)
    print(json.dumps({k:v for k,v in result.items() if k!='predictions'},ensure_ascii=False),flush=True)

if __name__=='__main__':main()
