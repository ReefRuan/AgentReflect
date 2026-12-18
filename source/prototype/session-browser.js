import {uiCount,uiText} from "./locale.js";
import {bindDatasets} from "./board-datasets.js";
import {sessionUsage} from "./session-usage.js";
import {sessionIdentity} from "./branch-models.js";
import {segmentView} from "./segment.js";
import {dataButton,inputs} from "./board-data.js";
import {queryProject} from "./project-read.js";
import {eventTrace} from "./apollo-brief.js";

// Project panels share a directory. Only the session list loads a preview.
export function sessionRail(ui,data,top,kids,{onSelect,open,href,selected,hint}){
  const {el,box,btn,note,link,time}=ui;
  const list=box("bubbleList"),search=el("input","sessionFind");
  const key="pd.rail.v1."+data.project;
  let saved={};
  try{saved=JSON.parse(sessionStorage.getItem(key))||{};}catch{}
  const expanded=new Set(Array.isArray(saved.expanded)?saved.expanded:[]);
  search.type="search";
  search.placeholder=uiText("搜索对话名称、曾用名或模型");
  search.setAttribute("aria-label",search.placeholder);
  const empty=note(uiText("没有匹配的对话，请换个名称或模型试试。"));
  const rail=el("aside","sessionRail",box("sessionFilter",search),hint?note(hint):null,list,empty);
  rail.setAttribute("aria-label",uiText("项目会话目录"));
  const fullDate=value=>{
    // The index may use sub-millisecond precision or a lowercase UTC suffix.
    const iso=String(value||"").replace(/z$/,"Z").replace(/\.(\d{1,9})(?=Z|[+-]|$)/,
      (_,digits)=>"."+digits.padEnd(3,"0").slice(0,3));
    return Number.isFinite(Date.parse(iso))?new Date(iso).toLocaleString("sv-SE",{hour12:false}).slice(0,16):uiText("时间未知");
  };
  const detailTime=t=>Number.isFinite(t)?fullDate(new Date(t).toISOString()):uiText("时间未知");
  let lastOpened;
  const usageById=new Map();
  const rows=top.map((s,index)=>{
    const count=kids(s).length;
    const branch=[s],seen=new Set([s.id]),pending=[...kids(s)];
    while(pending.length){
      const child=pending.pop();
      if(seen.has(child.id))continue;
      seen.add(child.id);branch.push(child);
      pending.push(...kids(child));
    }
    const total=seen.size-1;
    const usage=sessionUsage(ui,data,branch);
    usageById.set(s.id,usage);
    const {title,model,number}=sessionIdentity(el,{agent:"codex",...s},total);
    if(!total)number.classList.add("emptyCount");
    const names=s.nameHistory||[];
    const matched=el("small","matchedName");
    if(s.pinned)title.prepend(el("span","pinMark",uiText("置顶 ")));
    if(s.archived)title.prepend(el("span","archiveMark",uiText("已归档")));
    const body=[box("railText",title,model,usage.badge,matched),box("railCount",number,el("time","",time(s)))];
    const row=href?link(body,href(s),"bubble"):btn(body,()=>onSelect(s),"bubble");
    row.dataset.target="@"+s.id;
    if(href){
      row.addEventListener("click",e=>{
        if(!e.metaKey&&!e.ctrlKey&&!e.shiftKey&&!e.altKey)lastOpened=s.id;
      });
      if(s.id===selected)row.setAttribute("aria-current","page");
    }
    row.dataset.session=s.id;
    const details=box("railDetails");
    details.id="session-info-"+index;
    const toggle=btn(el("i",""),()=>disclose(details.hidden),"railToggle");
    toggle.setAttribute("aria-controls",details.id);
    function disclose(show){
      if(show&&!details.childElementCount){
        const field=(label,value)=>box("railField",el("span","",label),el("span","",value));
        details.append(usage.panel,field(uiText("当前名称"),s.name),field(uiText("创建"),detailTime(s.created)),field(uiText("更新"),detailTime(s.updated)),
          field(uiText("模型"),s.model||uiText("未记录")),field(uiText("直接委派"),uiCount(count," 个子 Agent","subagent")),field(uiText("间接委派"),(total-count)+uiText(" 个子 Agent")),
          el("h4","",uiText("历史名称")+(names.length?" · "+names.length:"")));
        if(!names.length)details.append(note(s.nameHistory==null?uiText("名称索引暂不可用"):uiText("索引中未见更早的名称")));
        else details.append(...names.map(n=>box("formerName",el("span","",n.name),el("time","",fullDate(n.time)))),note(uiText("按索引记录时间排列，可能不完整。")));
      }
      if(show)usage.fillMissing();
      details.hidden=!show;
      toggle.setAttribute("aria-expanded",String(show));
      toggle.setAttribute("aria-label",(show?uiText("收起"):uiText("展开"))+s.name+uiText("的详情与历史名称"));
      if(show)expanded.add(s.id);else expanded.delete(s.id);
    }
    disclose(expanded.has(s.id));
    const item=box("railItem",box("railLine",row,toggle),details);
    item.dataset.agent=s.agent||"codex";
    row.onkeydown=e=>{
      if(e.key==="Enter"&&open){
        e.preventDefault();onSelect(s);open();
      }else if(e.key==="ArrowDown"||e.key==="ArrowUp"){
        e.preventDefault();
        const visible=rows.filter(r=>!r.item.hidden);
        const next=visible[visible.findIndex(r=>r.row===row)+(e.key==="ArrowDown"?1:-1)];
        if(next){next.row.focus();if(!href)next.row.click();}
      }
    };
    return {item,row,matched,names,s};
  });
  list.append(...rows.map(r=>r.item));
  search.oninput=()=>{
    const term=search.value.trim().toLowerCase();
    const matches=v=>v?.toLowerCase().includes(term);
    for(const {item,row,matched,names,s} of rows){
      const old=term&&!matches(s.name)&&names.find(n=>matches(n.name));
      matched.hidden=!old;
      matched.textContent=old?uiText("曾用名 · ")+old.name:"";
      item.hidden=row.hidden=!!term&&!old&&!matches(s.name)&&!matches(s.model);
    }
    empty.hidden=rows.some(r=>!r.item.hidden);
  };
  search.onkeydown=e=>{
    if(!e.isComposing&&["ArrowDown","Enter"].includes(e.key)){
      const first=rows.find(r=>!r.item.hidden)?.row;
      if(first){e.preventDefault();first.focus();if(!href||e.key==="Enter")first.click();}
    }
  };
  search.value=saved.filter||"";
  search.oninput();
  function saveRail(){
    const id=list.querySelector('[aria-pressed=true],[aria-current=page]')?.dataset.session;
    try{sessionStorage.setItem(key,JSON.stringify({filter:search.value,expanded:[...expanded],scroll:list.scrollTop,id:lastOpened||id||saved.id}));}catch{}
  }
  window.addEventListener("pagehide",saveRail,{signal:ui.signal});
  ui.signal?.addEventListener("abort",saveRail);
  requestAnimationFrame(()=>{if(rail.isConnected)list.scrollTop=saved.scroll||0;});
  return {rail,usageById,rows:rows.map(r=>r.row),preferred:rows.find(r=>!r.item.hidden&&r.s.id===saved.id)?.s||rows.find(r=>!r.item.hidden)?.s};
}

