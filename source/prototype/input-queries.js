import {uiText} from "./locale.js";
// Drill specifications for the gateway's existing projections. A missing key
// (for example after select) must never turn a scoped drill into a full scan.
const eq=(field,value)=>({field,op:"eq",value});
const readable={field:"state",op:"in",value:["ready","partial"]};
const dayMs=86400000;
const iso=ms=>new Date(ms).toISOString().slice(0,10);
const bounded=(start,end)=>[{field:"day",op:"gte",value:start},{field:"day",op:"lte",value:end}];
function projection(name,row){
  const equal=(dataset,keys)=>keys.every(k=>row[k]!=null)?
    [{dataset,where:keys.map(k=>eq(k,row[k]))}]:[];
  switch(name){
    case "daily_totals":
      return row.day?[{dataset:"daily_activity",where:[readable,eq("day",row.day)]}]:[];
    case "monthly_activity":
    case "monthly_totals":{
      const local=name==="monthly_activity";
      if(!row.month||(local&&!row.agent))return [];
      const start=row.month+"-01",next=new Date(start+"T00:00:00Z");
      if(!Number.isFinite(+next))return [];
      next.setUTCMonth(next.getUTCMonth()+1);
      return [{dataset:"daily_activity",where:[readable,...(local?[eq("agent",row.agent)]:[]),
        ...bounded(start,iso(+next-dayMs))]}];
    }
    case "weekday_totals":
      return equal("weekday_activity",["weekday"]).map(input=>({...input,
        note:uiText("按来源核对会话总数、有 Token 记录的会话数和累计 Token。各来源的峰值可能落在不同日期，不能相加得到总峰值。")}));
    case "client_periods":{
      if(!row.agent||row.sessions==null||!row.start||!row.end||!Number.isInteger(row.period))return [];
      const start=Date.parse(row.start+"T00:00:00Z");
      if(!Number.isFinite(start))return [];
      const window=(label,a,b)=>({dataset:"daily_activity",label:label+" · "+a+uiText(" 至 ")+b,
        where:[eq("agent",row.agent),readable,...bounded(a,b)]});
      return [window(uiText("本期"),row.start,row.end),window(uiText("前期"),iso(start-row.period*dayMs),iso(start-dayMs))];
    }
    case "creation_heatmap":return equal("created_activity",["kind","weekday","hour"]);
    case "tool_totals":return equal("tool_usage",["project","tool"]);
    case "team_progress":return equal("team_events",["task"]);
    default:return [];
  }
}

export function inputQueries(item,request,meta,row){
  const snapshot=meta?.lineage?.source_snapshot;
  if(!snapshot)return [];
  const params={...request.params,snapshot};
  delete params.limit;delete params.offset;
  const spec=request.transform||{};
  let source=item.name,keys=spec.group_by||[];
  if(item.kind==="custom"){
    const steps=meta.lineage.steps||[];
    const groups=steps.filter(s=>s.op==="group_by");
    // A redacted predicate cannot be reconstructed from its field name.
    if(!item.chain?.length||!groups.length||steps.some(s=>s.op==="where"))return [];
    keys=groups.at(-1).fields;
    if(!keys?.length||!groups.every(g=>keys.every(k=>g.fields?.includes(k))))return [];
    if(steps.some(s=>s.metrics?.some(m=>keys.includes(m.as))))return [];
    source=item.chain[0];
  }else if(item.kind!=="frame")return [];
  else if(!spec.metrics?.length&&!keys.length){
    return projection(source,row).map(({dataset,where,label,note})=>({
      label,note,query:{refId:"input",dataset,params,transform:{where,limit:100}}
    }));
  }
  if(!keys.every(k=>Object.hasOwn(row,k)))return [];
  const where=[...(spec.where||[])];
  for(const field of keys)where.push(row[field]==null?{field,op:"is_null",value:true}:eq(field,row[field]));
  if(where.length>32)return [];
  return [{query:{refId:"input",dataset:source,params,transform:{where,limit:100}}}];
}
