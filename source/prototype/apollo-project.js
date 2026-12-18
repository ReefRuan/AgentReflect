import {backPrefix,uiCount,uiText} from "./locale.js";
import {outputSpeed} from "./usage-format.js";
import {bindDatasets} from "./board-datasets.js";
import {dataButton,inputs} from "./board-data.js";
import {dataset,transform} from "./analysis.js";
import {replay} from "./replay.js";
import {creationTrend} from "./workstations.js";
import {distribution,toolProfile,skillPairs,lifecycle} from "./project-charts.js";
import {contextPanel} from "./apollo-context.js";
import {navigate,animateNavigation,crumbs,returnLink} from "./navigation.js";
import {queryProject} from "./project-read.js";
// Project scope includes spawned agents. A session scope always describes one source.
import {handoffPanel,eventPanel} from "./apollo-brief.js";
import {atlas,atlasParams,modeOwner,migrateProjectView} from "./apollo-atlas.js";
import {collaboration,collabParams} from "./collaboration.js";
import {capabilityCoverage} from "./capability-preview.js";
import {projectBoards,taskBoardName,taskBoardPreference} from "./project-boards.js";
import {boardPicker,enabledBoards,renderBoard} from "./session-boards.js";
import {sessionBrowser,sessionRail} from "./session-browser.js";
import {preservePath} from "./apollo-path.js";

