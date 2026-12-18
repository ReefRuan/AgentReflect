import {uiText,english} from "./locale.js";
import {outputSpeed} from "./usage-format.js";
import {historyClients} from "./client-names.js";
import {sessionActivity,dshActivity} from "./client-activity.js";
import {agentTrigger} from "./overview-filter.js";
// The card layout belongs to this browser. A hidden client still contributes to history totals.
const densityKey="pd.home.compact.v1";
const layoutKey="pd.home.cards.v1";
const day=86400000;
const iso=t=>new Date(t).toISOString().slice(0,10);
const ratio=(n,total)=>total?(100*n/total).toFixed(1)+"%":"—";
const icons={
  // codex-avatar-ears.svg · Codex 白龙
  codex:`
<g stroke="currentColor" stroke-width="4.1" stroke-linecap="round" stroke-linejoin="round" fill="none">
 <path d="M31 66C11 55 18 43 26 32Q36 19 29 6Q48 18 41 37M114 32C106 22 119 9 127 4Q119 19 131 30Q138 38 134 44"/>
 <path d="M24 37Q32 38 36 44M30 26L41 29M118 40Q123 33 133 33M113 25L123 21" stroke-width="3.1"/>
</g>
<g stroke="currentColor" stroke-width="4.2" stroke-linejoin="round" stroke-linecap="round" fill="none">
 <path d="M24 74C31 70 28 52 50 35Q62 26 76 28C70 11 88 3 94 14M86 27Q109 27 119 46"/>
 <path d="M22 92C22 100 17 105 8 109Q19 114 28 108M37 101Q41 117 21 127Q38 130 48 116M116 106Q115 123 136 128Q130 121 130 117M137 89Q139 100 152 101"/>
 <path d="M42 99Q34 88 45 64M51 70Q58 64 61 51Q63 68 78 76M75 57Q77 65 83 69Q90 60 87 48Q93 64 107 70M112 77Q116 89 107 95"/>
</g>
<g stroke="currentColor" stroke-width="3.8" fill="none" stroke-linejoin="round" stroke-linecap="round">
 <path d="M125 54C129 44 142 51 136 60C147 63 140 76 131 70C127 81 114 73 120 65C109 60 116 49 125 54Z"/>
 <circle cx="128" cy="62" r="3.5" fill="currentColor" stroke="none"/>
 <path d="M32 85L4 78Q14 90 32 95M122 83L152 76Q141 88 123 93M128 93L127 99M127 104L125 110"/>
</g>
<g stroke="currentColor" stroke-width="4" stroke-linejoin="round" stroke-linecap="round" fill="none">
 <path d="M51 105Q75 123 99 104M48 81Q54 76 64 80M87 79Q96 74 104 78"/>
 <path fill="currentColor" stroke="none" fill-rule="evenodd" d="M51 86a7 8 0 1 0 14 0a7 8 0 1 0 -14 0M54 84a3 3 0 1 0 6 0a3 3 0 1 0 -6 0M88 84a7 8 0 1 0 14 0a7 8 0 1 0 -14 0M91 82a3 3 0 1 0 6 0a3 3 0 1 0 -6 0"/>
 <path d="M73 99Q76 98 80 99" stroke-width="3.5"/>
</g>
`,
  // tide-avatar-refined.svg · keep the artwork inline for currentColor.
  dsh:`
  <g fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round" stroke-linejoin="round">
    <path d="M26 53Q24 43 33 40Q34 31 43 30Q46 21 55 22Q59 16 65 17M77 14Q87 9 94 16Q106 14 111 25Q122 26 124 37Q131 40 129 49"/>
    <path d="M68 22C67 10 51 10 36 18C46 0 77 -5 68 22Z"/>
  </g>
  <g fill="none" stroke="currentColor" stroke-width="4.3" stroke-linecap="round" stroke-linejoin="round">
    <path d="M24 76Q16 87 4 93Q12 97 21 96M137 72Q145 82 156 86Q143 93 130 89"/>
    <path d="M27 94C25 104 11 112 18 123C22 130 33 131 39 123C30 126 28 117 35 110M120 94C134 111 112 114 120 122Q124 125 129 122C123 132 109 131 108 120Q107 115 112 109" stroke-width="4"/>
    <path d="M42 101C15 96 19 65 38 45Q51 31 64 29M75 27C94 26 109 36 117 53M124 76Q124 98 108 100"/>
  </g>
  <g fill="none" stroke="currentColor" stroke-width="4" stroke-linejoin="round" stroke-linecap="round">
    <path d="M43 94C33 81 43 67 54 55Q54 70 72 78M73 68Q76 73 82 75Q80 73 79 70Q86 61 84 51Q91 65 104 71M108 78Q112 87 104 94"/>
  </g>
  <g fill="none" stroke="currentColor" stroke-width="4" stroke-linejoin="round">
    <path d="M129 60C116 51 114 57 119 70Q122 77 130 66C143 73 146 68 142 56Q140 50 129 60Z"/>
    <circle cx="129.5" cy="63" r="1.5" fill="currentColor"/>
  </g>
  <g stroke="currentColor" fill="none" stroke-width="4.1" stroke-linecap="round" stroke-linejoin="round">
    <path d="M51 104C63 115 85 115 97 103"/>
    <path d="M46 81Q53 74 61 80M86 78Q93 72 101 78" stroke-width="3.5"/>
    <path fill="currentColor" stroke="none" fill-rule="evenodd" d="M48 85a7 8.4 0 1 0 14 0a7 8.4 0 1 0 -14 0M51 83a3 3 0 1 0 6 0a3 3 0 1 0 -6 0M86 83a7 8.4 0 1 0 14 0a7 8.4 0 1 0 -14 0M89 81a3 3 0 1 0 6 0a3 3 0 1 0 -6 0"/>
    <path d="M67 93Q73 91 81 92C81 105 68 106 67 93Z" stroke-width="3.5"/>
  </g>
`,
  cursor:'<path d="M12 2 21 7v10l-9 5-9-5V7zM3 7l9 5 9-5M12 22V12"/><path d="M4 7l14 8-6 2V12z" fill="currentColor" stroke="none"/>',
  workbuddy:'<path fill="currentColor" stroke="none" d="M1 4h4l2.5 11L10 4h4l2.5 11L19 4h4l-4.4 16h-4L12 9.5 9.4 20h-4Z"/>',
  kimi:'<path d="M5 4v16M6 13l10-9M10 10l9 10" stroke-width="3"/><circle cx="19" cy="8" r="1.6" stroke="none" fill="currentColor"/>',
  cloud:'<path d="M6 18.5a4.55 4.55 0 0 1-.3-9.1 6.5 6.5 0 0 1 12.6 1 4.1 4.1 0 0 1-.3 8.1z"/>',
  manage:'<path d="M4 7h7m5 0h4M4 17h3m5 0h8"/><circle cx="13.5" cy="7" r="2.5"/><circle cx="9.5" cy="17" r="2.5"/>'
};
export function glyph(id){
  const svg=document.createElementNS("http://www.w3.org/2000/svg","svg");
  svg.setAttribute("viewBox",(id==="codex"||id==="dsh")?"0 0 160 134":"0 0 24 24");
  svg.setAttribute("aria-hidden","true");
  svg.innerHTML=icons[id];
  return svg;
}
function readLayout(ids){
  try{
    const saved=JSON.parse(localStorage.getItem(layoutKey));
    if(Array.isArray(saved)){
      const order=[...new Set(saved.map(item=>item.id).filter(id=>ids.includes(id)))];
      // Insert discovered clients before the trailing placeholder in older layouts.
      const index=order.at(-1)==="cloud"?order.length-1:order.length;
      order.splice(index,0,...ids.filter(id=>!order.includes(id)));
      const result=order.map(id=>{
        const item=saved.find(row=>row.id===id);
        return {id,wide:!!item?.wide,hidden:!!item?.hidden};
      });
      if(result.some(item=>!item.hidden))return result;
    }
  }catch{}
  return ids.map(id=>({id}));
}
function activity(s,updated){
  const end=Date.parse(iso(updated+8*3600000));
  const days=new Map();
  for(const r of s.days)if(r.day)days.set(r.day,(days.get(r.day)||0)+r.sessions);
  const dated=[...days.keys()].sort();
  const dates=Array.from({length:14},(_,i)=>iso(end-(13-i)*day));
  const values=dates.map(date=>days.get(date)||0);
  const recent=s.periods.get(14);
  const peakDay=dated.filter(date=>days.get(date)===s.peak_sessions).at(-1);
  return {dates,values,first:dated[0],peakDay,current:recent.sessions,change:recent.change,latest:dated.at(-1),peak:s.peak_sessions,unknown:s.unknown_date};
}

