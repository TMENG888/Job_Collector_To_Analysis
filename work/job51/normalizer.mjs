export function normalize51Records(records,keyword,city,total,{htmlToText,collectedAt}) {
  return records.map(row=>({
    platform:'前程无忧',query_keyword:keyword,query_city:city.name,job_id:String(row.jobId),job_name:row.jobName,
    company_id:row.encCoId,company_name:row.fullCompanyName||row.companyName,salary:row.provideSalaryString,
    city:row.jobAreaLevelDetail?.cityString||row.jobAreaString,district:row.jobAreaLevelDetail?.districtString||'',experience:row.workYearString,
    education:row.degreeString,employment_type:[row.jobType,row.isIntern?'实习':''].filter(Boolean).join(' | '),employment_type_code:row.jobType,employment_source:{jobType:row.jobType,isIntern:row.isIntern},company_nature:row.companyTypeString,
    company_size:row.companySizeString,industry:row.companyIndustryType1Str||row.industryType1Str,publish_time:row.issueDateString,
    refresh_time:row.updateDateTime||row.confirmDateString,deadline:'',tags:(row.jobTags||[]).join(' | '),
    skills:(row.sesameLabelList||[]).map(item=>item.label||item.name||item).join(' | '),job_description:htmlToText(row.jobDescribe),
    address:row.address||row.jobAreaString,recruiter_name:row.hrName,recruiter_title:row.hrPosition,job_url:row.jobHref,
    company_url:row.encCoId?`https://jobs.51job.com/all/co${row.encCoId}.html`:'',source_total:total,access_level:row.access_level||'本地会话接口完整字段',acquisition_mode:row.acquisition_mode||'browser_session_api',collected_at:collectedAt,
  }));
}
