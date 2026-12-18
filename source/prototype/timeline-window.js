import {uiText} from "./locale.js";
import {waitCoverage} from "./analysis.js";

const clamp=(n,l,h)=>Math.max(l,Math.min(n,h));
const clock=t=>new Date(t+8*3600000).toISOString().replace("T"," ");
export const formatMoment=t=>clock(t).slice(5,23);
const duration=n=>n<1000?n+" ms":n<60000?+(n/1000).toFixed(2)+uiText(" 秒"):
  n<3600000?Math.floor(n/60000)+uiText(" 分 ")+Math.floor(n%60000/1000)+uiText(" 秒"):
  Math.floor(n/3600000)+uiText(" 小时 ")+Math.floor(n%3600000/60000)+uiText(" 分");
export const intersects=(e,{lo,hi})=>!!e&&(e.end>e.time?e.time<hi&&e.end>lo:e.time>=lo&&e.time<=hi);

export function readWindow(series,q){
  const start=series[0].time;
  const end=series.reduce((max,e)=>Math.max(max,e.end??e.time),start+1);
  const dateStart=Date.parse(q.get("range")+"T00:00:00+08:00");
  const a=q.has("lo")?Number(q.get("lo")):dateStart;
  const b=q.has("hi")?Number(q.get("hi")):dateStart+86400000-1;
  const valid=Number.isSafeInteger(a)&&Number.isSafeInteger(b)&&a<b&&a<end&&b>start;
  return {start,end,lo:valid?Math.max(a,start):start,hi:valid?Math.min(b,end):end};
}

