"""Reproducible CPU domain fine-tuning with grouped held-out validation.

Never selects hyperparameters on test data. Training labels and reviewed references
are supplied separately; artifacts include exact input hashes and provenance.
"""
import argparse,copy,hashlib,json,os,random,shutil,time
from pathlib import Path
os.environ.setdefault('HF_HUB_OFFLINE','1')
os.environ.setdefault('TOKENIZERS_PARALLELISM','false')
import numpy as np
import torch
from safetensors.torch import load_file,save_file
from transformers import BertTokenizerFast,ErnieConfig
from matching_uie_worker import UIE,decode
from uie_domain_data import domain_windows as windows
from uie_domain_data import decode_typed_corpus

PROMPTS={'skills':'专业技能','tasks':'工作职责'}

def encode_documents(docs,tokenizer):
    examples=[]
    for doc in docs:
        for field,prompt in PROMPTS.items():
            for lo,hi in windows(doc['text']):
                enc=tokenizer(prompt,doc['text'][lo:hi],return_offsets_mapping=True,truncation=False)
                if len(enc['input_ids'])>384:raise ValueError('window exceeded token limit')
                offsets=enc.pop('offset_mapping');ids=enc.sequence_ids()
                starts=[0.]*len(ids);ends=[0.]*len(ids)
                mask=[float(sid==1 and b>a) for (a,b),sid in zip(offsets,ids)]
                for span in doc.get('spans',{}).get(field,[]):
                    if not(lo<=span['start']<span['end']<=hi):continue
                    assert doc['text'][span['start']:span['end']]==span['text']
                    si=next((i for i,((a,b),sid) in enumerate(zip(offsets,ids)) if sid==1 and a<=span['start']-lo<b),None)
                    ei=next((i for i,((a,b),sid) in enumerate(zip(offsets,ids)) if sid==1 and a<span['end']-lo<=b),None)
                    if si is None or ei is None:raise ValueError(f"unalignable reference span {doc['id']}/{field}/{span!r}")
                    starts[si]=1.;ends[ei]=1.
                examples.append({'doc_id':doc['id'],'field':field,'lo':lo,'hi':hi,'inputs':dict(enc),'offsets':offsets,'sequence_ids':ids,'start':starts,'end':ends,'mask':mask})
    return examples

def collate(rows):
    n=max(len(r['start']) for r in rows)
    inputs={k:torch.tensor([r['inputs'][k]+[0]*(n-len(r['start'])) for r in rows]) for k in rows[0]['inputs']}
    targets=[torch.tensor([r[k]+[0.]*(n-len(r[k])) for r in rows]) for k in ['start','end','mask']]
    return inputs,targets

def predict(model,examples,batch_size=8):
    model.eval();out=[]
    with torch.inference_mode():
        for offset in range(0,len(examples),batch_size):
            batch=examples[offset:offset+batch_size];inputs,_=collate(batch);a,b=model(**inputs)
            for r,x,y in zip(batch,a.tolist(),b.tolist()):out.append((r,x[:len(r['start'])],y[:len(r['start'])]))
    return out

def predictions(scores,docs,threshold):
    sources={d['id']:d['text'] for d in docs};result={d['id']:{f:{} for f in PROMPTS} for d in docs}
    for r,a,b in scores:
        for s in decode(a,b,r['offsets'],r['sequence_ids'],sources[r['doc_id']],r['lo'],threshold):result[r['doc_id']][r['field']][(s['start'],s['end'])]=s
    return {key:{f:list(rows.values()) for f,rows in fields.items()} for key,fields in result.items()}

def prf(tp,fp,fn):
    p=tp/(tp+fp) if tp+fp else 0;r=tp/(tp+fn) if tp+fn else 0
    return {'tp':tp,'fp':fp,'fn':fn,'precision':p,'recall':r,'f1':2*p*r/(p+r) if p+r else 0}

