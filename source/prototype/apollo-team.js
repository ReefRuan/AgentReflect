import {installNavigation,styleView} from "./navigation.js";
import {installDatasetMenu} from "./board-datasets.js";
import {dataButton,inputs,inspectPanel} from "./board-data.js";
import {readConfig} from "./recipes.js";
import {agentBoards,queryDataset} from "./dataset-client.js";
import {projectHome} from "./apollo-project.js";
import {platformNav,workspace} from "./workspace.js";
// Only replace the view. Global controls, chrome, and the skin picker live for the document.
let lifetime,changeDataTab;
const views=["team","home","projects","sessions","reflect","protection"];
function render(from){
  const route=new URL(location.href);
  const legacy=route.searchParams.get("view");
  if(legacy==="agents"||legacy==="sessions"){
    route.searchParams.set("view",legacy==="agents"?"home":"reflect");
    if(legacy==="sessions")route.searchParams.set("search","1");
    history.replaceState(history.state,"",route);
  }
  const requested=route.searchParams.get("view");
  const view=views.includes(requested)?requested:"home";
  document.querySelectorAll("body > dialog[open]").forEach(d=>d.close());
  if(view==="protection"&&changeDataTab){
    changeDataTab(route.searchParams);
    return;
  }
  lifetime?.abort();
  lifetime=new AbortController();
  changeDataTab=null;
  const previous=document.getElementById("teamView");
  const mount=document.createElement("section");
  mount.id="teamView";
  previous.replaceWith(mount);
  start(mount,view,lifetime.signal,from);
}

async function initialView(){
  if(document.querySelector('meta[name="source-management"][content="off"]'))return;
  const initial=location.href;
  if(location.hash||(location.search&&location.search!=="?view=home"))return;
  const timeout=new AbortController();
  const timer=setTimeout(()=>timeout.abort(),1500);
  try{
    if(readConfig().boards.length||(await agentBoards(timeout.signal))?.boards?.length)return;
    const response=await fetch("/api/v1/local/sources",{
      method:"POST",signal:timeout.signal,headers:{"Content-Type":"application/json","X-AR-Action":"sources"},
      body:JSON.stringify({action:"landing"})
    });
    if(!response.ok||!(await response.json()).no_active_sources)return;
    if(location.href===initial)history.replaceState(history.state,"","?view=protection&tab=sources");
  }catch{
    // Keep the original route when the management API or board list is unavailable.
  }finally{clearTimeout(timer);}
}
await initialView();
installNavigation(render,views);
render();

