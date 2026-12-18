import {uiText} from "./locale.js";
import {quickRegistration,sourceRegistry} from "./source-registry.js";
import {readScope,scopeURL,scopedDirectory} from "./overview-filter.js";
import {bindDatasets} from "./board-datasets.js";
import {projectUsage} from "./project-usage.js";
import {dataButton,inputs} from "./board-data.js";
import {mountDatasets} from "./datasets.js";
import {management} from "./management.js";
import {navigate,styleView,slideMarker,animateNavigation,crumbs,originFor,rememberOrigin,returnLink} from "./navigation.js";
import {protection} from "./vault.js";
import {agentNames,historyPanel,readHistory} from "./analytics.js";
import {projectDirectory} from "./project-directory.js";
import {queryDataset} from "./dataset-client.js";
import {discovery} from "./reflection-discovery.js";
// Cross-project browsing reads the existing directory only.
const pages={home:uiText("总览"),projects:uiText("项目"),reflect:uiText("反射"),protection:uiText("数据管理")};
const h=(tag,cls,...children)=>{
  const item=document.createElement(tag);
  if(cls)item.className=cls;
  item.append(...children.flat(Infinity).filter(c=>c!=null));
  return item;
};
const box=(cls,...children)=>h("div",cls,...children);
const label=t=>h("span","dim",t);
function button(text,run,cls="quiet"){
  const b=h("button",cls,text);
  b.type="button";b.onclick=run;return b;
}
function link(text,href,cls="more"){
  const a=h("a",cls,text);a.href=href;return a;
}
const board=(view,extra={})=>"?"+new URLSearchParams({view,...extra});
const projectURL=(id,panel="sessions")=>board("team",{project:id,panel});
const sessionURL=(s,section,extra={})=>board("team",{project:s.project.id,session:s.id,...(section?{section}:{}),...extra});
const day=t=>new Date(t).toLocaleDateString("sv-SE");
const time=t=>t?day(t).slice(5).replace("-","/")+" "+new Date(t).toLocaleTimeString("zh-CN",{hour:"2-digit",minute:"2-digit",hourCycle:"h23"}):uiText("未知");
const format=n=>n.toLocaleString("zh-CN");
function entryLabel(text,path){
  const svg=document.createElementNS("http://www.w3.org/2000/svg","svg");
  svg.setAttribute("viewBox","0 0 24 24");
  svg.setAttribute("aria-hidden","true");
  const strokes=typeof path==="string"?[["",path]]:path;
  for(const [role,d] of strokes){
    const glyph=document.createElementNS(svg.namespaceURI,"path");
    if(role)glyph.classList.add(role);
    glyph.setAttribute("d",d);
    svg.append(glyph);
  }
  return h("span","entryLabel",svg,text);
}
export function platformNav(view){
  const nav=document.querySelector(".viewNav");
  const brand=document.querySelector("header .brand");
  if(brand&&!brand.closest(".homeBrand")){
    const a=link("",board("home"),"homeBrand");a.setAttribute("aria-label",uiText("返回平台总览"));
    brand.before(a);a.append(brand);
  }
  const symbols={
    home:"M3 3h7v10H3z M14 3h7v6h-7z M3 17h7v4H3z M14 13h7v8h-7z",
    projects:"M3 6a2 2 0 0 1 2-2h5l3 3h6a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z M3 10h18",
    reflect:[
      ["mirror","M2 20H22"],["incident","M2 6 10 20"],
      ["ray","M10 20 12 3"],["ray","M10 20 18 5"],["ray","M10 20 22 11"]
    ],
    protection:"M3.5 5.5a8.5 3.25 0 1 0 17 0a8.5 3.25 0 1 0-17 0z M3.5 5.5v13a8.5 3.25 0 0 0 17 0v-13 M3.5 12a8.5 3.25 0 0 0 17 0"
  };
  const section=q=>{
    const view=q.get("view");
    if(view==="team")return q.has("session")&&!q.has("project")?"home":"projects";
    return view==="agents"?"home":view==="sessions"?"reflect":view||"home";
  };
  const current=section(new URLSearchParams(location.search));
  document.body.classList.toggle("homeMode",view==="home");
  if(nav.classList.contains("globalNav")){
    const previous=nav.querySelector("[aria-current]");
    const active=nav.querySelector('[data-page="'+current+'"]');
    if(current!=="reflect")nav.querySelector('[data-page="reflect"]').href=board("reflect");
    if(previous!==active){
      previous?.removeAttribute("aria-current");
      active?.setAttribute("aria-current","page");
      slideMarker(previous,active,true);
    }
    return;
  }
  nav.classList.add("globalNav");
  nav.replaceChildren(...["home","projects","reflect","protection"].map(k=>{
    const t=pages[k];
    const a=link(entryLabel(t,symbols[k]),k==="protection"?board(k,{tab:"catalog"}):board(k),k==="protection"?"protectionEntry":"");
    a.dataset.page=k;
    if(current===k)a.setAttribute("aria-current","page");
    return a;
  }));
  animateNavigation(nav,section,"page",document.getElementById("teamView"));
}

