// Checkpoints remain the durable recovery source. Batched native ingestion gives
// the UI fresh counts without copying/backing up the whole SQLite DB per card.
export function createCollectorProgressSink({enabled=false,write,now=Date.now,intervalMs=15000,maxRows=200}={}){
  const pending=new Map();let lastWrite=null,flushing=null;
  const flush=()=>{
    if(flushing)return flushing;
    if(!enabled||!pending.size)return Promise.resolve();
    flushing=Promise.resolve().then(async()=>{
      while(pending.size){
        const batch=new Map(pending);pending.clear();
        try{await write([...batch.values()]);lastWrite=now();}
        catch(error){
          // Writes can wait behind another platform's backup. Do not discard
          // rows appended during that wait, or overwrite their newer values.
          for(const [key,row]of batch)if(!pending.has(key))pending.set(key,row);
          throw error;
        }
      }
    }).finally(()=>{flushing=null;});
    return flushing;
  };
  return {flush,async append(rows){
    if(!enabled)return;
    for(const row of rows)if(row?.platform&&row?.job_id)pending.set(`${row.platform}:${row.job_id}`,row);
    if(lastWrite==null||pending.size>=maxRows||now()-lastWrite>=intervalMs)await flush();
  },get pending(){return pending.size;}};
}