export async function projectHome(ui) {
  const {root,el,box,btn,note,date,onWork}=ui;
  const host=root.getElementById("project");
  const q=new URLSearchParams(location.search);
  if(q.get("panel")==="tree"&&!q.has("session")){
    q.set("panel","atlas");q.set("mode","tree");
    history.replaceState(history.state,"","?"+q);
  }
  const original=q.toString();
  // Retired role-group links retain project, archive scope and session focus.
  if(q.get("panel")==="stations")q.set("panel","sessions");
  if(q.get("from")==="stations")q.set("from","sessions");
  if(q.get("group")==="roles")q.delete("group");
  migrateProjectView(q);
  // Older structure links carried the board selection inside "dashboard".
  // Restore only collaboration filters, never another project or session.
  const originKey=q.has("session")?"from":"panel";
  const oldMode=q.get("mode");
  if(q.get(originKey)==="atlas"&&(oldMode==="relations"||
    q.has("dashboard")&&["map","tree"].includes(oldMode))){
    const saved=new URLSearchParams(collabParams(new URLSearchParams(q.get("dashboard")||"")));
    for(const [key,value] of saved)if(!q.has(key))q.set(key,value);
    if(q.get("client")==="all")q.delete("client");
    if(oldMode==="tree")q.set("shape","tree");
    const detail=q.get("session")||q.get("pick")||q.get("center");
    if(detail)q.set("detail",detail);
    q.set(originKey,"collaboration");
    for(const key of ["dashboard","mode","pick","center"])q.delete(key);
  }
  // Old comparison links now open the same overview with their selection intact.
  if(["coverage","matrix","shared"].includes(q.get("mode"))&&(q.get("panel")==="skills"||q.get("from")==="skills")){
    if(q.get("mode")==="shared"){
      q.set("extras","1");q.delete("center");q.delete("cap");
    }else if(q.get("pick"))q.set("center",q.get("pick"));
    q.delete("pick");q.delete("mode");
  }
  if(!q.has("session")&&!q.has("mode")&&!q.has("preset")&&!q.has("center")&&!q.has("pick")&&
    (q.get("panel")==="atlas"||q.get("panel")==="distribution"&&!["rank","life","trend"].some(k=>q.has(k))))q.set("panel","collaboration");
  if(q.toString()!==original)history.replaceState(history.state,"","?"+q);
  const panel=q.get("panel")||"sessions", id=q.get("session");
  const combined=!id&&panel==="collaboration";
  const navKey=k=>["atlas","distribution","work"].includes(k)?"collaboration":k;
  const chart=q.get("mode"),embedded=!id&&panel!=="atlas"&&modeOwner(chart)===panel;
  const overview=!id&&panel==="skills"&&!embedded;
  const events=!id&&panel==="atlas"&&chart==="events";
  const revisions=!id&&panel==="work"&&chart==="revisions";
  const playback=events||revisions;
  const trend=panel==="distribution"&&q.get("trend")==="1";
  const work=panel==="work"&&!id&&!revisions;
  let section=id&&/^board-[a-z][a-z0-9-]{1,40}$/.test(q.get("section"))?q.get("section"):["skills","events","agents","context"].includes(q.get("section"))?q.get("section"):"brief";
  const inclusive=q.get("delegated")==="1";
  const api=new URLSearchParams();
  if(q.get("archived")==="1")api.set("archived","1");
  if(!id&&["sessions","skills","work"].includes(panel)){
    api.set("names","1");
    if(!overview)api.set("usage","1");
  }
  if(id||["sessions","brief","atlas"].includes(panel)) api.set("handoff","1");
  if(q.get("project")) api.set("project",q.get("project"));
  if(id) api.set("session",id);
  if(id&&(section==="skills"&&inclusive||section==="brief"||section==="agents")) api.set("delegated","1");
  if(!id&&["skills","brief","tree","atlas"].includes(panel)) api.set("review","1");
  const link=(text,href,cls="")=>{
    const a=el("a",cls,text);
    a.href=href;
    const dest=new URL(a.href);
    if(dest.searchParams.has("session")) a.dataset.target=(dest.searchParams.get("skill")||"")+"@"+dest.searchParams.get("session");
    return a;
  };
  const prior=returnLink(q);
  const base="?view=team"+(prior?"&via="+encodeURIComponent(q.get("via")):"");
  document.getElementById("dataKind").textContent=(combined||trend||events)?uiText("Codex / DSH · 本机只读"):work||revisions?uiText("项目工单 · 只读"):uiText("Codex · 本机只读");
  if(combined){
    api.set("review","1");api.set("handoff","1");
    api.set("include","workstations,delegations,wait_intervals");
  }else if(embedded){
    api.set("review","1");api.set("handoff","1");api.set("include","delegations");
  }
  else if(!id&&(trend||events))api.set("include","workstations");
  else if(!id&&panel==="atlas")api.set("include",chart==="time"?"delegations,wait_intervals":"delegations");
  if(!id&&!embedded&&!trend&&panel==="distribution")api.set("include",q.get("life")==="1"?"lifecycle":"branch_stats,model_distribution");
  if(!embedded&&(id?section:panel)==="skills")api.set("include",id?"tool_totals":"skill_pairs,tool_totals");
  // Only the full project screen needs the directory projection. Session previews
  // and pair comparisons request evidence without duplicating the whole tree.
  api.set("include",[api.get("include"),"session_directory"].filter(Boolean).join(","));
  // Read the directory without asking for workstations' implicit full review.
  // A saved time window requires the complete event set before filtering.
  const progressive=combined&&!q.has("lo")&&!q.has("hi")&&!q.has("event");
  const first=progressive?new URLSearchParams(api):api;
  if(progressive){
    first.delete("review");first.delete("handoff");
    first.set("workstations","1");
    first.set("include","session_directory");
  }
  const caption=id?uiText("正在读取会话…"):combined?uiText("正在整理协作关系…"):overview?uiText("正在汇总项目能力…"):uiText("正在读取项目…");
  const progress=box("projectPending",box("pendingCaption",caption),
    box("pendingScale"),box("pendingLayout",box("pendingIndex"),box("pendingBody")));
  progress.setAttribute("role","status");
  progress.lastChild.setAttribute("aria-hidden","true");
  host.replaceChildren(progress);
  const slow=setTimeout(()=>{
    if(ui.signal.aborted||!progress.isConnected)return;
    const home=new URLSearchParams({view:"team",panel:"sessions"});
    if(api.has("project"))home.set("project",api.get("project"));
    if(api.has("archived"))home.set("archived","1");
    progress.firstChild.append(id||panel!=="sessions"?link(uiText("返回对话列表"),"?"+home,"textLink"):link(uiText("项目目录"),"?view=projects","textLink"));
  },450);
  let data,frames,meta;
  try {
    ({data,frames,meta}=await queryProject(first,ui.signal));
    if(ui.signal.aborted)return;
  } catch(err) {
    if(ui.signal.aborted)return;
    const ancestors=id&&!q.has("project")?[[uiText("反射"),"?view=reflect"]]:[[uiText("项目"),"?view=projects"]];
    if(id&&q.has("project"))ancestors.push([uiText("所属项目"),"?view=team&project="+encodeURIComponent(q.get("project"))]);
    host.replaceChildren(box("locationRow",crumbs(...ancestors,[id?uiText("会话暂不可用"):uiText("项目暂不可用")]),prior),
      box("pEmpty",note(err.message),link(uiText("项目目录"),"?view=projects"),
      !work?link(uiText("查看本仓库的任务与交互"),base+"&panel=work"):null));
    if(work) onWork();
    return;
  }finally{clearTimeout(slow);}
  const earlyRows=progressive?[
    ...frames.session_directory.rows.map(row=>({...row,agent:"codex",kind:row.parent?"delegated":"session"})),
    ...(data.dshIndex?.rows||[])
  ]:null;
  const project=data.projects.find(p=>p.id===data.project);
  const extras=id?enabledBoards(data.project):[];
  const custom=extras.find(t=>"board-"+t.id===section);
  if(!custom&&section.startsWith("board-"))section="brief";
  const includeArchived=api.has("archived")||data.sessions.some(s=>s.archived);
  if(includeArchived&&!api.has("archived")){
    q.set("archived","1");
    history.replaceState(history.state,"","?"+q);
  }
  const graph=q.get("graph");
  const url=(view,session,projectId=data.project)=>base+
    (graph&&projectId===data.project&&(session||active&&view==="skills")?"&graph="+encodeURIComponent(graph):"")+
    (q.has("dashboard")&&projectId===data.project&&(session||active&&view==="skills"||["distribution","atlas","work"].includes(view))?"&dashboard="+encodeURIComponent(q.get("dashboard")):"")+(includeArchived&&projectId===data.project?"&archived=1":"")+(projectId?"&project="+projectId:"")+
    (view?"&panel="+view:"")+(session?"&session="+session:"");
  const byId=new Map(data.sessions.map(s=>[s.id,s]));
  const children=new Map();
  for(const s of data.sessions) {
    const parent=s.parent??null;
    if(!children.has(parent)) children.set(parent,[]);
    children.get(parent).push(s);
  }
  const kids=s=>children.get(s?.id||null)||[];
  const top=kids(), active=byId.get(id);
  function conversationRoot(s){
    const seen=new Set();
    while(s.parent&&byId.has(s.parent)&&!seen.has(s.id)){
      seen.add(s.id);
      s=byId.get(s.parent);
    }
    return s;
  }
  if(active&&project){
    const items=document.querySelectorAll(".globalNav a");
    for(const item of items){
      if(new URL(item.href).searchParams.get("view")==="projects")item.setAttribute("aria-current","page");
      else item.removeAttribute("aria-current");
    }
  }
  const time=s=>s.updated?date(s.updated).slice(0,-3):uiText("时间未知");
  const choose=el("select","pSelect",data.projects.map(p=>new Option(p.name,p.id)));
  if(!project) choose.prepend(new Option(uiText("选择 Codex 项目"),""));
  choose.value=data.project||"";
  choose.setAttribute("aria-label",uiText("切换 Codex 项目"));
  choose.onchange=()=>{
    const destination=["skills","collaboration","brief"].includes(navKey(panel))?navKey(panel):"sessions";
    navigate(url(destination,null,choose.value));
  };
  const archivedCount=top.filter(s=>s.archived).length;
  const archive=el("input");
  archive.type="checkbox";
  archive.checked=includeArchived;
  archive.onchange=()=>{
    const next=new URLSearchParams(location.search);
    if(archive.checked)next.set("archived","1");
    else{
      next.delete("archived");
      const focused=next.get("focus")?.split("@").at(-1);
      if(byId.get(focused)?.archived)next.delete("focus");
    }
    next.delete("visit");
    navigate("?"+next);
  };
  const scope=el("label","archiveScope",archive,uiText("显示已归档对话"),includeArchived?el("span","",archivedCount+uiText(" 条")):null);
  function rateLine(){
    const samples=[];
    for(const [key,name] of [["codex","Codex"],["dsh","DSH"]]){
      const speed=outputSpeed(data.outputRates?.[key]);
      if(!speed&&(!active||key!=="codex"||!data.outputRates))continue;
      const item=el("span","",active?"":name+" ",...(speed?speed.parts.map(part=>el("span","",(part.label===uiText("正文")?uiText("输出估算"):part.label)+" ",el("b","",part.number)," tok/s")):["—"]));
      item.title=(active?uiText("仅当前会话。"):key==="dsh"?uiText("按项目目录匹配。"):uiText("按项目可见会话统计。"))+(speed?.detail||uiText("近 24 小时暂无有效样本。"));
      samples.push(item);
    }
    return samples.length?box("outputRate",el("span","",uiText("近 24h 输出速度")),samples):null;
  }
  const mast=box("pMast",box("pIdentity",
    box("pPicker",el("i","folder"),choose,el("i","caret"))),
    project?rateLine():null,project?scope:null,box("pTotal",el("strong","",String(combined?(earlyRows||frames.workstations.rows).length:top.length)),el("span","",combined?uiText("项目会话记录"):uiText("Codex 主对话"))));

  const boards=[["sessions",uiText("对话列表")],["collaboration",uiText("协作分析")],["skills",uiText("能力复盘")]];
  const optional=combined&&project&&data.local?taskBoardPreference(project):null;
  boards.push(["brief",uiText("接手摘要")]);
  const nav=el("nav","pNav",boards.map(([key,label])=>{
    const a=link(label,url(key));
    a.dataset.panel=key;
    if(!active&&key===navKey(panel)) a.setAttribute("aria-current","page");
    return a;
  }));
  nav.setAttribute("aria-label",uiText("项目看板"));
  function syncReview(session){
    const dest=new URLSearchParams(url("skills").slice(1));
    if(session){
      dest.set("center",session);
      dest.set("dashboard",collabParams(q));
    }
    nav.querySelector('[data-panel="skills"]').href="?"+dest;
  }
  function syncCollaboration(root,member){
    const dest=new URLSearchParams(url("collaboration").slice(1));
    if(root){
      const saved=new URLSearchParams(collabParams(new URLSearchParams(q.get("dashboard")||"")));
      const unchanged=(saved.get("detail")||saved.get("branch"))===(member||root);
      if(unchanged)for(const [key,value] of saved)dest.set(key,value);
      else{
        dest.set("branch",root);
        if(member)dest.set("detail",member);
        if(saved.get("shape")==="tree")dest.set("shape","tree");
      }
    }
    nav.querySelector('[data-panel="collaboration"]').href="?"+dest;
  }
  const boardTools=project&&!active?projectBoards(ui,nav,project,boards,panel==="work"?"work":navKey(panel),combined||overview,optional):null;
  const content=box("pContent");
  const workDetail=work||revisions;
  const collabReturn=url("collaboration")+"&"+collabParams(new URLSearchParams(q.get("dashboard")||""))+(workDetail?"#task-board":"");
  const path=crumbs([uiText("项目"),"?view=projects"],[project?.name||uiText("选择项目"),active?url("sessions")+"&focus=@"+conversationRoot(active).id:null],
    ...(active?[[active.name]]:workDetail?[[uiText("协作分析"),collabReturn],[taskBoardName]]:project?[[boards.find(([k])=>k===navKey(panel))?.[1]||uiText("对话列表")]]:[]));
  const locationRow=box("locationRow",path);
  const directoryReturn=prior&&new URL(prior.href).searchParams.get("view")==="projects";
  if(directoryReturn){
    const directory=path.firstElementChild;
    directory.href=prior.href;
    directory.title=uiText("返回项目目录并恢复筛选");
    if(active?!q.has("from"):!q.has("dashboard")&&!graph)directory.classList.add("globalReturn");
  }else if(!active&&prior&&!q.has("dashboard")&&!graph)locationRow.append(prior);
  if(overview&&graph){
    const source=new URLSearchParams(graph);
    const state=new URLSearchParams(atlasParams(source));
    const diff=source.get("mode")==="diff";
    if(!diff)state.set("mode",source.get("mode")==="flow"?"flow":"map");
    if(source.has("dashboard"))state.set("dashboard",collabParams(new URLSearchParams(source.get("dashboard"))));
    const label=diff?uiText("时段对比"):state.get("mode")==="flow"?uiText("最近工单写入"):uiText("关系图");
    locationRow.append(link(backPrefix+label,url(diff?"distribution":"atlas")+"&"+state,"globalReturn"));
  }
  if(!combined&&!workDetail&&navKey(panel)==="collaboration"&&q.has("dashboard")){
    const state=collabParams(new URLSearchParams(q.get("dashboard")));
    const restore=link(uiText("返回协作分析"),url("collaboration")+"&"+state,"globalReturn");
    locationRow.append(restore);
  }
  if(project&&!work&&!playback){
    const orderedTables=()=>{
      const names=Object.keys(frames);
      const preferred=active?({events:"session_timeline",context:"session_context",skills:"skill_usage",agents:"session_directory"})[section]:
        overview||embedded?(["tools","mcp"].includes(q.get("metric"))?"tool_usage":"skill_usage"):
        chart==="time"?"wait_intervals":(combined||trend)?"workstations":
        ({skills:"skill_usage",brief:"tool_usage",atlas:"delegations"})[panel];
      if(preferred&&names.includes(preferred))names.unshift(...names.splice(names.indexOf(preferred),1));
      return names;
    };
    const scope={project:data.project,...(api.has("usage")?{usage:1}:{}),...(includeArchived?{archived:1}:{}),
      ...(active?{session:id}:{}),...(api.has("delegated")?{delegated:1}:{})};
    const title=active?active.name:boards.find(([key])=>navKey(panel)===key)?.[1]||uiText("对话列表");
    if(!active)document.title=title+" · "+project.name+" / Agent Reflect";
    bindDatasets(content,target=>{
      const card=target.closest(".coPanel");
      const tables=names=>inputs({frames,meta},names,scope);
      if(card){
        const heading=card.querySelector("h2")?.textContent||title;
        if(card.matches(".co-work"))return {title:heading,tables:[{name:"projects",document:true,label:uiText("项目工单摘要")}],
          hint:uiText("来自项目文档中的工单快照。可在数据目录查看来源说明。")};
        const names=["workstations"];
        if(card.matches(".co-time"))names.push("wait_intervals","skill_usage","session_directory","delegations");
        if(card.matches(".co-rank")){
          const metric=card.querySelector("select")?.value;
          if(metric==="wait")names.push("wait_intervals");
          if(metric==="outside")names.push("session_directory");
        }
        if(!frames.workstations)return {title:heading,tables:names.map(name=>({name,params:scope})),
          hint:uiText("当前先显示会话目录与 DSH 索引，以下是完整看板使用的数据集。")};
        return {title:heading,tables:tables(names)};
      }
      if(target.closest(".cvBoard")){
        const metric=["tools","mcp"].includes(q.get("metric"))?"tool_usage":"skill_usage";
        return {title:uiText("能力复盘"),tables:tables([metric,"session_directory","delegations"])};
      }
      if(target.closest(".previewTask"))return {title:uiText("最近工单"),tables:[{name:"projects",document:true,label:uiText("项目工单摘要")}]};
      if(target.closest(".sessionRail"))return {title:uiText("对话列表"),tables:tables(["session_directory"])};
      const names=orderedTables();
      if(active&&["events","context","skills","agents"].includes(section)){
        const bySection={events:["session_timeline","tool_usage"],context:["session_context"],
          skills:["skill_usage","tool_usage","tool_totals"],agents:["session_directory","delegations"]};
        return {title,tables:tables(bySection[section])};
      }
      return {title,tables:tables(names)};
    });
    locationRow.append(dataButton(()=>({title,tables:inputs({frames,meta},orderedTables(),scope),
      note:active?uiText("会话证据按当前选择读取。session_directory 展示所在项目目录。"):
        panel==="sessions"?uiText("目录用量为每条会话自身的累计 Token 与日志字节。卡片将主对话及其全部可见下级各计一次，缺失记录单独标明。"):
        combined?uiText("结构与构成按项目会话记录，分布按来源统计。等待、Skill 与工单仅含 Codex。筛选发生在页面内。"):
        chart==="time"?uiText("Codex 主对话及其委派。活动记录包括创建、最近更新、Skill 读取、工单写入与可配对的等待。"):
        uiText("当前项目")+(includeArchived?uiText("含已归档对话"):uiText("仅未归档对话"))+uiText("。工单摘要与历史名称来自项目文档。")})));
  }
  host.replaceChildren(locationRow,...(active?[]:[mast,nav]),content);
  if(boardTools&&!combined)host.append(boardTools.querySelector(".panelAdd"));
  if(data.ambiguous_sessions)content.append(note(data.ambiguous_sessions+uiText(" 条委派记录存在跨项目归属冲突，已从本项目统计中排除。")));
  if(!active)animateNavigation(nav,q=>navKey(q.get("panel")||"sessions"),"panel",content,ui.previous);
  if(!project) content.append(note(uiText("没有匹配到当前仓库，请选择 Codex 项目。")));
  if(work&&data.local){
    const team=root.getElementById("work");
    document.title=taskBoardName+" · "+project.name+" / Agent Reflect";
    bindDatasets(content,()=>({title:taskBoardName,tables:[{name:"projects",document:true,label:uiText("项目工单摘要")}]}));
    content.append(box("taskBoardTitle",el("h2","",taskBoardName),el("span","customBoardTag",uiText("我的自定义看板")),note(uiText("全项目工单"))));
    const {rail}=sessionRail({...ui,link,time},data,top,kids,{
      href:s=>url("sessions")+"&focus=@"+s.id,hint:uiText("选择对话打开预览，工单范围不变")
    });
    bindDatasets(rail,()=>({title:uiText("对话列表"),tables:inputs({frames,meta},["session_directory"],{project:data.project})}));
    content.append(top.length?box("sessionBrowser railPanel",rail,team):team);
    return onWork();
  }
  if(!project) return;
  const from=q.get("from");
  const back=["skills","tree","brief","distribution","atlas","collaboration"].includes(from)?from:"sessions";
  const fromTrend=back==="distribution"&&q.get("trend")==="1";
  const carry=()=>{
    if(back==="brief"&&q.has("briefTask"))return "&briefTask="+encodeURIComponent(q.get("briefTask"));
    if(back==="skills"&&!chart)return "&"+atlasParams(q);
    if(back==="collaboration")return "&"+collabParams(q);
    if(chart==="events")return "&mode=events&step="+encodeURIComponent(q.get("step")||"1");
    if(chart&&back===modeOwner(chart))return "&"+atlasParams(q);
    if(trend||fromTrend)return "&trend=1"+(q.has("series")?"&series="+encodeURIComponent(q.get("series")):"");
    return back==="distribution"&&q.get("life")==="1"?"&life=1&span="+encodeURIComponent(q.get("span")||"0"):back==="distribution"&&q.has("rank")?"&rank="+encodeURIComponent(q.get("rank")):back==="atlas"||panel==="atlas"?"&"+atlasParams(q):"";
  };
  const expanded=q.has("all");
  // The originating board owns the return target, even after a second Session hop.
  const parentLink=(s,skill)=>{
    const next=new URLSearchParams((url("sessions",s.id)+carry()).slice(1));
    if(!active||from)next.set("from",active?back:panel);
    if(!active&&panel==="brief"){
      const task=new URLSearchParams(location.search).get("briefTask");
      if(task)next.set("briefTask",task);
    }
    if(expanded)next.set("all","1");
    if(active){
      for(const k of ["visit","pairOrigin"])if(q.has(k))next.set(k,q.get(k));
      next.set("returnSession",q.get("returnSession")||active.id);
      next.set("originSkill",q.get("originSkill")??q.get("skill")??"");
    }
    if(skill){next.set("section","skills");next.set("skill",skill);}
    return "?"+next;
  };
  const sessionUrl=(view,delegated=inclusive,selection)=>{
    const next=new URLSearchParams(q);
    next.set("section",view);
    if(delegated)next.set("delegated","1");else next.delete("delegated");
    if(selection!==undefined){
      if(!next.has("originSkill"))next.set("originSkill",q.get("skill")||"");
      next.delete("tool");next.delete("skill");
      if(selection)next.set("skill",selection);
    }
    return "?"+next;
  };
  const urls={
    work:(key,rev)=>url("work")+"&task="+encodeURIComponent(key)+(rev?"&rev="+rev:""),
    session:parentLink,tree:active?sessionUrl("agents"):url("collaboration")+"&shape=tree",
    skills:active?sessionUrl("skills",true):url("skills")
  };
  function summary(rows) {
    content.append(handoffPanel({...ui,link},data,active,rows,urls));
  }
  function sessionHeading(s) {
    const count=kids(s).length;
    const name=box("pTitle",el("strong","",s.name),
      el("small","",[s.archived?uiText("已归档"):null,s.pinned?uiText("置顶"):null,count?uiCount(count," 个子 Agent","subagent"):null,s.outside?uiText("跨目录委派"):null,s.model].filter(Boolean).join("  ·  ")));
    return box("bubble selectedSession",el("i","speech"),name,el("time","",uiText("更新于 ")+time(s)));
  }
  function branch(s) {
    const descendants=kids(s);
    const a=link(s.name,parentLink(s),"treeLink");
    const label=box("treeLabel",a,el("small","",s.outside?uiText("跨目录委派"):s.parent?uiText("子 Agent"):s.via==="project"?uiText("项目绑定"):uiText("目录匹配")),
      el("small","",s.model||uiText("模型未知")),
      s.review?.status!=="observed"?el("small","uncertain",uiText("观测不完整")):null);
    if(!descendants.length) return label;
    const others=descendants.filter(item=>item.outside).length;
    const unknown=descendants.filter(item=>item.review?.status!=="observed").length;
    const nested=box("pNested",descendants.map(branch));
    const details=el("details","pBranch",el("summary","",descendants.length+uiText(" 个直接子 Agent"),
      others?"　"+others+uiText(" 个跨目录"):null,unknown?"　"+unknown+uiText(" 个观测不完整"):null));
    if(descendants.length>4) {
      const filters=box("branchFilters");
      for(const [key,label,test] of [["all",uiText("全部"),()=>true],["outside",uiText("跨目录"),item=>item.outside],
        ["unknown",uiText("观测不完整"),item=>item.review?.status!=="observed"]]) {
        if(!descendants.some(test)) continue;
        const button=btn(label,()=>{
          for(const b of filters.children) b.setAttribute("aria-pressed",String(button===b));
          descendants.forEach((item,i)=>nested.children[i].hidden=!test(item));
        },"branchFilter");
        button.dataset.filter=key;
        button.setAttribute("aria-pressed",String(key==="all"));
        filters.append(button);
      }
      details.append(filters);
    }
    details.append(nested);
    details.dataset.key="branch:"+s.id;
    return box("treeGroup",label,details);
  }
  function reviewData(rows) {
    const skills=new Map(), tools=new Map();
    let covered=0,partial=0;
    for(const s of rows) {
      if(!s.review)continue;
      if(s.review.status==="observed") covered++;
      if(s.review.status==="partial") partial++;
      for(const skill of s.review.skills||[]) {
        if(!skills.has(skill.name))skills.set(skill.name,[]);
        skills.get(skill.name).push({s,...skill});
      }
    }
    for(const {tool,calls,failed} of frames.tool_totals.rows)tools.set(tool,{count:calls,failed});
    return {skills,tools,covered,partial};
  }
  function review(rows) {
    const {skills,tools,covered,partial}=reviewData(rows);
    const single=!inclusive;
    const scope=single?uiText("本对话记录"):uiText("本对话与委派记录");
    const measured=single?({observed:uiText("已观测到工具事件"),unknown:uiText("没有可识别的工具事件"),partial:uiText("部分事件无法解析"),unavailable:uiText("来源文件不可用")})[active.review?.status]??uiText("没有可读取的记录"):
      uiText("已观测 ")+covered+" / "+rows.length+uiText(" 个来源")+(partial?uiText(" · 部分可读 ")+partial:"");
    const heading=box("reviewHead",box("",el("h2","",scope),note(measured)),
      box("skillNumber",el("strong","",skills.size||covered?String(skills.size):"—"),uiText(" 种 Skill")));
    const table=box("pTable");
    content.append(heading);
    // Keep the actual evidence at the top without duplicating it in the ranking.
    const pin=(node,label)=>{
      const clear=link(uiText("完整列表"),sessionUrl("skills",inclusive,null),"clearProof");
      const panel=box("selectedProof",box("proofTitle",el("strong","",label),clear),node);
      content.insertBefore(panel,heading);
    };
    const amount=hits=>single?hits[0].reads:hits.length;
    const ordered=[...skills].sort(([a,x],[b,y])=>amount(y)-amount(x)||a.localeCompare(b));
    const maximum=single&&ordered.length?amount(ordered[0][1]):rows.length;
    for(const [name,hits] of ordered) {
      const detail=el("details","skillRow",el("summary","",
        el("span","skillName",name),
        el("span","skillBar",el("i")),
        el("span","skillReads",amount(hits)+(single?uiText(" 次读取"):" / "+rows.length+uiText(" 来源")))));
      detail.dataset.key="skill:"+name;
      detail.querySelector("i").style.width=100*amount(hits)/maximum+"%";
      detail.append(...hits.map(({s,time,line,reads})=>{
        const proof=uiText("最近读取 ")+(time?date(time):uiText("时间未知"))+" · L"+line+uiText(" · 共 ")+reads+uiText(" 次");
        return box("pProof",single?null:(s===active?el("strong","",s.name+uiText(" · 本对话")):link((s.parent?byId.get(s.parent).name+" / ":"")+s.name,parentLink(s,name))),note(proof));
      }));
      if(q.get("skill")===name&&!q.get("tool"))pin(detail,uiText("Skill 读取证据"));
      else table.append(detail);
    }
    if(!skills.size) table.append(note(uiText("未观察到可核对的 Skill 读取，实际使用情况未知。")));
    const scale=single?uiText("条长按本对话最高读取次数缩放。"):uiText("条长表示读取该 Skill 的来源占比。");
    if(table.childElementCount)content.append(note(uiText("按成功读取 SKILL.md 的目录名去重。")+scale+uiText("点击名称查看证据。")),table);
    if(tools.size)content.insertBefore(toolProfile(ui,tools),heading.nextSibling);
    for(const isMcp of [false,true]) {
      const group=[...tools].filter(([name])=>name.startsWith("MCP · ")===isMcp);
      const label=isMcp?uiText("MCP 调用"):uiText("本地工具");
      const selected=group.some(([name])=>name===q.get("tool"));
      const details=el("details","pTools",el("summary","",label+" · "+group.length+uiText(" 种")),
        group.sort((a,b)=>(b[1].failed??-1)-(a[1].failed??-1)||b[1].count-a[1].count||a[0].localeCompare(b[0])).map(([name,t])=>{
          const proof=box("pProof",el("code","",name),note(t.count+uiText(" 次 · ")+(t.failed==null?uiText("失败数未知"):t.failed+uiText(" 次明确失败"))));
          proof.dataset.tool=name;proof.tabIndex=-1;return proof;
        }));
      if(selected){
        pin([...details.querySelectorAll("[data-tool]")].find(n=>n.dataset.tool===q.get("tool")),label+uiText("证据"));
        if(group.length===1)continue;
        details.firstChild.textContent=uiText("其他")+label+" · "+(group.length-1)+uiText(" 种");
      }
      if(!group.length) details.append(note(uiText("当前范围未识别到相关调用。")));
      content.append(details);
    }
    if(!single&&covered<rows.length) {
      const missing=rows.filter(s=>s.review?.status!=="observed");
      content.append(el("details","pTools",el("summary","",uiText("观测不完整 · ")+missing.length+uiText(" 个来源")),
        missing.map(s=>box("pProof",link((s.parent?byId.get(s.parent).name+" / ":"")+s.name,parentLink(s)),
          note(({partial:uiText("部分可读"),unknown:uiText("无可识别事件"),unavailable:uiText("文件不可用")})[s.review?.status]||uiText("未读取"))))));
    }
  }
  if(active) {
    document.title=active.name+uiText(" · 深度反射 / Apollo");
    const origin=back==="sessions"||back==="distribution"?"":(q.get("originSkill")??q.get("skill")??"");
    let target=byId.get(q.get("returnSession"))||active;
    if(!fromTrend&&(back==="sessions"||back==="distribution"))target=conversationRoot(target);
    const pairOrigin=back==="skills"&&q.get("pairOrigin");
    const returnChart=chart&&back===modeOwner(chart)&&chart!=="tree";
    // A direct Session or directory visit has no proof link to refocus.
    const reviewOrigin=q.has("center")?atlasParams(q):"center="+encodeURIComponent(active.id);
    const visit=q.has("visit")?"&visit="+encodeURIComponent(q.get("visit")):"";
    const backTo=back==="skills"&&!pairOrigin&&!q.has("cap")
      ?url("skills")+"&"+reviewOrigin+visit
      :url(back)+carry()+(returnChart?"":(expanded?"&all=1":"")+"&focus="+encodeURIComponent(pairOrigin||origin+"@"+target.id)+
      (origin&&!pairOrigin?"&skill="+encodeURIComponent(origin):"")+visit);
    const chartLabel={events:uiText("创建与委派"),time:uiText("活动与等待"),flow:uiText("最近工单写入"),diff:uiText("时段对比"),shared:uiText("共同读取")};
    const backLabel=back==="skills"?uiText("项目能力复盘"):back==="brief"?uiText("项目接手摘要"):returnChart&&Object.hasOwn(chartLabel,chart)?chartLabel[chart]:fromTrend?uiText("新建趋势"):back==="tree"||back==="atlas"&&q.get("mode")==="tree"?uiText("委派树"):boards.find(([key])=>key===navKey(back))[1];
    const backLink=from&&["skills","brief","tree","distribution","atlas","collaboration","sessions"].includes(from)?link(backPrefix+backLabel,backTo,"globalReturn"):directoryReturn?null:prior;
    if(backLink)locationRow.append(box("pFoot",backLink));
    const latest=active.timeline?.at(-1);
    const scopeLabel=section==="agents"||section==="skills"&&inclusive?uiText("含委派"):uiText("仅本对话");
    const sessionMeta=box("sessionMeta",el("span","",section==="brief"?"Codex · "+(active.parent?uiText("子 Agent"):uiText("主对话")):"Codex · "+scopeLabel),
      section==="brief"&&active.created?el("span","",uiText("开始于 ")+date(active.created)):latest?el("span","",[uiText("最近工具"),latest.name,latest.failed?uiText("明确失败"):"",latest.time?date(latest.time):"L"+latest.line].filter(Boolean).join(" · ")):null);
    const rate=rateLine();
    if(rate)sessionMeta.append(rate);
    content.append(sessionHeading(active),sessionMeta);
    if(active.parent&&byId.has(active.parent)){
      const parent=byId.get(active.parent);
      content.append(link(uiText("上级对话 · ")+parent.name,parentLink(parent)+"&section="+section,"pParent"));
    }
    const tabs=[["brief",uiText("会话摘要")],["events",uiText("事件轨迹")],["context",uiText("上下文复盘")],["skills",uiText("会话能力")],["agents",uiText("子 Agent")]];
    tabs.push(...extras.map(t=>["board-"+t.id,t.title]));
    const nav=el("nav","sessionNav",tabs.map(([key,label])=>{
      const a=link(label,sessionUrl(key));
      a.dataset.section=key;
      if(key===section) a.setAttribute("aria-current","page");
      return a;
    }));
    nav.setAttribute("aria-label",uiText("对话深度反射"));
    const picker=boardPicker(ui,project,active,sessionUrl,section);
    nav.append(picker.add);
    content.append(nav,picker.menu);
    if(custom)content.append(renderBoard(ui,custom,active,project));
    animateNavigation(nav,q=>q.get("section")||"brief","section",null,ui.previous);
    const scope=data.sessions.filter(s=>s.review);
    if(section==="brief") summary(scope);
    if(section==="context") content.append(contextPanel({...ui,link},active,sessionUrl,dataset("session_context",frames.session_context,meta)));
    if(section==="events") content.append(eventPanel(ui,active));
    if(section==="skills") {
      if(kids(active).length) content.append(box("scopePicker",...[false,true].map(flag=>{
        const a=link(flag?uiText("含委派"):uiText("仅本对话"),sessionUrl("skills",flag));
        if(inclusive===flag) a.setAttribute("aria-current","page");
        return a;
      })));
      review(scope);
    }
    if(section==="agents") {
      content.append(el("h2","",kids(active).length+uiText(" 个直接子 Agent")),
        note(uiText("全部下级中有 ")+scope.filter(s=>s!==active&&s.outside).length+uiText(" 个跨目录委派。")),...kids(active).map(branch));
    }
    const switcher=el("select","",top.map(t=>{
      const option=new Option(t.name,t.id);
      option.disabled=t===active;
      return option;
    }));
    switcher.prepend(new Option(uiText("切换主对话"),""));
    switcher.value="";
    switcher.setAttribute("aria-label",uiText("切换主对话"));
    switcher.onchange=()=>{
      if(switcher.value)navigate(parentLink(byId.get(switcher.value))+"&section="+section);
    };
    if(top.length>1||active.parent)sessionMeta.append(box("pSwitch",switcher));
  } else if(combined){
    host.classList.add("hasAtlas","hasCollab");
    const waits=(tables,source)=>transform(dataset("wait_intervals",tables.wait_intervals,source),{name:"project_waits",method:"waits"});
    async function loadEvidence(){
      const params=new URLSearchParams(api);
      params.set("project",project.id);
      const next=await queryProject(params,ui.signal);
      ui.signal.throwIfAborted();
      const waiting=waits(next.frames,next.meta);
      ({frames,meta,data}=next);
      mast.querySelector(".pTotal strong").textContent=String(frames.workstations.rows.length);
      return {data,rows:frames.workstations.rows,waiting};
    }
    collaboration({...ui,link,url,syncReview},content,data,earlyRows||frames.workstations.rows,
      progressive?null:waits(frames,meta),q,boardTools,optional,progressive?loadEvidence:null);
  } else if(embedded){
    host.classList.add("hasAtlas");
    atlas({...ui,link,url,views:boardViews()},content,data,q,false);
  } else if(playback){
    if(events)content.append(atlasViews());
    const views=events?timelineViews():link(uiText("返回工单证据"),url("work")+"&task="+encodeURIComponent(q.get("task")||""),"textLink");
    content.append(replay({...ui,link,views},events?dataset("workstations",frames.workstations,meta):null,data,q,url));
  } else if(panel==="distribution"){
    const mode=q.get("life")==="1"?"life":"branches";
    content.append(boardViews());
    if(trend)content.append(creationTrend({...ui,link,parentLink},frames.workstations,q));
    else content.append((mode==="life"?lifecycle:distribution)({...ui,link},top,kids,parentLink,q,frames));
  } else if(panel==="atlas"){
    host.classList.add("hasAtlas");
    const tree=()=>box("atlasTree",el("h2","",top.length+uiText(" 条对话 · ")+uiCount(data.sessions.length-top.length," 个子 Agent","subagent")),
      note(uiText("同级按子会话创建时间排列，缺少时间时按最近更新。含 ")+data.sessions.filter(s=>s.outside).length+uiText(" 个跨目录子 Agent。点击名称查看单独复盘。")),...top.map(branch));
    const waiting=frames.wait_intervals?transform(dataset("wait_intervals",frames.wait_intervals,meta),{name:"project_waits",method:"waits"}):null;
    atlas({...ui,link,url,tree,views:atlasViews(),timelineViews:timelineViews(),waiting},content,data,q,false);
  } else if(panel==="brief") summary(data.sessions);
  else if(overview){
    host.classList.add("hasAtlas","hasOverview");
    const coverage=box("capabilityCoverage");
    const {skills,tools}=reviewData(data.sessions);
    const extra=el("details","cvMore",el("summary","",uiText("项目统计 · Skill 共同读取与工具用量")));
    extra.dataset.key="project-stats";
    if(frames.skill_pairs.rows.length)extra.append(skillPairs({...ui,link},frames.skill_pairs,skills,parentLink));
    if(tools.size)extra.append(toolProfile(ui,tools));
    extra.open=q.has("extras")||Boolean(q.get("focus")?.startsWith("pair:"));
    content.append(coverage);
    if(extra.childElementCount>1)content.append(extra);
    capabilityCoverage({...ui,link,url,syncCollaboration},coverage,data.sessions,top,kids,q,boardTools,extra);
  }
  else {
    if(top.length)content.append(sessionBrowser({...ui,link,parentLink,time,urls},data,top,kids,q));
    else content.append(note(includeArchived?uiText("此项目暂无对话。"):uiText("暂无未归档对话，可勾选「显示已归档对话」查看历史。")));
  }
  function atlasViews(){
    const mode=["time","flow","events"].includes(chart)?"time":chart||"map";
    const views=viewSwitch(uiText("图谱视图"),mode,[["map",uiText("关系图"),"&mode=map"],["tree",uiText("委派树"),"&mode=tree"],["time",uiText("时间线"),"&mode=time"]]);
    views.classList.add("aModes");
    return views;
  }
  function timelineViews(){
    const views=el("nav","timelineViews");
    views.setAttribute("aria-label",uiText("时间线内容"));
    for(const [key,name] of [["time",uiText("活动与等待")],["events",uiText("创建与委派")],["flow",uiText("最近工单写入")]]){
      const a=link(name,url("atlas")+"&mode="+key);
      if(chart===key)a.setAttribute("aria-current","page");
      views.append(a);
    }
    return views;
  }
  function boardViews(){
    return viewSwitch(uiText("分布视图"),embedded?chart:trend?"trend":q.get("life")==="1"?"life":"branches",
      [["branches",uiText("委派与模型"),"&rank=count"],["life",uiText("会话生命周期"),"&life=1"],["trend",uiText("新建趋势"),"&trend=1"],["diff",uiText("时段对比"),"&mode=diff"]]);
  }
  function viewSwitch(label,current,options){
    const views=el("nav","distViews");
    views.setAttribute("aria-label",label);
    for(const [key,name,suffix] of options){
      const control=link(name,url(panel)+suffix);
      if(key===current)control.setAttribute("aria-current","page");
      views.append(control);
    }
    return views;
  }
  preservePath(host,q,active);
}