async function directory(signal,{withModels,withDates,withUsage}){
  // One snapshot for all projects. Detailed evidence remains an explicit read.
  const include=["project_summary"];
  if(withModels)include.push("project_models");
  if(withDates)include.push("created_activity");
  const read=names=>queryDataset("directory",{include:names.join(",")},signal);
  let response;
  try{
    response=await read(withUsage?[...include,"project_usage"]:include);
  }catch(error){
    // Older gateways reject unknown frames. Preserve the rest of the directory.
    if(!withUsage||signal.aborted||!(error.status===400||error.message.includes("project_usage")))throw error;
    response=await read(include);
  }
  const {data,frames}=response;
  const summaries=new Map(frames.project_summary.rows.map(row=>[row.project,row]));
  const models=new Map();
  for(const row of frames.project_models?.rows||[]){
    if(!models.has(row.project))models.set(row.project,new Map());
    models.get(row.project).set(row.model,row.sessions);
  }
  const created=new Map(frames.created_activity?.rows.map(row=>[row.session,row]));
  const projects=data.projects.map(item=>{
    const summary=summaries.get(item.id);
    const project={...item,count:summary.main,latest:summary.latest,summary,models:models.get(item.id)||new Map()};
    project.rows=item.rows.map(s=>({...s,project,creation:created.get(s.id)}));
    return project;
  });
  const nodes=projects.flatMap(p=>p.rows).sort((a,b)=>(b.updated||0)-(a.updated||0));
  return {projects,nodes,directoryRead:response,main:nodes.filter(n=>!n.parent),delegates:nodes.filter(n=>n.parent)};
}

// Only the synchronous button navigation carries this intent. URLs and history never do.
let registeringFromHome=false;
function registerFromHome(){
  registeringFromHome=true;
  try{navigate(board("protection",{tab:"sources"}));}
  finally{registeringFromHome=false;}
}

