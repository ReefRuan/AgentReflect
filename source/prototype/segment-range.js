import {uiText} from "./locale.js";
// Keep time and the positions of the handles on the same scale, including idle periods.
export const moment=t=>new Date(t+28800000).toISOString().slice(5,16).replace("T"," ");
const clamp=(n,a,b)=>Math.max(a,Math.min(b,n));
export function messageRange({el,box,btn},items,state,refresh){
  const dated=items.filter(m=>Number.isFinite(m.at));
  const times=dated.map(m=>m.at);
  const start=Math.min(...times),end=Math.max(...times),span=end-start;
  const label=el("span","segPeriod"),readout=el("span","segReadout");
  const reset=btn(uiText("全部时间"),()=>change(0,1),"segReset");
  const heading=box("segHead",el("span","coNo","01"),el("h3","",uiText("对话历程")),label,reset);
  const density=box("tlDensity"),selection=box("tlWindow");
  const left=box("tlGrip tlLeft"),right=box("tlGrip tlRight");
  const rail=box("tlRail",density,selection,left,right);
  const root=box("segTime",heading,box("tlOverview",rail),readout);
  const bins=Array.from({length:120},()=>({n:0,node:el("i")}));
  const clock=f=>Math.round(start+span*f);
  const fraction=t=>span?(t-start)/span:0;
  const bin=m=>bins[Math.min(bins.length-1,Math.floor(fraction(m.at)*bins.length))];
  for(const m of dated)bin(m).n++;
  const peak=Math.max(1,...bins.map(b=>b.n));
  for(const {n,node} of bins){
    node.style.height=n?Math.max(4,100*n/peak)+"%":"0";
    density.append(node);
  }
  let lo=0,hi=1;
  const minSpan=Math.min(1/bins.length,60000/Math.max(1,span));
  const from=state.lo??start,to=state.hi??end;
  if(span>0&&from>=start&&to<=end&&to>from){
    lo=fraction(from);hi=fraction(to);
  }
  for(const [node,title] of [[left,uiText("起始时间")],[selection,uiText("平移选区")],[right,uiText("结束时间")]]){
    node.tabIndex=0;
    node.setAttribute("role","slider");
    node.setAttribute("aria-label",title);
    node.title=title+uiText(" · 左右键微调");
    node.onkeydown=e=>{
      if(!["ArrowLeft","ArrowRight","Home","End"].includes(e.key))return;
      e.preventDefault();
      const delta=({Home:-1,End:1,ArrowLeft:-1/120,ArrowRight:1/120})[e.key];
      move(node,lo,hi,delta);
    };
  }
  function change(a,b){
    lo=clamp(a,0,1);hi=clamp(b,0,1);
    if(lo<1e-8)lo=0;
    if(hi>1-1e-8)hi=1;
    state.lo=lo?clock(lo):null;state.hi=hi<1?clock(hi):null;
    paint();
    refresh();
  }
  function move(target,a,b,delta){
    if(target===left)change(clamp(a+delta,0,b-minSpan),b);
    else if(target===right)change(a,clamp(b+delta,a+minSpan,1));
    else{
      const distance=clamp(delta,-a,1-b);
      change(a+distance,b+distance);
    }
  }
  const pos=e=>{const r=rail.getBoundingClientRect();return clamp((e.clientX-r.left)/r.width,0,1);};
  rail.onpointerdown=e=>{
    if(e.button!==0)return;
    const at=pos(e),a=lo,b=hi,target=e.target.closest("[role=slider]");
    const draw=!target||(target===selection&&a===0&&b===1);
    rail.setPointerCapture(e.pointerId);
    rail.onpointermove=event=>{
      const x=pos(event);
      if(!draw)return move(target,a,b,x-at);
      const l=Math.min(x,at,1-minSpan);
      change(l,Math.max(l+minSpan,x,at));
    };
    rail.onlostpointercapture=()=>{rail.onpointermove=null;};
  };
  rail.ondblclick=()=>change(0,1);
  function paint(){
    const startLabel=moment(clock(lo)),endLabel=moment(clock(hi));
    label.textContent=startLabel+" — "+endLabel;
    reset.disabled=!lo&&hi===1;
    left.style.left=selection.style.left=lo*100+"%";
    right.style.left=hi*100+"%";
    bins.forEach(({node},i)=>node.classList.toggle("outside",i+1<=lo*bins.length||i>=hi*bins.length));
    selection.style.width=(hi-lo)*100+"%";
    selection.classList.toggle("narrow",hi-lo<.04);
    for(const [node,value,min,max,text] of [[left,lo,0,hi-minSpan,startLabel],[right,hi,lo+minSpan,1,endLabel],[selection,lo,0,1-hi+lo,label.textContent]]){
      for(const [key,n] of Object.entries({min,max,now:value}))node.setAttribute("aria-value"+key,String(Math.round(n*10000)));
      node.setAttribute("aria-valuetext",text);
    }
  }
  if(span>0){
    paint();
    const axis=box("segAxis");
    for(let i=0;i<=4;i++)axis.append(el("span","",moment(clock(i/4)).slice(span<86400000?6:0)));
    rail.after(axis);
    const hint=uiText("按全部消息数 · 拖动两端选时间，中间可平移");
    readout.textContent=hint;
    rail.addEventListener("pointermove",e=>{
      const i=Math.min(bins.length-1,Math.floor(pos(e)*bins.length));
      readout.textContent=moment(clock(i/bins.length))+" — "+moment(clock((i+1)/bins.length))+" · "+bins[i].n+uiText(" 条消息");
    });
    rail.onpointerleave=()=>{readout.textContent=hint;};
  }else{
    rail.parentNode.hidden=reset.hidden=true;
    label.textContent=dated.length?moment(start):uiText("无有效时间");
    readout.textContent=uiText("没有可划分的时间跨度，展示全部消息");
  }
  if(items.length!==dated.length)root.append(el("span","segReadout"," · "+(items.length-dated.length)+uiText(" 条无时间，仅计入全部时间")));
  return {root,includes:m=>(!lo&&hi===1)||(m.at>=clock(lo)&&m.at<=clock(hi)),
    highlight(hits){
      for(const b of bins)b.node.classList.remove("hit");
      for(const m of hits)if(Number.isFinite(m.at))bin(m).node.classList.add("hit");
    }};
}