export function agentCards({h,box,label,button,link,board,fmt,short,size,agentNames},snapshot,project){
  const {sources,updated,all,bytes,enter}=snapshot;
  const names={...agentNames,cloud:"Cloud"};
  const ids=Object.keys(names).filter(id=>!historyClients[id]||sources.some(s=>s.id===id));
  const panel=h("section","clientDeck"),grid=box("agentGrid");
  panel.setAttribute("aria-label",uiText("Agent 工作区"));
  if(enter)grid.classList.add("deckArrive");
  const title=h("h3","",uiText("Agent 工作区"));
  const manage=h("summary","",glyph("manage"));
  manage.title=uiText("管理卡片");
  manage.setAttribute("aria-label",manage.title);
  const manager=h("details","deckManager",manage);
  const settings=box("deckSettings"),status=h("span","deckStatus");
  status.setAttribute("role","status");
  manager.append(settings);
  const readable=s=>s&&["ready","partial"].includes(s.state);
  const connected=sources.filter(readable).length;
  const header=box("deckHeading",title,label(connected+uiText(" 个客户端可读")),manager);
  let compact=true;
  try{compact=localStorage.getItem(densityKey)!=="0";}catch{}
  const modes=box("segmented deckModes");
  modes.setAttribute("role","group");modes.setAttribute("aria-label",uiText("工作区密度"));
  for(const [value,text] of [[false,uiText("完整")],[true,uiText("紧凑")]]){
    const mode=button(text,()=>{
      compact=value;
      collapsed.clear();
      single=null;
      try{localStorage.setItem(densityKey,compact?"1":"0");}catch{status.textContent=uiText("仅在当前页面生效");}
      draw();configure();
    },"segment");
    modes.append(mode);
  }
  const cards=new Map();
  const layout=readLayout(ids);
  const measures=new Map(sources.map(s=>[s.id,activity(s,updated)]));
  const max=Math.max(1,...sources.filter(readable).flatMap(s=>measures.get(s.id).values));
  const count=(name,value,detail)=>box("cardMeasure",label(name),h("strong","",value),label(detail));
  const nameplate=(id,state,description)=>{
    const name=[h("span","cardIcon",glyph(id)),h("strong","",names[id])];
    const entry=id==="cloud"?box("cardName",name):link(name,board("home",{agent:id}),"cardName");
    if(sources.some(s=>s.id===id))agentTrigger(entry,id);
    const serial=h("span","cardSerial",String(ids.indexOf(id)+1).padStart(2,"0")+" / "+(id==="cloud"?"CLOUD":"LOCAL"));
    serial.setAttribute("aria-hidden","true");
    return box("cardHeader",entry,serial,h("span","cardState "+state,h("i"),description));
  };
  // All cards use the same Beijing dates. Keep focus on the controlling plot.
  const readers=[];
  const inspect=i=>readers.forEach(read=>read(i));
  function trend(s,t){
    const chart=box("cardPlot"),dates=box("cardTicks",t.dates[0].slice(5).replace("-","."),h("span","",t.dates[13].slice(5).replace("-",".")));
    const tip=h("output","cardPoint");
    const delta=t.change===0?uiText("与上期持平"):uiText("较上期 ")+(t.change>0?"+":"")+fmt(t.change);
    const unmeasured=t.current==null;
    const chartHead=box("cardChartHead",h("span","",t.unknown?uiText("近 14 天已知新增 "):uiText("近 14 天新增 "),h("b","",unmeasured?"—":fmt(t.current))),tip);
    if(unmeasured)return box("cardTrend",chartHead,box("cardPlot",h("em","",uiText("缺少会话开始日期"))),dates);
    const summary=t.unknown?fmt(t.unknown)+uiText(" 条日期未知"):delta;
    const show=i=>{
      tip.classList.toggle("reading",i>=0);
      tip.textContent=i<0?summary:t.dates[i].slice(5).replace("-",".")+" · "+(t.unknown?uiText("已知 "):"")+fmt(t.values[i])+uiText(" 条");
      [...chart.children].forEach((element,k)=>element.classList.toggle("pointed",k===i));
      if(i>=0){
        chart.setAttribute("aria-valuenow",i+1);
        chart.setAttribute("aria-valuetext",t.dates[i]+(t.unknown?uiText(" 已知新增 "):uiText(" 新增 "))+t.values[i]+uiText(" 条"));
      }
    };
    chart.setAttribute("role","slider");
    chart.setAttribute("aria-label",names[s.id]+uiText(" 每日新增会话，左右键查看"));
    chart.setAttribute("aria-valuemin",1);chart.setAttribute("aria-valuemax",14);chart.tabIndex=0;
    chart.title=uiText("按北京时间的会话开始日期统计，含今天。各卡片共用纵轴。上期指此前 14 天。");
    for(const n of t.values){
      const mark=h("i");if(n)mark.style.minHeight="1px";mark.style.height=(100*n/max)+"%";
      chart.append(h("span","",mark));
    }
    readers.push(show);
    chart.onpointermove=e=>{
      const bounds=chart.getBoundingClientRect();
      inspect(Math.max(0,Math.min(13,Math.floor(14*(e.clientX-bounds.left)/bounds.width))));
    };
    chart.onpointerleave=()=>inspect(chart.matches(":focus-visible")?Number(chart.getAttribute("aria-valuenow"))-1:-1);
    chart.onblur=()=>inspect(-1);
    chart.onfocus=()=>inspect(Number(chart.getAttribute("aria-valuenow"))-1);
    chart.onkeydown=e=>{
      const i=Number(chart.getAttribute("aria-valuenow"))-1;
      const target={ArrowRight:i+1,ArrowLeft:i-1,ArrowUp:i+1,ArrowDown:i-1,Home:0,End:13}[e.key];
      if(target!=null){e.preventDefault();inspect(Math.min(13,Math.max(0,target)));}
    };
    show(13);show(-1);
    if(!t.current)chart.append(h("em","",t.unknown?uiText("已知日期内未见新增"):uiText("本期未见新增")));
    return box("cardTrend",chartHead,chart,dates);
  }
  function facts(s,t){
    const scope=box("cardScope",label(uiText("历史会话")),h("strong","",fmt(s.sessions)),
      label(uiText("占全部 ")+ratio(s.sessions,all.sessions)+" · "+(t.unknown&&!t.latest?uiText("新增日期未知"):fmt(s.active)+(english&&s.active===1?" active day":uiText(" 天有新增")))));
    const missing=s.sessions-s.known;
    const note=!s.sessions?uiText("暂无会话"):!s.known?uiText("没有 Token 记录"):missing?fmt(missing)+uiText(" 条会话未计入"):uiText("已计入全部会话");
    const amount=count(uiText("累计 Token"),short(s.tokens),note);
    amount.title=fmt(s.sessions)+uiText(" 条会话中，")+fmt(s.known)+uiText(" 条有 Token 记录。")+
      (s.known&&s.tokens!=null?uiText("合计 ")+fmt(s.tokens)+uiText("，平均每条 ")+fmt(Math.round(s.tokens/s.known))+" Token。":"");
    const profile=box("cardProfile",scope,trend(s,t));
    const peak=count(uiText("单日最多新建"),t.peakDay?fmt(t.peak)+uiText(" 条"):"—",t.peakDay||(s.sessions?uiText("日期未知"):uiText("暂无会话")));
    peak.title=uiText("按北京时间统计有创建日期的会话，并列时显示最近一天。");
    const speed=outputSpeed(s.outputRate);
    const primary=speed?.parts[0];
    const throughput=Object.hasOwn(s,"outputRate")?count(primary?.label===uiText("正文")?uiText("24h 输出速度"):uiText("24h 整轮速度"),
      primary?(primary.label===uiText("正文")&&!primary.number.startsWith("<")?"≈":"")+primary.number+" tok/s":"—",primary?(s.outputRate.messages?uiText("近 24h · ")+fmt(s.outputRate.messages)+uiText(" 条"):fmt(s.outputRate.turns)+uiText(" 轮 · 含等待")):uiText("暂无有效样本")):null;
    if(throughput){
      throughput.title=speed?.detail||uiText("近 24 小时没有可配对的输出计数与耗时。");
      throughput.setAttribute("aria-label",throughput.title);
      if(t.peakDay)scope.title=uiText("单日最多新建 ")+fmt(t.peak)+uiText(" 条 · ")+t.peakDay+"。"+peak.title;
    }
    const metrics=box("cardMeasures",amount,throughput||peak,
      count(uiText("数据占用"),size(s.bytes),s.bytes==null?uiText("未读取"):uiText("占全部 ")+ratio(s.bytes,bytes)));
    const timing=box("cardTiming",label(uiText("首次新建 ")+(t.first||"—")),
      label(uiText("最近新建 ")+(t.latest||"—")),label(uiText("日期未知 ")+fmt(t.unknown)+uiText(" 条")));
    return [profile,metrics,timing];
  }
  const panels=new Map();
  const context=project.context;
  const ui={h,box,label,link,button,board,fmt,size};
  let single=project.activity&&!project.activity.hidden?"codex":context.open;
  // Compact mode zooms one card. Detail mode opens every visible pane except explicit collapses.
  const collapsed=new Set();
  const expanded=new Set();
  const reduced=matchMedia("(prefers-reduced-motion: reduce)");
  function toggleActivity(id){
    if(compact)single=single===id?null:id;
    else if(expanded.has(id))collapsed.add(id);
    else collapsed.delete(id);
    syncActivity(id);
  }
  function syncActivity(id){
    const interactive=!!id;
    if(interactive)grid.classList.remove("deckArrive");
    const moving=interactive&&!reduced.matches;
    const boxes=new Map();
    if(moving)for(const card of grid.children){
      for(const animation of card.getAnimations())animation.cancel();
      boxes.set(card,card.getBoundingClientRect());
    }
    for(const [key,{pane,toggle,text,open,close}] of panels){
      const card=cards.get(key);
      const active=grid.contains(card)&&(compact?key===single:!collapsed.has(key));
      const wasOpen=expanded.has(key);
      card.classList.toggle("isExpanded",active);
      pane.hidden=!active;
      const speedDetail=card.querySelector(".speedDetail");
      if(speedDetail)speedDetail.hidden=!active;
      toggle.textContent=active?uiText("收起")+text:text;
      toggle.setAttribute("aria-expanded",String(active));
      if(active===wasOpen)continue;
      if(active){expanded.add(key);open?.();}
      else{expanded.delete(key);close?.();}
    }
    context.open=compact&&expanded.has(single)?single:null;
    project.onOpen?.(expanded.has("codex"));
    grid.classList.toggle("hasExpanded",expanded.size>0);
    if(!interactive)return;
    const item=expanded.has(id)&&panels.get(id);
    const current=cards.get(id);
    if(!current)return;
    current.scrollIntoView({block:"nearest",behavior:"instant"});
    if(!moving)return;
    const timing={duration:315,easing:"cubic-bezier(.2,.8,.22,1)"};
    for(const [card,from] of boxes){
      const to=card.getBoundingClientRect();
      if(!from.width||!to.width)continue;
      if(card===current&&item){
        const start=Math.max(0,Math.min(to.width-from.width,from.left-to.left));
        const end=Math.max(0,to.width-from.width-start);
        card.animate([{clipPath:"inset(0 "+end+"px 0 "+start+"px round 12px)"},{clipPath:"inset(0 0 0 0 round 12px)"}],timing);
        item.pane.animate([{opacity:0,transform:"translateX(16px)"},{opacity:1,transform:"none"}],
          {...timing,delay:60,fill:"backwards"});
      }else if(from.left!==to.left||from.top!==to.top){
        card.animate([{transform:"translate("+(from.left-to.left)+"px,"+(from.top-to.top)+"px)",opacity:.45},
          {transform:"none",opacity:1}],timing);
      }
    }
  }
  grid.addEventListener("keydown",event=>{
    if(event.key!=="Escape"||event.target.closest("select"))return;
    const id=event.target.closest(".agentCard")?.dataset.agent;
    if(!expanded.has(id))return;
    event.preventDefault();
    toggleActivity(id);
    panels.get(id).toggle.focus({preventScroll:true});
  });
  function extras(s){
    const {id}=s;
    if(id==="codex"&&!project.activity)return box("clientExtra",project.stats);
    const caption=h("h4","",uiText("最近新增")),summary=box("activitySummary");
    function showProject(name,rows){
      if(!name){caption.textContent=uiText("最近新增");summary.replaceChildren(latest);return;}
      caption.textContent=uiText("所选项目");
      const title=h("strong","clip",name);title.title=name;
      summary.replaceChildren(box("activityLatest selectedProject",title,label(fmt(rows.length)+uiText(" 条会话"))));
    }
    const detail=id==="codex"?{pane:project.activity}:id==="dsh"?dshActivity(ui,context,snapshot,showProject,project.directoryRead):sessionActivity(ui,s,snapshot);
    const text=id==="codex"||id==="dsh"?uiText("项目动态"):uiText("会话动态");
    const toggle=button(text,()=>toggleActivity(id),"deckLink");
    detail.pane.id=id+"Activity";
    toggle.setAttribute("aria-controls",detail.pane.id);
    panels.set(id,{...detail,toggle,text});
    if(id==="codex")return box("clientExtra activityFooter projectFooter",box("line",h("h4","",uiText("项目与协作")),toggle),project.stats);
    const last=s.days.filter(row=>row.day&&row.sessions>0).sort((a,b)=>b.day.localeCompare(a.day))[0];
    const latest=last?box("activityLatest",h("time","",last.day),label(uiText("新建")),h("strong","",fmt(last.sessions)),label(english&&last.sessions===1?"session":uiText("条会话"))):
      box("activityLatest",label(s.unknown_date?uiText("没有可确认的会话日期"):uiText("暂无新增会话")));
    summary.append(latest);
    return box("clientExtra activityFooter",box("line",caption,toggle),summary);
  }
  function createCard(id){
    const s=sources.find(item=>item.id===id);
    const card=h("article","agentCard");
    card.dataset.agent=id;card.setAttribute("aria-label",names[id]);
    if(id==="cloud"){
      card.classList.add("cloudSlot");
      const cloud=box("cloudArt");
      cloud.innerHTML='<svg viewBox="0 0 260 140" fill="none" aria-hidden="true"><path d="M12 70h236M130 9v122" stroke="#bfc3bb" stroke-dasharray="3 5"/><ellipse cx="130" cy="70" rx="99" ry="37" transform="rotate(-17 130 70)" stroke="#b7bcb2"/><ellipse cx="130" cy="70" rx="71" ry="30" transform="rotate(23 130 70)" stroke="#c7cbbf" stroke-dasharray="3 4"/><circle cx="51" cy="111" r="3" fill="#80837c"/><circle cx="210" cy="28" r="4" fill="#fa621c"/><path d="M105 87a13 13 0 0 1-1-26 19 19 0 0 1 36-3 15 15 0 1 1 8 29Z" stroke="#62665d" fill="#fafbf8" stroke-width="1.5"/><path d="M119 71h18m-9-9v18" stroke="#a4a79c" stroke-width="1.5"/></svg>';
      card.append(nameplate(id,"missing",uiText("未接入")),box("cloudBody",box("",h("h4","",uiText("等待连接数据源")),
        label(uiText("接入后显示会话、活动与用量。"))),cloud),box("clientExtra",label(uiText("暂不计入总览和客户端对比"))));
      return card;
    }
    const state=s?.state||"unavailable";
    card.append(nameplate(id,state,{partial:uiText("部分记录"),missing:uiText("未接入"),unavailable:uiText("不可读"),ready:uiText("已读取")}[state]));
    const hasData=readable(s)&&(state==="ready"||s.sessions>0);
    if(!hasData){
      card.append(box("cardBlank",h("h4","",uiText("暂无可读的会话记录")),label(uiText("无法统计会话数和 Token 用量。"))));
      if(id!=="codex"&&!historyClients[id])card.append(box("clientExtra",link(uiText("检查来源"),board("protection",{agent:id}),"deckLink")));
    }else card.append(...facts(s,measures.get(id)));
    if(id==="codex"||hasData)card.append(extras(s||{id}));
    const detail=panels.get(id);
    if(detail){
      detail.pane.hidden=true;
      const speed=outputSpeed(s?.outputRate);
      if(speed?.parts.length===2){
        const more=box("speedDetail",box("line",label(uiText("近 24h 整轮速度 · ")+fmt(s.outputRate.turns)+uiText(" 轮 · 含等待")),
          h("strong","",speed.parts[1].number+" tok/s")));
        more.hidden=true;
        more.title=speed.detail;
        card.querySelector(".cardMeasures").after(more);
      }
      card.append(box("cardFace",...card.children),detail.pane);
    }
    return card;
  }
  for(const id of ids)cards.set(id,createCard(id));
  function draw(){
    inspect(-1);
    if(grid.childElementCount)grid.classList.remove("deckArrive");
    grid.replaceChildren();
    grid.classList.toggle("compactDeck",compact);
    [...modes.children].forEach((b,i)=>b.setAttribute("aria-pressed",String(Boolean(i)===compact)));
    const visible=layout.filter(row=>!row.hidden);
    if(!visible.some(item=>item.id===single))single=null;
    const clients=visible.filter(item=>item.id!=="cloud");
    grid.style.setProperty("--clients",Math.max(1,Math.min(3,clients.length)));
    grid.classList.toggle("fiveClients",clients.length===5);
    grid.classList.toggle("fourClients",clients.length===4);
    let used=0;
    for(const [i,item] of visible.entries()){
      const card=cards.get(item.id);
      const wide=!compact&&(item.wide||!used&&(i===visible.length-1||visible[i+1].wide));
      card.classList.toggle("wideCard",wide);
      grid.append(card);
      used=wide?0:1-used;
    }
    syncActivity();
  }
  const add=button("",catalog,"deckAdd plusIcon");
  add.title=uiText("添加卡片");
  add.setAttribute("aria-label",add.title);
  const back=button(uiText("返回管理"),()=>{configure();add.focus();},"quiet");
  const management=box("deckSettingsTitle",h("strong","",uiText("管理卡片")),add);
  const additions=box("deckSettingsTitle",h("strong","",uiText("添加卡片")),back);
  function apply(key){
    try{localStorage.setItem(layoutKey,JSON.stringify(layout));status.textContent="";}
    catch{status.textContent=uiText("仅在当前页面生效");}
    draw();configure(key);
  }
  function catalog(){
    const choices=box("addChoices");
    settings.replaceChildren(additions,choices);
    for(const item of layout){
      const name=names[item.id];
      const action=button([box("addIdentity",glyph(item.id),name),h("span","",item.hidden?uiText("＋ 添加"):uiText("已显示"))],()=>{
        item.hidden=false;
        apply();
        manager.open=false;
        const card=cards.get(item.id);
        card.scrollIntoView({block:"nearest"});
        (card.querySelector("a.cardName")||manage).focus({preventScroll:true});
      },"addChoice");
      action.disabled=!item.hidden;
      choices.append(action);
    }
    if(layout.every(item=>!item.hidden))choices.append(label(uiText("现有卡片已全部显示。可在「管理卡片」中调整顺序和显示状态。")));
    back.focus({preventScroll:true});
  }
  function configure(focus){
    settings.replaceChildren(management);
    settings.append(label(uiText("调整宽度会收起该卡片，展开动态时始终占满整行。")));
    for(const [index,item] of layout.entries()){
      const check=h("input");check.type="checkbox";check.checked=!item.hidden;
      check.disabled=check.checked&&layout.filter(i=>!i.hidden).length===1;
      check.onchange=()=>{item.hidden=!check.checked;apply(item.id+"show");};
      const size=button(item.wide?uiText("改为半行"):uiText("占满整行"),()=>{
        if(compact)for(const id of panels.keys())if(id!==single)collapsed.add(id);
        compact=false;
        collapsed.add(item.id);
        try{localStorage.setItem(densityKey,"0");}catch{}
        item.wide=!item.wide;
        apply(item.id+"width");
      },"deckSize");
      size.setAttribute("aria-label",names[item.id]+uiText(" 宽度，")+size.textContent);
      const controls=[size];
      for(const delta of [-1,1]){
        const target=index+delta;
        const move=button(delta===-1?uiText("上移"):uiText("下移"),()=>{
          [layout[index],layout[target]]=[layout[target],layout[index]];apply(item.id+"show");
        },"quiet");
        move.setAttribute("aria-label",names[item.id]+move.textContent);
        move.disabled=!layout[target];controls.push(move);
      }
      check.dataset.focus=item.id+"show";size.dataset.focus=item.id+"width";
      settings.append(box("deckControl",h("label","",check,names[item.id]),...controls));
    }
    settings.append(box("line",button(uiText("恢复默认布局"),()=>{layout.splice(0,layout.length,...ids.map(id=>({id})));apply(ids[0]+"show");}),status));
    if(focus)settings.querySelector('[data-focus="'+focus+'"]')?.focus({preventScroll:true});
  }
  manager.onkeydown=e=>{
    if(e.key!=="Escape"||!manager.open)return;
    e.preventDefault();
    if(settings.contains(additions))back.click();
    else{manager.open=false;manage.focus();}
  };
  manager.ontoggle=()=>{if(!manager.open&&settings.contains(additions))configure();};
  document.addEventListener("click",e=>{if(manager.open&&!e.composedPath().includes(manager))manager.open=false;},{signal:snapshot.signal});
  manager.addEventListener("focusout",event=>{if(event.relatedTarget&&!manager.contains(event.relatedTarget))manager.open=false;});
  configure();draw();
  header.insertBefore(modes,manager);
  panel.append(header,grid);
  return panel;
}
