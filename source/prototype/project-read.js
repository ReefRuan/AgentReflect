import {uiText} from "./locale.js";
import {queryDataset} from "./dataset-client.js";

// Keep project metadata and per-session evidence on the same read. Reattach
// typed rows by stable IDs so every board uses the same names and scope.
export async function queryProject(params, signal) {
  const options=new URLSearchParams(params);
  const session=options.get("session");
  const include=options.has("include")?options.get("include").split(","):[];
  if(session||options.get("review")==="1")include.push("skill_usage","tool_usage");
  if(session)include.push("session_timeline","session_context");
  if(include.length)options.set("include",include.join(","));
  const result=await queryDataset("projects",options,signal);
  const {frames,data}=result;
  if(options.get("project")&&options.get("project")!==data.project)throw Error(uiText("返回了其他项目的记录"));
  for(const frame of Object.values(frames||{})){
    if(frame.coverage?.project!==data.project||frame.rows.some(row=>row.project!==data.project)){
      throw Error(uiText("返回了其他项目的记录"));
    }
  }
  if(!frames)return result;
  const byId=new Map(data.sessions.map(s=>[s.id,s]));
  // Keep the document for history, provenance and detail. The projected directory
  // owns the visible node order, identity fields and parent links.
  if(frames.session_directory){
    const directory=frames.session_directory.rows;
    if(directory.length!==byId.size||new Set(directory.map(r=>r.session)).size!==directory.length||
        directory.some(r=>!byId.has(r.session)))throw Error(uiText("会话目录与项目快照不一致"));
    data.sessions=directory.map(({session,name,model,parent,created,updated,archived,tokens,log_bytes,text_chars,text_partial})=>{
      const item=byId.get(session);
      return Object.assign(item,{name,model,parent,created,updated,archived,tokens,log_bytes,text_chars,text_partial});
    });
  }
  if(frames.delegations)data.delegations=frames.delegations.rows;
  if(!frames.skill_usage)return result;
  for(const row of data.sessions)if(row.review){
    row.review.skills=[];
    row.review.tools=[];
  }
  for(const row of frames.skill_usage.rows){
    const {skill:name,line,time,reads}=row;
    byId.get(row.session).review.skills.push({name,line,time,reads});
  }
  for(const row of frames.tool_usage.rows){
    const {tool:name,calls:count,failed}=row;
    byId.get(row.session).review.tools.push({name,count,failed});
  }
  if(session){
    const active=byId.get(session);
    const trace=frames.session_timeline, context=frames.session_context;
    if(!active||[trace,context].some(f=>f.coverage.session!==session||f.rows.some(r=>r.session!==session))){
      throw Error(uiText("返回了其他会话的记录"));
    }
    const skills=new Map();
    for(const mark of context.rows)if(mark.kind==="skill"){
      if(!skills.has(mark.line))skills.set(mark.line,[]);
      skills.get(mark.line).push(mark.name);
    }
    active.timeline=trace.rows.map(({line,time,tool:name,failed})=>({
      line,time,name,failed,skills:skills.get(line)||[]
    }));
    if(active.context)active.context.events=context.rows.filter(mark=>!["skill","tool"].includes(mark.kind));
  }
  return result;
}
