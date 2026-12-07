import test from 'node:test';
import assert from 'node:assert/strict';
import {salaryComparisons} from './insight-salary-comparison.mjs';
import {summarizeQuery} from './insight-query-store.mjs';
const evidence=(role,n,mean,median,filters={})=>({id:role,role,metric:'salary',filters,statistics:{salary_count:n,mean,median}});
test('comparison follows verified median, aligns filters, and does not claim causality',()=>{
  const result=salaryComparisons([evidence('A',10,30,15),evidence('B',10,20,16),evidence('C',10,40,40,{city:['广州']})]);
  assert.equal(result.length,1);assert.match(result[0].conclusion,/B的中位数较高/);assert.equal(result[0].causal,false);
  const same=salaryComparisons([evidence('A',10,20,15,{city:['深圳','广州'],experience:['3-5年']}),evidence('B',10,18,13,{experience:['3-5年'],city:['广州','深圳']})]);
  assert.equal(same.length,1);assert.equal(same[0].experience_controlled,true);assert.match(same[0].conclusion,/A的中位数较高/);
});
test('small cohorts use the same mean basis; zero samples and unspecified experience are explicit',()=>{
  for(const n of [1,4]){
    const [r]=salaryComparisons([evidence('A',n,3,null,{experience:['未明确']}),evidence('B',10,10,8,{experience:['未明确']})]);
    assert.equal(r.statistic,'mean');assert.equal(r.small_sample,true);assert.equal(r.experience_controlled,false);assert.match(r.conclusion,/B的均值较高/);
  }
  assert.match(salaryComparisons([evidence('A',0,null,null),evidence('B',10,10,8)])[0].conclusion,/不能比较/);
});
test('salary sample boundaries exclude missing salary and switch quartiles at five',()=>{
  for(const n of [0,1,4,5]){
    const rows=Array.from({length:n},(_,i)=>({salaryUsable:true,salary:i+1,converted:i===0}));
    rows.push({salaryUsable:false,salary:null});
    const s=summarizeQuery(rows,{id:'q1',metric:'salary',filters:{}},{role:'A'}).statistics;
    assert.equal(s.salary_count,n);assert.equal(s.mean,n?(n+1)/2:null);
    assert.equal(s.median,n>=5?3:null);assert.equal(s.p25,n>=5?2:null);assert.equal(s.p75,n>=5?4:null);
    assert.equal(s.converted_count,n?1:0);
  }
});
