import {uiText} from "./locale.js";
import {dataset,plan,visualization} from "./analysis.js";
import {queryBatch} from "./dataset-client.js";

const storage="pd.derived.v1";
const validKey=s=>typeof s==="string"&&/^[a-z][a-z0-9_]{0,62}$/.test(s);
const record=o=>!!o&&typeof o==="object"&&!Array.isArray(o);
const named=t=>typeof t==="string"&&t.trim().length>0&&t.length<=100;
export const example={
  version:1,
  datasets:[{name:"active_days",title:uiText("连续新增天数"),dataset:"daily_activity",method:"streak",params:{},transform:{}}],
  boards:[{title:uiText("各客户端最长连续新增天数"),from:"active_days",view:"bars",label:"agent",value:"longest_days"}]
};

export function validate(config){
  if(!record(config)||config.version!==1||!Array.isArray(config.datasets)||!Array.isArray(config.boards)||
    config.datasets.length>64||config.boards.length>64||new TextEncoder().encode(JSON.stringify(config)).length>65536)throw Error(uiText("需要 version 1、datasets 和 boards，各至多 64 项。"));
  const names=new Set();
  for(const d of config.datasets){
    if(record(d)&&d.method==="materialized"){
      const numeric=v=>v===null||Number.isFinite(v);
      if(!validKey(d.name)||names.has(d.name)||!named(d.title)||!validKey(d.dataset)||
        !named(d.algorithm)||!named(d.snapshot)||!Number.isFinite(Date.parse(d.generated))||
        !validKey(d.label)||!validKey(d.value)||d.label===d.value||
        !Array.isArray(d.values)||d.values.length>500||
        !d.values.every(r=>Array.isArray(r)&&r.length===2&&named(r[0])&&numeric(r[1])))throw Error(uiText("离线结果需提供来源、快照、算法、时间和最多 500 个分类数值对。"));
      names.add(d.name);
      continue;
    }
    if(!record(d)||!validKey(d.name)||names.has(d.name)||!named(d.title)||!validKey(d.dataset)||
       !record(d.params)||!record(d.transform)||["snapshot","limit","offset","after","include"].some(k=>Object.hasOwn(d.params,k))||
       ["limit","offset"].some(k=>Object.hasOwn(d.transform,k))||!["query","streak"].includes(d.method)||
       (d.method==="streak"&&(d.dataset!=="daily_activity"||Object.keys(d.transform).length)))throw Error(uiText("检查派生集名称、方法和范围。名称须唯一，定义不能包含分页或快照。"));
    names.add(d.name);
  }
  const {nodes}=plan(config);
  for(const b of config.boards){
    if(!record(b)||!named(b.title)||!nodes.has(b.from)||!["bars","table",nodes.get(b.from).shape].includes(b.view)||
      (b.view==="bars"&&(!validKey(b.label)||!validKey(b.value))))throw Error(uiText("请检查标题、输入和呈现方式。专用视图需与转换产物匹配。"));
  }
  return config;
}
export function readConfig(){
  const raw=localStorage.getItem(storage);
  return raw?validate(JSON.parse(raw)):{version:1,datasets:[],boards:[]};
}
export function saveConfig(config){
  if(config.datasets.some(d=>d.method==="materialized"))throw Error(uiText("外部结果只可预览或通过 --boards 提供，不会写入浏览器。"));
  localStorage.setItem(storage,JSON.stringify(validate(config)));
}

// Count only known, distinct calendar days with starts. Missing dates cannot
// silently close a gap, and a missing client must not acquire a zero.
export function streaks(rows){
  const groups=new Map();
  for(const {agent,day,sessions} of rows){
    if(!groups.has(agent))groups.set(agent,{days:new Set(),undated:0});
    const g=groups.get(agent);
    if(!Number.isInteger(sessions)||sessions<=0)continue;
    const time=Date.parse(day+"T00:00:00Z");
    if(!day||!Number.isFinite(time))g.undated+=sessions;
    else g.days.add(time);
  }
  return [...groups].map(([agent,{days,undated}])=>{
    let prior,run=0,longest=0;
    for(const day of [...days].sort((a,b)=>a-b)){
      run=day-prior===86400000?run+1:1;
      prior=day;longest=Math.max(longest,run);
    }
    return {agent,longest_days:longest||null,known_days:days.size,undated};
  });
}