// The overview always uses the full domain. Rows and statistics use the same window.
export function projectTimeline({el,box,button,note,index,stage,series,pos,windowRange,waiting,inspector,pickEvent,update,layered=false}){
  const {start,end}=windowRange,span=end-start;
  let {lo,hi}=windowRange;
  const minimum=Math.min(1000,span,hi-lo);
  const small=t=>el("span","aDim",t);
  const density=box("tlDensity"),selection=box("tlWindow");
  const left=el("div","tlGrip tlLeft"),right=el("div","tlGrip tlRight");
  const rail=box("tlRail",density,selection,left,right);
  const overview=box("tlOverview",rail);
  const bins=new Array(144).fill(0);
  density.setAttribute("aria-hidden","true");
  for(const e of series)bins[Math.min(bins.length-1,Math.floor((e.time-start)/span*bins.length))]++;
  const peak=Math.max(1,...bins);
  for(const n of bins){
    const bar=el("i");
    bar.style.height=100*Math.sqrt(n/peak)+"%";density.append(bar);
  }
  for(const [target,label] of [[left,uiText("时间范围起点")],[right,uiText("时间范围终点")],[selection,uiText("平移时间范围")]]){
    target.tabIndex=0;target.setAttribute("role","slider");target.setAttribute("aria-label",label);
    target.title=label+uiText(" · 可用左右方向键微调");
  }
  const range=el("strong","tlRange"),scale=small(""),count=small("");
  const reset=button(uiText("全部时间"),()=>commit(start,end),null,"tlReset");
  function zoom(center,width,focus){
    width=clamp(Math.round(width),minimum,span);
    const from=clamp(Math.round(center-width/2),start,end-width);
    commit(from,from+width,focus);
  }
  const minus=button("−",()=>zoom((lo+hi)/2,2*(hi-lo),".tlOut"),null,"tlOut");
  const plus=button("＋",()=>zoom((lo+hi)/2,(hi-lo)/2,".tlIn"),null,"tlIn");
  minus.setAttribute("aria-label",uiText("缩小时间线"));plus.setAttribute("aria-label",uiText("放大时间线"));
  const caption=box("tlCaption",range,scale,box("tlZoom",minus,plus,reset));
  const stats=box("tlStats");
  const legend=box("trackLegend",...["创建","读取","更新","工单","等待","重叠"].map(k=>el("span","kind"+k,uiText(k))));
  const plot=box("sessionTracks");
  plot.tabIndex=0;plot.setAttribute("aria-label",uiText("活动与等待，左右键逐条查看，Home 与 End 定位首尾"));
  const slot=el("span","tlPosition");
  const previous=button(uiText("上一条"),()=>move(-1),null,"tlStep");
  const next=button(uiText("下一条"),()=>move(1),null,"tlStep");
  const controls=box("tlSteps",previous,slot,next);
  stage.append(caption,overview,box("tlEnds",small(clock(start).slice(5,19)),small(uiText("拖动两端放大 · 拖动选区平移")),small(clock(end).slice(5,19))),
    stats,box("tlCaption",layered?small(uiText("北京时间 · 逐条核对记录")):legend,controls),plot);
  if(!layered)stage.append(note(uiText("北京时间 · 活动点包含创建、最近更新、每项 Skill 最近读取及最近工单写入。重叠表示至少两个不同会话同时等待。")));
  const missing=waiting?.rows.filter(r=>r.elapsed_ms==null)||[];
  if(waiting){
    const info=el("details","tlGaps",el("summary","",uiText("等待记录 · ")+missing.length+uiText(" 条未配对或时间异常")),
      note(uiText("采集窗口外 ")+(waiting.coverage.dropped??uiText("未知"))+uiText(" 条 · 不可读 ")+(waiting.coverage.unavailable??uiText("未知"))+uiText(" 个会话。未配对记录不计入时长。")));
    for(const w of missing)info.append(note([index.get(w.session)?.name,w.tool,w.status,"L"+(w.start_line??w.end_line??"—")].join(" · ")));
    stage.append(info);
  }
  const lanes=new Map(),marks=[];
  for(const [i,event] of series.entries()){
    if(!lanes.has(event.id)){
      const name=index.get(event.id).name,label=el("span","trackName",name);
      label.title=name;
      const lane=box("trackLane");
      lanes.set(event.id,{lane,row:box("trackRow",label,lane),items:[]});
    }
    const {lane,items}=lanes.get(event.id);
    const dot=button("",()=>pickEvent(i,".sessionTracks"),pos===i,"trackDot kind"+event.kind);
    dot.tabIndex=-1;
    dot.title=index.get(event.id).name+" · "+formatMoment(event.time)+(event.end?uiText(" 至 ")+formatMoment(event.end):"")+" · "+event.title;
    dot.setAttribute("aria-label",dot.title);
    lane.append(dot);items.push(i);marks.push(dot);
  }
  const axis=box("trackAxis"),overlaps=box("trackLane tlOverlapLane");
  const header=box("tlSticky",box("trackRow trackHeader",count,axis),box("trackRow tlOverlap",small(uiText("跨会话重叠")),overlaps));
  const sorted=[...lanes.values()].sort((a,b)=>b.items.length-a.items.length);
  const empty=box("aBlank",uiText("选区内没有活动或等待记录。可平移选区或恢复全部时间。"));
  plot.append(header,...sorted.map(r=>r.row),empty);
  const cursor=box("aCursor");
  if(pos>=0)marks[pos].parentElement.append(cursor);
  let visible=[];
  function move(delta){
    if(!visible.length)return;
    const at=visible.indexOf(pos);
    const i=at<0?(delta>0?0:visible.length-1):clamp(at+delta,0,visible.length-1);
    pickEvent(visible[i],".sessionTracks");
  }
  plot.onkeydown=e=>{
    if(!visible.length)return;
    const jump={Home:-Infinity,End:Infinity,ArrowLeft:-1,ArrowRight:1}[e.key];
    if(typeof jump!=="number")return;
    e.preventDefault();
    if(!Number.isFinite(jump))pickEvent(visible[jump>0?visible.length-1:0],".sessionTracks");
    else move(jump);
  };
  function paint(){
    const width=hi-lo;
    const x=t=>100*clamp((t-lo)/width,0,1);
    const a=100*(lo-start)/span,b=100*(hi-start)/span;
    left.style.left=selection.style.left=a+"%";right.style.left=b+"%";selection.style.width=(b-a)+"%";
    for(const [n,min,max,v] of [[left,start,hi-minimum,lo],[right,lo+minimum,end,hi],[selection,start,end-width,lo]]){
      n.setAttribute("aria-valuemin",min);n.setAttribute("aria-valuemax",max);
      n.setAttribute("aria-valuenow",v);n.setAttribute("aria-valuetext",formatMoment(v));
    }
    const precision=width<10000?23:19;
    range.textContent=clock(lo).slice(5,precision)+"   —   "+clock(hi).slice(5,precision);
    scale.textContent=width===span?uiText("全时段"):duration(width)+" · "+(span/width).toLocaleString("zh-CN",{maximumFractionDigits:1})+"×";
    reset.disabled=minus.disabled=width===span;
    plus.disabled=width<=minimum;
    selection.classList.toggle("narrow",width<span/45);
    axis.replaceChildren();
    for(let i=0;i<=4;i++){
      const t=clock(lo+Math.round(width*i/4));
      const label=small(width>=86400000?t.slice(5,16):t.slice(11,width<10000?23:19));
      label.style.left=i*25+"%";axis.append(label);
    }
    const viewport={lo,hi},waits=[];
    let spans=0;
    visible=[];
    let sources=0;
    const occupied=new Set();
    for(const [i,e] of series.entries()){
      const mark=marks[i],hit=intersects(e,viewport);
      mark.hidden=!hit;
      if(!hit)continue;
      visible.push(i);occupied.add(e.id);
      mark.style.left=x(e.time)+"%";
      if(i===pos)cursor.style.left=mark.style.left;
      if(e.wait||e.kind==="跨度"){
        if(e.wait)waits.push(e.wait);else spans++;
        mark.style.width=(x(e.end)-x(e.time))+"%";
      }
    }
    for(const [id,{row}] of lanes){
      row.hidden=!occupied.has(id);
      if(!row.hidden)sources++;
    }
    count.textContent=sources+uiText(" 个会话");
    const at=visible.indexOf(pos);
    cursor.hidden=at<0;empty.hidden=visible.length>0;
    previous.disabled=!visible.length||at===0;next.disabled=!visible.length||at===visible.length-1;
    slot.textContent=at<0?visible.length+uiText(" 条"):(at+1)+" / "+visible.length;
    const {union,overlap,perRow,segments,peak}=waitCoverage(waits,lo,hi);
    const metric=(key,v)=>box("tlMetric",small(key),el("strong","",String(v)));
    stats.replaceChildren(metric(uiText("活动点"),visible.length-waits.length-spans),metric(uiText("等待区间"),waits.length),
      metric(uiText("等待去重时长"),duration(union)),metric(uiText("跨会话重叠"),duration(overlap)));
    if(layered){
      if(waiting)stats.append(metric(uiText("同时等待峰值"),peak+uiText(" 个会话")));
      else{
        stats.replaceChildren(metric(uiText("活动点"),visible.length-spans),small(uiText("等待未展示或未提供")));
        overlaps.parentNode.hidden=true;
      }
    }
    overlaps.replaceChildren();
    for(const s of segments){
      const band=el("i","kind重叠");
      band.style.left=x(s.start)+"%";band.style.width=(x(s.end)-x(s.start))+"%";
      band.title=formatMoment(s.start)+uiText(" 至 ")+formatMoment(s.end)+" · "+duration(s.end-s.start);overlaps.append(band);
    }
    const chosen=series[pos];
    const detail=inspector.querySelector(".waitDetail");
    if(detail&&chosen?.wait)detail.textContent=at<0?uiText("位于选区外"):uiText("窗内等待 ")+duration(Math.min(hi,chosen.end)-Math.max(lo,chosen.time))+uiText(" · 与其他会话重叠 ")+duration(perRow.get(chosen.wait)||0);
  }
  function commit(a,b,focus){
    const clear=pos>=0&&!intersects(series[pos],{lo:a,hi:b});
    update({lo:a===start&&b===end?null:a,hi:a===start&&b===end?null:b,range:null,
      ...(clear?{pick:null,tick:null,cap:null}:{})},focus);
  }
  if(series[pos]?.wait){
    const e=series[pos];
    const inspect=button(uiText("放大到这段等待"),()=>zoom((e.time+e.end)/2,Math.max(1000,(e.end-e.time)*1.5),".sessionTracks"),null,"aText");
    inspector.querySelector(".waitDetail")?.after(inspect);
  }
  let drag,frame;
  function change(target,a,b,d){
    if(target===left)lo=clamp(a+d,start,b-minimum);
    if(target===right)hi=clamp(b+d,a+minimum,end);
    if(target===selection){
      lo=clamp(a+d,start,end-(b-a));hi=lo+(b-a);
    }
  }
  rail.onpointerdown=e=>{
    if(e.button!==0||drag||![left,right,selection].includes(e.target))return;
    e.preventDefault();
    drag={target:e.target,x:e.clientX,a:lo,b:hi,width:rail.getBoundingClientRect().width,id:e.pointerId};
    rail.setPointerCapture(e.pointerId);rail.classList.add("moving");
  };
  rail.onpointermove=e=>{
    if(!drag||drag.id!==e.pointerId)return;
    change(drag.target,drag.a,drag.b,Math.round(span*(e.clientX-drag.x)/drag.width));
    if(!frame)frame=requestAnimationFrame(()=>{frame=null;paint()});
  };
  rail.onpointerup=e=>{
    if(!drag||drag.id!==e.pointerId)return;
    rail.onpointermove(e);
    const {a,b}=drag;drag=null;rail.classList.remove("moving");cancelAnimationFrame(frame);frame=null;
    if(lo!==a||hi!==b)commit(lo,hi);else paint();
  };
  rail.onlostpointercapture=rail.onpointercancel=()=>{
    if(!drag)return;
    lo=drag.a;hi=drag.b;drag=null;rail.classList.remove("moving");paint();
  };
  rail.onkeydown=e=>{
    const dir={ArrowRight:1,ArrowLeft:-1,ArrowUp:1,ArrowDown:-1,Home:-Infinity,End:Infinity}[e.key];
    if(typeof dir!=="number")return;
    e.preventDefault();
    const delta=Number.isFinite(dir)?dir*Math.max(1,Math.round((hi-lo)/(e.shiftKey?10:100))):dir;
    change(e.target,lo,hi,delta);
    commit(lo,hi,e.target===selection?".tlWindow":e.target===left?".tlLeft":".tlRight");
  };
  paint();
  if(pos>=0&&!marks[pos].hidden)plot.scrollTop=marks[pos].closest(".trackRow").offsetTop-plot.clientHeight/2;
}
