import {uiText} from "./locale.js";
// Shared by the project panels, saved views and the local Node client.
// Rows remain data. Only a renderer knows how to turn them into DOM.
const numeric=new Set(["integer","number"]);
const fields=definition=>definition.split(" ").map(token=>{
  const [name,type="string"]=token.split(":");return {name,type};
});
export function dataset(name,frame,meta={}){
  if(!frame||!Array.isArray(frame.rows)||!Array.isArray(frame.fields))throw Error(uiText("缺少数据表 ")+name);
  const upstream=meta.lineage;
  const lineage=upstream?.frames?.[name]?{
    source:upstream.source,source_snapshot:upstream.source_snapshot,dataset:name,
    upstream_fingerprint:upstream.fingerprint,steps:upstream.frames[name]
  }:upstream;
  return {...frame,name,shape:"table",meta:{...meta,lineage},coverage:frame.coverage||{}};
}

function affinity(input){
  const sets=new Map();
  for(const hit of input.rows){
    if(!hit.skill||!hit.session)continue;
    if(!sets.has(hit.skill))sets.set(hit.skill,new Map());
    sets.get(hit.skill).set(hit.session,hit);
  }
  const skills=[...sets.keys()].sort((a,b)=>sets.get(b).size-sets.get(a).size||a.localeCompare(b));
  // Invert the index. Never allocate a dense matrix for all possible pairs.
  const sessions=new Map();
  for(const [name,group] of sets)for(const id of group.keys()){
    if(!sessions.has(id))sessions.set(id,[]);
    sessions.get(id).push(name);
  }
  const hits=new Map();
  let budget=250000;
  for(const [id,names] of sessions){
    for(let a=0;a<names.length;a++)for(let b=a+1;b<names.length;b++){
      if(--budget<0)throw Error(uiText("组合超过 25 万次，缩小会话范围后再计算。"));
      const [first,second]=[names[a],names[b]].sort();
      const key=JSON.stringify([first,second]);
      if(!hits.has(key))hits.set(key,{first,second,ids:[]});
      hits.get(key).ids.push(id);
    }
  }
  const rows=[...hits.values()].map(({first,second,ids})=>{
    const union=sets.get(first).size+sets.get(second).size-ids.length;
    return {first,second,shared:ids.length,union,jaccard:ids.length/union};
  }).sort((a,b)=>b.shared-a.shared||b.jaccard-a.jaccard);
  function cell(a,b){
    const entry=hits.get(JSON.stringify([a,b].sort()));
    const ids=a===b?[...sets.get(a).keys()]:entry?.ids||[];
    const union=sets.get(a).size+sets.get(b).size-ids.length;
    return {shared:ids.length,union,jaccard:ids.length/union,
      proof:()=>ids.flatMap(id=>a===b?[sets.get(a).get(id)]:[sets.get(a).get(id),sets.get(b).get(id)])};
  }
  return {rows,skills,cell,sessionCount:sessions.size,proof:r=>cell(r.first,r.second).proof()};
}

// The collector treats ISO times without an offset as UTC, even on non-UTC clients.
export function timestamp(value){
  if(typeof value!=="string")return NaN;
  const local=/^\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:\.\d+)?$/.test(value);
  return Date.parse(local?value.replace(" ","T")+"Z":value);
}

function waits(input){
  const rows=input.rows.map(r=>{
    const begin=timestamp(r.start),end=timestamp(r.end);
    const paired=r.status==="paired"&&Number.isFinite(begin)&&Number.isFinite(end)&&end>=begin;
    return {...r,status:paired?r.status:r.status==="paired"?"invalid":r.status,
      elapsed_ms:paired?(Number.isSafeInteger(r.elapsed_ms)&&r.elapsed_ms>=0?r.elapsed_ms:end-begin):null,overlap_ms:paired?0:null};
  }).sort((a,b)=>(timestamp(a.start)||0)-(timestamp(b.start)||0));
  const paired=rows.filter(r=>r.elapsed_ms!=null);
  const {union,overlap,perRow}=waitCoverage(paired);
  for(const row of paired)row.overlap_ms=perRow.get(row)||0;
  return {rows,paired,union,overlap,proof:r=>[r]};
}