def metrics(pred,docs):
    result={}
    for f in PROMPTS:
        tp=fp=fn=otp=ofp=ofn=0
        for d in docs:
            gold={(s['start'],s['end']) for s in d['spans'][f]};got={(s['start'],s['end']) for s in pred[d['id']][f]}
            tp+=len(gold&got);fp+=len(got-gold);fn+=len(gold-got)
            pairs=[]
            for a in got:
                for b in gold:
                    intersection=max(0,min(a[1],b[1])-max(a[0],b[0]));iou=intersection/(max(a[1],b[1])-min(a[0],b[0]))
                    if iou>=.5:pairs.append((iou,a,b))
            used_a=set();used_b=set()
            for _,a,b in sorted(pairs,reverse=True):
                if a not in used_a and b not in used_b:used_a.add(a);used_b.add(b)
            otp+=len(used_a);ofp+=len(got)-len(used_a);ofn+=len(gold)-len(used_b)
        result[f]={'exact':prf(tp,fp,fn),'overlap_iou_0.5':prf(otp,ofp,ofn)}
    result['macro_exact_f1']=sum(result[f]['exact']['f1'] for f in PROMPTS)/len(PROMPTS)
    return result

def best_threshold(scores,docs):
    trials=[]
    for threshold in [.3,.5,.7]:
        m=metrics(predictions(scores,docs,threshold),docs);trials.append({'threshold':threshold,'metrics':m})
    return max(trials,key=lambda r:(r['metrics']['macro_exact_f1'],r['threshold'])),trials

def load_model(folder):
    model=UIE(ErnieConfig.from_dict(json.loads((folder/'config.json').read_text('utf-8'))))
    weights=load_file(str(folder/'model.safetensors'),device='cpu')
    model.load_state_dict({k.replace('.LayerNorm.gamma','.LayerNorm.weight').replace('.LayerNorm.beta','.LayerNorm.bias'):v for k,v in weights.items()},strict=True)
    return model

def write(file,value):file.write_text(json.dumps(value,ensure_ascii=False,indent=2),'utf-8')

