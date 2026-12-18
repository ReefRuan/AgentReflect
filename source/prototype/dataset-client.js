import {uiText} from "./locale.js";
// Shared read interface for Apollo and independent dashboards. Mutations stay outside it.
const endpoint="/api/v1/datasets";
const errors={format:uiText("数据服务没有返回 JSON"),status:uiText("查询不可用"),version:uiText("数据接口版本不匹配")};
const datasetErrors={
  format:uiText("无法读取数据集，请检查 Apollo 本机服务版本。"),
  status:uiText("数据集暂不可用"),
  version:uiText("数据集版本、名称或响应格式不匹配。")
};

async function readJSON(url,signal,options={},messages=errors){
  const timeout=AbortSignal.timeout(60000);
  const request=signal?AbortSignal.any([signal,timeout]):timeout;
  request.throwIfAborted();
  const load=()=>fetch(url,{...options,signal:request});
  let response;
  try{
    response=await load();
  }catch(error){
    // A single reconnect for dropped GETs. Never replay a POST or an HTTP error.
    if(options.method==="POST"||request.aborted||!(error instanceof TypeError))throw error;
    await new Promise(resolve=>setTimeout(resolve,150));
    request.throwIfAborted();
    response=await load();
  }
  if(!response.headers.get("content-type")?.includes("application/json"))throw Error(messages.format);
  const value=await response.json();
  if(!response.ok){
    const message=typeof value?.error==="string"?value.error:messages.status;
    throw Object.assign(Error(uiText(message)),{status:response.status,code:value?.code});
  }
  if(value?.schema_version!==1)throw Error(messages.version);
  return {value,status:response.status};
}

function validate(result,name,status,params,message){
  const include=params.get("include");
  if(result?.schema_version!==1||result.dataset!==name||!Object.hasOwn(result,"data")||
      !result.meta||typeof result.meta!=="object"||Array.isArray(result.meta))throw Error(message);
  // Aggregates and drill-down evidence must belong to the same response.
  if(status===202)return;
  for(const key of include?include.split(","):[]){
    const frame=result.frames?.[key];
    if(!Array.isArray(frame?.rows)||!Array.isArray(frame.fields))throw Error(uiText("缺少看板数据表 ")+key);
  }
  if(result.meta.lineage&&typeof window!=="undefined"){
    const scope={};
    for(const key of ["project","session","archived","delegated","agent","task"])if(params.has(key))scope[key]=params.get(key);
    if(name==="projects"&&result.data?.project)scope.project=result.data.project;
    window.dispatchEvent(new CustomEvent("pd:lineage",{detail:{...result.meta,scope}}));
  }
}

// A bounded, tab-local trace. Never retain request values, records or paths.
let history=null;
export function enableTrace(){history=[];}
export function queryTrace(){
  return structuredClone(history||[]);
}
function record(name,started,status,value){
  if(!history)return;
  const frames=Object.entries(value?.frames||{}).map(([table,frame])=>({
    table, rows:frame?.rows?.length??0, fields:frame?.fields?.length??0
  }));
  history.unshift({name,status,frames,at:Date.now(),ms:Math.round(performance.now()-started),
    version:String(value?.meta?.snapshot??"").slice(0,8)});
  history.length=Math.min(history.length,16);
}

export async function queryDataset(name,params={},signal){
  if(typeof name!=="string"||!/^[a-z][a-z0-9_.-]*$/.test(name))throw new TypeError(uiText("数据集名称无效"));
  const options=new URLSearchParams(params);
  const query=options.toString();
  const url=endpoint+"/"+name+(query?"?"+query:"");
  const started=history?performance.now():0;
  try{
    const {value,status}=await readJSON(url,signal,{},datasetErrors);
    validate(value,name,status,options,datasetErrors.version);
    record(name,started,status,value);
    return {...value,status};
  }catch(error){
    record(name,started,signal?.aborted?uiText("已取消"):error.status||uiText("失败"));
    throw error;
  }
}

export async function listDatasets(signal){
  const {value}=await readJSON(endpoint,signal);
  if(!Array.isArray(value.datasets))throw Error(uiText("目录不可用"));
  for(const item of value.datasets)if(item.kind!=="custom")item.title=uiText(item.title);
  return value;
}

// Each reference has its own HTTP-equivalent status; failures do not suppress other panels.
export async function queryBatch(queries,signal){
  const {value:{results}}=await readJSON("/api/v1/query",signal,{
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({queries})
  });
  for(const {dataset,refId,params} of queries){
    const result=results?.[refId],status=result?.status;
    const mismatch=uiText("查询结果与请求不匹配");
    if(!Number.isInteger(status)||status<200||status>599)throw Error(mismatch);
    if(status<300)validate(result,dataset,status,new URLSearchParams(params),mismatch);
  }
  return results;
}

export async function agentBoards(signal){
  const {value}=await readJSON("/api/v1/boards",signal);
  return value.config;
}
