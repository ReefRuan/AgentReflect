import {agentNames,storageKeys,storageNames} from "./client-names.js";
import {bindDatasets} from "./board-datasets.js";
import {inputs} from "./board-data.js";
import {queryProject} from "./project-read.js";
import {summarizeProjects} from "./project-usage.js";
import {short} from "./usage-format.js";
import {inside} from "./overview-filter.js";

const day=ms=>new Date(ms+28800000).toISOString().slice(0,10);
const stamp=ms=>ms?new Date(ms+28800000).toISOString().slice(0,16).replace("T"," "):"时间未知";

// Use the shared project frame first. Only fetch session details for an explicit selection.
export function dshActivity({h,box,label,button,link,board,fmt},project,{range,signal},showProject,directory){
  const pane=box("clientActivity"),output=box("clientOutput");
  const picker=h("select","calendarSourcePicker",new Option("全部项目",""));
  picker.setAttribute("aria-label","DSH 项目");
  for(const p of project.options||[])picker.add(new Option(p.name,p.id));
  picker.disabled=picker.length===1;
  const heading=box("line",h("h3","","DSH · 项目动态"),picker);
  pane.append(heading,output);
  const frame=directory?.frames.project_usage;
  const openList=()=>{
    const options=project.options||[];
    const {items}=summarizeProjects(options,frame?.rows||[],{agent:"dsh",range});
    items.sort((a,b)=>b.sessions-a.sessions||b.tokens-a.tokens);
    output.replaceChildren();
    if(frame)bindDatasets(pane,()=>({title:"DSH · 项目动态",tables:inputs(directory,["project_usage"],{},{project_usage:{agent:"dsh",...range}})}));
    if(!items.length){
      output.append(label(picker.disabled?"暂无可选的项目目录。":"暂无匹配的项目用量。选择项目可检查会话记录。"));
      return;
    }
    output.append(box("line",label(items.length+" 个项目 · 按会话数排序"+(frame.coverage?.dsh==="partial"?" · 部分记录":"")),label("已记录 Token")));
    const list=box("dshProjects");
    for(const item of items){
      const fill=h("i");fill.style.width=100*item.sessions/items[0].sessions+"%";
      const entry=button([h("strong","clip",item.name),box("activityTrack",fill),h("span","",fmt(item.sessions)+" 条"),h("span","",short(item.tokens))],
        ()=>{picker.value=item.id;picker.focus({preventScroll:true});load();},"dshProject");
      entry.title="查看 "+item.name+" 的会话";
      list.append(entry);
    }
    output.append(list);
  };
  let request;
  async function load(){
    request?.abort();
    const id=picker.value;
    project.selected=id;
    showProject(null);
    bindDatasets(pane,null);
    if(!id){
      openList();
      return;
    }
    const local=request=new AbortController();
    const params={project:id,workstations:"1",include:"workstations"};
    const pending=h("div","activityLoading","正在读取项目会话…");
    pending.setAttribute("role","status");
    output.replaceChildren(pending);
    try{
      const response=await queryProject(params,AbortSignal.any([signal,local.signal]));
      if(signal.aborted||local.signal.aborted)return;
      const frame=response.frames.workstations;
      const records=frame.rows.filter(r=>r.agent==="dsh"&&inside(r.created&&day(r.created),range))
        .sort((a,b)=>(b.updated||b.created||0)-(a.updated||a.created||0));
      bindDatasets(pane,()=>({title:"DSH · 项目动态",tables:inputs(response,["workstations"],params,{workstations:{agent:"dsh"}}),
        note:"按工作目录匹配。重新查询时读取整个项目的 DSH 会话。"}));
      const notice={missing:"此项目没有可用的 DSH 索引。",loading:"DSH 索引正在生成。",partial:"仅读取到部分 DSH 记录。"}[frame.coverage.dsh];
      if(records.length||!notice)showProject(picker.selectedOptions[0].text,records);
      const summary=box("line",label((range?range.fromDay+" 至 "+range.toDay+" 创建 · ":"")+fmt(records.length)+" 条会话 · 按最近更新排序"),
        link("查看协作分析",board("team",{project:id,panel:"collaboration",client:"dsh"})));
      output.replaceChildren();
      if(notice)output.append(box("line",label(notice),button("重新读取",load)));
      if(!records.length){
        if(!notice||frame.coverage.dsh==="partial")output.append(label(range?"所选日期内没有匹配的 DSH 会话。":"未找到工作目录与此项目相同的 DSH 会话。"));
        return;
      }
      output.append(summary);
      const updates=box("dshProjects");
      output.append(updates);
      for(const row of records){
        const title=h("strong","clip",row.name||"未命名会话");
        title.title=title.textContent;
        updates.append(box("dshUpdate",title,label(row.model||"型号未知"),h("time","",stamp(row.updated||row.created))));
      }
    }catch{
      if(!signal.aborted&&!local.signal.aborted)output.replaceChildren(box("line",label("无法读取项目动态。"),button("重试",load)));
    }
  }
  picker.onchange=load;
  if(project.selected)picker.value=project.selected;
  return {pane,open:load,close:()=>request?.abort()};
}

export function sessionActivity({h,box,label,link,board,size,fmt},source,{range,response}){
  const pane=box("clientActivity");
  const recent=box("clientTimeline",h("h4","","最近新增会话"));
  const days=source.days.filter(row=>row.day&&row.sessions&&inside(row.day,range))
    .sort((a,b)=>b.day.localeCompare(a.day)).slice(0,5);
  const max=Math.max(1,...days.map(r=>r.sessions));
  for(const row of days){
    const bar=h("i");bar.style.width=row.sessions/max*100+"%";
    recent.append(box("clientCountRow",h("time","",row.day),box("activityTrack",bar),h("b","",fmt(row.sessions)+" 条")));
  }
  if(!days.length)recent.append(label("所选范围内暂无带日期的会话。"));
  if(source.unknown_date)recent.append(label(fmt(source.unknown_date)+" 条会话日期未知，未计入上图。"));
  const disk=box("clientDisk",box("line",h("h4","","存储构成"),label("当前快照 · "+size(source.bytes))));
  const agent=source.id,title=agentNames[agent];
  for(const key of storageKeys(agent)){
    const name=storageNames[key];
    const n=source.storage?.[key],bar=h("i");
    bar.style.width=(source.bytes&&n?n/source.bytes*100:0)+"%";
    disk.append(box("clientCountRow",label(name),box("activityTrack",bar),h("b","",n==null?"未读取":size(n))));
  }
  if(source.acp?.metadataOnly)disk.append(label(fmt(source.acp.metadataOnly)+" 个 ACP 目录仅有索引。"));
  pane.append(box("line",h("h3","",title+" · 会话动态"),agent==="cursor"?link("检查来源",board("protection",{agent})):null),box("clientSplit",recent,disk));
  bindDatasets(recent,()=>({title:title+" · 最近新增会话",tables:inputs(response,["daily_activity"],{},{daily_activity:{agent,...range}})}));
  bindDatasets(disk,()=>({title:title+" · 存储构成",tables:inputs(response,["storage_usage"],{},{storage_usage:{agent}})}));
  return {pane};
}
