import {uiText} from "./locale.js";
// Only interpret data. No scripts, logged paths or inline SVG nodes enter the page.
const list=x=>Array.isArray(x)?x:[];
const label=x=>typeof x==="string"?x.slice(0,160):"";
const pretty=x=>Number.isFinite(x)?String(+x.toFixed(2)):"—";
function select(el,title,values){
  const s=el("select","sbSelect",values.map((v,i)=>new Option(v,String(i))));
  s.setAttribute("aria-label",title);
  return s;
}
export function strokes(work){
  let state={},rows=[];
  const scale=work.scale>0&&work.scale<=100?Number(work.scale):1;
  work.stages.forEach((stage,index)=>{
    list(stage.commands).forEach((a,offset)=>{
      if(!Array.isArray(a))return;
      const [op,v,w,h]=a;
      if(op==="new")state={};
      if(op==="brush")Object.assign(state,{brush:label(v),size:w*scale,alpha:h});
      if(op==="layer")state.layer=label(v);
      if(op==="ink"&&/^[0-9a-f]{6}$/i.test(label(v)))state.color="#"+v;
      if(op!=="line"&&op!=="poly")return;
      const points=op==="poly"?list(v).slice(0,10000):[[v,w],[h,a[4]]];
      if(points.length<2||!points.every(p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite)))return;
      const k=op==="poly"?work.polyScale??2:scale;
      rows.push({...state,brush:op==="line"?state.brush:null,index,offset:offset+1,n:rows.length+1,op,p:a[5],q:a[6],
        points:points.map(([x,y])=>[x*k,y*k])});
    });
  });
  return rows;
}
function shapes(svg){
  if(typeof svg!=="string"||/<!DOCTYPE/i.test(svg))return null;
  const doc=new DOMParser().parseFromString(svg,"image/svg+xml");
  if(doc.documentElement.localName!=="svg"||doc.querySelector("parsererror"))return null;
  return [...doc.querySelectorAll("path,line,rect,circle,ellipse,polyline,polygon,use,text")].map(n=>n.outerHTML);
}
function fromRecord(data,name,ids){
  if(data?.schema==="drawing.v1"&&data.project===ids.project&&data.session===ids.session)return list(data.works);
  if(Array.isArray(data)&&data.some(a=>["line","poly"].includes(a?.[0])))
    return [{title:name,kind:"Krita",scale:1,polyScale:1,stages:[{name,commands:data}]}];
  if(Array.isArray(data?.log)){
    const stages=[];let ops=[];
    for(const x of data.log){
      if(x?.name==="paint_ops")ops.push(x.n);
      if(x?.name==="paint_export"){stages.push({name:label(x.path),ops});ops=[];}
    }
    if(ops.length)stages.push({name:uiText("未导出"),ops});
    return [{title:name,kind:"Paint MCP",stages}];
  }
  if(Array.isArray(data?.events))return [{title:label(data.subject)||name,kind:"SVG",events:data.events,
    stages:data.events.filter(x=>x?.kind==="draft").map(x=>({name:x.name,time:x.time}))}];
  throw Error(uiText("无法匹配本会话或不支持此文件。"));
}
function valid(w){
  return label(w?.title)&&label(w.kind)&&list(w.stages).length>0&&w.stages.length<=500&&w.stages.every(s=>label(s?.name));
}
// Log order stays stable for concurrent, missing and identical timestamps.
function clock(value){
  if(!value||!Number.isFinite(Date.parse(value)))return uiText("未记录");
  const d=new Date(value),pad=n=>String(n).padStart(2,"0");
  return [d.getFullYear(),pad(d.getMonth()+1),pad(d.getDate())].join("-")+" "+
    [d.getHours(),d.getMinutes(),d.getSeconds()].map(pad).join(":")+"."+String(d.getMilliseconds()).padStart(3,"0");
}
function duration(e){
  const ms=Date.parse(e.end)-Date.parse(e.time);
  if(!Number.isFinite(ms)||ms<0)return uiText("未知");
  return ms<1000?ms+" ms":(ms/1000).toFixed(3)+uiText(" 秒");
}
// A hover preview never changes the selected call or drawing.
function preview(ui,rail,track,describe){
  const tip=ui.el("output","sbTip");
  tip.hidden=true;
  tip.setAttribute("aria-hidden","true");
  rail.append(tip);
  function show(i,x,width){
    tip.textContent=describe(i);
    tip.hidden=false;
    const half=tip.offsetWidth/2;
    tip.style.left=Math.max(half,Math.min(width-half,x))+"px";
  }
  track.onpointermove=e=>{
    if(track.disabled)return;
    const rect=rail.getBoundingClientRect();
    const x=Math.max(0,Math.min(rect.width,e.clientX-rect.left));
    show(Math.round(x/rect.width*Number(track.max)),x,rect.width);
  };
  track.onpointerup=()=>tip.hidden=true;
  track.onkeyup=()=>tip.hidden=true;
  track.addEventListener("input",()=>{
    const width=rail.clientWidth;
    show(Number(track.value),width*track.value/Math.max(1,track.max),width);
  });
  track.onpointerleave=track.onpointercancel=track.onblur=()=>tip.hidden=true;
  track.onkeydown=e=>{if(e.key==="Escape")tip.hidden=true;};
}
function historyStrip(ui,events,partial){
  const {box,el,note,btn}=ui;
  const host=box("sbHistory");
  const tools=[...new Set(events.map(e=>e.tool))];
  const filter=select(el,uiText("筛选会话调用"),[uiText("全部工具"),uiText("绘画线索"),...tools]);
  const title=el("strong"), readout=box("sbLine sbReadout"),body=box("sbHistoryRows");
  const track=el("input","sbRange");
  track.type="range";track.min=0;track.setAttribute("aria-label",uiText("会话调用顺序"));
  const chart=el("canvas","sbCalls");chart.width=2400;chart.height=104;
  const rail=box("sbTrack",chart,track);
  const pins=box("sbPins");
  const help=el("details","sbHelp",el("summary","",uiText("读图说明")),
    note(uiText("横轴按调用顺序排列，柱高按往返用时取对数。短刻痕表示时间未知。")),
    note(uiText("起止标记取自作品关联调用的发出和返回时间。没有关联时只标记会话内的绘画线索。橙线标出当前笔迹，作品按指令顺序匀速播放。")));
  const columns=box("sbEvent sbLabels",[uiText("日志行"),uiText("工具调用"),uiText("绘画线索"),uiText("发出 · 本地时间"),uiText("返回 · 本地时间"),uiText("往返用时")].map(v=>el("span","",v)));
  host.append(box("sbLine",box("sbActions",el("h3","",uiText("会话工具调用")),title),
    box("sbActions",box("sbKey",el("span","",uiText("绘画线索")),el("span","",uiText("其他调用"))),filter)),
    pins,rail,readout,columns,body,help);
  let rows=[],current=-1,links=new Map(),jump=()=>{};
  preview(ui,rail,track,i=>clock(rows[i].time).split(" ").pop()+"  ·  #"+(i+1)+"  "+rows[i].tool+"  ·  "+duration(rows[i]));
  function drawPins(){
    pins.replaceChildren();
    const matches=events.filter(e=>links.size?links.has(e):e.kinds.length);
    pins.hidden=true;
    if(!matches.length)return;
    // Parallel calls may finish out of order. A missing receipt leaves the end unknown.
    const first=matches.reduce((a,b)=>Date.parse(b.time)<Date.parse(a.time)?b:a);
    const complete=matches.every(e=>Date.parse(e.end)>=Date.parse(e.time));
    const last=complete?matches.reduce((a,b)=>Date.parse(b.end)>Date.parse(a.end)?b:a):matches.at(-1);
    const start=matches.every(e=>Number.isFinite(Date.parse(e.time)))?clock(first.time):uiText("未记录"),end=complete?clock(last.end):uiText("未记录");
    const sameDay=start.slice(0,10)===end.slice(0,10);
    const scope=links.size&&!partial?uiText("绘画"):uiText("线索");
    const positions=[];
    for(const [event,name,time] of [[first,uiText("开始"),start],[last,uiText("结束"),end]]){
      const i=rows.indexOf(event);
      if(i<0)continue;
      const x=i/Math.max(rows.length-1,1);
      const stamp=time===uiText("未记录")?time:time.slice(sameDay?11:5);
      const pin=btn([el("span","",scope+name),el("time","",stamp)],()=>choose(i,true),"sbPin");
      pin.title=uiText("本地时间 ")+time+" · "+event.tool+" · L"+event.line;
      pin.style.left=x*100+"%";
      pin.style.setProperty("--shift",x<.25?"0%":x>.75?"-100%":"-50%");
      pins.append(pin);
      positions.push(x);
    }
    pins.hidden=!positions.length;
    pins.classList.toggle("sbStack",positions.length===2&&Math.abs(positions[0]-positions[1])<.48);
  }
  function focus(i,scroll){
    if(i<0||i>=rows.length)return;
    body.children[current]?.removeAttribute("aria-current");
    current=i;
    const e=rows[i],line=body.children[i];
    line.setAttribute("aria-current","true");
    if(scroll)body.scrollTop=line.offsetTop-(body.clientHeight-line.clientHeight)/2;
    track.value=i;
    rail.style.setProperty("--cursor",100*i/Math.max(1,rows.length-1)+"%");
    const start=clock(e.time),end=clock(e.end);
    const times=start+" → "+(start.slice(0,10)===end.slice(0,10)?end.slice(11):end);
    track.setAttribute("aria-valuetext",e.tool+" "+times+uiText(" 往返 ")+duration(e));
    readout.replaceChildren(box("sbActions",el("code","",(i+1)+" / "+rows.length),el("strong","",e.tool),
      el("span","","L"+e.line+(links.has(e)?uiText(" · 阶段 ")+(links.get(e)+1):uiText(" · 无关联阶段")))),
      el("code","",times),el("b","",uiText("往返 ")+duration(e)));
  }
  function choose(i,scroll){
    focus(i,scroll);
    const index=links.get(rows[i]);
    if(index!==undefined)jump(index);
  }
  function render(){
    const f=filter.selectedIndex;
    rows=events.filter(e=>f===0||(f===1?e.kinds.length:e.tool===tools[f-2]));
    current=-1;
    drawPins();
    title.textContent=rows.length+uiText(" 条")+(partial?uiText(" · 部分记录"):"")+uiText("　·　按调用顺序");
    track.max=Math.max(0,rows.length-1);track.disabled=rows.length<2;
    const ctx=chart.getContext("2d");
    ctx.clearRect(0,0,chart.width,chart.height);
    const width=Math.min(20,1700/Math.max(rows.length,1));
    const elapsed=rows.map(e=>Date.parse(e.end)-Date.parse(e.time));
    const peak=elapsed.reduce((max,v)=>Number.isFinite(v)?Math.max(max,v):max,1);
    const nodes=rows.map((e,i)=>{
      const ms=elapsed[i];
      const height=ms>=0?10+86*Math.log1p(ms)/Math.log1p(peak):4;
      ctx.fillStyle=e.kinds.length?"#ed6327":"#758998";
      const x=chart.width*i/Math.max(rows.length-1,1);
      ctx.fillRect(x-width/2,chart.height-height,Math.max(1,width),height);
      const line=btn([el("code","","L"+e.line),el("strong","",e.tool),el("span","",e.kinds.join(" · ")||"—"),
        el("time","",clock(e.time)),el("time","",clock(e.end)),el("b","",duration(e))],()=>choose(i,false),"sbEvent");
      if(e.kinds.length)line.dataset.paint="";
      return line;
    });
    body.replaceChildren(...nodes);
    body.scrollTop=0;
    rail.hidden=columns.hidden=body.hidden=!rows.length;
    if(rows.length)focus(0,false);
    else readout.replaceChildren(note(uiText("当前范围没有可显示的调用。")));
  }
  track.oninput=()=>choose(Number(track.value),true);
  filter.onchange=()=>{
    const last=rows[current];
    render();
    if(rows.includes(last))focus(rows.indexOf(last),true);
    else if(rows.length)choose(0,false);
  };

  render();
  return {host,help,bind(map,fn){links=map;jump=fn;drawPins();focus(current,false);},
    mark(e){if(e&&rows[current]!==e)focus(rows.indexOf(e),true);}};
}
// Resize the viewing area only. Image and overlay always share one fitted box.
function artboard(ui,frame,panel){
  const {box,btn}=ui;
  const grid=box("sbGrid",frame,panel);
  const reset=btn(uiText("自适应"),()=>{
    grid.style.removeProperty("--art-width");
    grid.style.removeProperty("--art-height");
    grid.classList.remove("isWide");
    reset.disabled=true;
  },"sbButton");
  reset.disabled=true;
  for(const [axis,name] of [["x",uiText("宽度")],["y",uiText("高度")],["xy",uiText("大小")]]){
    const grip=btn("",()=>{},"sbGrip sbGrip-"+axis);
    grip.title=uiText("拖动画框调整")+name+uiText("，双击恢复自适应");
    grip.setAttribute("aria-label",uiText("调整画框")+name+uiText("，使用方向键，Home 恢复自适应"));
    let drag;
    function resize(w,h,base=drag||{w:frame.offsetWidth,h:frame.offsetHeight}){
      if(axis.includes("x")){
        const width=Math.min(grid.clientWidth,Math.max(300,w));
        grid.style.setProperty("--art-width",100*width/grid.clientWidth+"%");
        const wide=grid.clientWidth-width<250;
        grid.classList.toggle("isWide",wide);
        // The side grip scales the existing frame. The corner is unconstrained.
        if(axis==="x"){
          const surface=frame.querySelector(".sbSurface");
          const dx=frame.clientWidth-surface.clientWidth,dy=frame.clientHeight-surface.clientHeight;
          h=dy+(base.h-dy)*((wide?grid.clientWidth:width)-dx)/(base.w-dx);
        }
      }
      grid.style.setProperty("--art-height",Math.round(Math.min(2400,Math.max(260,h)))+"px");
      reset.disabled=false;
    }
    grip.onpointerdown=e=>{
      if(e.button!==0||!e.isPrimary)return;
      drag={x:e.clientX,y:e.pageY,w:frame.offsetWidth,h:frame.offsetHeight};
      grip.setPointerCapture(e.pointerId);
    };
    grip.onpointermove=e=>{
      if(drag&&grip.hasPointerCapture(e.pointerId))resize(drag.w+e.clientX-drag.x,drag.h+e.pageY-drag.y);
    };
    grip.onlostpointercapture=()=>drag=null;
    grip.ondblclick=()=>reset.click();
    grip.onkeydown=e=>{
      if(e.key==="Home"){e.preventDefault();reset.click();return;}
      const dx=Number(e.key==="ArrowRight")-Number(e.key==="ArrowLeft");
      const dy=Number(e.key==="ArrowDown")-Number(e.key==="ArrowUp");
      if(!dx&&!dy)return;
      e.preventDefault();
      const step=e.shiftKey?80:16;
      const stored=grid.style.getPropertyValue("--art-width");
      const width=stored?parseFloat(stored)*grid.clientWidth/100:frame.offsetWidth;
      resize(width+dx*step,frame.offsetHeight+dy*step);
    };
    frame.append(grip);
  }
  return {grid,reset};
}
export async function mountDrawing(target,ui,t,active,project){
  const {box,el,btn,note,signal}=ui;
  const ids={session:active.id,project:project.id,archived:!!active.archived};
  let data={},timer,unavailable=false;
  try{
    const r=await fetch("/api/v1/local/drawing",{method:"POST",signal,body:JSON.stringify(ids),
      headers:{"Content-Type":"application/json","X-AR-Action":"drawing"}});
    if(!r.ok)throw Error();
    const result=await r.json();
    if(result.session!==ids.session||result.project!==ids.project)throw Error();
    data=result;
  }catch{unavailable=true;}
  if(signal.aborted)return;
  const calls=list(data.events).map(e=>({...e,tool:e.tool||uiText("未知工具"),kinds:list(e.kinds),batches:list(e.batches)}));
  const evidence=calls.filter(e=>e.kinds.length);
  const history=historyStrip(ui,calls,!!data.partial);
  if(unavailable||!data.allTools){
    if(unavailable)history.host.prepend(note(uiText("会话工具历史暂不可用。")));
    else{
      history.host.querySelector("h3").textContent=uiText("绘画线索");
      history.help.append(note(uiText("当前服务只提供绘画线索，无法核对全部调用和往返用时。")));
    }
  }
  const stats=box("sbStats"),pane=box("sbPane"),status=note(""),controls=box("sbActions");
  const file=el("input");file.type="file";file.multiple=true;file.hidden=true;file.accept=".json,.svg,.jpg,.jpeg,.png";
  const stop=()=>{clearInterval(timer);timer=null;};
  signal.addEventListener("abort",stop,{once:true});
  target.replaceChildren(box("sbLine",box("sbActions",el("h2","",t.title),stats),controls),file,status,pane,history.host);
  let works=list(data.works).filter(valid);
  const match=w=>(w.title+" "+w.kind).toLowerCase().includes((t.match||"").toLowerCase());
  function refresh(index=0){
    const options=works.filter(match);
    const choose=select(el,uiText("作品"),options.map(w=>w.kind+"　/　"+w.title));
    controls.replaceChildren(options.length?choose:"",btn(uiText("载入本地记录"),()=>file.click(),"sbButton"));
    if(!options.length){
      pane.replaceChildren(note(unavailable?uiText("本机服务未提供绘画记录。"):evidence.length?uiText("找到绘画线索，见下方工具历史。尚未关联作品。"):uiText("当前会话暂无匹配的绘画记录。")),
        note(uiText("可选取 SVG、Krita 指令、Paint record.json、SVG run.json、阶段图或本会话的 drawing.v1 包。手动载入仅在本页有效。")));
      return;
    }
    choose.onchange=()=>{stop();try{draw(options[choose.selectedIndex]);}catch{pane.replaceChildren(note(uiText("作品记录不完整，无法展示。")));}};
    choose.selectedIndex=Math.min(index,options.length-1);choose.onchange();
  }
  file.onchange=async()=>{
    const files=Array.from(file.files);file.value="";if(!files.length)return;
    try{
      if(files.length>100||files.reduce((n,f)=>n+f.size,0)>33554432)throw Error(uiText("单次最多 100 个文件，合计 32 MiB。"));
      const added=[],svg=[],images=[],failures=[];
      for(const f of files){
        try{
          if(/\.svg$/i.test(f.name)){
            const text=await f.text();if(!shapes(text))throw Error(uiText("无效 SVG。"));
            svg.push({name:f.name,svg:text});
          }else if(/^image\/(png|jpeg)$/.test(f.type)){
            const preview=await new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result);r.onerror=reject;r.readAsDataURL(f);});
            images.push({name:f.name,preview});
          }else{
            const records=fromRecord(JSON.parse(await f.text()),f.name,ids).filter(valid);
            if(!records.length)throw Error(uiText("没有有效作品。"));
            for(const record of records)added.push(record);
          }
        }catch(e){failures.push(e instanceof SyntaxError?uiText("文件不是有效的 JSON。"):e.message||uiText("读取失败。"));}
      }
      if(signal.aborted)return;
      if(failures.length===files.length)throw Error(failures.length===1?failures[0]:uiText("所选文件均无法读取或匹配。"));
      if(svg.length)added.push({title:svg[0].name,kind:"SVG",stages:svg});
      if(images.length)added.push({title:images[0].name,kind:uiText("阶段图"),stages:images});
      const items=added.filter(valid).filter(match);
      if(!items.length)throw Error(uiText("没有匹配此模板的有效作品。"));
      works=items.concat(works);refresh();
      status.textContent=uiText("手动载入 · 仅当前页面有效，时间和来源未经验证。")+
        (failures.length?uiText("已跳过 ")+failures.length+uiText(" 个文件。"):"");
    }catch(e){status.textContent=e instanceof SyntaxError?uiText("文件不是有效的 JSON。"):e.message||uiText("读取失败。");}
  };
  if(data.packetError)status.textContent=uiText("本地作品包无效或过大。");
  refresh();
  function draw(w){
    const stages=w.stages, rows=strokes(w), panel=box("sbInfo"), frame=box("sbFrame"),strip=box("sbFilm");
    const brushes=[...new Set(rows.map(x=>x.brush).filter(Boolean))];
    const brush=select(el,uiText("笔刷"),[uiText("全部笔刷"),...brushes]);
    const track=el("input","sbRange");track.type="range";track.min=0;track.setAttribute("aria-label",uiText("绘制顺序"));
    const groups=stages.map(()=>[]);
    for(const r of rows)groups[r.index].push(r);
    const all=groups.flatMap((group,index)=>group.length?group:[{index}]);
    const linked=stages.map(s=>s.batch?calls.find(e=>e.batches.includes(s.batch)):null);
    const links=new Map();
    linked.forEach((e,i)=>{if(e&&!links.has(e))links.set(e,i);});
    let current=-1,subset=all,pos=0;
    const progress=el("code","sbProgress");
    const timeline=box("sbTrack sbSequence",strip,track);
    const step=rows.length?uiText("步"):uiText("阶段");
    brush.hidden=!brushes.length;
    const play=btn(uiText("播放"),()=>{
      if(timer)return pause();
      if(pos===subset.length-1)seek(0);
      play.textContent=uiText("暂停");play.classList.add("isPlaying");
      timer=setInterval(()=>{seek(pos+1);if(pos===subset.length-1)pause();},rows.length?160:1200);
    },"sbPrimary sbPlay");
    function pause(){stop();play.textContent=uiText("播放");play.classList.remove("isPlaying");}
    function skip(dir){
      const name=(dir<0?uiText("上一"):uiText("下一"))+step;
      const button=btn("",()=>{pause();seek(pos+dir);},"sbSkip");
      button.title=name;button.setAttribute("aria-label",name);
      button.dataset.dir=dir;
      return button;
    }
    const prev=skip(-1),next=skip(1);
    const surface=box("sbSurface");
    frame.append(surface);
    const {grid,reset}=artboard(ui,frame,panel);
    const tools=box("sbLine sbTransport",box("sbActions",prev,play,next,progress),box("sbActions",brush,reset));
    preview(ui,timeline,track,i=>{
      const r=subset[i];
      return label(stages[r.index].name)+(r.n?uiText(" · 第 ")+r.n+uiText(" 笔"):"");
    });
    function film(){
      strip.replaceChildren();
      const counts=stages.map(()=>0);
      for(const r of subset)counts[r.index]++;
      stages.forEach((s,i)=>{
        if(!counts[i])return;
        const part=el("span","",el("b","",String(i+1).padStart(2,"0")),el("em","",label(s.name).split("/").pop()));
        // Native range snaps at half-steps, so the end cells have half the width.
        const ends=Number(subset[0].index===i)+Number(subset.at(-1).index===i);
        part.style.flex=String(subset.length===1?1:counts[i]-ends/2);part.dataset.stage=i;
        strip.append(part);
      });
      track.disabled=play.disabled=subset.length<2;
      timeline.hidden=prev.hidden=play.hidden=next.hidden=subset.length<2;
    }
    const canvas=el("canvas","sbOverlay");
    canvas.width=1400;canvas.height=Math.min(2400,Math.max(1,Math.round(1400*w.height/w.width)||900));
    const picture=box("sbPhoto");
    const mark=btn(uiText("显示笔迹"),()=>{
      mark.setAttribute("aria-pressed",String(!picture.classList.toggle("sbClean")));
    },"sbButton sbMark");
    mark.setAttribute("aria-pressed","true");
    tools.lastChild.prepend(mark);
    const field=(name,value)=>box("sbField",el("span","",name),el("b","",value));
    function show(index,row){
      const s=stages[index];
      if(current!==index){
        current=index;
        for(const part of strip.children)part.classList.toggle("isCurrent",Number(part.dataset.stage)===index);
        history.mark(linked[index]);
        const img=el("img");img.alt=label(s.name);
        const src=typeof s.preview==="string"&&/^data:image\/(jpeg|png);base64,/.test(s.preview)?s.preview:
          shapes(s.svg)?"data:image/svg+xml;charset=utf-8,"+encodeURIComponent(s.svg):"";
        surface.replaceChildren(src?picture:note(uiText("此阶段没有预览图")));
        if(src){
          picture.replaceChildren(img,canvas);
          img.onload=()=>{
            if(img.parentNode!==picture)return;
            const ratio=img.naturalWidth/img.naturalHeight;
            picture.style.setProperty("--ratio",Number.isFinite(ratio)&&ratio>0?ratio:1);
          };
          img.onerror=()=>{if(img.parentNode===picture){surface.replaceChildren(note(uiText("阶段图无法显示")));mark.hidden=true;}};
          img.src=src;
        }
      }
      const ev=linked[index];
      panel.replaceChildren(box("sbLine",el("span","sbBadge",uiText("阶段 ")+String(index+1).padStart(2,"0")+" / "+stages.length),
        el("code","",ev?"L"+ev.line:w.kind)),el("h3","",label(s.name)),el("time","",ev?clock(ev.time):label(s.time)||uiText("未记录时间")));
      canvas.hidden=!row||!(w.width>0&&w.height>0);
      mark.hidden=canvas.hidden||!frame.contains(picture);
      if(row){
        const swatch=el("i","sbSwatch");swatch.style.backgroundColor=row.color||"transparent";
        const line=row.op==="line";
        panel.append(box("sbInk",swatch,box("",el("b","",line?row.brush||uiText("未知笔刷"):uiText("多边形填色")),
          el("code","",row.color||uiText("色值未知"))),el("code","",Number.isFinite(row.alpha)?pretty(row.alpha*100)+uiText("% 不透明"):"")),
          field(uiText("图层"),row.layer||uiText("默认图层")),
          field(line?uiText("笔径"):uiText("顶点"),line?pretty(row.size)+(w.width?" px":uiText(" 指令单位")):row.points.length+uiText(" 个")),
          line?field(uiText("压力"),pretty(row.p)+" → "+pretty(row.q)):"",
          field(line?uiText("起止坐标"):uiText("前两点"),row.points.slice(0,2).map(p=>p.map(pretty).join(", ")).join(" → ")),
          field(uiText("指令 ")+row.offset,uiText("第 ")+row.n+uiText(" 笔 / ")+rows.length));
        if(!canvas.hidden){
          const ctx=canvas.getContext("2d");ctx.clearRect(0,0,canvas.width,canvas.height);ctx.beginPath();
          row.points.forEach(([x,y])=>ctx.lineTo(x*canvas.width/w.width,y*canvas.height/w.height));
          if(row.op==="poly")ctx.closePath();
          ctx.lineCap="round";ctx.lineWidth=9;ctx.strokeStyle="#fff";ctx.stroke();ctx.lineWidth=5;ctx.strokeStyle="#ff5815";ctx.stroke();
        }
      }else if(w.kind==="SVG"){
        const now=shapes(s.svg),before=index?shapes(stages[index-1].svg):null;
        panel.append(el("strong","",now?now.length+uiText(" 个图形元素"):uiText("仅有版本记录")));
        if(now&&before){
          const counts=new Map();for(const item of before)counts.set(item,(counts.get(item)||0)+1);
          let same=0;for(const item of now)if(counts.get(item)){same++;counts.set(item,counts.get(item)-1);}
          panel.append(note(uiText("相比上一版，新增或改写 ")+(now.length-same)+uiText("，移除或替换 ")+(before.length-same)+"。"));
        }
        panel.append(note(uiText("按元素标记比较，未计入父组样式变化。元素顺序不能确定落笔时间。")));
      }else if(list(s.ops).length)panel.append(el("strong","",s.ops.length+uiText(" 个批次")),note(s.ops.filter(Number.isSafeInteger).join(" + ")+uiText(" 次操作")),note(uiText("仅有批次汇总，无法还原单笔。")));
      else panel.append(note(uiText("按阶段展示，没有逐笔记录。")));
    }
    function seek(n){
      pos=Math.max(0,Math.min(n,subset.length-1));track.max=subset.length-1;track.value=pos;
      prev.disabled=pos===0;next.disabled=pos===subset.length-1;
      const row=subset[pos];
      timeline.style.setProperty("--cursor",100*pos/Math.max(1,subset.length-1)+"%");
      progress.textContent=(rows.length?uiText("绘制顺序 "):uiText("阶段 "))+(pos+1)+" / "+subset.length+"　·　"+label(stages[row.index].name);
      track.setAttribute("aria-valuetext",progress.textContent);
      show(row.index,row.op?row:null);
    }
    track.oninput=()=>{pause();seek(Number(track.value));};
    brush.onchange=()=>{pause();subset=brush.selectedIndex?rows.filter(r=>r.brush===brushes[brush.selectedIndex-1]):all;current=-1;film();seek(0);};
    history.bind(links,index=>{
      pause();brush.selectedIndex=0;subset=all;current=-1;film();seek(all.findIndex(r=>r.index===index));
    });
    const lines=rows.filter(r=>r.op==="line").length,ops=stages.flatMap(s=>list(s.ops)).filter(Number.isSafeInteger);
    stats.textContent=stages.length+uiText(" 个阶段")+(rows.length?"　·　"+lines.toLocaleString()+uiText(" 条线段　·　")+(rows.length-lines)+uiText(" 次填色　·　")+brushes.length+uiText(" 种笔刷"):ops.length?"　·　"+ops.length+uiText(" 个批次　·　")+ops.reduce((a,b)=>a+b,0).toLocaleString()+uiText(" 次操作"):"");
    pane.replaceChildren(box("sbStudio",grid,tools,timeline));
    if(list(w.events).length)pane.append(el("details","sbLogs",el("summary","",uiText("工作记录 · ")+w.events.length),
      ...w.events.slice(0,500).map(e=>box("sbLine",label(e?.time),label(e?.kind),label(e?.name),label(e?.status)))));
    film();seek(0);
  }
}