// Page only after the service has evaluated the full transform. Fail closed
// if the source changes, a page is missing, or the client budget is exceeded.
export async function compute(d,signal,query=queryBatch){
  if(d.method==="materialized"){
    const fields=[{name:d.label,type:"string"},{name:d.value,type:"number"}];
    const rows=d.values.map(([k,v])=>({[d.label]:k,[d.value]:v}));
    let state=uiText("未能核对");
    try{
      const {A}=await query([{refId:"A",dataset:d.dataset,params:d.params||{},transform:{limit:1}}],signal);
      if(A.status===200)state=A.meta.snapshot===d.snapshot?uiText("来源快照一致"):uiText("来源已变化，请重新生成");
    }catch(err){if(signal?.aborted)throw err;}
    const steps=[{op:"source",label:d.dataset+" · "+d.snapshot},{op:"external",label:d.algorithm},{op:"materialized",label:d.generated+" · "+rows.length+uiText(" 行")}];
    return {fields,rows,coverage:{state,verification:uiText("计算来源由外部 Agent 声明，未重算")},meta:{snapshot:d.snapshot,lineage:{dataset:d.name,steps}}};
  }
  const rows=[];
  let snapshot,meta,coverage,fields,total;
  for(let page=0;page<20;page++){
    const params={...d.params,...(snapshot?{snapshot}:{})};
    const {A:r}=await query([{refId:"A",dataset:d.dataset,params,transform:{...d.transform,offset:rows.length,limit:1000}}],signal);
    if(r.status!==200)throw Error(r.error||uiText("来源尚未准备好"));
    const f=r.data;
    if(!r.meta.snapshot||(page&&(snapshot!==r.meta.snapshot||total!==f.total))||
       !Number.isSafeInteger(f.total)||f.total<0||f.truncated||!Array.isArray(f.rows))throw Error(uiText("来源快照变化或数据不完整，停止计算。"));
    if(f.total>20000)throw Error(uiText("超过 20,000 行，请先在服务端聚合或缩小范围。"));
    if(!page){snapshot=r.meta.snapshot;meta=r.meta;coverage=f.coverage;fields=f.fields;total=f.total;}
    rows.push(...f.rows);
    if(f.next_offset==null){
      if(rows.length!==total)throw Error(uiText("分页不完整，未生成结果。"));
      const streak=d.method==="streak";
      const output=streak?streaks(rows):rows;
      if(streak)fields=["agent","longest_days","known_days","undated"].map(name=>({name,type:name==="agent"?"string":"integer"}));
      if(meta.lineage){
        meta=structuredClone(meta);
        meta.lineage.upstream_fingerprint=meta.lineage.fingerprint;
        delete meta.lineage.fingerprint;
        meta.lineage.dataset=d.name;
        meta.lineage.steps.push({op:"collect",label:uiText("固定来源快照，合并 ")+(page+1)+uiText(" 页，共 ")+total+uiText(" 行")});
        if(streak)meta.lineage.steps.push({op:"streak.v1",label:uiText("按客户端去重有新增的北京日期，计算最长连续天数。无日期会话单列。")});
      }
      return {fields,rows:output,coverage,meta};
    }
    if(!f.rows.length||f.next_offset!==rows.length)throw Error(uiText("游标异常，已停止读取。"));
  }
  throw Error(uiText("分页超出本机计算预算。"));
}

// Reuse an upstream read for all boards during one inspection. Refresh is explicit.
export function inspection(config,signal,query=queryBatch){
  const p=plan(validate(config));
  const get=p.start(async d=>{
    const frame=await compute(d,signal,query);
    return dataset(d.name,frame,frame.meta);
  });
  return {root:p.root,async show(board){
    const result=await get(board.from);
    return visualization(result,board).result;
  }};
}
