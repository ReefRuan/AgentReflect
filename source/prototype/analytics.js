import {uiText,english} from "./locale.js";
import {agentNames,historyClients,storageKeys,storageNames} from "./client-names.js";
import {agentTrigger,agentFilterRow,filterHint,filterStrip,scopeURL,sliceDays,inside} from "./overview-filter.js";
import {bindDatasets} from "./board-datasets.js";
import {storageHistory} from "./observations.js";
import {levels,customShelf,layoutControls,boardPicker} from "./overview.js";
import {short,size} from "./usage-format.js";
import {dataButton,inputs,inspectPanel} from "./board-data.js";
import {historyCharts} from "./history-charts.js";
import {agentCards} from "./agent-cards.js";
import {queryDataset} from "./dataset-client.js";

export {agentNames};
const DAY=86400000;
const iso=t=>new Date(t).toISOString().slice(0,10);
const fmt=n=>n==null?uiText("未提供"):n.toLocaleString("zh-CN");
function sum(rows,key){
  const ns=rows.map(r=>r[key]).filter(Number.isFinite);
  return ns.length?ns.reduce((a,b)=>a+b,0):null;
}
function historyMonths(rows){
  const keys=rows.filter(r=>r.day).map(r=>r.day.slice(0,7)).sort();
  if(!keys.length)return [];
  const result=[],date=new Date(keys[0]+"-01T00:00:00Z");
  while(iso(date).slice(0,7)<=keys.at(-1)){
    result.push(iso(date).slice(0,7));date.setUTCMonth(date.getUTCMonth()+1);
  }
  return result;
}
const sourcesNote={
  codex:uiText("Codex 线程索引含归档。累计值按线程去重，磁盘计入压缩和解压日志。"),
  dsh:uiText("DSH 沿用项目口径，每个会话取最后一次有效的 totalTokens 快照，部分回复未提供用量。磁盘统计已识别的会话日志，保留压缩后的大小。"),
  workbuddy:uiText("统计本机保留的 WorkBuddy 会话，含自动任务。按请求去重累计日志中的 Token，不计上下文占用。磁盘统计会话数据库和关联日志。"),
  kimi:uiText("合并 Kimi 桌面端与 CLI 的本机会话，迁移记录去重，子 Agent 用量归入所属会话。磁盘统计状态文件和实际读取的日志。"),
  cursor:uiText("Cursor 统计 IDE、CLI 和已确认有数据的 ACP 库。仅有元数据的目录单列，不计为会话。磁盘计对话相关数据库记录与 CLI 文件，排除共享库其他数据。全零计数和上下文容量均不计为用量。")
};
export function readHistory(signal){
  const include="client_totals,daily_activity,client_periods,storage_usage,monthly_activity,daily_totals,history_totals";
  return queryDataset("analytics",{include},signal);
}