// Clip before sweeping. Multiple simultaneous calls in one session count once.
export function waitCoverage(paired,lo=-Infinity,hi=Infinity){
  const points=[];
  for(const row of paired){
    const a=Math.max(lo,timestamp(row.start)),b=Math.min(hi,timestamp(row.end));
    if(b>a)points.push([a,1,row],[b,-1,row]);
  }
  points.sort((a,b)=>a[0]-b[0]);
  const active=new Map(),perRow=new Map(),segments=[];
  let union=0,overlap=0,peak=0,previous;
  for(const [time,change,row] of points){
    const delta=time-previous;
    if(active.size&&delta>0){union+=delta;peak=Math.max(peak,active.size);}
    if(active.size>1&&delta>0){
      overlap+=delta;
      const last=segments.at(-1);
      if(last?.end===previous)last.end=time;
      else segments.push({start:previous,end:time});
    }
    const count=(active.get(row.session)||0)+change;
    if(count)active.set(row.session,count);else active.delete(row.session);
    perRow.set(row,change===1?overlap:overlap-perRow.get(row));
    previous=time;
  }
  return {union,overlap,segments,perRow,peak};
}

function reflect(input){
  const groups=new Map();
  const rank={document:uiText("已读文档"),mention:uiText("仅提及"),skill:uiText("已读 Skill"),tool:uiText("工具")};
  const turns=new Map();
  for(const e of [...input.rows].sort((a,b)=>a.line-b.line)){
    if(e.kind==="start"){turns.set(e.session,e.line);continue;}
    if(e.kind==="end"){turns.delete(e.session);continue;}
    if(!Object.hasOwn(rank,e.kind)||!e.name)continue;
    const key=JSON.stringify([e.session,e.kind,e.name]);
    if(!groups.has(key))groups.set(key,{session:e.session,kind:e.kind,name:e.name,evidence:[],turns:new Set()});
    const item=groups.get(key);
    item.evidence.push(e);
    if(turns.has(e.session))item.turns.add(turns.get(e.session));
  }
  const evidence=new Map();
  const rows=[...groups.values()].map(g=>{
    const row={session:g.session,kind:g.kind,category:rank[g.kind],name:g.name,hits:g.evidence.length,
      turns:g.turns.size||null,first:g.evidence[0].line,last:g.evidence.at(-1).line,
      failed:g.kind==="tool"?g.evidence.filter(e=>e.failed===true).length:null};
    evidence.set(row,g.evidence);
    return row;
  }).sort((a,b)=>b.hits-a.hits||a.first-b.first);
  return {rows,proof:r=>evidence.get(r)};
}

function relations(input){
  const nodes=new Map(input.rows.map(r=>[r.session,r]));
  const edges=input.rows.filter(r=>r.parent&&nodes.has(r.parent))
    .map(r=>({parent:r.parent,session:r.session,agent:r.agent,kind:r.kind,created:r.created}));
  return {nodes,edges,rows:edges,proof:r=>[nodes.get(r.parent),nodes.get(r.session)]};
}

function handoffs(input){
  const groups=new Map();
  for(const row of input.rows){
    const key=JSON.stringify([row.task,row.relation]);
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(row);
  }
  const evidence=new Map(),rows=[];
  for(const facts of groups.values()){
    const first=facts[0];
    const events=kind=>facts.filter(f=>f.kind===kind);
    const one=kind=>events(kind).length===1?events(kind)[0]:null;
    const request=one("request"),reply=one("reply"),adopt=one("adopt"),reject=one("reject");
    const actor=request?.peer||reply?.actor||first.peer;
    const owner=request?.actor||reply?.peer||first.actor;
    const inconsistent=facts.some(x=>x.kind==="reply"?x.actor!==actor||x.peer!==owner:x.actor!==owner||x.peer!==actor);
    const reversed=(a,b)=>a?.time&&b?.time&&timestamp(b.time)<timestamp(a.time);
    const conflict=inconsistent||reversed(request,reply)||reversed(reply,adopt||reject)||
      reversed(one("wait_start"),one("wait_end"))||new Set(facts.map(f=>f.kind)).size!==facts.length||!!(adopt&&reject);
    function duration(a,b){
      if(conflict||!a?.time||!b?.time)return null;
      const delta=timestamp(b.time)-timestamp(a.time);
      return Number.isFinite(delta)&&delta>=0?delta:null;
    }
    const row={task:first.task,relation:first.relation,actor,
      outcome:conflict?uiText("记录冲突"):adopt?uiText("采纳"):reject?uiText("退回"):reply?uiText("处置未知"):uiText("答复未知"),
      turnaround_ms:duration(request,reply),wait_ms:duration(one("wait_start"),one("wait_end"))};
    rows.push(row);evidence.set(row,facts);
  }
  return {rows,proof:r=>evidence.get(r)};
}