function start(mount,view,signal,previous) {
const globalView=view!=="team";
const root=mount.attachShadow({mode:"open"});
installDatasetMenu(root,signal,panel=>inspectPanel(panel,{sources:true}));
const $ = selector => root.querySelector(selector);
document.body.classList.add("teamMode");

platformNav(view);
document.title="协作观测 · Apollo / Agent Reflect";
mount.hidden=false;
if(globalView){
  mount.setAttribute("aria-label","跨项目工作区");
  changeDataTab=workspace(root,view,signal);
  return;
}
document.getElementById("dataKind").textContent="项目工单 · 只读";
mount.setAttribute("aria-label","协作观测");
styleView(root,["apollo-team","apollo-project","navigation","apollo-brief","apollo-atlas","project-boards",
  "workstations","collaboration","capability-preview","segment","compute","lineage"]);
root.innerHTML=`
  <div id="project" aria-live="polite">正在读取 Codex 项目…</div>
  <div id="work" hidden>
  <div id="notice" role="alert" hidden></div>
  <div class="toolbar">
    <select id="tasks" aria-label="选择项目任务"></select>
    <button id="openDirectory">行动者与能力</button>
    <button id="copy" disabled>复制最新工单交接</button>
  </div>
  <div id="stats" class="metrics"></div>
  <section id="workspace" aria-busy="true">正在读取项目任务…</section>
  <div class="refresh"><span id="status" role="status">连接中</span>
    <button id="auto" aria-pressed="false">自动刷新</button>
    <button id="refresh" aria-label="刷新快照">↻ 刷新</button>
  </div>
  </div>
  <dialog id="dialog"><form method="dialog"><h2 id="dialogTitle"></h2><button aria-label="关闭">×</button></form><div id="dialogBody"></div></dialog>
  <div id="toast" role="status" hidden></div>`;
const status = {ready:"待接手",working:"已认领",waiting:"等待中",blocked:"受阻",done:"已完成"};
const stages = {implement:"实现",verify:"复验",reflect:"复盘",baseline:"基线",change:"改动",done:"完成"};
const actions = {claim:"认领",advance:"交付",handoff:"交接",reflect:"完成复盘",block:"报告阻塞",release:"释放",rework:"退回返工"};
const names = {delivery:"开发交付",verification:"独立复验",observation:"观测",comparison:"对照实验",reflection:"反射复盘",interaction:"交互设计"};
const labels = ["修订证据","能力核验","候选记忆","工单说明"];
const legacyTabs=["事件证据","能力复盘","接手与记忆","工单"];
const fmt = new Intl.DateTimeFormat("zh-CN",{month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});
const date = iso => fmt.format(new Date(iso));
const clock = iso => date(iso).slice(-8);
const unique = xs => [...new Set(xs)];
const query = new URLSearchParams(location.search);
let data, task, rev, tab = Math.max(0,labels.indexOf(query.get("tab")),legacyTabs.indexOf(query.get("tab")));
let timer, loading = false, auto = false;
function el(tag,cls,...children) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  node.append(...children.flat(Infinity).filter(v=>v!=null));
  return node;
}
const box = (cls,...kids) => el("div",cls,...kids);
const note = value => el("p","muted",value);
const tag = value => el("span","tag",value);
const title = text => el("h3","",text);
function btn(label, run, cls="textLink") {
  const b = el("button",cls,label);
  b.type="button";
  b.addEventListener("click",run);
  return b;
}
function toast(msg) {
  clearTimeout(timer);
  $("#toast").textContent=msg;
  $("#toast").hidden=false;
  timer=setTimeout(()=>$("#toast").hidden=true,2400);
}
function modal(name,...nodes) {
  $("#dialogTitle").textContent=name;
  $("#dialogBody").replaceChildren(...nodes);
  $("#dialog").showModal();
}
async function copy(value) {
  try { await navigator.clipboard.writeText(value); toast("已复制到剪贴板"); }
  catch { modal("请手动复制",el("pre","",value)); }
}
function handoff(t) {
  const files=Object.entries(t.artifactStatus).map(([p,s])=>p+" · "+fileState(s));
  return [t.reflection.candidate,
    ...(t.prior||[]).map(p=>"前置交付 · "+p.id+" r"+p.rev+" · "+(p.evidence||"无记录")) ,
    t.next?null:"第一步 · 核对 "+t.issue+" 的目标、范围与验收条件。", "负责人 · "+(t.owner || "暂无"),
    "当前依赖与限制 · "+(t.waits.join("，")||"未记录"),
    "登记的写入范围 · "+t.writes.join("，"), ...files,
    "先核对现状 · python3 scripts/team.py show "+t.id,
    "工作约定 · docs/agents/coordination.md"].filter(Boolean).join("\n");
}
async function get(params={}) {
  if(params.task)return (await queryDataset("team",params,signal)).data;
  const {data,frames,meta}=await queryDataset("team",{include:"team_progress,team_events"},signal);
  return {...data,read:{frames,meta},progress:frames.team_progress.rows,activity:frames.team_events.rows};
}
async function reload(manual=false) {
  if(loading) return;
  loading=true;
  try {
    const next=await get();
    const priority=t=>t.state==="blocked"?0:t.state==="ready"&&t.stage==="verify"?1:
      t.state==="waiting"?2:t.state==="working"?3:t.state==="ready"?4:5;
    const stamp=t=>t.events.at(-1)?.time||"";
    next.tasks.sort((a,b)=>priority(a)-priority(b)||
      (a.state==="done"?-1:1)*stamp(a).localeCompare(stamp(b))||a.id.localeCompare(b.id));
    const changed=!data || JSON.stringify(next.tasks)!==JSON.stringify(data.tasks) ||
      JSON.stringify(next.catalog)!==JSON.stringify(data.catalog);
    data=next;
    $("#status").className="ok";
    $("#status").textContent=clock(data.observedAt)+" 更新";
    $("#notice").hidden=true;
    if(changed) {
      const id=query.get("task");
      task=data.tasks.find(t=>t.id===id);
      if(id && task?.id!==id) toast("未找到所选任务");
      if(task) {
        rev=Math.min(Number(query.get("rev"))||task.rev,task.rev);
        if(!Number.isInteger(rev)||rev<1) rev=task.rev;
        render();
      } else {
        taskOverview();
      }
      sidebar();
    }
    if(manual) toast("已刷新");
  } catch(err) {
    $("#status").className="";
    $("#status").textContent="刷新失败";
    $("#notice").textContent=err.message+(data?" · 保留上次成功的快照":"");
    $("#notice").hidden=false;
    if(!data) $("#workspace").textContent="检查本地工作台及工单后重试。";
  } finally {loading=false; $("#workspace").setAttribute("aria-busy","false");}
}
function taskOverview(){
  $("#copy").disabled=true;
  $("#copy").hidden=true;
  const brief=$('.pNav [data-panel="brief"]');
  if(brief){
    const dest=new URL(brief.href);
    dest.searchParams.delete("briefTask");brief.href=dest.href;
  }
  const rows=box("teamLedger");
  const pending=data.tasks.filter(t=>t.state!=="done");
  const group=(label,items)=>{
    if(!items.length)return;
    rows.append(box("teamColumns",title(label+" · "+items.length),note("状态"),note("工单负责人"),note("最近修订")));
    for(const t of items){
      const last=t.events.at(-1);
      const item=btn([box("",el("strong","",t.title),note(t.id)),el("span","",status[t.state]),
        el("span","",t.owner||"—"),el("time","",last?date(last.time):"暂无记录")],()=>chooseTask(t),"teamTask");
      rows.append(item);
    }
  };
  group("未完成",pending);
  group("已完成",data.tasks.filter(t=>t.state==="done"));
  $("#workspace").replaceChildren(data.tasks.length?rows:note("还没有登记工作流的任务。"));
}
function chooseTask(t) {
  task=t;tab=0;
  if(t){rev=t.rev;render();}
  else{
    for(const k of ["task","tab","rev"])query.delete(k);
    history.replaceState(null,"",location.pathname+"?"+query+location.hash);
    taskOverview();
  }
  sidebar();
}
function sidebar() {
  if(!$("#work .panelData"))$("#work .refresh").append(dataButton(()=>({
    title:"任务与交互",tables:inputs(data.read,["team_progress","team_events"]),
    note:"团队指标来自全部工单。任务说明和交接文本保留在工单文档中。"}),$("#work")));
  const select=$("#tasks");
  select.replaceChildren(new Option("全部工单",""),...data.tasks.map(t=>new Option((t.state==="ready"&&t.stage==="verify"?"待复验":status[t.state])+"　"+t.title+"　· "+(t.owner||t.id),t.id)));
  select.value=task?.id||"";
  select.onchange=()=>chooseTask(data.tasks.find(t=>t.id===select.value));
  const actors=unique(data.tasks.flatMap(t=>Object.keys(t.reflection.actors)));
  function measure(name,value,action) {
    return btn([el("span","",name),el("strong","",String(value))],action,"metric");
  }
  $("#stats").replaceChildren(
    measure("项目任务",data.progress.length,()=>{
      const search=el("input"); search.placeholder="查找任务或行动者"; search.type="search";
      const list=box("");
      search.oninput=()=>{
        const rows=data.tasks.filter(t=>[t.id,t.title,...Object.keys(t.reflection.actors)].join(" ").toLowerCase().includes(search.value.toLowerCase()));
        list.replaceChildren(...rows.map(t=>box("row",btn(t.id+" · "+t.title,()=>{
          $("#dialog").close(); chooseTask(t);
        }),note(status[t.state]+" · "+(t.owner||"暂无负责人")))));
        if(!rows.length) list.append(note("没有匹配项"));
      };
      search.oninput();modal("项目任务",search,list);
    }),
    measure("工单别名",actors.length,()=>modal("按工单别名查看",...actors.map(a=>box("row",btn(a+" ↗",()=>actorDetail(a,data.tasks.filter(t=>t.reflection.actors[a]))))))),
    measure("执行事件",data.activity.length,()=>{
      const events=[...data.activity].sort((a,b)=>b.time.localeCompare(a.time)||b.rev-a.rev);
      modal("执行事件 · 最近在前",...events.map(e=>box("row",btn(e.task+" · r"+e.rev+"　"+e.actor+" · "+actions[e.action],()=>{
        $("#dialog").close(); task=data.tasks.find(t=>t.id===e.task); rev=e.rev;tab=0; render(); sidebar();
      }),note(date(e.time)))));
    }),
    box("selection",el("span","","已完成 / 全部任务"),el("strong","",data.progress.filter(t=>t.state==="done").length+" / "+data.progress.length)));
}
function actorDetail(actor,group) {
  modal(actor,note("按工单别名汇总，同名不保证是同一个会话。"),
    ...group.map(t=>{
      const a=t.reflection.actors[actor];
      return box("row",title(t.id+" · "+t.title),note("申报 Skill · "+(a.skills.join("，")||"未知")),
        box("flex",a.revisions.map(n=>btn("r"+n,()=>{
          $("#dialog").close(); task=t; tab=1; rev=n; render(); sidebar();
        },"tag"))));
    }));
}
function directory(){
  modal("项目能力目录",note("以下为当前配置建议。查看各次申报和来源请进入具体事件。"),
    ...Object.entries(data.catalog.capabilities).map(([key,s])=>
      box("row",title((names[key]||key)+" / "+key),note(s.goal),box("flex",s.skills.map(tag)))),
    ...unique(data.tasks.flatMap(t=>Object.keys(t.reflection.actors))).map(a=>
      btn(a+" ↗",()=>actorDetail(a,data.tasks.filter(t=>t.reflection.actors[a])))));
}
const fileState = value=>({match:"一致",changed:"已变化",missing:"缺失"}[value]||"未知");
function pipeline(t,event) {
  const current=event?.stage||t.stage;
  const index=current==="done"?t.steps.length:t.steps.indexOf(current);
  return box("pipeline",t.steps.map((s,i)=>[i?el("i"):null,el("span",i<index?"past":i===index?"present":"",
    el("b","",i<index?"✓":String(i+1)),stages[s]||s)]));
}
function select(n) {
  if(!task?.events.length || n<1 || n>task.rev || n===rev) return;
  const keep=$("#chart")?.contains(root.activeElement);
  rev=n; render();
  if(keep) $("#chart")?.focus({preventScroll:true});
}
function revisionPicker(e) {
  const chart=el("input");
  chart.id="chart";chart.type="range";chart.min=1;chart.max=task.rev;chart.value=rev;
  chart.setAttribute("aria-label","选择证据版本");
  chart.setAttribute("aria-valuenow",rev);
  chart.setAttribute("aria-valuetext","r"+rev+" · "+e.actor+" · "+actions[e.action]);
  chart.onchange=()=>select(Number(chart.value));
  const dest=new URLSearchParams({view:"team",panel:"work",mode:"revisions",task:task.id,step:rev});
  for(const k of ["project","via","archived","dashboard"])if(query.has(k))dest.set(k,query.get(k));
  const replay=el("a","textLink","回放此工单");
  replay.href="?"+dest;
  return box("readout revisionPicker",el("b","mono","r"+rev+" / "+task.rev),chart,
    el("strong","",e.actor),actions[e.action]+" · "+stages[e.fromStage],el("time","mono",date(e.time)),replay);
}
function evidence(t,e) {
  const files=Object.entries(e.artifacts).map(([name,hash])=>{
    const current=[...t.events].reverse().find(item=>item.artifacts[name]);
    const state=current.artifacts[name]===hash?fileState(t.artifactStatus[name]):"已被后续交付替代";
    const row=box("row",el("code","",name),box("muted",state+" · "+hash.slice(0,12)));
    row.title=hash;return row;
  });
  const shared=t.events.slice(0,rev).filter(r=>e.writerRef && e.writerRef===r.writerRef && r.actor!==e.actor);
  return box("split",box("",title("本次记录"),el("p","",e.evidence||e.actor+" 认领了「"+stages[e.stage]+"」步骤，尚无本步交付结论。"),
    title("当时的下一步"),el("p","",e.next||"未记录下一步。"),
    files.length?[title("交付文件 · 与当前工作区比对"),files]:note("该事件没有附带交付文件。")),
    box("",title("写入来源"),el("p","mono",e.writerRef?"Codex · "+e.writerRef.slice(0,12):"未知 · 未记录来源"),
      e.sources.map((k,i)=>btn("查看来源 "+(i+1)+" 的调用证据 ↗",()=>{tab=1;render();root.querySelectorAll(".body button.outline")[i].click();})),
      e.writerRef&&!e.sources.length?note("目录未匹配到该来源。"):null,
      shared.length?box("hint","与 "+unique(shared.map(r=>r.actor)).join("、")+" 共用写入来源。行动者为工单申报，可能由他人代录。"):note("写入来源只标识记录来自哪个会话。"),
      title("事件位置"),note(t.log+" · r"+e.rev),
      btn("查看事件原文 ↗",()=>modal("事件 r"+rev,el("pre","",JSON.stringify(e,null,2))))));
}
function abilities(t,e) {
  const config=data.catalog.capabilities;
  const left=box("",title("本步选择的能力"),e.capabilities.map(c=>box("row",el("strong","",names[c]||c),
    note(config[c]?.goal||"当前目录没有这项能力"),box("flex",(config[c]?.skills||[]).map(tag)))),
    note("建议 Skill 来自当前目录，无法据此还原当时的完整配置。"),title("本次申报使用的 Skill"),
    e.reportedSkills?.length?box("flex",e.reportedSkills.map(tag)):note("没有申报记录，使用情况未知。"));
  const right=box("",title("写入会话专项复盘"),
    note("按需统计从本次认领至所选事件的工具与 MCP 记录。同一时间段可能包含其他工作。"),
    e.sources.length?null:box("hint","未匹配写入会话，无法核实调用情况。"));
  const out=box("");
  for(const [i,key] of e.sources.entries()) {
    right.append(btn("读取调用证据"+(e.sources.length>1?" "+(i+1):""),async()=>{
      out.textContent="正在检查…";
      try {
        const result=await get({task:t.id,rev:e.rev,source:key});
        out.replaceChildren(note(date(result.start)+" → "+date(result.end)+(result.partial?" · 覆盖不完整":"")));
        for(const [field,label] of [["references","Skill 路径线索"],["tools","工具调用"],["mcp","MCP 直接调用"]]) {
          out.append(title(label));
          const items=Object.entries(result[field]);
          if(!items.length) out.append(note("当前范围没有可识别的记录。"));
          for(const [name,v] of items) {
            const showRef=()=>modal(name,title("写入来源 · "+key.slice(0,12)),note("原始行 "+v.line+" · 指纹 "+v.stamp),note("核对首条匹配记录时，请在原始来源中按行号和指纹确认。"));
            out.append(box("row",btn(name+" ↗",showRef),v.calls?note(v.calls+" 次调用 · "+v.results+" 条结果 · 明确失败 "+v.failed+" 条"):null));
          }
        }
        out.append(note("路径出现不代表采用规则。间接调用可能无法分类，结果未标错也不能视为成功。"));
      } catch(error) {out.textContent=error.message;}
    },"outline"));
  }
  right.append(out);
  return box("split",left,right);
}
function reflection(t,e) {
  const body=box("",note("根据截至 r"+e.rev+" 的工单证据提取。无需唤醒原 Agent，不自动写入长期记忆。"));
  get({task:t.id,rev:e.rev}).then(payload=>{
    const r=payload.tasks[0].reflection;
    body.append(title("候选记忆 · r1–r"+e.rev),el("pre","",r.candidate),
      btn("复制候选记忆",()=>copy(r.candidate),"outline"),
      title("行动者与能力"),Object.entries(r.actors).map(([a,v])=>
        box("row",el("strong","",a),box("flex",v.revisions.map(n=>btn("r"+n,()=>select(n),"tag"))),
          note("申报使用 · "+(v.skills.join("，")||"未知")))));
  }).catch(error=>body.append(note(error.message)));
  return body;
}
function render() {
  const t=task,e=t.events[rev-1];
  query.set("task",t.id);query.set("tab",labels[tab]);
  if(rev===t.rev) query.delete("rev"); else query.set("rev",rev);
  query.set("view","team"); history.replaceState(null,"",location.pathname+"?"+query+location.hash);
  const head=box("articleHead",pipeline(t,e),el("span","muted","当前 · "+status[t.state]+(t.owner?" / "+t.owner:"")));
  const empty=box("empty",title(t.title),note(t.waits.length?"正在等待 "+t.waits.join("、"):"尚无执行事件 · 请先核对以下验收条件"),
    t.prior.map(p=>box("briefProof",title("前置交付 · "+p.title),el("p","",p.evidence||"暂无证据"),
      btn("查看前置任务 "+p.id,()=>chooseTask(data.tasks.find(r=>r.id===p.id))))));
  const tabs=box("tabbar",labels.map((label,n)=>{
    const b=btn(label,()=>{tab=n;render();$(".tabbar button[aria-pressed=true]").focus({preventScroll:true});},"");
    b.setAttribute("aria-pressed",String(n===tab));b.disabled=!e && n<3;
    return b;
  }));
  const body=tab===3||!e ? box("",title(t.issue),el("pre","",t.brief),title("执行记录"),note(t.log),
    title("当前所需能力"),box("flex",t.needs.map(c=>tag(names[c]||c)))) :
    [evidence,abilities,reflection][tab](t,e);
  if(!e) tabs.querySelectorAll("button").forEach((b,n)=>b.setAttribute("aria-pressed",String(n===3)));
  $("#workspace").replaceChildren(head,e?revisionPicker(e):empty,tabs,box("body",body));
  $("#copy").hidden=false;$("#copy").disabled=false;
  $("#copy").textContent="复制最新工单交接";
  const brief=$('.pNav [data-panel="brief"]');
  if(brief){
    const href=new URL(brief.href);
    href.searchParams.set("briefTask",t.id);brief.href=href.href;
  }
  if(typeof drawField==="function") drawField();
}
$("#refresh").onclick=()=>reload(true);
$("#openDirectory").onclick=directory;
$("#copy").onclick=()=>copy(handoff(task));
$("#auto").onclick=()=>{
  auto=!auto;
  $("#auto").setAttribute("aria-pressed",String(auto));
  toast(auto?"每 15 秒更新一次":"已暂停刷新");
  if(auto) reload();
};
const refreshTimer=setInterval(()=>{if(auto&&!document.hidden) reload();},15000);
signal.addEventListener("abort",()=>clearInterval(refreshTimer));

projectHome({root,signal,previous, el, box, btn, note, date, copy, status, stages, actions, onWork(){
  $("#work").hidden=false;
  reload();
}});

}
