import {uiText} from "./locale.js";
const DAY=86400000;
const iso=t=>new Date(t).toISOString().slice(0,10);
const valid=d=>/^\d{4}-\d\d-\d\d$/.test(d)&&Number.isFinite(Date.parse(d))&&iso(Date.parse(d))===d;

export function readScope(params,names){
  const agent=params.get("agent"),fromDay=params.get("from"),toDay=params.get("to");
  return {agent:Object.hasOwn(names,agent)?agent:"",
    range:valid(fromDay)&&valid(toDay)&&fromDay<=toDay?{fromDay,toDay}:null};
}

export function scopeURL({agent,range},base=location.href){
  const url=new URL(base,location.href);
  for(const [name,value] of [["agent",agent],["from",range?.fromDay],["to",range?.toDay]]){
    if(value)url.searchParams.set(name,value);
    else url.searchParams.delete(name);
  }
  return url.href;
}

export function agentTrigger(entry,id){
  entry.dataset.filterClient=id;
  return entry;
}

// The clickable part of a comparison row excludes the date inspector.
function rowAction(target){
  return !target.closest('a,button,[role="slider"]')&&!window.getSelection()?.toString();
}

export function agentFilterRow(row,entry){
  row.dataset.filterRow="";
  row.onclick=e=>{if(rowAction(e.target))entry.click();};
}

export function filterHint(root,signal){
  const hint=document.createElement("div");
  hint.className="filterHint";
  hint.setAttribute("role","tooltip");
  hint.hidden=true;
  root.append(hint);
  let active,dismissed,width,height;
  const hide=()=>{hint.hidden=true;active=null;};
  const selector="a[data-filter-client]";
  function trigger(target){
    if(!(target instanceof Element))return null;
    const link=target.closest(selector);
    if(link)return link;
    const row=target.closest("[data-filter-row]");
    return row&&rowAction(target)?row.querySelector(selector):null;
  }
  function show(entry,x,y){
    if(!entry||entry===dismissed)return hide();
    if(entry!==active){
      active=entry;
      hint.textContent=entry.getAttribute("aria-description");
      hint.hidden=false;
      width=hint.offsetWidth;
      height=hint.offsetHeight;
    }
    const left=x+16+width>innerWidth-10?x-width-14:x+16;
    const top=y+20+height>innerHeight-10?y-height-12:y+20;
    hint.style.transform="translate3d("+Math.max(8,left)+"px,"+Math.max(8,top)+"px,0)";
  }
  root.addEventListener("pointermove",e=>{
    if(e.pointerType==="touch"||e.buttons)return hide();
    show(trigger(e.target),e.clientX,e.clientY);
  },{signal});
  root.addEventListener("pointerout",e=>{
    const next=trigger(e.relatedTarget);
    if(next!==dismissed)dismissed=null;
    if(next!==active)hide();
  },{signal});
  root.addEventListener("focusin",e=>{
    if(!e.target.matches(selector+":focus-visible"))return;
    const rect=e.target.getBoundingClientRect();
    show(e.target,rect.left,rect.bottom-10);
  },{signal});
  root.addEventListener("focusout",()=>{dismissed=null;hide();},{signal});
  window.addEventListener("keydown",e=>{
    if(e.key==="Escape"&&active){dismissed=active;hide();}
  },{signal});
  for(const event of ["pointerdown","blur","resize","scroll"])window.addEventListener(event,hide,{capture:true,signal});
  root.addEventListener("scroll",hide,{capture:true,signal});
  signal.addEventListener("abort",()=>hint.remove(),{once:true});
}

export function filterStrip({h,box,button,agentNames},scope,snapshot,apply){
  const {agent,range}=scope;
  const today=iso(snapshot.data.updated+8*3600000);
  const strip=box("scopeStrip");
  strip.setAttribute("role","group");strip.setAttribute("aria-label",uiText("全局筛选"));
  const select=h("select","scopeAgent");
  select.setAttribute("aria-label",uiText("Agent 类型"));
  select.add(new Option(uiText("全部 Agent"),""));
  for(const [id,title] of Object.entries(agentNames))if(snapshot.data.sources.some(s=>s.id===id)||agent===id)select.add(new Option(uiText("Agent 类型 = ")+title,id));
  select.value=agent;
  select.onchange=()=>apply({agent:select.value},".scopeAgent");
  const remove=button("×",()=>apply({agent:""},".scopeAgent"),"removeAgent");
  remove.hidden=!agent;remove.setAttribute("aria-label",uiText("清除 Agent 筛选"));
  const dates=box("scopeDates");
  const when=h("output","scopeWhen");
  const start=h("input"),end=h("input");
  const first=snapshot.frames.daily_activity.rows.reduce((d,r)=>r.day&&r.day<d?r.day:d,today);
  const last=range?.toDay||today;
  for(const [el,name] of [[start,uiText("开始日期")],[end,uiText("结束日期")]]){
    el.type="date";el.setAttribute("aria-label",name);el.max=today;
    el.onchange=()=>{
      if(!el.value){apply({range:null},".scopeStart");return;}
      if(!valid(el.value)||el.value>today){el.reportValidity();preview(range);return;}
      let fromDay=start.value||first,toDay=end.value||today;
      if(fromDay>toDay){if(el===start)toDay=fromDay;else fromDay=toDay;}
      apply({range:{fromDay,toDay}},el===start?".scopeStart":".scopeEnd");
    };
  }
  start.className="scopeStart";end.className="scopeEnd";
  function preview(value){
    start.value=value?.fromDay||"";end.value=value?.toDay||"";
    if(start.parentElement){
      start.previousElementSibling.textContent=value?.fromDay||uiText("开始日期");
      end.previousElementSibling.textContent=value?.toDay||uiText("结束日期");
    }
    when.textContent=value?((Date.parse(value.toDay)-Date.parse(value.fromDay))/DAY+1)+uiText(" 天"):uiText("全部时间");
    dates.classList.toggle("active",!!value);
  }
  const clear=button("×",()=>apply({range:null},".scopeStart"),"removeDates");
  clear.hidden=!range;clear.setAttribute("aria-label",uiText("清除时间范围"));
  const dateField=(el,title)=>{
    const text=h("span","scopeDateText");
    const field=h("label","scopeDate",text,el);
    field.title=title;
    return field;
  };
  dates.append(dateField(start,uiText("开始日期")),h("span","",uiText("至")),dateField(end,uiText("结束日期")),when,clear);
  preview(range);
  const shortcuts=box("scopeQuick");
  for(const n of [7,30,90]){
    const fromDay=iso(Date.parse(today)-(n-1)*DAY);
    const b=button(uiText("近 ")+n+uiText(" 天"),()=>apply({range:{fromDay,toDay:today}},'.scopeQuick [data-days="'+n+'"]'));
    b.dataset.days=n;b.setAttribute("aria-pressed",String(last===today&&range?.fromDay===fromDay));
    shortcuts.append(b);
  }
  const reset=button(uiText("重置"),()=>apply({agent:"",range:null},".scopeAgent"),"scopeReset");
  reset.disabled=!agent&&!range;
  strip.append(h("strong","scopeLabel",uiText("筛选")),box("scopeClient",select,remove),dates,shortcuts,reset);
  strip.dataset.client=agent;
  return {strip,preview};
}