// Keep the directory lightweight. Only the selected conversation contributes tool evidence.
export function sessionBrowser(ui,data,top,kids,q){
  const {el,box,btn,note,link,time,parentLink,actions}=ui;
  const preview=el("section","sessionPreview");
  preview.setAttribute("aria-label",uiText("对话预览"));
  const {rail,rows,preferred,usageById}=sessionRail(ui,data,top,kids,{onSelect:select,open:()=>preview.querySelector(".openSession").click()});
  const screen=box("sessionBrowser",rail,preview);
  const selections=new Map();
  let current,request,previewTimer;
  ui.signal?.addEventListener("abort",()=>{
    clearTimeout(previewTimer);
    request?.abort();
  });
  function select(s,initial=false){
    if(current===s)return;
    clearTimeout(previewTimer);
    current=s;
    usageById.get(s.id).fillMissing();
    rows.forEach((row,i)=>row.setAttribute("aria-pressed",String(s===top[i])));
    if(!initial){
      q.set("focus","@"+s.id);
      q.delete("visit");
      history.replaceState({...history.state,place:null},"","?"+q);
    }
    const title=el("h2","",s.name);
    title.setAttribute("aria-live","polite");
    const open=link(uiText("进入会话"),parentLink(s),"openSession");
    const detail=box("previewDetail");
    const last=data.handoff?.recent?.[s.id];
    preview.replaceChildren(box("previewHead",box("",title,note([uiText("对话预览"),s.archived?uiText("Codex · 已归档"):"Codex",s.model||uiText("模型未知"),uiText("更新于 ")+time(s)].join("  ·  "))),open));
    preview.append(detail);
    if(last){
      const task=data.handoff.tasks?.find(t=>t.id===last.id);
      const summary=box("taskSummary",link((actions[last.action]||uiText("更新"))+" · "+last.title,ui.urls.work(last.id,last.rev)));
      if(task?.evidence||task?.next){
        const details=el("details","taskContext",el("summary","",uiText("工单进展 · 包含其他协作者的记录")));
        if(task.evidence)details.append(el("p","",link(uiText("最近依据 · r")+task.evidenceRev,ui.urls.work(last.id,task.evidenceRev))," "+task.evidence));
        if(task.next)details.append(el("p","",uiText("下一步 · ")+task.next));
        summary.append(details);
      }
      preview.append(box("previewTask",note(uiText("最近工单")),summary));
    }
    // A default selection is speculative. Let the user switch boards before
    // opening a large transcript. Explicit selections still load immediately.
    if(initial&&!focus&&s.log_bytes>=16*1024*1024){
      detail.replaceChildren(note(uiText("正在准备对话预览…")));
      previewTimer=setTimeout(()=>load(s,detail),350);
    }else load(s,detail);
  }
  async function load(s,detail){
    request?.abort();
    const controller=new AbortController();
    request=controller;
    detail.replaceChildren(note(uiText("正在读取对话消息…")));
    try{
      const {data:result,frames,meta}=await queryProject({
        project:data.project,session:s.id,messages:1,...(q.get("archived")==="1"?{archived:"1"}:{})
      },controller.signal);
      const row=result.sessions.find(item=>item.id===s.id);
      if(controller.signal.aborted)return;
      if(result.project!==data.project||!row?.review)throw Error();
      const {transcript,transcriptError}=result;
      if(transcript&&(transcript.session!==s.id||transcript.project!==data.project))throw Error();
      render({row,frames,meta},detail);
      const evidence=el("details","previewEvidence",el("summary","",uiText("执行记录与能力")),...detail.children);
      evidence.open=!transcript?.messages?.length;
      const segment=box("segment previewStats");
      bindDatasets(segment,()=>({title:uiText("分段词云"),tables:[{name:"projects",document:true,label:uiText("项目与会话文档")}],
        hint:uiText("从当前会话的消息分段提取关键词。数据目录仅展示来源说明。")}));
      detail.replaceChildren(segment,evidence);
      if(!transcript){
        segment.append(note(uiText(transcriptError)||uiText("当前来源未提供对话正文，无法生成分段词云。")));
        if(transcriptError)segment.append(btn(uiText("重新读取"),()=>load(s,detail)));
        return;
      }
      if(!selections.has(s.id))selections.set(s.id,{});
      segmentView(ui,segment,transcript,selections.get(s.id),controller.signal);
    }catch{
      if(!controller.signal.aborted)detail.replaceChildren(note(uiText("暂时无法读取这条对话的记录。")),btn(uiText("重新读取"),()=>load(s,detail)));
    }
  }
  function render({row:s,frames,meta},detail){
    const {tools,skills,status}=s.review;
    const available=status==="observed"||(status==="partial"&&tools.length>0);
    const children=kids(s),href=parentLink(s);
    const metric=(name,n,section)=>link([el("span","",name),el("strong","",n==null?"—":n.toLocaleString("zh-CN"))],
      href+"&section="+section,"previewMetric");
    const total=field=>available&&tools.every(t=>Number.isFinite(t[field]))?tools.reduce((n,t)=>n+t[field],0):null;
    const warning={partial:uiText("记录不完整，仅统计可读部分"),unknown:uiText("未识别到工具事件，使用情况未知"),unavailable:uiText("记录文件不可用")}[status];
    const chart=eventTrace(ui,s);
    const recent=[...skills].sort((a,b)=>b.line-a.line);
    const tag=(name,url)=>{
      const a=link(name,url,"previewTag");
      a.title=name;
      a.dataset.target="@"+s.id;
      return a;
    };
    const group=(name,section,items,none)=>box("previewGroup",
      link(name,href+"&section="+section,"groupName"),items.length?box("previewTags",items):note(none));
    const inspect=dataButton(()=>({title:s.name+uiText(" · 执行记录"),tables:inputs({frames,meta},
      ["tool_usage","skill_usage","session_timeline","session_context"],
      {project:data.project,session:s.id,...(q.get("archived")==="1"?{archived:1}:{})})}),detail);
    detail.replaceChildren(box("previewMetrics",
      metric(uiText("工具调用"),total("count"),"events"),metric(uiText("明确失败"),total("failed"),"events"),
      metric(uiText("读取的 Skill"),available?skills.length:null,"skills"),metric(uiText("直接子 Agent"),children.length,"agents")),
      ...(warning?[note(warning)]:[]),
      ...(chart?[box("previewTrace",link(uiText("工具轨迹"),href+"&section=events"),chart.timeline)]:[]),
      group(uiText("最近读取"),"skills",recent.slice(0,4).map(skill=>tag(skill.name,parentLink(s,skill.name))),
        available?uiText("未找到 Skill 读取记录"):uiText("读取情况未知")),
      group(uiText("子 Agent"),"agents",[...children.slice(0,5).map(child=>tag(child.name,parentLink(child))),
        ...(children.length>5?[tag("+"+(children.length-5),href+"&section=agents")]:[])],uiText("没有直接委派记录")),inspect);
  }
  const focus=history.state?.place?.focus||q.get("focus");
  select(top.find(s=>"@"+s.id===focus)||preferred||top[0],true);
  return screen;
}
