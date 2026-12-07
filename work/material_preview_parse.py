"""Bounded local Office inspection. Never execute macros or external relationships."""
import sys, json, zipfile, pathlib, datetime
import xml.etree.ElementTree as ET

def inspect(source):
    with zipfile.ZipFile(source) as z:
        entries=z.infolist()
        if len(entries)>5000 or sum(i.file_size for i in entries)>100*1024*1024:
            raise ValueError('文件展开后过大，无法预览')
        text=[]
        for i in entries:
            if not i.filename.endswith(('.xml','.rels')): continue
            if i.file_size>8*1024*1024: raise ValueError('文件内部内容过大')
            data=z.read(i)
            if b'<!DOCTYPE' in data.upper() or b'<!ENTITY' in data.upper(): raise ValueError('文件含不支持的 XML 声明')
            root=ET.fromstring(data)
            if i.filename.endswith('.rels'):
                for r in root:
                    if r.get('TargetMode')=='External' and not r.get('Type','').endswith('/hyperlink'):
                        raise ValueError('文件引用了外部资源，请在 Office 中嵌入资源后重新上传')
            elif i.filename=='word/document.xml' or (i.filename.startswith('ppt/slides/slide') and i.filename.endswith('.xml')) or i.filename=='xl/sharedStrings.xml':
                text.extend(n.text for n in root.iter() if n.tag.rsplit('}',1)[-1]=='t' and n.text)
        return {'text':'\n'.join(text)[:40000]}

def sheets(source):
    import openpyxl
    wb=openpyxl.load_workbook(source,data_only=False,keep_links=False)
    cached=openpyxl.load_workbook(source,data_only=True,keep_links=False)
    result=[]; budget=100000
    def color(c):
        return '#'+c.rgb[-6:] if c and c.type=='rgb' and isinstance(c.rgb,str) else None
    for ws in wb.worksheets[:30]:
        maxrow=min(ws.max_row,10000); maxcol=min(ws.max_column,100)
        maxrow=min(maxrow,max(0,budget//maxcol)); budget-=maxrow*maxcol
        values=[]
        for row in ws.iter_rows(max_row=maxrow,max_col=maxcol) if maxrow else []:
            cells=[]
            for c in row:
                v=c.value; formula=v if c.data_type=='f' else None
                if formula and cached[ws.title][c.coordinate].value is not None: v=cached[ws.title][c.coordinate].value
                if isinstance(v,(datetime.datetime,datetime.date)): v=v.isoformat(sep=' ') if isinstance(v,datetime.datetime) else v.isoformat()
                elif isinstance(v,(int,float)) and '%' in c.number_format: v=f'{v*100:.2f}%'
                elif isinstance(v,(int,float)) and ('0.00' in c.number_format): v=f'{v:,.2f}' if ',' in c.number_format else f'{v:.2f}'
                cells.append({'text':str(v)[:5000] if v is not None else '', 'formula':formula,'bold':bool(c.font.b),'color':color(c.font.color),'background':color(c.fill.fgColor) if c.fill.patternType=='solid' else None,'align':c.alignment.horizontal,'wrap':bool(c.alignment.wrap_text)})
            values.append(cells)
        merges=[{'r':m.min_row-1,'c':m.min_col-1,'rows':min(m.max_row,maxrow)-m.min_row+1,'cols':min(m.max_col,maxcol)-m.min_col+1} for m in ws.merged_cells.ranges if m.min_row<=maxrow and m.min_col<=maxcol]
        def column_width(c):
            # Office saves equal adjacent widths as one min/max column range.
            dim=next((v for v in ws.column_dimensions.values() if (v.min or 0)<=c<=(v.max or 0)),None)
            return min(420,max(64,((dim.width if dim else ws.sheet_format.defaultColWidth) or 13)*7))
        result.append({'name':ws.title,'rows':values,'merges':merges,'widths':[column_width(c) for c in range(1,maxcol+1)],'heights':[min(200,max(25,(ws.row_dimensions[r].height or 19)*1.33)) for r in range(1,maxrow+1)],'totalRows':ws.max_row,'totalColumns':ws.max_column,'truncated':maxrow<ws.max_row or maxcol<ws.max_column})
    return {'sheets':result,'truncated':len(wb.worksheets)>30}

try:
    mode,source=sys.argv[1:3]
    result=inspect(source) if mode=='inspect' else sheets(source) if mode=='sheets' else {'text':'\n'.join(p.extract_text() or '' for p in __import__('pypdf').PdfReader(source).pages)[:40000]}
    sys.stdout.reconfigure(encoding='utf-8'); print(json.dumps(result,ensure_ascii=True))
except Exception as e:
    print(json.dumps({'error':str(e)[:250] if isinstance(e,ValueError) else '无法读取文件，可能已加密或损坏'},ensure_ascii=True)); sys.exit(1)