export function workspace(root,view,signal){
  const q=new URLSearchParams(location.search);
  const stateKey="pd.workspace."+view;
  let state=history.state?.workspace||{};
  if(!history.state?.workspace&&q.has("restore"))try{
    const place=originFor(q.get("restore"));
    state=place?.view===view?place.state:JSON.parse(sessionStorage.getItem(stateKey))||state;
  }catch{}
  const analysis=view==="home";
  const heading=pages[view];
  const filters=analysis?readScope(q,agentNames):{};
  document.title=heading+" · Agent Reflect";
  document.getElementById("dataKind").textContent=analysis?"":uiText("Codex · 本机只读");
  const host=h("section","workspace");
  root.replaceChildren(host);
  const styles=["workspace","analytics","navigation"];
  if(view==="home"){
    styles.unshift("agent-cards","source-registry");
    styles.push("overview-filter","board-datasets","project-usage","overview-grid");
  }
  if(view==="reflect")styles.unshift("reflection-discovery");
  if(view==="protection")styles.unshift("compute","vault","source-registry");
  const styled=styleView(root,styles);
  if(view==="reflect"){
    // Old comparison links must use the same scoped search as a fresh visit.
    if(q.has("mode")){
      q.delete("mode");
      history.replaceState(history.state,"","?"+q+location.hash);
    }
    discovery(host,{root,signal,h,box,button,label,board,directory},q,state.discovery);
    if(q.has("search"))styled.then(()=>{
      if(!signal.aborted&&!root.activeElement)root.querySelector(".rfQuery")?.focus({preventScroll:true});
    });
    return;
  }
  if(view==="home")host.classList.add("overview");
  if(view==="protection")return managementView(host,q,signal);
  let kind=state.kind==="child"?"child":"main",date=state.date||"";
  let controller,projects=[],nodes=[],main=[],delegates=[];
  const restoreScroll=()=>{
    const top=state.scroll;
    if(!top)return;
    state.scroll=0;
    requestAnimationFrame(()=>{if(!signal.aborted)window.scrollTo(0,top);});
  };
  const remember=anchor=>{
    const value={via:q.get("via")||state.via,usage:state.usage,volume:state.volume,agent:filters.agent,range:filters.range,kind,date,projectList:state.projectList,comparison:state.comparison,calendar:state.calendar,activityOpen:state.activityOpen,clientActivity:{selected:state.clientActivity?.selected,open:state.clientActivity?.open},scroll:window.scrollY};
    history.replaceState({workspace:value},"");
    if(anchor)rememberOrigin(anchor,view,value);
    try{
      sessionStorage.setItem(stateKey,JSON.stringify(value));
    }catch{}
  };
  signal.addEventListener("abort",()=>controller?.abort());
  window.addEventListener("pd:leavingBoard",()=>remember(null),{signal});
  root.addEventListener("click",e=>{const a=e.target.closest("a");if(a&&!a.hasAttribute("data-filter-client")&&!a.classList.contains("globalReturn"))remember(a);},true);
  window.addEventListener("pageshow",e=>{
    if(e.persisted&&!analysis)draw();
  },{signal});
  const notice=h("p","notice");
  notice.setAttribute("role","status");
  let directoryRead,directoryFailed=false,indexMissing=false;
  function applyScope(patch,focus,snapshot){
    const previous=focus&&host.querySelector(focus);
    const anchor=previous?.closest(".historyModules>section");
    const reading=anchor||[...host.querySelectorAll(".historyModules>section:not([hidden])")].find(
      node=>node.getBoundingClientRect().bottom>host.querySelector(".boardIndex").getBoundingClientRect().bottom);
    const y=window.scrollY,top=reading?.getBoundingClientRect().top;
    Object.assign(filters,patch);
    state.calendar={...state.calendar,selected:"",offset:0,scope:filters.agent,
      trend:{...state.calendar?.trend,day:""}};
    history.replaceState(history.state,"",scopeURL(filters));
    controller.abort();
    controller=new AbortController();
    draw(snapshot);
    const next=focus&&host.querySelector(focus);
    const target=reading&&root.getElementById(reading.id);
    window.scrollTo(0,target&&(anchor||y>top)?y+target.getBoundingClientRect().top-top:y);
    (next||host.querySelector(".scopeAgent"))?.focus({preventScroll:true});
  }
  function draw(snapshotData,initialRead){
    const search=link(entryLabel(null,"M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0ZM15 15l6 6"),board("reflect",{search:1}),"findLink");
    search.title=uiText("反射搜索");
    search.setAttribute("aria-label",search.title);
    const actions=box("utilities",search,button(uiText("↻ 刷新"),load));
    const title=box("pageTitle",box("pageLabel",h("h2","",view==="home"?uiText("本机总览"):uiText("我的项目"))),actions);
    if(view==="projects"){
      const back=returnLink(state.via?new URLSearchParams({via:state.via}):q);
      if(back)actions.prepend(back);
    }else{
      actions.firstChild.title=uiText("反射搜索（快捷键 /）");
      actions.firstChild.setAttribute("aria-keyshortcuts","/");
    }
    host.replaceChildren(title,notice);
    if(!analysis&&directoryRead&&!directoryFailed){
      actions.append(dataButton(()=>({title:heading,tables:inputs(directoryRead,Object.keys(directoryRead.frames)),
        note:uiText("未归档的 Codex 目录统计。会话标题和搜索结果来自目录文档。")}),host));
    }
    if(analysis){
      const parent=originFor(q.get("via"));
      if(parent?.view==="protection")actions.prepend(returnLink(q));
      const codex=!filters.agent||filters.agent==="codex";
      const selection=filters.range?scopedDirectory(projects,filters.range):{projects,nodes};
      if(filters.agent)host.dataset.client=filters.agent;
      else delete host.dataset.client;
      host.append(historyPanel({h,box,label,link,button,board},filters.agent,controller.signal,{
        snapshotData,filters,applyScope,initialRead,
        onEmpty:!nodes.length&&(!directoryFailed||indexMissing)?()=>{
          const slot=box("sr",quickRegistration({h,box,button},registerFromHome));
          slot.dataset.historyControl="";
          title.firstChild.append(slot);
        }:null,
        toolbar:title,project:projectActivity(),directory:directoryFailed?null:projects.filter(p=>!p.missing).length,
        usageBoard:picker=>projectUsage({h,box,button,label,link,board,projectURL,sessionURL},
          {picker,projects,directoryRead:directoryFailed?null:directoryRead,selection,filters,signal:controller.signal,
            state:state.usage??={},volumeState:state.volume??={},retry:load}),
        directoryRows:directoryFailed||!codex?null:selection.nodes,directoryRead:directoryFailed?null:directoryRead,sessionURL,
        hasDay:target=>nodes.some(s=>s.creation?.day===target),
        calendarState:(state.calendar??={}),comparison:state.comparison,onComparison:value=>{state.comparison=value;},onReady:restoreScroll
      }));
      return;
    }
    const missing=projects.filter(p=>p.missing);
    if(missing.length)host.append(box("warning",missing.length+uiText(" 个项目目录不可用。以下仅统计已读取的记录。"),button(uiText("重试"),load)));
    if(view==="projects"){
      state.projectList??={filter:state.filter||"",limit:state.limit||12,sort:state.sort};
      projectDirectory({host,h,box,button,link,label,entryLabel,selector,empty,time,day,projectURL,sessionURL,load,notice},projects,state.projectList);
    }
  }
  async function load(){
    controller?.abort();
    const request=controller=new AbortController();
    directoryFailed=false;indexMissing=false;
    // History is independent of the project index. Start both on this visit,
    // then hand off the same promise to the history panel, including retries.
    const initialRead=analysis?readHistory(request.signal):null;
    initialRead?.catch(()=>{}); // The directory may still be pending or aborted.
    const text=h("p","loading",analysis?uiText("正在读取本机总览…"):uiText("正在读取项目目录…"));text.setAttribute("role","status");
    host.replaceChildren(text);
    try{
      const result=await directory(request.signal,{
        withModels:view==="projects",withUsage:analysis,
        withDates:analysis
      });
      if(request.signal.aborted)return;
      ({projects,nodes,main,delegates,directoryRead}=result);
      draw(null,initialRead);
      if(!analysis)restoreScroll();
    }catch(error){
      if(request.signal.aborted)return;
      indexMissing=error.code==="codex_index_missing";
      if(analysis){
        directoryFailed=true;projects=[];nodes=[];main=[];delegates=[];
        draw(null,initialRead);return;
      }
      const guidance=indexMissing
        ?uiText("尚未找到 Codex 会话索引。首次使用时，请先在 Codex 创建一次对话。如果已有记录，请检查服务的 CODEX_HOME 设置。")
        :uiText("无法读取 Codex 目录。请检查本机服务和会话索引。");
      host.replaceChildren(box("empty",guidance,button(uiText("重新读取"),load)));
    }
  }
  const empty=(msg,action)=>box("empty",msg,action);
  function stats(inCard=false){
    const available=projects.filter(p=>!p.missing);
    const sum=key=>available.reduce((n,p)=>n+p.summary[key],0);
    const entries=[
      [uiText("项目"),available.length,board("projects"),"M2 6Q2 4 4 4H9L12 7H20Q22 7 22 9V18Q22 20 20 20H4Q2 20 2 18Z"],
      [uiText("主会话"),sum("main"),board("reflect",{kind:"main"}),"M6 4H18Q22 4 22 8V14Q22 18 18 18H10L5 21V18Q2 18 2 14V8Q2 4 6 4ZM7 10H17M7 14H13"],
      [uiText("子 Agent"),sum("children"),board("reflect",{kind:"child"}),"M9 3H15V9H9ZM3 15H9V21H3ZM15 15H21V21H15ZM12 9V12M6 15V12H18V15"],
      [uiText("跨目录委派"),sum("outside"),board("reflect",{kind:"outside"}),"M3 3H10V10H3ZM14 14H21V21H14ZM6 10V15Q6 18 9 18H14M18 14V9Q18 6 15 6H10"]
    ];
    const group=box(inCard?"cardProjects":"metrics",entries.map(([title,n,href,path])=>
      link([inCard?label(title):entryLabel(title,path),h("strong","",format(n))],href,inCard?"projectFigure":"metric")));
    bindDatasets(group,()=>({title:uiText("项目统计"),tables:inputs(directoryRead,["project_summary"])}));
    return group;
  }
  const bar=(pct,cls="")=>{
    const span=h("i",cls);span.style.width=pct+"%";return span;
  };
  function projectActivity(){
    const context=state.clientActivity??={};
    context.options=projects.filter(p=>!p.missing).map(({id,name})=>({id,name}));
    if(directoryFailed)return {context,stats:box("warning",indexMissing?uiText("尚未找到 Codex 会话索引。"):uiText("Codex 项目目录不可用。"),button(uiText("重试"),load))};
    const counts=stats(true);
    const signal=controller.signal;
    const archive=box("archiveNumbers");
    archive.setAttribute("role","status");
    counts.append(label(uiText("未归档")),label(uiText("含归档")),archive);
    let archiveRequested=false;
    async function compare(){
      if(archiveRequested||signal.aborted)return;
      archive.replaceChildren(label(uiText("正在读取…")));
      archiveRequested=true;
      try{
        let params={archived:1};
        const totals=[0,0,0,0],allRows=[];
        let first;
        do{
          const response=await queryDataset("project_summary",params,signal);
          first??=response;
          const {rows,next_offset:next}=response.data;
          allRows.push(...rows);
          for(const row of rows){
            if(row.main==null)continue;
            totals[0]++;
            totals[1]+=row.main;
            totals[2]+=row.children;
            totals[3]+=row.outside;
          }
          if(next==null)break;
          if(next<=(params.offset||0)||!response.meta.snapshot)throw Error(uiText("分页无效"));
          params={archived:1,offset:next,snapshot:response.meta.snapshot};
        }while(true);
        archive.replaceChildren(...totals.map(n=>h("strong","",format(n))));
        bindDatasets(archive,()=>({title:uiText("含归档的项目统计"),tables:[{name:"project_summary",params:{archived:1},where:{},meta:first.meta,frame:{...first.data,rows:allRows}}]}));
      }catch{
        archiveRequested=false;
        if(!signal.aborted)archive.replaceChildren(button(uiText("读取失败，重试"),compare));
      }
    }
    const missing=projects.filter(p=>p.missing).length;
    if(missing)counts.append(box("warning",missing+uiText(" 个目录未读取，仅计可读项目。"),button(uiText("重试"),load)));
    const activity=box("cardActivity",box("line",h("h3","",uiText("Codex · 项目动态")),label(uiText("仅未归档会话"))));
    bindDatasets(activity,()=>({title:uiText("项目动态"),tables:[{name:"directory",document:true},...inputs(directoryRead,["project_summary"])]}));
    activity.id="codexActivity";
    activity.hidden=!state.activityOpen;
    const recent=box("recent"),list=box("activity"),chart=box("chart"),rank=box("rank");
    activity.append(box("columns",chart,rank),recent);
    function distribution(){
      const days=Array.from({length:14},(_,i)=>{
        const d=new Date();d.setDate(d.getDate()-13+i);return day(d);
      });
      if(date&&!days.includes(date))date="";
      const rows=kind==="child"?delegates:main;
      const totals=new Map();
      for(const n of rows)if(n.updated){
        const d=day(n.updated);
        totals.set(d,(totals.get(d)||0)+1);
      }
      const counts=days.map(d=>totals.get(d)||0);
      const max=Math.max(1,...counts);
      const toggle=box("segmented",...[["main",uiText("主会话")],["child",uiText("子 Agent")]].map(([id,text])=>{
        const b=button(text,()=>{kind=id;distribution();chart.querySelector('[aria-pressed=true]').focus({preventScroll:true});},"segment");
        b.setAttribute("aria-pressed",String(kind===id));return b;
      }));
      const readout=h("output","readout");
      const plot=box("bars");
      const show=i=>{
        readout.textContent=i<0?uiText("近 14 天共 ")+counts.reduce((a,b)=>a+b,0)+uiText(" 条"):
          (days[i]===date?uiText("已选 "):uiText("预览 "))+days[i]+"  ·  "+counts[i]+uiText(" 条");
        [...plot.children].forEach((b,k)=>b.classList.toggle("aim",k===i));
      };
      for(const [i,d] of days.entries()){
        const column=h("i","column",h("span","tally",counts[i]));column.style.height=100*counts[i]/max+"%";
        const b=button([box("stem",column),h("span","day",i===13?uiText("今"):d.slice(-2))],()=>{
          date=date===d?"":d;distribution();
          chart.querySelectorAll(".bars button")[i].focus({preventScroll:true});
        },"bar");
        b.setAttribute("aria-label",d+" · "+counts[i]+uiText(" 条"));b.setAttribute("aria-pressed",String(d===date));
        b.onmouseenter=b.onfocus=()=>show(i);
        b.onkeydown=e=>{
          const step={ArrowRight:1,ArrowLeft:-1}[e.key];
          if(step){e.preventDefault();plot.children[i+step]?.focus();}
        };
        plot.append(b);
      }
      plot.onmouseleave=()=>show(days.indexOf(date));
      plot.onfocusout=()=>show(days.indexOf(date));
      show(days.indexOf(date));
      chart.replaceChildren(box("line",h("h3","",uiText("最近更新分布")),toggle),box("line chartLabel",label(days[0].slice(5)+" — "+days[13].slice(5)),readout),
        plot,label(uiText("每条记录只计最近一次更新。选择日期筛选下方列表。")));
      const filtered=rows.filter(n=>!date||n.updated&&day(n.updated)===date);
      const reset=button(uiText("清除日期"),()=>{date="";distribution();});
      recent.replaceChildren(box("line",h("h3","",date?uiText("最后更新于 ")+date+" · "+filtered.length+uiText(" 条"):uiText("最近更新")),...(date?[reset]:[]),
        link(date?uiText("查看当日记录"):kind==="child"?uiText("全部子 Agent"):uiText("全部主会话"),board("reflect",{kind,...date?{day:date}:{}}))),list);
      list.replaceChildren(...filtered.slice(0,5).map(s=>sessionRow(s)));
      if(!filtered.length)list.append(empty(uiText("这个范围没有更新记录。")));
    }
    distribution();
    projectRanking(rank);
    return {context,directoryRead,stats:counts,activity,onOpen:value=>{state.activityOpen=value;if(value)compare();}};
  }
  function projectRanking(rank){
    bindDatasets(rank,()=>({title:uiText("项目分布"),tables:inputs(directoryRead,["project_summary"])}));
    const top=projects.filter(p=>!p.missing).sort((a,b)=>b.count-a.count).slice(0,5);
    rank.append(box("line",h("h3","",uiText("项目分布")),link(uiText("全部项目"),board("projects"))));
    rank.append(label(uiText("Codex · 按未归档主会话数排序")));
    for(const p of top)rank.append(link([h("span","clip",p.name),box("track",bar(100*p.count/Math.max(1,top[0].count))),h("strong","",p.count)],projectURL(p.id),"rankRow"));
    if(!top.length)rank.append(empty(uiText("尚无项目记录")));
  }
  function sessionRow(s){
    const name=link([box("identity",h("strong","clip",s.name),label([s.project.name,s.parent?uiText("子 Agent"):uiText("主会话"),s.outside?uiText("跨目录"):"",s.model].filter(Boolean).join("  ·  "))),
      h("time","",time(s.updated))],sessionURL(s),"sessionLink");
    name.title=s.name+" / "+s.project.name;
    return box("sessionRow",name);
  }
  function selector(title,pairs,current,change){
    const s=h("select","selector");
    for(const [id,name] of pairs)s.add(new Option(name,id));
    s.setAttribute("aria-label",title);s.value=current;
    s.onchange=()=>change(s.value);return s;
  }
  document.addEventListener("keydown",e=>{
    if(root.querySelector("dialog[open]")||e.key!=="/"||e.metaKey||e.ctrlKey||e.altKey||["INPUT","SELECT","TEXTAREA"].includes(root.activeElement?.tagName))return;
    e.preventDefault();
    const input=root.querySelector(".search");
    if(input)input.focus();else host.querySelector(".findLink")?.click();
  },{signal});
  load();
}

