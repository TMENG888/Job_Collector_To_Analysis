"""Frozen three-field TextCNN inference. Native PyTorch CPU threads, batched fragments.
No model/API calls, no training; offsets emitted in JavaScript UTF-16 units.
"""
import os
os.environ.setdefault('TOKENIZERS_PARALLELISM','false')
import json,re,sys,time,hashlib,argparse
from pathlib import Path
import torch
from torch import nn
from transformers import AutoTokenizer
VERSION='textcnn-jd-three-fields-v1'
FIELDS=['tasks','skills','education']
HEADERS=['岗位职责','工作职责','工作内容','岗位内容','任职要求','任职资格','职位要求','任职条件','岗位要求','公司简介','薪资福利','福利待遇','加分项']

class TextCNN(nn.Module):
 def __init__(self,vocab):
  super().__init__();self.embed=nn.Embedding(vocab,96,padding_idx=0);self.types=nn.Embedding(2,96);self.convs=nn.ModuleList([nn.Conv1d(96,64,k,padding=k//2) for k in [2,3,4,5]]);self.drop=nn.Dropout(.3);self.head=nn.Linear(512,3)
 def forward(self,ids,types,mask):
  x=((self.embed(ids)+self.types(types))*mask.unsqueeze(-1)).transpose(1,2);features=[]
  for conv in self.convs:
   z=torch.relu(conv(x))[:,:,:ids.shape[1]]
   for typ in [0,1]:
    m=(types==typ)&mask.bool();features.append(z.masked_fill(~m.unsqueeze(1),-1e4).max(-1).values)
  return self.head(self.drop(torch.cat(features,1)))

def split(text):
 parts=[];start=0
 for m in list(re.finditer(r'[，,。；;！？!?\n]+|(?<!\d)\.(?=\s|$)',text))+[None]:
  end=m.start() if m else len(text);raw=text[start:end];v=raw.strip()
  if v:parts.append({'text':v,'start':start+len(raw)-len(raw.lstrip()),'end':end-len(raw)+len(raw.rstrip())})
  start=m.end() if m else len(text)
 return parts

def identity(directory):
 d=Path(directory);h=hashlib.sha256()
 for name in ['model.pt','config.json','tokenizer/config.json','tokenizer/vocab.txt','tokenizer/tokenizer_config.json','tokenizer/special_tokens_map.json']:
  h.update((d/name).read_bytes())
 h.update(Path(__file__).read_bytes())
 return VERSION+':'+h.hexdigest()

class Extractor:
 def __init__(self,directory,threads=4,batch_size=256):
  torch.set_num_threads(threads);self.directory=Path(directory);self.signature=identity(directory);self.batch_size=batch_size
  self.config=json.loads((self.directory/'config.json').read_text('utf-8'));assert self.config['model']=='textcnn'
  self.tokenizer=AutoTokenizer.from_pretrained(self.directory/'tokenizer',local_files_only=True)
  self.model=TextCNN(len(self.tokenizer));self.model.load_state_dict(torch.load(self.directory/'model.pt',map_location='cpu',weights_only=True));self.model.eval()
 def extract(self,docs):
  rows=[];results=[]
  for doc in docs:
   text=doc['text'];frags=split(text);header='';profile={k:[] for k in FIELDS}
   profile.update(version=VERSION,model_identity=self.signature,field_semantics={'skills':'skills_experience','tasks':'duties','education':'education_major'},fragment_count=len(frags),target_truncated=0)
   result={'key':doc['key'],'profile':profile};results.append(result)
   offsets=[0];n=0
   for c in text:n+=2 if ord(c)>65535 else 1;offsets.append(n)
   for i,f in enumerate(frags):
    if len(f['text'])<=24 and any(w in f['text'] for w in HEADERS):header=f['text']
    prev='；'.join(p['text'] for p in frags[max(0,i-2):i])[-110:];following='；'.join(p['text'] for p in frags[i+1:i+3])[:110]
    context='标题：'+str(doc.get('title',''))[:40]+'；章节：'+header+'；前文：'+prev+'；后文：'+following
    rows.append((profile,{**f,'start':offsets[f['start']],'end':offsets[f['end']]},context))
  with torch.inference_mode():
   for begin in range(0,len(rows),self.batch_size):
    chunk=rows[begin:begin+self.batch_size]
    enc=self.tokenizer([f['text'][:240] for _,f,_ in chunk],[c for _,_,c in chunk],padding='max_length',truncation=True,max_length=160,return_tensors='pt')
    probs=self.model(enc['input_ids'],enc['token_type_ids'],enc['attention_mask']).sigmoid().tolist()
    # Preserve the trained truncation policy; expose the limitation rather than silently changing the model input.
    full=self.tokenizer([f['text'] for _,f,_ in chunk],add_special_tokens=False,truncation=False)['input_ids']
    retained=((enc['token_type_ids']==0)&enc['attention_mask'].bool()).sum(1).tolist()
    for (profile,f,_),scores,tokens,n in zip(chunk,probs,full,retained):
     if len(tokens)>n-2:profile['target_truncated']+=1
     for field,score,threshold in zip(FIELDS,scores,self.config['thresholds']):
      if score>=threshold:profile[field].append({**f,'score':score})
  return results

def main():
 p=argparse.ArgumentParser();p.add_argument('--model',required=True);p.add_argument('--threads',type=int,default=4);p.add_argument('--batch-size',type=int,default=256);p.add_argument('--identity',action='store_true');p.add_argument('--input');a=p.parse_args()
 sys.stdout.reconfigure(encoding='utf-8');sys.stdin.reconfigure(encoding='utf-8')
 if a.identity:print(identity(a.model));return
 worker=Extractor(a.model,a.threads,a.batch_size)
 if a.input:
  docs=json.loads(Path(a.input).read_text('utf-8-sig'));print(json.dumps(worker.extract(docs),ensure_ascii=False));return
 # One JSON array per batch, one complete JSON result array per line.
 for line in sys.stdin:
  if not line.strip():continue
  docs=json.loads(line)
  try:out=worker.extract(docs)
  except Exception:
   out=[]
   for doc in docs:
    try:out.extend(worker.extract([doc]))
    except Exception as e:out.append({'key':doc['key'],'error':str(e)[:500]})
  print(json.dumps(out,ensure_ascii=False),flush=True)
if __name__=='__main__':main()