export const operations={
  handoffs:{version:1,title:uiText("按工单和关联标识核对请求与处置"),shape:"handoff",required:"task relation kind actor peer evidence artifact time",fields:"task relation actor outcome turnaround_ms:integer wait_ms:integer",run:handoffs},
  affinity:{version:1,title:uiText("Skill 集合交并"),shape:"matrix",required:"skill session line",fields:"first second shared:integer union:integer jaccard:number",run:affinity},
  waits:{version:1,title:uiText("等待区间与跨会话求交"),shape:"interval",required:"session tool start end status start_line end_line",fields:"session tool start end start_line:integer end_line:integer status elapsed_ms:integer overlap_ms:integer",run:waits},
  reflect:{version:1,title:uiText("按类型与名称归并上下文证据"),shape:"document",required:"session kind line name",fields:"session category name hits:integer turns:integer first:integer last:integer failed:integer",run:reflect},
  relations:{version:1,title:uiText("明确父子关系"),shape:"graph",required:"session parent agent kind created",fields:"parent session agent kind created:integer",run:relations},
  rank:{version:1,title:uiText("按数值降序"),shape:"table",required:"",run(input,spec){
    if(!input.fields.some(f=>f.name===spec.field&&numeric.has(f.type)))throw Error(uiText("排序需要数值字段"));
    const rows=[...input.rows].sort((a,b)=>(b[spec.field]??-Infinity)-(a[spec.field]??-Infinity));
    return {rows,proof:input.proof};
  }}
};

export function transform(input,spec){
  const {method,name}=spec;
  if(!Object.hasOwn(operations,method))throw Error(uiText("未知转换 ")+method);
  const op=operations[method];
  if(spec.version!=null&&spec.version!==op.version)throw Error(uiText("转换版本不受支持"));
  for(const key of op.required.split(" ").filter(Boolean)){
    if(!input.fields.some(f=>f.name===key))throw Error(op.title+uiText(" 缺少字段 ")+key);
  }
  const result=op.run(input,spec);
  const parent=input.meta.lineage||{};
  const {fingerprint,...upstream}=parent;
  const step={op:method+".v"+op.version,label:op.title+(method==="rank"?" · "+spec.field:""),
    input_rows:input.rows.length,output_rows:result.rows.length,from:input.name};
  const lineage={...upstream,dataset:name,upstream_fingerprint:fingerprint||parent.upstream_fingerprint,
    steps:[...(parent.steps||[]),step]};
  return {...result,name,shape:op.shape,fields:op.fields?fields(op.fields):input.fields,
    coverage:input.coverage,meta:{...input.meta,lineage}};
}

export function visualization(result,spec){
  if(spec.view==="bars"){
    if(!result.fields.some(f=>f.name===spec.label)||!result.fields.some(f=>f.name===spec.value&&numeric.has(f.type)))throw Error(uiText("条形图需要分类与数值字段"));
  }else if(spec.view!=="table"&&spec.view!==result.shape)throw Error(uiText("当前结果为 ")+result.shape+uiText("，不能绘制 ")+spec.view);
  return {...spec,result};
}

// One evaluation per dependency in a run. Dropping the run refreshes all views.
export function plan(config){
  const nodes=new Map();
  const steps=config.transformations??[];
  if(!Array.isArray(steps)||steps.length>64)throw Error(uiText("转换数量超过限制"));
  for(const d of config.datasets)nodes.set(d.name,{dataset:d,shape:"table"});
  for(const t of steps){
    if(!t||typeof t.name!=="string"||!/^[a-z][a-z0-9_]{0,62}$/.test(t.name)||nodes.has(t.name)||!Object.hasOwn(operations,t.method)||t.version!==operations[t.method].version)throw Error(uiText("检查转换的名称、方法和版本"));
    if(t.method==="rank"&&(typeof t.field!=="string"||!t.field))throw Error(uiText("排序需要指定字段"));
    nodes.set(t.name,{step:t,shape:operations[t.method].shape});
  }
  function root(key,path=[]){
    if(!nodes.has(key))throw Error(uiText("未定义的输入 ")+key);
    if(path.includes(key))throw Error(uiText("存在循环依赖 ")+[...path,key].join(" → "));
    if(path.length>8)throw Error(uiText("每条计算链最多八步"));
    const n=nodes.get(key);
    return n.dataset||root(n.step.from,[...path,key]);
  }
  for(const key of nodes.keys())root(key);
  function start(load){
    const cache=new Map();
    function get(key){
      if(cache.has(key))return cache.get(key);
      const n=nodes.get(key);
      if(!n)throw Error(uiText("未定义的输入 ")+key);
      const p=n.dataset?Promise.resolve().then(()=>load(n.dataset)):get(n.step.from).then(input=>transform(input,n.step));
      cache.set(key,p);
      p.catch(()=>cache.delete(key));
      return p;
    }
    return get;
  }
  return {nodes,root,start};
}