// Keep the secondary navigation and styles mounted while a management read is in flight.
function managementView(host,initial,lifetime){
  const tabs={catalog:uiText("数据目录"),sources:uiText("数据源"),files:uiText("原始文件"),backup:uiText("备份与恢复"),boards:uiText("派生集与看板"),interface:uiText("数据接口")};
  const nav=h("nav","dmNav");
  nav.setAttribute("aria-label",uiText("数据管理"));
  const links=Object.entries(tabs).filter(([key])=>key!=="files").map(([key,name])=>{
    const a=link(name,"","");a.dataset.tab=key;return a;
  });
  const lineage=button(uiText("近期查询血缘"),()=>window.dispatchEvent(new CustomEvent("pd:open-lineage")),"dmLineage");
  lineage.setAttribute("aria-haspopup","dialog");
  nav.append(...links,lineage);
  const path=box("locationRow");
  host.append(path,nav);
  let current;
  const catalogState={};
  lifetime.addEventListener("abort",()=>current.abort());
  function change(q){
    current?.abort();
    current=new AbortController();
    const {signal}=current;
    const tab=q.get("tab")||"backup",via=q.get("via");
    const active=Object.hasOwn(tabs,tab)?tab:"catalog";
    const client=q.get(active==="interface"?"backAgent":"agent");
    const selected=["codex","dsh","cursor"].includes(client)?client:"cursor";
    const sourceParams=new URLSearchParams({backTab:active});
    if(client||active==="backup")sourceParams.set("backAgent",selected);
    if(via)sourceParams.set("via",via);
    const localBoard=(view,extra)=>board(view,{...extra,...(view==="protection"&&via?{via}:{})});
    for(const a of links){
      const key=a.dataset.tab;
      a.href=key==="interface"?"datasets.html?"+sourceParams:localBoard("protection",{tab:key,...(client?{agent:selected}:{})});
      if(active==="files"&&key==="sources"){
        a.setAttribute("aria-current","location");
        a.onclick=null;
      }else if(key===active){
        a.href=location.href;
        a.onclick=e=>{if(!e.metaKey&&!e.ctrlKey&&!e.shiftKey&&!e.altKey)e.preventDefault();};
        a.setAttribute("aria-current","page");
      }else{a.removeAttribute("aria-current");a.onclick=null;}
    }
    document.title=tabs[active]+uiText(" · 数据管理 · Agent Reflect");
    document.getElementById("dataKind").textContent=uiText("来源只读 · 本机归档");
    const dataBack=link("","","");
    dataBack.id="dataBack";
    const trail=crumbs([uiText("数据管理")],...(active==="files"?[[uiText("数据源"),localBoard("protection",{tab:"sources"})]]:[]),[tabs[active]],...(active==="backup"&&q.has("legacy")?[[uiText("旧版会话快照")],[agentNames[selected]]]:[]));
    path.replaceChildren(trail,box("line",active==="interface"?dataBack:null,returnLink(q)));
    const panel=box("dmPanel");
    nav.nextElementSibling?.remove();
    host.append(panel);
    const kit={h,box,label,button,signal,catalogState,board:localBoard,link:(text,href,cls)=>{
      const a=link(text,href,cls);
      if(href.startsWith("datasets.html")){
        const target=new URL(a.href);
        for(const [name,value] of sourceParams)target.searchParams.set(name,value);
        a.href=target;
      }
      return a;
    }};
    if(active==="sources"){
      document.getElementById("dataKind").textContent=uiText("本机配置 · 原始记录只读");
      sourceRegistry(panel,{...kit,quickStart:registeringFromHome});
    }else if(active==="interface"){
      document.title=uiText("数据接口 · Agent Reflect");
      document.getElementById("dataKind").textContent=uiText("本机只读 · 数据接口");
      mountDatasets(panel.attachShadow({mode:"open"}),signal,dataBack);
    }else if(active==="backup"){
      const legacy=()=>protection(panel,kit,selected);
      if(q.has("legacy")||(!q.has("tab")&&q.has("agent")))legacy();
      else sourceRegistry(panel,kit,legacy);
    }
    else management(panel,kit,active,q);
    panel.addEventListener("click",e=>{
      const a=e.target.closest(".vaultHeading a");
      if(a)rememberOrigin(a,"protection",{agent:selected,via:q.get("via")});
    },true);
  }
  change(initial);
  return change;
}