def main():
    global PROMPTS
    p=argparse.ArgumentParser();p.add_argument('--base',required=True);p.add_argument('--train',required=True);p.add_argument('--dev',required=True);p.add_argument('--output',required=True);p.add_argument('--epochs',type=int,default=6);p.add_argument('--fraction',type=float,default=1.);p.add_argument('--threads',type=int,default=6);p.add_argument('--batch-size',type=int,default=8);p.add_argument('--schema');args=p.parse_args()
    if args.schema:PROMPTS=json.loads(Path(args.schema).read_text('utf-8'))
    torch.set_num_threads(args.threads);torch.set_num_interop_threads(1);torch.manual_seed(20261127);np.random.seed(20261127);random.seed(20261127)
    base=Path(args.base);out=Path(args.output);out.mkdir(parents=True,exist_ok=True)
    if (out/'model.safetensors').exists():raise ValueError('model output already exists; use a new directory')
    all_train=decode_typed_corpus(json.loads(Path(args.train).read_text('utf-8')));dev=decode_typed_corpus(json.loads(Path(args.dev).read_text('utf-8')))
    if any(not d.get('group_id') for d in all_train+dev):raise ValueError('Review and assign near-duplicate groups before training; exported corpus is not an automatic train/dev split')
    train=[]
    for role in sorted({d['role'] for d in all_train}):
        group=sorted((d for d in all_train if d['role']==role),key=lambda d:d['group_id']);train+=group[:max(1,round(len(group)*args.fraction))]
    train_groups={d['group_id'] for d in train};assert not train_groups&{d['group_id'] for d in dev}
    tokenizer=BertTokenizerFast(vocab_file=str(base/'vocab.txt'),do_lower_case=True);examples=encode_documents(train,tokenizer);validation=encode_documents(dev,tokenizer);model=load_model(base)
    start=time.monotonic();baseline,trials=best_threshold(predict(model,validation,args.batch_size),dev);write(out/'baseline-dev.json',{'best':baseline,'threshold_trials':trials})
    optimizer=torch.optim.AdamW(model.parameters(),lr=3e-5,weight_decay=.01)
    total_steps=args.epochs*((len(examples)+args.batch_size-1)//args.batch_size);step=0;best=-1;history=[]
    criterion=torch.nn.BCEWithLogitsLoss(reduction='none',pos_weight=torch.tensor(10.))
    print(json.dumps({'event':'start','train_documents':len(train),'examples':len(examples),'dev_examples':len(validation),'total_steps':total_steps,'baseline':baseline}),flush=True)
    for epoch in range(1,args.epochs+1):
        model.train();order=list(range(len(examples)));random.shuffle(order);loss_sum=0.;batches=0
        for offset in range(0,len(order),args.batch_size):
            inputs,(ys,ye,mask)=collate([examples[i] for i in order[offset:offset+args.batch_size]])
            warmup=max(1,int(total_steps*.1));factor=min((step+1)/warmup,max(0.,(total_steps-step)/(total_steps-warmup)))
            for g in optimizer.param_groups:g['lr']=3e-5*factor
            optimizer.zero_grad(set_to_none=True);hidden=model.encoder(**inputs).last_hidden_state
            a=model.linear_start(hidden).squeeze(-1);b=model.linear_end(hidden).squeeze(-1)
            loss=((criterion(a,ys)+criterion(b,ye))*mask).sum()/mask.sum()/2
            if not torch.isfinite(loss):raise ValueError('nonfinite training loss')
            loss.backward();torch.nn.utils.clip_grad_norm_(model.parameters(),1.);optimizer.step();step+=1;loss_sum+=loss.item();batches+=1
            if step%25==0:print(json.dumps({'event':'step','epoch':epoch,'step':step,'total_steps':total_steps,'loss':loss_sum/batches,'elapsed':round(time.monotonic()-start,1)}),flush=True)
        choice,threshold_trials=best_threshold(predict(model,validation,args.batch_size),dev)
        row={'epoch':epoch,'loss':loss_sum/batches,**choice,'elapsed':time.monotonic()-start};history.append(row);write(out/'history.json',history)
        if choice['metrics']['macro_exact_f1']>best:
            best=choice['metrics']['macro_exact_f1'];save_file({k:v.detach().contiguous().cpu() for k,v in model.state_dict().items()},str(out/'model.safetensors'))
            for name in ['config.json','vocab.txt']:shutil.copyfile(base/name,out/name)
            write(out/'uie-domain.json',{'version':'uie-typed-domain-v1' if args.schema else 'uie-jd-domain-v1','kind':'jd','kinds':sorted({d.get('kind','jd') for d in train}),'prompts':PROMPTS,'window':'statements-340','threshold':choice['threshold'],'selected_epoch':epoch,'dev_metrics':choice['metrics'],'training_documents':len(train),'training_examples':len(examples),'seed':20261127,'base_sha256':hashlib.sha256((base/'model.safetensors').read_bytes()).hexdigest(),'train_sha256':hashlib.sha256(Path(args.train).read_bytes()).hexdigest(),'dev_sha256':hashlib.sha256(Path(args.dev).read_bytes()).hexdigest(),'fraction':args.fraction,'note':'Typed source spans with DeepSeek-assisted labels; resume training may include explicitly synthetic documents. Review provenance is recorded separately.' if args.schema else 'JD sentence-span extraction, not token-level skill names; Qwen weak supervision and Codex-reviewed dev, not human gold.'})
        print(json.dumps({'event':'epoch',**row}),flush=True)
    write(out/'training-summary.json',{'epochs':args.epochs,'steps':step,'seconds':time.monotonic()-start,'best_dev_f1':best,'train_ids':[d['id'] for d in train],'train_groups':sorted(train_groups),'args':vars(args)})

if __name__=='__main__':main()