// Explicit drags filter all boards. A click or an arrow key still inspects a single point.
export function brushDays(plot,points,{preview,apply,scope}){
  let drag;
  const clamp=x=>{
    const rect=plot.getBoundingClientRect();
    return Math.max(0,Math.min(points.length-1,Math.floor((x-rect.left)*points.length/rect.width)));
  };
  const shade=document.createElement("i");shade.className="scopeBrush";shade.hidden=true;plot.append(shade);
  plot.addEventListener("pointerdown",e=>{
    if(e.button||!e.isPrimary)return;
    drag={id:e.pointerId,first:clamp(e.clientX),x:e.clientX};
    plot.setPointerCapture(e.pointerId);
  });
  plot.addEventListener("pointermove",e=>{
    if(!drag||drag.id!==e.pointerId||!drag.range&&Math.abs(drag.x-e.clientX)<5)return;
    const k=clamp(e.clientX),a=Math.min(k,drag.first),b=Math.max(k,drag.first);
    drag.range={fromDay:points[a].day,toDay:points[b].day};
    shade.hidden=false;shade.style.left=100*a/points.length+"%";shade.style.width=100*(b-a+1)/points.length+"%";
    preview(drag.range);
  });
  function clear(){shade.hidden=true;drag=null;preview(scope.range);}
  plot.addEventListener("lostpointercapture",clear);
  plot.addEventListener("pointercancel",clear);
  plot.addEventListener("keydown",e=>{if(e.key==="Escape"&&drag){e.preventDefault();e.stopImmediatePropagation();clear();}},true);
  plot.addEventListener("pointerup",e=>{
    if(drag?.id!==e.pointerId)return;
    const range=drag.range;drag=null;
    if(range)apply({range},".pulsePlot");
  });
}

// Use the daily frames behind each board. Never prorate a monthly total or a disk snapshot.
function summarize(rows){
  const peak=rows.reduce((p,r)=>!p||r.sessions>p.sessions||r.sessions===p.sessions&&r.day>p.day?r:p,null);
  const sum=field=>rows.reduce((n,r)=>n+(r[field]||0),0);
  return {sessions:sum("sessions"),known:sum("known"),tokens:rows.some(r=>r.tokens!=null)?sum("tokens"):null,
    active_days:rows.length,unknown_date:0,peak_day:peak?.day,peak_sessions:peak?.sessions};
}
export const inside=(day,range)=>!range||!!day&&day>=range.fromDay&&day<=range.toDay;
export function sliceDays(frames,range){
  if(!range)return frames;
  const result={...frames};
  const set=(name,rows)=>{result[name]={...frames[name],rows};};
  for(const suffix of ["activity","totals"]){
    const daily=frames["daily_"+suffix].rows.filter(r=>inside(r.day,range));
    set("daily_"+suffix,daily);
    const name=suffix==="activity"?"client_totals":"history_totals";
    set(name,frames[name].rows.map(row=>{
      if(row.state&&!["ready","partial"].includes(row.state))return row;
      const rows=daily.filter(d=>!row.agent||row.agent===d.agent);
      return {...row,...summarize(rows)};
    }));
  }
  // Client comparison uses monthly activity for its sparklines.
  const groups=new Map();
  for(const row of result.daily_activity.rows){
    const month=row.day.slice(0,7);
    const id=row.agent+"/"+month;
    if(!groups.has(id))groups.set(id,{agent:row.agent,month,days:[]});
    groups.get(id).days.push(row);
  }
  set("monthly_activity",[...groups.values()].map(({days,...key})=>({...key,...summarize(days)})));
  return result;
}

// The directory has session creation dates, whereas historical totals include archived records.
export function scopedDirectory(projects,range){
  const filtered=projects.map(project=>{
    const rows=project.rows.filter(row=>inside(row.creation?.day,range));
    return {...project,rows};
  }).filter(p=>p.rows.length);
  const nodes=filtered.flatMap(p=>p.rows).sort((a,b)=>(b.updated||0)-(a.updated||0));
  return {projects:filtered,nodes};
}
