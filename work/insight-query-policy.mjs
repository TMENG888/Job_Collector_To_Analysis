import {snapshotGrowth} from './assistant_snapshot_policy.mjs';

// Baseline is the last atomically published population, not the last poll.
export function queryRefreshPolicy(previous,{version,rulesHash,revision,total}){
  if(!previous)return {refresh:true,reason:'first_publication'};
  if(previous.version!==version)return {refresh:true,reason:'classifier_changed'};
  if(previous.rules_hash!==rulesHash)return {refresh:true,reason:'rules_changed'};
  const growth=snapshotGrowth(previous.total,total);
  if(total<previous.total)return {refresh:true,reason:'population_decreased',growth};
  if(String(previous.revision)===String(revision))return {refresh:false,reason:'unchanged',growth};
  return {refresh:growth.reached,reason:growth.reached?'growth_threshold':'below_threshold',growth};
}
