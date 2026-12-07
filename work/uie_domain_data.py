"""Evidence-preserving UIE dataset utilities. Offsets are Python code points."""
import re,unicodedata

def decode_typed_corpus(payload):
    """Convert stored JavaScript spans to Python offsets without changing source."""
    if isinstance(payload,list):return payload
    if payload.get('version')!='matching-typed-spans-v1' or payload.get('offset_encoding')!='UTF-16':
        raise ValueError('unsupported typed corpus contract')
    result=[]
    for doc in payload['documents']:
        text=doc['text'];positions={0:0};offset=0
        for index,char in enumerate(text):
            offset+=len(char.encode('utf-16-le'))//2;positions[offset]=index+1
        spans={}
        for field,items in doc['spans'].items():
            spans[field]=[]
            for item in items:
                if item['start'] not in positions or item['end'] not in positions:raise ValueError('span splits UTF16 surrogate pair')
                lo,hi=positions[item['start']],positions[item['end']]
                if lo>=hi or text[lo:hi]!=item['text']:raise ValueError('typed corpus source mismatch')
                spans[field].append({**item,'start':lo,'end':hi})
        result.append({**doc,'spans':spans})
    return result

def statements(text):
    output=[]
    for match in re.finditer(r'[^\n。；;]+',text):
        lo,hi=match.span()
        raw=text[lo:hi]
        prefix=re.match(r'^[\s\u200b\ufeff\ue000-\uf8ff]*(?:[•●*-]\s*|\d+[.、）)]\s*)?',raw)
        lo+=prefix.end()
        while lo<hi and (text[lo].isspace() or unicodedata.category(text[lo]) in {'Cf','Co'}):lo+=1
        while hi>lo and (text[hi-1].isspace() or unicodedata.category(text[hi-1]) in {'Cf','Co'}):hi-=1
        if hi<=lo:continue
        # Keep clauses intact where possible, with deterministic long-clause splits.
        while hi-lo>280:
            end=text.rfind('，',lo+120,lo+280)
            end=end if end>lo else lo+280
            output.append({'id':f'S{len(output)+1}','text':text[lo:end],'start':lo,'end':end})
            lo=end+1 if text[end:end+1]=='，' else end
        if lo<hi:output.append({'id':f'S{len(output)+1}','text':text[lo:hi],'start':lo,'end':hi})
    return output

def checked_spans(doc,labels):
    items={s['id']:s for s in doc.get('statements',statements(doc['text']))}
    result={}
    for field in ['skills','tasks']:
        if not isinstance(labels.get(field),list) or len(set(labels[field]))!=len(labels[field]):raise ValueError('invalid label IDs')
        result[field]=[]
        for key in labels[field]:
            if key not in items:raise ValueError('unknown source ID')
            s=items[key];lo,hi=s['start'],s['end'];text=doc['text']
            assert text[lo:hi]==s['text']
            while lo<hi and (text[lo].isspace() or unicodedata.category(text[lo]) in {'Cf','Co'}):lo+=1
            while hi>lo and (text[hi-1].isspace() or unicodedata.category(text[hi-1]) in {'Cf','Co'}):hi-=1
            if lo==hi:raise ValueError('selected empty/invisible evidence')
            result[field].append({'text':text[lo:hi],'start':lo,'end':hi})
    return result

def domain_windows(text,max_chars=340):
    rows=statements(text)
    if not rows:return []
    result=[];start=0
    while start<len(rows):
        end=start+1
        while end<len(rows) and rows[end]['end']-rows[start]['start']<=max_chars:end+=1
        result.append((rows[start]['start'],rows[end-1]['end']))
        start=end
    return result
