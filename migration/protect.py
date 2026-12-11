"""Migration-only API-key filtering. Never print or persist recovered secrets."""
import base64,ctypes,json,re
from pathlib import Path

class Blob(ctypes.Structure):
    _fields_=[('size',ctypes.c_ulong),('data',ctypes.POINTER(ctypes.c_ubyte))]

def decrypt(value):
    raw=base64.b64decode(value);buf=ctypes.create_string_buffer(raw)
    src=Blob(len(raw),ctypes.cast(buf,ctypes.POINTER(ctypes.c_ubyte)));dst=Blob()
    if not ctypes.windll.crypt32.CryptUnprotectData(ctypes.byref(src),None,None,None,None,0,ctypes.byref(dst)):
        raise RuntimeError('Cannot read API credential for exclusion scan; no credential value emitted')
    try:return ctypes.string_at(dst.data,dst.size)
    finally:ctypes.windll.kernel32.LocalFree(dst.data)

class Filter:
    pattern=re.compile(rb'(?:sk-[A-Za-z0-9_-]{20,}|lsv2_(?:pt|sk)_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{40,}|ghp_[A-Za-z0-9]{30,})')
    json_key=re.compile(rb'("(?:[A-Za-z0-9_-]*api[_-]?key|encrypted[_-]?key)"\s*:\s*")([^"\\]*)(")',re.I)
    def __init__(self,files):
        self.values=[];self.files={str(Path(p).resolve()).lower() for p in files};self.count=0
        for name in files:
            p=Path(name)
            if not p.exists():continue
            obj=json.loads(p.read_text('utf-8-sig'))
            value=obj.get('encrypted_key')
            if value:
                plain=decrypt(value)
                self.values.extend([value.encode(),base64.b64decode(value),plain,plain.decode('utf-8').encode('utf-16le'),base64.b64encode(plain)])
        self.values=sorted(set(v for v in self.values if len(v)>=12),key=len,reverse=True)
        self.hex_values=sorted({v.hex().upper().encode() for v in self.values}|{v.hex().encode() for v in self.values},key=len,reverse=True)
    def clean_sql(self,data):
        for value in self.hex_values:
            n=data.count(value)
            if n:self.count+=n;data=data.replace(value,b'[REDACTED_API_KEY]'.hex().upper().encode())
        def scrub_blob(match):
            raw=bytes.fromhex(match[1].decode('ascii'));clean=self.clean(raw)
            return match[0] if clean==raw else b"X'"+clean.hex().encode()+b"'"
        data=re.sub(rb"\bX'([0-9A-Fa-f]*)'",scrub_blob,data)
        return self.clean(data)
    def clean(self,data):
        for value in self.values:
            n=data.count(value)
            if n:self.count+=n;data=data.replace(value,b'[REDACTED_API_KEY]')
        data,n=self.pattern.subn(b'[REDACTED_API_KEY]',data);self.count+=n
        data,n=self.json_key.subn(lambda m:m[1]+m[3] if m[2] else m[0],data);self.count+=n
        return data
    def contains(self,data):
        return any(value in data for value in self.values) or bool(self.pattern.search(data))
    def contains_known(self,data):
        """Exact credential matches, for byte-verified official runtime files only."""
        return any(value in data for value in self.values)
    def file(self,name,data):
        if str(Path(name).resolve()).lower() in self.files:
            obj=json.loads(data.decode('utf-8-sig'));obj['encrypted_key']='';obj['enabled']=False
            data=json.dumps(obj,ensure_ascii=False,indent=2).encode()
        if Path(name).suffix.lower()=='.json':
            try:obj=json.loads(data.decode('utf-8-sig'))
            except (ValueError,UnicodeError):obj=None
            dirty=False
            def scrub(value):
                nonlocal dirty
                if isinstance(value,dict):
                    for key,item in value.items():
                        normalized=key.replace('_','').replace('-','').lower()
                        if isinstance(item,str) and item and (normalized.endswith('apikey') or normalized=='encryptedkey'):
                            value[key]='';dirty=True;self.count+=1
                        else:scrub(item)
                elif isinstance(value,list):
                    for item in value:scrub(item)
            scrub(obj)
            if dirty:data=json.dumps(obj,ensure_ascii=False,separators=(',',':')).encode()
        return self.clean(data)
