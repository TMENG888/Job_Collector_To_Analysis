// A deadline while composing does not negate a completed read. Failed writes
// and user cancellation are handled separately and must never become success.
export function completedCollectionRead(results){
  const last=results.findLast(r=>r.mode==='collection');
  return last?.status==='ready'&&last.operation_kind==='read'?last:null;
}