export function historyPanel({h,box,label,link,button,board},agent,signal,{toolbar,project,usageBoard,directory=null,directoryRead,directoryRows,sessionURL,hasDay,calendarState={},comparison,onComparison,onReady,onEmpty,
  filters,applyScope,snapshotData,initialRead}={}){
  const boardKey="pd.history.panels.v1";
  const {range:interval}=filters;
  const root=h("section","history",label(uiText("正在读取本机历史…")));
  root.setAttribute("aria-label",uiText("本机历史分析"));
  const deck=(sources=[],updated=Date.now(),all={sessions:0,known:0,tokens:null,active:0},bytes=null,response)=>agentCards(
    {h,box,label,link,button,board,fmt,short,size,agentNames},{sources,updated,all,bytes,signal,range:interval,response,enter:!snapshotData},project);
  let attempts=0,loading=false,retryTimer;
  signal.addEventListener("abort",()=>clearTimeout(retryTimer),{once:true});
  async function load(){
    if(signal.aborted||loading)return;
    loading=true;
    clearTimeout(retryTimer);
    try{
      toolbar?.querySelectorAll("[data-history-control]").forEach(node=>node.remove());
      const first=initialRead;
      initialRead=null;
      const {data,status,frames,meta}=snapshotData||await (first||readHistory(signal));
      if(signal.aborted)return;
      if(status===202&&attempts++<60){
        if(attempts===1)root.replaceChildren(label(uiText("正在整理本机会话，首次加载可能需要一点时间…")),deck());
        retryTimer=setTimeout(load,1000);
        return;
      }
      if(status===202)throw Error("index pending");
      render(data,frames,meta);
      const totals=frames.history_totals.rows[0];
      if(!agent&&!interval&&status===200&&
        data.sources.every(s=>s.state==="missing"||s.state==="ready")&&
        (totals.sessions===0||(totals.sessions==null&&data.sources.every(s=>s.state==="missing"))))onEmpty?.();
      onReady?.();
    }catch{
      if(!signal.aborted)root.replaceChildren(box("warning",uiText("无法加载历史统计。"),button(uiText("重试"),e=>{e.currentTarget.disabled=true;e.currentTarget.textContent=uiText("正在读取…");attempts=0;load();})),deck());
    }finally{loading=false;}
  }
  function render(data,raw,meta){
    const response={frames:raw,meta};
    const original={data,frames:raw,meta,status:200};
    const apply=(patch,focus)=>applyScope(patch,focus,original);
    const {strip,preview}=filterStrip({h,box,button,agentNames},filters,original,apply);
    const frames=sliceDays(raw,interval);
    const lastDay=interval?Date.parse(interval.toDay)-8*3600000:data.updated;
    const brush={apply,preview,scope:filters};
    // Agent cards are the selector. Keep all options visible while the other panels share one scope.
    const clients=frames=>frames.client_totals.rows.map(r=>{
      const id=r.agent;
      const days=frames.daily_activity.rows.filter(d=>d.agent===id);
      const storage=Object.fromEntries((frames.storage_usage?.rows||[]).filter(d=>d.agent===id).map(d=>[d.kind,d.bytes]));
      const periods=new Map((frames.client_periods?.rows||[]).filter(d=>d.agent===id).map(d=>[d.period,d]));
      return {...data.sources.find(s=>s.id===id),...r,id,days,storage,periods,active:r.active_days};
    });
    const available=clients(raw);
    const sources=(interval?clients(frames):available).filter(s=>!agent||s.id===agent);
    const rows=sources.flatMap(s=>s.days);
    const deckView=()=>deck(available,data.updated,raw.history_totals.rows[0],raw.history_totals.rows[0].bytes,response);
    root.addEventListener("click",event=>{
      const entry=event.target.closest("a[data-filter-client]");
      if(!entry||event.defaultPrevented||event.button||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;
      event.preventDefault();
      const id=entry.dataset.filterClient;
      apply({agent:agent===id?"":id},entry.matches(".cardName")?'.cardName[data-filter-client="'+id+'"]':".scopeAgent");
    },{signal});
    function markAgents(){
      for(const entry of root.querySelectorAll("a[data-filter-client]")){
        const id=entry.dataset.filterClient,active=id===agent;
        entry.setAttribute("aria-current",String(active));
        entry.setAttribute("aria-description",(active?uiText("取消"):agent?uiText("切换"):uiText("加入"))+uiText("筛选条件 · ")+agentNames[id]);
        entry.href=scopeURL({...filters,agent:active?"":id},board("home"));
      }
    }
    const live=sources.filter(s=>["ready","partial"].includes(s.state));
    function dayTarget(day,scope=""){
      if(scope&&scope!=="codex")return label(uiText("此客户端暂不支持按日打开会话"));
      const codex=live.find(s=>s.id==="codex");
      if(!codex)return label(uiText("Codex 历史不可用"));
      if(!codex.days.some(r=>r.day===day&&r.sessions))return label(uiText("当天没有已知的 Codex 新会话"));
      if(!directory)return label(uiText("暂无可检索的 Codex 目录"));
      if(!hasDay(day))return label(uiText("当天没有可查看的未归档 Codex 会话"));
      return link(uiText("查看当天新建的 Codex 会话（未归档，含子会话）"),board("reflect",{startedDay:day,kind:"all"}));
    }
    const age=Date.now()-data.updated;
    const updated=new Date(data.updated).toLocaleString("zh-CN",{timeZone:"Asia/Shanghai",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
    const info=label((interval?uiText("按北京时间的开始日期统计 · "):historyClients[agent]?uiText("本机会话汇总 · "):agent==="cursor"?uiText("仅提供历史汇总 · "):uiText("含已归档会话和子会话 · "))+(english?"Updated "+updated:updated+" 更新"));
    const menu=boardPicker({h,box,button});
    const picker=menu.querySelector(".panelPicker");
    info.dataset.historyControl="";
    toolbar.firstChild.append(info);
    root.replaceChildren();
    filterHint(root,signal);
    function clientCoverage(){
      const controls=h("details","scopeNote clientCoverage",h("summary","",uiText("客户端覆盖")));
      const priority={unavailable:0,missing:1,partial:2,ready:3};
      const ordered=[...sources].sort((a,b)=>priority[a.state]-priority[b.state]||
        Object.keys(agentNames).indexOf(a.id)-Object.keys(agentNames).indexOf(b.id));
      const body=h("tbody");
      const table=h("table","historyTable agentCoverage",h("thead","",h("tr","",
        ...[uiText("客户端"),uiText("记录状态"),uiText("项目目录"),interval?uiText("所选会话"):uiText("历史会话"),uiText("有开始日期"),uiText("有 Token 记录"),uiText("最近新建")].map(t=>h("th","",t)))),body);
      table.setAttribute("aria-label",uiText("客户端覆盖"));
      controls.append(dataButton(()=>({title:uiText("客户端覆盖"),tables:[...inputs(response,interval?["daily_activity"]:["client_totals","daily_activity"],{},{daily_activity:interval||{}}),
        ...directoryRead?inputs(directoryRead,["project_summary"]):[]]}),controls));
      for(const s of ordered){
        const known=live.includes(s)&&(s.sessions>0||s.state==="ready");
        const dated=s.days.filter(r=>r.day);
        const latest=dated.map(r=>r.day).sort().at(-1);
        const identity=agentTrigger(link(agentNames[s.id],board("home",{agent:s.id}),"sourceName"),s.id);
        const state={unavailable:uiText("不可读"),missing:uiText("未接入"),partial:uiText("部分记录"),ready:uiText("已读取")}[s.state];
        const project=s.id==="codex"?(directory==null?uiText("目录不可用"):directory+uiText(" 个项目")):s.id==="dsh"?uiText("按工作目录匹配"):uiText("未接入");
        const tr=h("tr","",h("th","",identity),h("td",s.state==="ready"?"":"coverageGap",state),h("td","",project),
          h("td","",known?fmt(s.sessions):"—"),h("td","",known?fmt(s.sessions-s.unknown_date):"—"),
          h("td","",known&&s.sessions?fmt(s.known)+" / "+fmt(s.sessions):"—"),h("td","",latest||"—"));
        agentFilterRow(tr,identity);
        body.append(tr);
      }
      controls.append(box("tableScroll",table),label(uiText("读取异常或记录不全的客户端排在前面。DSH 项目动态按需读取，最近新建时间仅统计日期已知的会话。")));
      return controls;
    }
    const summary=agent?sources[0]:frames.history_totals.rows[0];
    const all={...summary,active:summary?.active_days},bytes=summary?.bytes;
    const index=box("boardIndex",strip);
    index.dataset.metal="";
    if(!live.length){
      bindDatasets(root,()=>({title:uiText("来源读取状态"),tables:inputs(response,["client_totals"],{},agent?{client_totals:{agent}}:{})}));
      root.append(box("warning",uiText("未找到可读取的会话记录。请检查本机来源。")));
      toolbar.before(index);root.append(deckView());markAgents();
      menu.remove();return;
    }
    if(age>180000)root.append(box("warning",uiText("历史数据已超过 3 分钟未更新，请检查本机服务。")));
    const excluded=interval&&available.filter(s=>!agent||s.id===agent).reduce((n,s)=>n+(s.unknown_date||0),0);
    const acp=sources.find(s=>s.id==="cursor")?.acp;
    const {unknown_date:undated,peak_sessions:peak}=all;
    const tiles=box("facts");
    tiles.dataset.metal="";
    const gaps=[excluded?fmt(excluded)+uiText(" 条会话缺少开始日期，未计入所选时间"):null,undated?fmt(undated)+uiText(" 条会话缺少开始时间，仅计入总量"):null,
        acp?.metadataOnly?uiText("Cursor 另有 ")+acp.metadataOnly+uiText(" 个目录只有索引信息"):null,
        acp?.unreadable?acp.unreadable+uiText(" 个 ACP 库为空或不可读"):null].filter(Boolean);
    const totals=(title,storage=false)=>{
      const inRange=interval&&!storage;
      const name=inRange?(agent?"daily_activity":"daily_totals"):(agent?"client_totals":"history_totals");
      const where={...(inRange?interval:{}),...(agent?{agent}:{})};
      return {title,tables:inputs(response,[name],{},{[name]:where}),
        note:interval?uiText("按筛选期内的会话开始日汇总。磁盘占用取当前快照。"):undefined,
        explanation:gaps.join(" · "),coverageURL:gaps.length&&!historyClients[agent]?board("protection",{agent:agent||"cursor"}):null};
    };
    bindDatasets(tiles,()=>totals(agentNames[agent]||uiText("本机总览")));
    root.append(tiles);
    if(agent&&all.tokens==null)tiles.classList.add("noUsage");
    let sort=comparison?.sort||"sessions",descending=comparison?.descending??true,period=!interval&&[7,30,90].includes(comparison?.period)?comparison.period:0;
    let pinned=comparison?.pinned||"";
    const sourceBoard=h("section","sourceBoard"),calendar=h("section","calendar");
    const latest=directoryRows?.find(row=>!row.parent&&row.updated>0);
    const resume=latest?box("resumeWork",label(uiText("最近更新 · Codex")),
      link(latest.project.name,board("team",{project:latest.project.id}),"resumeProject clip"),
      h("span","","/"),link(latest.name,sessionURL(latest),"resumeSession clip")):null;
    if(resume)resume.title=uiText("未归档主会话 · ")+latest.project.name+" / "+latest.name;
    if(resume)root.append(box("line directoryTitle scopeRow",resume));
    const modules=box("historyModules");
    const comparisonTitle=agent?uiText("会话记录情况"):uiText("客户端对比");
    root.append(modules);
    const datesFor=client=>client?sources.find(s=>s.id===client).days:frames.daily_totals.rows;
    const scope=agent;
    const dayIndex=()=>new Map(datesFor(scope).filter(r=>r.day).map(r=>[r.day,r]));
    const {timeline,mix}=historyCharts({brush,h,box,button,label,link,agentNames,short,size,board,
      sourcePicker},live,lastDay,calendarState.trend??={},locateDay,
      dayIndex(),day=>inspectPanel(panelRead("trend",day)),scope);
    function sourcePicker(title,cls){
      const select=h("select",cls+" calendarSourcePicker");
      select.setAttribute("aria-label",title+uiText("来源"));
      select.title=uiText("调整全局 Agent 筛选");
      select.add(new Option(uiText("全部 Agent"),""));
      for(const s of available)select.add(new Option(agentNames[s.id],s.id));
      select.value=scope;
      select.onchange=()=>apply({agent:select.value},"."+cls);
      return select;
    }
    const usage=usageBoard(sourcePicker(uiText("项目用量"),"usageSource"));
    const registry=[
      ["agents",uiText("Agent 工作区"),deckView()],
      ["comparison",comparisonTitle,sourceBoard],
      ["calendar",uiText("活动日历"),calendar],
      ["trend",uiText("每日趋势"),timeline],
      ["projects",uiText("项目用量"),usage.panel],
      ["storage",uiText("磁盘构成"),storageBoard()],
      ["custom",uiText("自定义看板"),customShelf({h,box,link,label,board,button},signal,calendarState)]
    ];
    let hidden=new Set(["storage"]);
    try{
      const saved=JSON.parse(localStorage.getItem(boardKey));
      if(Array.isArray(saved)){
        hidden=new Set(saved);
        for(const old of ["monthly","weekly","mix","time","clock","recent"])hidden.delete(old);
      }
    }catch{}
    const checks=new Map(),anchors=new Map();
    let previousLevel;
    const marker=h("i","boardMarker");
    marker.setAttribute("aria-hidden","true");
    const rail=h("nav","boardRail",marker);
    rail.setAttribute("aria-label",uiText("总览看板"));
    toolbar.before(rail,index);
    const levelOf=key=>levels.find(([, ,ids])=>ids.includes(key))[0];
    toolbar.tabIndex=-1;toolbar.id="overview-summary";
    for(const [level,title,keys] of levels){
      if(level!=="global"&&!registry.some(([id])=>keys.includes(id)))continue;
      const control=button(title,()=>{
        let target=toolbar;
        if(level!=="global"){
          const rows=registry.filter(([id])=>keys.includes(id));
          const [id,,panel]=rows.find(([, ,node])=>!node.hidden)||rows[0];
          if(panel.hidden)toggle(id,true);
          target=panel;
        }
        travel(level,target);
      },"boardStop");
      control.dataset.level=level;
      control.title=level==="global"?uiText("回到本机总览"):uiText("查看本页的")+title+uiText("看板");
      control.setAttribute("aria-controls",level==="global"?toolbar.id:
        keys.filter(id=>registry.some(([key])=>key===id)).map(id=>id==="comparison"?id:"board-"+id).join(" "));
      anchors.set(level,control);
      rail.append(control);
    }
    const reduce=matchMedia("(prefers-reduced-motion: reduce)");
    let frame=0,highlight;
    function showMarker(key){
      const anchor=anchors.get(key);
      if(highlight!==anchor){
        highlight?.removeAttribute("aria-current");
        highlight=anchor;
        highlight?.setAttribute("aria-current","location");
      }
      marker.hidden=!anchor;
      if(!anchor)return;
      const y=anchor.offsetTop;
      if(marker.offsetWidth===0)marker.classList.remove("ready");
      marker.style.transform="translateY("+y+"px)";
      if(!marker.classList.contains("ready"))requestAnimationFrame(()=>marker.classList.add("ready"));
    }
    const markPosition=()=>{
      if(frame)return;
      const top=index.getBoundingClientRect().bottom+12;
      const shown=registry.filter(([, ,panel])=>!panel.hidden);
      const focused=shown.find(([, ,panel])=>panel.matches(":focus-within")&&panel.getBoundingClientRect().top>=top-18&&panel.getBoundingClientRect().top<innerHeight);
      const passedRows=shown.filter(([, ,panel])=>panel.getBoundingClientRect().top<=top);
      const passed=passedRows.find(([, ,panel])=>panel.offsetTop===passedRows.at(-1)[2].offsetTop);
      const bottom=scrollY>0&&scrollY+innerHeight>=document.documentElement.scrollHeight-2;
      const active=scrollY===0?null:focused||(bottom?shown.at(-1):passed);
      showMarker(active?levelOf(active[0]):"global");
    };
    function interrupt(){
      if(!frame)return;
      cancelAnimationFrame(frame);frame=0;markPosition();
    }
    for(const event of ["wheel","touchstart","keydown","pointerdown"])window.addEventListener(event,interrupt,{signal,passive:true});
    signal.addEventListener("abort",interrupt,{once:true});
    const sizes=new ResizeObserver(markPosition);
    sizes.observe(index);sizes.observe(rail);sizes.observe(modules);
    signal.addEventListener("abort",()=>sizes.disconnect(),{once:true});
    function travel(key,panel){
      interrupt();
      showMarker(key);
      const start=scrollY,limit=document.documentElement.scrollHeight-innerHeight;
      const goal=panel===toolbar?0:Math.min(limit,Math.max(0,start+panel.getBoundingClientRect().top-index.offsetHeight));
      const finish=()=>{
        frame=0;
        panel.focus({preventScroll:true});
        showMarker(key);
        if(!reduce.matches)panel.animate([{boxShadow:"inset 0 0 0 2px #f97533"},{boxShadow:"inset 0 0 0 2px transparent"}],{duration:520,easing:"ease-out"});
      };
      if(reduce.matches||Math.abs(goal-start)<2){window.scrollTo(0,goal);finish();return;}
      const time=performance.now();
      const step=now=>{
        const t=Math.min(1,Math.max(0,(now-time)/360));
        window.scrollTo(0,start+(goal-start)*(1-(1-t)**3));
        if(t<1)frame=requestAnimationFrame(step);else finish();
      };
      frame=requestAnimationFrame(step);
    }
    window.addEventListener("scroll",markPosition,{signal,passive:true});
    window.addEventListener("resize",markPosition,{signal});
    modules.addEventListener("focusin",markPosition,{signal});
    function toggle(id,show){
      if(show)hidden.delete(id);else hidden.add(id);
      checks.get(id).checked=show;
      requestAnimationFrame(markPosition);
      registry.find(([k])=>k===id)[2].hidden=!show;
      try{localStorage.setItem(boardKey,JSON.stringify([...hidden]));}catch{}
    }
    function panelRead(key,day){
      const client=key==="agents"?"":agent;
      const daily=client?["daily_activity"]:["daily_totals","daily_activity"];
      const title=registry.find(([k])=>k===key)?.[1]||uiText("看板");
      if(key==="projects")return usage.read();
      const tables={
        agents:["client_periods","client_totals","daily_activity","history_totals","storage_usage"],
        coverage:["client_totals","daily_activity","storage_usage"],trend:daily,calendar:daily,
        comparison:period?["client_periods","daily_activity","client_totals"]:["client_totals","monthly_activity"],
        storage:["storage_usage",agent?"client_totals":"history_totals"]
      };
      if(agent&&key==="comparison")tables.comparison=tables.coverage;
      if(interval&&key==="comparison")tables.comparison=[...daily,"storage_usage"];
      const names=tables[key]||[];
      const where={};
      if(client)for(const name of names)where[name]={agent:client};
      if(names.includes("client_periods"))where.client_periods={period:key==="agents"?14:period};
      const days=key==="trend"?(interval?366:calendarState.trend.span===90?90:30):key==="comparison"?period:key==="agents"?14:0;
      if(days){
        const end=Date.parse(iso((key==="trend"?lastDay:data.updated)+8*3600000));
        where.daily_activity={...where.daily_activity,fromDay:iso(end-(days-1)*DAY),toDay:iso(end)};
      }
      if(key==="calendar")where.daily_activity={...where.daily_activity,...calendarRange};
      if(interval&&key!=="agents"&&names.includes("daily_activity")){
        const current=where.daily_activity||{};
        where.daily_activity={...current,...interval};
        if(key==="calendar"||key==="trend"){
          if(current.fromDay>interval.fromDay)where.daily_activity.fromDay=current.fromDay;
          if(current.toDay<interval.toDay)where.daily_activity.toDay=current.toDay;
        }
      }
      if(names.includes("daily_totals")){
        where.daily_totals={...where.daily_activity};
        where.daily_activity.readable=true;
      }
      const result=inputs(response,names,{},where);
      if(key==="agents"&&directoryRead)result.push(...inputs(directoryRead,["project_summary"]));
      const focusDay=key==="calendar"?selected:key==="trend"?day||calendarState.trend.day:null;
      if(focusDay&&focusDay>=where.daily_activity.fromDay&&focusDay<=where.daily_activity.toDay){
        const exact=Object.fromEntries(names.map(name=>[name,{...where[name],fromDay:focusDay,toDay:focusDay}]));
        const token=(key==="calendar"?calendar.dataset.metric:calendarState.trend.metric)==="tokens";
        const record=datesFor(client).find(row=>row.day===focusDay);
        const recorded=record&&(token?record.tokens:record.sessions);
        const value=recorded!=null?fmt(recorded)+(token?" Token":uiText(" 条新会话")):
          record?uiText("用量未提供"):datesFor(client).some(r=>r.day&&r.day<=focusDay)?uiText("未见新增"):uiText("早于可读记录");
        const description=record?fmt(record.known)+" / "+fmt(record.sessions)+uiText(" 条会话有 Token 记录 · ")+(client?agentNames[client]:record.agents+uiText(" 个来源")):
          uiText("该日没有来源行，未填充用量");
        return {title,tables:result,focus:{label:focusDay,value,description,
          tables:inputs(response,names,{},exact)}};
      }
      return {title,tables:result,note:key==="comparison"&&period?
        uiText("近 ")+period+uiText(" 天按开始日期统计。日表按同一日期范围筛选，磁盘大小取当前快照。"):undefined};
    }
    for(const [key,title,panel] of registry){
      if(key!=="custom")bindDatasets(panel,target=>{
        const read=panelRead(key);
        const card=target.closest(".agentCard");
        if(key!=="agents")return read;
        const explanation=uiText("点击卡片筛选客户端。卡片展示全部历史和近 14 天变化。");
        if(!card)return {...read,explanation};
        const agent=card.dataset.agent;
        if(agent==="cloud")return null;
        const tables=read.tables.filter(t=>t.name!=="project_summary"||agent==="codex");
        for(const table of tables){
          if(table.frame?.fields.some(f=>f.name==="agent"))table.where={...table.where,agent};
        }
        return {title:agentNames[agent],tables,explanation};
      });
      panel.id=key==="comparison"?"comparison":"board-"+key;
      const level=levelOf(key);
      panel.dataset.level=level;
      if(level!==previousLevel)picker.append(h("h4","pickerGroup",levels.find(([id])=>id===level)[1]));
      previousLevel=level;
      const input=h("input");input.type="checkbox";input.checked=!hidden.has(key);
      input.onchange=()=>toggle(key,input.checked);
      checks.set(key,input);
      const jump=button(uiText("定位"),()=>{menu.open=false;toggle(key,true);travel(levelOf(key),panel);},"locateBoard");
      jump.setAttribute("aria-label",uiText("定位")+title);
      const row=box("pickerRow",h("label","",input,title));
      picker.append(row);
      row.append(jump);
      panel.hidden=!input.checked;panel.tabIndex=-1;
      modules.append(panel);
    }
    for(const anchor of anchors.values())sizes.observe(anchor);
    const up=button("",()=>{window.scrollTo({top:0,behavior:reduce.matches?"instant":"smooth"});tiles.querySelector("button")?.focus({preventScroll:true});},"boardTop");
    up.title=uiText("回到顶部");up.setAttribute("aria-label",up.title);
    rail.append(up);
    strip.append(layoutControls({box,button},modules));
    index.append(menu);
    requestAnimationFrame(markPosition);
    menu.onkeydown=e=>{if(e.key==="Escape"&&menu.open){e.preventDefault();menu.open=false;menu.firstChild.focus();}};
    document.addEventListener("click",e=>{if(menu.open&&!e.composedPath().includes(menu))menu.open=false;},{signal});
    menu.addEventListener("focusout",e=>{if(e.relatedTarget&&!menu.contains(e.relatedTarget))menu.open=false;});
    function reveal(id,key){
      const panel=registry.find(([k])=>k===id)[2];
      toggle(id,true);
      if(key&&!agent){sort=key;descending=true;if(id==="comparison")period=0;paintSources();}
      panel.focus({preventScroll:true});panel.scrollIntoView({block:"start"});
    }
    for(const [title,value,caption,key] of [
      [(interval?uiText("所选会话"):uiText("历史会话")),fmt(all.sessions),!agent?live.filter(s=>s.sessions).length+" / "+sources.length+uiText(" 个客户端有记录"):agentNames[agent]+" · "+(summary.state==="partial"?uiText("部分记录"):uiText("已读取")),"sessions"],
      [uiText("有新会话的天数"),fmt(all.active),peak==null?uiText("暂无已知日期的记录"):uiText("单日最多 ")+fmt(peak)+uiText(" 条"),null],
      [uiText("会话数据占用"),size(bytes),interval?uiText("当前快照 · 不随时间范围变化"):uiText("按已识别的会话记录统计"),"bytes"],
      [uiText("累计 Token"),short(all.tokens),all.sessions?english?fmt(all.known)+" of "+fmt(all.sessions)+" with token data":fmt(all.sessions)+" 条会话中，"+fmt(all.known)+" 条有 Token 记录":uiText("暂无会话"),"tokens"]
    ]){
      const tile=button([label(title),h("strong","",value),label(caption)],()=>reveal(key==="bytes"?"storage":key?"comparison":"calendar",key),"fact");
      bindDatasets(tile,()=>totals(title,key==="bytes"));
      if(key==="tokens"){
        tile.title=fmt(all.tokens);
        if(agent&&all.tokens==null){
          tile.classList.add("unknownUsage");
          tile.lastChild.textContent=uiText("客户端未提供可用的 Token 记录");
        }
      }
      {
        const target=key==="bytes"?uiText("磁盘构成"):!key?uiText("活动日历"):agent?uiText("会话记录情况"):uiText("客户端对比 · 按")+(key==="tokens"?uiText("累计 Token"):uiText("会话数"))+uiText("排序");
        tile.title=(tile.title?tile.title+" · ":"")+uiText("查看")+target;
        tile.setAttribute("aria-label",title+" "+value+" · "+caption+uiText("，查看")+target);
      }
      tiles.append(tile);
    }
    function meter(value,max,text){
      const fill=h("i");fill.style.width=(max&&value!=null?100*value/max:0)+"%";
      const el=h("span","meter",text,h("span","meterLine",fill));
      if(value==null)el.classList.add("unknown");
      return el;
    }
    function paintSources(){
      if(!agent)return paintComparison();
      const s=live[0];
      const state=s.state==="partial"?uiText("部分记录"):uiText("已读取");
      const dated=rows.filter(r=>r.day).map(r=>r.day).sort();
      const range=dated.length?dated[0]+uiText(" 至 ")+dated.at(-1):interval?uiText("所选时间暂无带日期的会话"):uiText("没有可确认的开始日期");
      const coverage=box("line",h("h3","",uiText("会话记录情况")),label(state+" · "+range));
      const note=h("p","coverageNote",sourcesNote[s.id]);
      const breakdown=box("sourceParts");
      for(const key of storageKeys(agent)){
        const n=s.storage?.[key];
        breakdown.append(box("",label(storageNames[key]),h("strong","",n==null?uiText("未读取"):size(n))));
      }
      const observed=acp?label("ACP · "+fmt(acp.databases)+uiText(" 个数据库，")+fmt(acp.metadataOnly)+uiText(" 个目录只有索引信息")):null;
      const measures=box("coverageMeasures");
      for(const [name,n] of [[uiText("有开始日期"),s.sessions-undated],[uiText("有 Token 记录"),s.known]]){
        const missing=s.sessions-n;
        measures.append(box("coverageMeasure",h("span","",name),meter(n,s.sessions,""),
          h("strong","",fmt(n)+uiText(" 条")),label(!s.sessions?uiText("暂无会话"):missing?uiText("缺 ")+fmt(missing)+uiText(" 条"):uiText("全部会话"))));
      }
      sourceBoard.replaceChildren(coverage,measures,breakdown,...(observed?[observed]:[]),note);
    }
    // The date filter scopes session cohorts only. Disk is a snapshot, never a period delta.
    function paintComparison(){
      const save=()=>onComparison?.({sort,descending,period,pinned});
      const end=Date.parse(iso(data.updated+8*3600000));
      const until=iso(end),start=period?iso(end-(period-1)*DAY):"";
      const dates=period?Array.from({length:period},(_,i)=>iso(end-(period-1-i)*DAY)):historyMonths(rows);
      if(!period||!dates.includes(pinned))pinned="";
      const clients=sources.map(s=>{
        const dated=s.days.filter(r=>r.day);
        const cohort=period?dated.filter(r=>r.day>=start&&r.day<=until):s.days;
        const series=period?cohort:frames.monthly_activity.rows.filter(r=>r.agent===s.id);
        const byDate=new Map(series.map(r=>[period?r.day:r.month,r.sessions]));
        const emptyPartial=s.state==="partial"&&!s.sessions;
        const measurable=live.includes(s)&&!emptyPartial;
        const values=period?s.periods.get(period):s;
        const hasDates=measurable&&(dated.length>0||!s.sessions);
        // A known quiet period can have zero starts. Missing aggregates stay unknown.
        const counted=measurable&&(!period||hasDates)&&values!=null;
        return {...s,...values,undated:s.unknown_date,hasDates,series:dates.map(d=>byDate.get(d)||0),
          missingPeriod:measurable&&!values,
          sessions:counted?values.sessions:null,active:hasDates?values?.active_days??null:null,
          tokens:counted?values.tokens:null,coverage:counted&&values.sessions?values.known/values.sessions:null,
          bytes:live.includes(s)&&!(emptyPartial&&!s.bytes)?s.bytes:null};
      });
      const max=Math.max(1,...clients.flatMap(s=>s.hasDates?s.series:[]));
      const count=sum(clients,"sessions"),space=sum(clients,"bytes");
      const share=(n,total)=>!total?"—":n>0&&100*n/total<0.1?"<0.1%":(100*n/total).toFixed(1)+"%";
      const range=box("segmented clientRange");
      range.setAttribute("role","group");range.setAttribute("aria-label",uiText("按会话开始时间对比"));
      for(const n of [0,90,30,7]){
        const item=button(n?uiText("近 ")+n+uiText(" 天"):uiText("全部历史"),()=>{
          if(period!==n)pinned="";
          period=n;paintSources();
          sourceBoard.querySelector('.clientRange [aria-pressed=true]').focus({preventScroll:true});
        },"segment");
        item.setAttribute("aria-pressed",String(period===n));range.append(item);
      }
      const title=h("h3","",comparisonTitle);
      sourceBoard.setAttribute("aria-label",comparisonTitle);
      const caption=interval?interval.fromDay+uiText(" 至 ")+interval.toDay+uiText(" · 按月比较新增"):period?start+uiText(" 至 ")+until+uiText(" 开始的会话"):uiText("全部会话 · 按月比较新增");
      const table=h("table","historyTable clientTable"),head=h("tr"),body=h("tbody");
      table.setAttribute("aria-label",comparisonTitle+" · "+caption);
      const readout=h("output","clientReadout");
      readout.setAttribute("aria-label",uiText("各客户端同期新增"));
      const tracks=[];
      if(!clients.some(s=>s.hasDates))pinned="";
      const fixed=box("fixedDay");
      const selectedIndex=()=>pinned?dates.indexOf(pinned):dates.length-1;
      let index=selectedIndex();
      function pin(value){
        pinned=value;
        save();
        fixed.replaceChildren();
        fixed.hidden=!pinned;
        if(pinned){
          fixed.append(h("strong","",uiText("已固定 ")+pinned),dayTarget(pinned),
            label(uiText("其他客户端仅有汇总")),
            button(uiText("取消固定"),()=>{tracks[0].focus({preventScroll:true});pin("");}));
        }
        for(const track of tracks)Array.from(track.children).forEach((bar,i)=>bar.classList.toggle("pinned",dates[i]===pinned));
        inspect(selectedIndex());
      }
      function inspect(i){
        index=i;
        for(const track of tracks){
          track.children[Number(track.dataset.index)]?.classList.remove("current");
          track.dataset.index=i;
          track.children[i]?.classList.add("current");
          track.setAttribute("aria-valuenow",i+1);
          track.setAttribute("aria-valuetext",dates[i]+uiText(" 新增 ")+track.children[i].dataset.count+uiText(" 条会话"));
        }
        readout.replaceChildren(h("strong","",dates[i]),label((pinned===dates[i]?uiText("已固定 · "):uiText("同期"))+(undated?uiText("已知新增"):uiText("新增会话"))),...clients.map(s=>
          h("span","readRow",agentNames[s.id]+" ",h("b","",s.hasDates?fmt(s.series[i]):s.undated?uiText("日期未知"):"—"))));
      }
      function trend(s){
        if(!s.hasDates||!dates.length)return "—";
        const track=box("clientTrend");
        track.tabIndex=0;track.setAttribute("role","slider");
        track.setAttribute("aria-label",agentNames[s.id]+uiText(" 新增会话，方向键查看各客户端同期数据"));
        track.setAttribute("aria-valuemin","1");track.setAttribute("aria-valuemax",dates.length);
        for(const n of s.series){
          const bar=h("i");bar.dataset.count=n;
          bar.style.setProperty("--level",100*n/max+"%");track.append(bar);
        }
        track.onpointermove=e=>{
          const rect=track.getBoundingClientRect();
          const next=Math.min(dates.length-1,Math.max(0,Math.floor((e.clientX-rect.left)/rect.width*dates.length)));
          if(next!==index)inspect(next);
        };
        track.onpointerleave=()=>inspect(selectedIndex());
        track.onblur=()=>inspect(selectedIndex());
        track.onclick=e=>{
          e.stopPropagation();track.focus({preventScroll:true});track.onpointermove(e);
          if(period)pin(dates[index]);
        };
        track.onkeydown=e=>{
          if(period&&["Enter"," ","Escape"].includes(e.key)){
            e.preventDefault();pin(e.key==="Escape"?"":dates[index]);return;
          }
          const next={ArrowLeft:index-1,ArrowRight:index+1,ArrowDown:index-1,ArrowUp:index+1,Home:0,End:dates.length-1}[e.key];
          if(next!==undefined){e.preventDefault();inspect(Math.max(0,Math.min(dates.length-1,next)));}
        };
        tracks.push(track);return track;
      }
      const cols=[["",uiText("客户端")],["sessions",period&&undated?uiText("已知新增"):uiText("会话数")],["active",uiText("新增天数")],["",period?uiText("每日新增"):uiText("每月新增")],
        ["tokens",uiText("累计 Token")],["coverage",uiText("有 Token 记录")],["bytes",uiText("当前占用")]];
      for(const [key,name] of cols){
        const th=h("th");th.scope="col";
        if(!key)th.append(name);
        else{
          th.append(button(name,()=>{
            descending=sort!==key||!descending;sort=key;paintSources();
            sourceBoard.querySelector("[aria-sort] button").focus({preventScroll:true});
          },"sortBy"));
          if(key==="coverage")th.querySelector("button").title=uiText("有 Token 记录的会话数 / 总会话数，按比例排序");
          if(sort===key)th.setAttribute("aria-sort",descending?"descending":"ascending");
        }
        head.append(th);
      }
      clients.sort((a,b)=>{
        if(a[sort]==null||b[sort]==null)return Number(a[sort]==null)-Number(b[sort]==null);
        return (descending?-1:1)*(a[sort]-b[sort]);
      });
      for(const s of clients){
        const status={missing:uiText("未接入"),unavailable:uiText("不可读"),partial:s.sessions==null?uiText("记录不全"):uiText("部分记录")}[s.state];
        const identity=link(h("strong","",agentNames[s.id]),board("home",{agent:s.id}),"sourceName");
        agentTrigger(identity,s.id);
        const name=h("th","",identity,status?label(status):null);name.scope="row";
        if(s.missingPeriod)name.append(label(uiText("缺少周期汇总")));
        if(period&&s.undated)name.append(label(fmt(s.undated)+uiText(" 条日期未知")));
        const sessions=s.sessions==null?"—":meter(s.sessions,count,
          box("clientCount",count?label(share(s.sessions,count)):null,h("span","",fmt(s.sessions))));
        const disk=s.bytes==null?"—":meter(s.bytes,space,size(s.bytes));
        const tr=h("tr","",name,h("td","",sessions),
          h("td","",s.active==null?"—":fmt(s.active)),h("td","",trend(s)),
          h("td","",s.sessions?fmt(s.tokens):"—"),
          h("td","",s.sessions?fmt(s.known)+" / "+fmt(s.sessions):"—"),h("td","",disk));
        agentFilterRow(tr,identity);
        body.append(tr);
      }
      table.append(h("thead","",head),body);
      fixed.hidden=true;
      if(tracks.length)pin(pinned);else{save();readout.textContent=uiText("没有可按日期比较的记录");}
      const detail=h("details","scopeNote",h("summary","",uiText("数据口径")),...sources.map(s=>h("p","",sourcesNote[s.id])),
        h("p","",uiText("按北京时间的会话开始日分组。无日期记录只进入全部历史的汇总。各行新增图共用刻度，空白表示未观测到新增。")),
        h("p","",uiText("「有 Token 记录」显示有记录的会话数 / 总会话数。缺少记录的会话不计入累计 Token。累计 Token 包含来源报告的缓存用量，不能据此推算账单。当前占用按可识别的逻辑字节统计，不含安装包。")));
      sourceBoard.replaceChildren(box("line",title,interval?label(uiText("跟随全局筛选")):box("utilities",label(uiText("对比时段")),range)),
        label(caption+uiText(" · 北京时间")+(period&&undated?uiText(" · 占比仅计可确定日期的会话"):"")+uiText(" · Token 按整段会话累计 · 磁盘为当前快照")),
        box("comparisonBody",box("tableScroll",table),readout),
        box("line clientFoot",label(uiText("选择客户端筛选总览")+(period&&tracks.length?uiText(" · 点日柱或按回车固定日期"):"")),
          button(uiText("回到工作区"),()=>reveal("agents"),"backDeck"),detail),fixed,mix,coverage);
      markAgents();
    }
    bindDatasets(mix,()=>({title:uiText("客户端构成"),tables:interval?
      inputs(response,["daily_activity","storage_usage"],{},{daily_activity:{...interval,readable:true}}):inputs(response,["client_totals"])}));
    const coverage=agent?null:box("clientDetails",clientCoverage());
    paintSources();
    function storageBoard(){
      const names={...storageNames,log:uiText("普通会话日志"),compressed:uiText("压缩会话日志"),ide:uiText("IDE 对话记录")};
      const pieces=live.flatMap(s=>Object.entries(s.storage||{}).map(([key,n])=>({agent:s.id,key,n})));
      const body=h("tbody");
      for(const {agent:id,key,n} of pieces.sort((a,b)=>b.n-a.n)){
        const pct=bytes?100*n/bytes:0;
        const value=h("td","",size(n));value.title=fmt(n)+" B";
        body.append(h("tr","",h("th","",historyClients[id]?agentNames[id]:link(agentNames[id],board("protection",{agent:id}),"storageLink")),h("td","",names[key]||key),value,
          h("td","",meter(n,bytes,pct>0&&pct<0.01?"<0.01%":pct.toFixed(2)+"%"))));
      }
      const table=h("table","historyTable",h("thead","",h("tr","",...[uiText("客户端"),uiText("存储类型"),uiText("数据占用"),uiText("占比")].map(t=>h("th","",t)))),body);
      table.setAttribute("aria-label",uiText("磁盘构成"));
      return h("section","storageBoard",box("line",h("h3","",uiText("磁盘构成")),label(historyClients[agent]?uiText("已读取的本机会话文件 · 不含程序和插件"):uiText("带链接的客户端可查看备份 · 不含程序和插件"))),
        pieces.length?box("tableScroll",table):label(uiText("暂无按文件类型统计的占用数据。")),
        storageHistory({h,box,label,button},signal,agent));
    }
    const snapshot=lastDay;
    let weeks=calendarState.weeks===53?53:13;
    function locateDay(day,metric="sessions"){
      calendarState.metric=metric;
      const end=Date.parse(iso(snapshot+8*3600000));
      selected=day;
      offset=Math.max(0,Math.floor(((end-Date.parse(day))/DAY-(new Date(end).getUTCDay()+6)%7+6)/7)-weeks+1);
      paintCalendar();
      reveal("calendar");
      calendar.querySelector('[aria-pressed=true].heat')?.focus({preventScroll:true});
    }
    let selected=calendarState.selected||"",offset=calendarState.offset||0;
    const resize=new ResizeObserver(entries=>{
      for(const {target} of entries)target.scrollLeft=target.scrollWidth;
    });
    signal.addEventListener("abort",()=>resize.disconnect(),{once:true});
    markAgents();
    let calendarRange;
    function paintCalendar(){
      const today=Date.parse(iso(snapshot+8*3600000));
      const monday=today-((new Date(today).getUTCDay()+6)%7)*DAY;
      const shortRange=interval&&today-Date.parse(interval.fromDay)<42*DAY;
      if(shortRange){weeks=13;offset=0;}
      const start=shortRange?Date.parse(interval.fromDay)-((new Date(interval.fromDay).getUTCDay()+6)%7)*DAY:monday-(weeks-1+offset)*7*DAY;
      const end=Math.min(today,start+(weeks*7-1)*DAY);
      calendarRange={fromDay:iso(start),toDay:iso(end)};
      if(selected&&(selected<iso(start)||selected>iso(end)))selected="";
      const included=live.filter(s=>!scope||s.id===scope);
      const data=included.flatMap(s=>s.days);
      const missingDates=data.reduce((n,r)=>r.day?n:n+r.sessions,0);
      const unknownOnly=!data.some(r=>r.day);
      const fixed=box("fixedDay");
      function updateSelection(){
        Object.assign(calendarState,{scope,selected,offset,weeks});
        fixed.hidden=!selected;
        fixed.replaceChildren();
        if(!selected)return;
        const clear=button(uiText("取消固定"),()=>{
          const previous=cells.find(c=>c.dataset.day===selected);
          previous?.focus({preventScroll:true});
          previous?.click();
        });
        fixed.append(h("strong","",uiText("已固定 ")+selected),
          dayTarget(selected,scope),button(uiText("查看当日数据"),()=>inspectPanel(panelRead("calendar")),"pointEvidence"),clear);
      }
      const sessions=new Map(),usage=new Map();
      for(const d of datesFor(scope))if(d.day){
        sessions.set(d.day,d.sessions);
        if(Number.isFinite(d.tokens))usage.set(d.day,d.tokens);
      }
      const tokens=calendarState.metric==="tokens"&&usage.size>0;
      const days=tokens?usage:sessions,format=tokens?short:fmt;
      const layers=box("segmented calendarLayers");
      for(const [key,title] of [["sessions",uiText("新会话")],["tokens",uiText("累计 Token")]]){
        const tab=button(title,()=>{
          calendarState.metric=key;paintCalendar();
          calendar.querySelector(".calendarLayers [aria-pressed=true]").focus({preventScroll:true});
        },"segment");
        tab.disabled=key==="tokens"&&!usage.size;
        if(tab.disabled)tab.title=uiText("所选来源没有带日期的用量记录");
        tab.setAttribute("aria-pressed",String(tokens===(key==="tokens")));
        layers.append(tab);
      }
      calendar.dataset.metric=tokens?"tokens":"sessions";
      const grid=box("yearGrid"),wrap=box("calendarScroll",grid);
      const info=h("output","dayInfo");
      const select=sourcePicker(uiText("日历"),"calendarSource");
      const move=by=>{
        offset=Math.max(0,offset+by);selected="";paintCalendar();
        const target=calendar.querySelector(by>0?".previousWeeks:enabled":".nextWeeks:enabled")
          ||calendar.querySelector(".previousWeeks:enabled,.nextWeeks:enabled,.weekRange [aria-pressed=true]");
        target?.focus({preventScroll:true});
      };
      const back=button(uiText("前 ")+weeks+uiText(" 周"),()=>move(weeks),"quiet previousWeeks");
      const next=button(uiText("后 ")+weeks+uiText(" 周"),()=>move(-weeks),"quiet nextWeeks");
      next.disabled=!offset;
      back.disabled=![...sessions.keys()].some(d=>d<iso(start));
      const cells=[],range=box("segmented weekRange");
      for(const width of [13,53]){
        const option=button(width+uiText(" 周"),()=>{
          if(width===weeks)return;
          weeks=width;
          if(selected){
            const ago=Math.ceil((monday-Date.parse(selected))/(7*DAY));
            offset=Math.max(0,ago-weeks+1);
          }else offset=0;
          paintCalendar();
          calendar.querySelector(".weekRange [aria-pressed=true]").focus({preventScroll:true});
        },"segment");
        option.setAttribute("aria-pressed",String(width===weeks));range.append(option);
      }
      const dates=[...days.keys()].sort(),first=[...sessions.keys()].sort()[0];
      const visible=dates.filter(d=>d>=iso(start)&&d<=iso(end));
      const ranked=visible.filter(d=>days.get(d)>0).sort((a,b)=>days.get(b)-days.get(a)||b.localeCompare(a));
      const peak=ranked[0],maximum=days.get(peak)||1;
      const ranks=box("dayRanks",box("line",h("strong","",uiText("高峰日期")),label(tokens?uiText("累计 Token"):uiText("新增会话"))));
      for(const date of ranked.slice(0,5)){
        const n=days.get(date);
        const entry=button([h("time","",date.slice(5).replace("-",".")),meter(n,maximum,""),h("b","",format(n))],()=>{
          const cell=plotDay(date);
          cell.focus({preventScroll:true});if(selected!==date)cell.click();
        },"rankDay");
        entry.dataset.day=date;ranks.append(entry);
      }
      if(!peak)ranks.append(label(tokens?uiText("本期没有大于 0 的用量记录"):uiText("本期未见新增")));
      const reading=box("dayReading");
      const inspect=box("dayInstrument",reading,peak?button(uiText("定位峰值"),()=>{
        const cell=cells.find(c=>c.dataset.day===peak);
        cell.focus({preventScroll:true});if(selected!==peak)cell.click();
      },"peakDay"):null);
      const plotDay=day=>cells.find(c=>c.dataset.day===day);
      const sourcesByDay=included.map(s=>({
        name:agentNames[s.id],first:s.days.map(r=>r.day).filter(Boolean).sort()[0],
        counts:new Map(s.days.map(r=>[r.day,tokens?r.tokens:r.sessions]))
      }));
      const noStarts=d=>tokens&&d>=first&&!sessions.get(d)&&!days.has(d);
      const countText=d=>{
        if(!first||d<first)return uiText("无更早记录");
        if(noStarts(d))return uiText("未见新会话");
        if(tokens)return days.has(d)?format(days.get(d))+" Token":uiText("用量未提供");
        return (missingDates?uiText("已知 "):"")+fmt(days.get(d)||0)+uiText(" 条新会话");
      };
      const read=day=>{
        const d=day||peak||iso(end);
        const parts=sourcesByDay.map(s=>[s.name,!s.first||d<s.first?null:s.counts.get(d)??(tokens?null:0)]);
        const value=([name,n])=>name+" "+(n==null?"—":format(n));
        info.textContent=day?d+" · "+countText(d)+(scope?"":"  /  "+parts.map(value).join("  ·  ")):
          (interval&&interval.fromDay>iso(start)?interval.fromDay:iso(start))+uiText(" 至 ")+iso(end)+uiText(" · 北京时间 · ")+visible.length+(tokens?uiText(" 天有用量记录"):uiText(" 天有新增"));
        const total=days.get(d)||0;
        grid.querySelector(".readingDay")?.classList.remove("readingDay");
        plotDay(d)?.classList.add("readingDay");
        for(const row of ranks.querySelectorAll(".rankDay"))row.classList.toggle("active",row.dataset.day===d);
        reading.replaceChildren(box("line",h("strong","",d),label(d===selected?uiText("已固定"):day?uiText("当日读数"):peak?uiText("本期峰值"):uiText("期末读数"))),
          h("div","dayCount",countText(d)),
          d<first?null:label(tokens?fmt(sessions.get(d)||0)+uiText(" 条新会话"):usage.has(d)?short(usage.get(d))+" Token":sessions.get(d)?uiText("用量未提供"):uiText("未见新会话")),
          ...parts.map(([name,n])=>box("dayPart",name,meter(n,total,""),h("b","",n==null?"—":format(n)))),
          ...(!first||d<first?[label(uiText("早于可读取记录"))]:[]));
      };
      const sessionLevel=n=>n>=50?5:n>=20?4:n>=6?3:n>=2?2:n?1:0;
      const tokenMax=Math.max(1,...visible.map(d=>usage.get(d)||0));
      const tokenLevel=n=>Math.ceil(5*n/tokenMax);
      const scale=tokens?tokenLevel:sessionLevel;
      grid.classList.toggle("shortRange",!!shortRange);
      grid.append(h("span","weekLabel corner"));
      for(let i=0;i<7;i++){
        const tag=h("span","weekLabel",shortRange?uiText("一二三四五六日")[i]:i%2?"":english?["Mon","Tue","Wed","Thu","Fri","Sat","Sun"][i]:"周"+"一二三四五六日"[i]);
        tag.style.gridArea=shortRange?"1 / "+(i+2):(i+2)+" / 1";grid.append(tag);
      }
      for(let i=0;i<=(end-start)/DAY;i++){
        const d=iso(start+i*DAY),n=days.get(d)||0;
        const col=2+Math.floor(i/7);
        if(shortRange?i%7===0:d.endsWith("-01")){
          const tag=h("span","monthLabel",shortRange?d.slice(5).replace("-","."):english?new Date(d+"T00:00Z").toLocaleString("en",{month:"short",timeZone:"UTC"}):Number(d.slice(5,7))+"月");
          tag.style.gridArea=shortRange?col+" / 1":"1 / "+col;
          if(col===weeks+1)tag.style.justifySelf="end";
          grid.append(tag);
        }
        const cell=button("",()=>{
          selected=selected===d?"":d;
          cells.forEach(c=>c.setAttribute("aria-pressed",String(c.dataset.day===selected)));
          read(d);updateSelection();
        },"heat "+(!first||d<first?"noHistory":noStarts(d)?"noStarts":tokens&&!days.has(d)?"noUsageDay":"level"+scale(n)));
        cell.style.gridArea=shortRange?col+" / "+(i%7+2):(i%7+2)+" / "+col;
        if(shortRange&&inside(d,interval))cell.textContent=String(Number(d.slice(-2)));
        cell.dataset.day=d;
        if(weeks===13&&i%7!==6&&col<=weeks)cell.classList.add("registrationPoint");
        if(weeks===13&&usage.size&&d>=first&&(tokens||usage.has(d))){
          const level=tokens?sessionLevel(sessions.get(d)):tokenLevel(usage.get(d));
          cell.dataset.echo=level;
        }
        cell.setAttribute("aria-label",d+" · "+countText(d));
        cell.setAttribute("aria-pressed",String(selected===d));
        cell.tabIndex=d===(selected||iso(end))?0:-1;
        cell.onfocus=()=>{for(const c of cells)c.tabIndex=c===cell?0:-1;read(d);};
        cell.onmouseenter=()=>read(d);
        cell.onkeydown=e=>{
          if(e.key==="Escape"&&selected){
            e.preventDefault();
            plotDay(selected)?.setAttribute("aria-pressed","false");
            selected="";updateSelection();read(d);return;
          }
          if(e.key==="Home"||e.key==="End"){e.preventDefault();cells.filter(c=>!c.disabled).at(e.key==="Home"?0:-1)?.focus();return;}
          const delta=(shortRange?{ArrowLeft:-1,ArrowRight:1,ArrowDown:7,ArrowUp:-7}:{ArrowLeft:-7,ArrowRight:7,ArrowDown:1,ArrowUp:-1})[e.key];
          if(delta){e.preventDefault();cells[i+delta]?.focus();}
        };
        if(!inside(d,interval)){cell.disabled=true;cell.title=uiText("所选时间范围外");}
        cells.push(cell);grid.append(cell);
      }
      grid.onmouseleave=()=>read(grid.querySelector(":focus-visible")?.dataset.day||selected);
      grid.onfocusout=()=>read(selected);
      read(selected);
      const legend=box("heatKey",...(tokens?["0","≤20%","≤40%","≤60%","≤80%","≤100%"]:["0","1","2–5","6–19","20–49","50+"]).map((t,i)=>h("span","",h("i","level"+i),t)));
      updateSelection();
      legend.prepend(h("span","",h("i","noHistory"),uiText("首次记录前")));
      if(tokens)legend.prepend(h("span","",h("i","noStarts"),uiText("无新增")),h("span","",h("i","noUsageDay"),uiText("未提供")));
      if(tokens)legend.prepend(label(uiText("占本期峰值")));
      grid.style.gridTemplateColumns=shortRange?"42px repeat(7,minmax(0,1fr))":"30px repeat("+weeks+",minmax(0,1fr))";
      calendar.dataset.weeks=weeks;
      const gap=missingDates?label(fmt(missingDates)+uiText(" 条日期未知，未计入日历")):null;
      calendar.replaceChildren(box("line",box("calendarTools",h("h3","",uiText("活动日历")),layers),box("calendarTools",gap,
        select,back.disabled&&next.disabled?null:[back,next],shortRange?null:range)),
        ...(unknownOnly?[box("warning",uiText("当前范围没有可用的开始日期，无法按日展示。"))]:
        [box("calendarBody",wrap,weeks===13?ranks:null,inspect),box("line calendarFoot",info,legend),
          label(usage.size?uiText("跨日会话的 Token 全部计入会话开始当天。"):uiText("本来源没有可按日期展示的 Token 记录。")),fixed]));
      resize.disconnect();
      if(!unknownOnly)resize.observe(wrap);
      requestAnimationFrame(()=>{wrap.scrollLeft=wrap.scrollWidth;});
    }
    paintCalendar();
    if(agent==="cursor"||agent==="dsh")tiles.after(label(agent==="dsh"?uiText("在 DSH 卡片展开「项目动态」，可按工作目录查看会话。"):uiText("Cursor 暂无项目归属，已隐藏仅适用于 Codex 的看板。")));
    if(interval||agent)modules.querySelector(".customShelf")?.append(label(uiText("自定义看板按自身配置读取。")));
  }
  load();
  return root;
}
