import {uiText} from "./locale.js";
// Exchange only observed metadata. Raw tool payloads, prompts and native IDs
// never enter this interface. The receiver supplies interpretations separately.
export async function packet(result){
  const evidence=result.rows.map((r,i)=>({
    ref:"E"+(i+1),kind:r.kind,name:r.name,hits:r.hits,observedTurns:r.turns,
    lines:result.proof(r).map(x=>x.line),failed:r.failed
  }));
  const snapshot=result.meta.lineage?.source_snapshot||result.meta.snapshot;
  if(!snapshot)throw Error(uiText("缺少来源版本，无法绑定分析。"));
  const version=1;
  const bytes=new TextEncoder().encode(JSON.stringify({version,snapshot,evidence}));
  const hash=await crypto.subtle.digest("SHA-256",bytes);
  const key=Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,"0")).join("");
  return {version,key,evidence,
    limits:uiText("只含可见窗口的元数据。命令提及与成功读取分开。没有消息正文，无法直接判定采纳和效果。"),
    response:{version,key,author:"",findings:[{refs:[],claim:"",uncertainty:""}]}};
}
export function interpret(input,value){
  if(value?.version!==1||input.key!==value.key)throw Error(uiText("数据版本或证据摘要已变化，请重新导出。"));
  const text=s=>typeof s==="string"&&s.trim().length>0&&s.length<=640;
  if(!text(value.author)||!Array.isArray(value.findings)||!value.findings.length||value.findings.length>24)throw Error(uiText("需要作者和 1 至 24 项判断。"));
  return value.findings.map(f=>{
    if(!text(f?.claim)||!text(f?.uncertainty)||!Array.isArray(f.refs)||!f.refs.length||f.refs.length>40)throw Error(uiText("每项都需要结论、不确定性和有效的证据引用。"));
    const evidence=[...new Set(f.refs)].map(ref=>input.evidence.find(e=>e.ref===ref));
    if(evidence.includes(undefined))throw Error(uiText("分析引用了本次输入没有的证据。"));
    return {claim:f.claim,uncertainty:f.uncertainty,evidence};
  });
}
