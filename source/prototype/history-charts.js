import {agentTrigger,brushDays} from "./overview-filter.js";
import {dateMap} from "./activity-map.js";
// Beijing start-day cohorts, sourced only from the local history snapshot.
const DAY=86400000;
const iso=t=>new Date(t).toISOString().slice(0,10);
const total=values=>values.reduce((sum,n)=>sum+(n??0),0);
const dateLabel=d=>d.slice(5).replace("-",".");
const stamp=d=>Date.parse(d+"T00:00:00Z");
const fmt=n=>n==null?"—":n.toLocaleString("zh-CN");

export function historyCharts(ui,sources,updated,state,locate,byDay,inspectDay,scope){
  const {box,h,button,label,link,agentNames,short,size,board}=ui;
  const end=stamp(iso(updated+8*3600000));
  const clients=sources.map(s=>{
    const days=new Map(s.days.filter(r=>r.day).map(r=>[r.day,r]));
    const first=[...days.keys()].sort()[0];
    return {...s,days,first};
  });
  const key=s=>h("span","seriesKey "+s.id,h("i"),agentNames[s.id]);
  const timeline=h("section","pulseBoard"),mix=h("section","mixBoard");
  timeline.setAttribute("aria-label","每日趋势");
  let data=clients;
  function render(){
    data=clients.filter(s=>!scope||s.id===scope);
    const range=ui.brush.scope.range;
    const span=range?Math.min(366,1+(end-stamp(range.fromDay))/DAY):state.span===90?90:30;
    const tokens=state.metric==="tokens";
    const field=tokens?"tokens":"sessions";
    const format=tokens?short:fmt;
    const points=Array.from({length:span},(_,i)=>{
      const day=iso(end-(span-1-i)*DAY);
      const items=data.map(s=>{
        const row=s.days.get(day);
        if(!s.first||day<s.first)return null;
        if(!row)return tokens?null:0;
        return row[field];
      });
      // A known gap in starts can be drawn as zero. Missing usage stays unknown.
      const row=byDay.get(day);
      return {day,items,value:row?row[field]:!tokens&&items.some(Number.isFinite)?0:null};
    });
    const peak=points.reduce((best,p)=>p.value!=null&&p.value>=(best?.value??0)?p:best,null);
    const choices=(pairs,current,prop)=>{
      const group=box("segmented pulseOptions");
      for(const [value,name] of pairs){
        const control=button(name,()=>{
          state[prop]=value;state.day="";render();
          timeline.querySelector('[data-switch="'+prop+'"] [aria-pressed=true]').focus({preventScroll:true});
        },"segment");
        control.setAttribute("aria-pressed",String(value===current));group.append(control);
      }
      group.dataset.switch=prop;
      return group;
    };
    const header=box("line",box("utilities",h("h3","","每日趋势"),
      choices([["bars","趋势图"],["area","面积与排行"]],state.layout||"bars","layout")),box("utilities",
      ui.sourcePicker?.("每日趋势","trendSource"),
      choices([["sessions","新增会话"],["tokens","累计 Token"]],field,"metric"),
      range?label((end-stamp(range.fromDay)>=366*DAY?"区间末 ":"")+span+" 天"):choices([[30,"30 天"],[90,"90 天"]],span,"span")));
    const caption=label(tokens?"按会话开始日归组整段用量 · 仅计已报告 Token 的会话":"北京时间 · 仅计有开始日期的会话，含归档和委派");
    const axis=box("pulseAxis"),plot=box("pulsePlot"),ticks=box("pulseDates");
    const head=box("pulseSummary",caption);
    timeline.replaceChildren(header,head);
    if(!peak){
      timeline.append(h("p","coverageNote",tokens?"这段时间没有可核对的用量记录。":"这段时间没有可按日期显示的记录。"));
      return;
    }
    if(state.layout==="area"){
      timeline.append(dateMap(ui,points,tokens,format,locate));
      return;
    }
    const tickStep=Math.max(1,peak.value/4);
    const unit=10**Math.floor(Math.log10(tickStep));
    const limit=4*unit*Math.ceil(tickStep/unit);
    for(let i=4;i>=0;i--)axis.append(h("span","",format(limit*i/4)));
    const pinned=()=>points.find(p=>p.day===state.day);
    let index;
    for(const [i,p] of points.entries()){
      const stack=box("pulseStack");
      if(p.value==null)stack.classList.add("absent");
      p.items.forEach((v,j)=>{
        if(!v)return;
        const mark=h("i",data[j].id);
        mark.style.height=(100*v/limit)+"%";stack.append(mark);
      });
      plot.append(stack);
      if(i%Math.ceil(span/6)===0||i===span-1){
        const tick=h("span","",dateLabel(p.day));
        tick.style.left=100*(i+.5)/span+"%";ticks.append(tick);
      }
    }
    const rule=h("i","pulseRule"),cursor=h("i","pulseCursor");
    plot.append(rule,cursor);
    plot.tabIndex=0;plot.setAttribute("role","slider");
    plot.setAttribute("aria-label","按日查看"+(tokens?"累计 Token":"新增会话")+"，方向键浏览，回车固定，Esc 取消");
    plot.setAttribute("aria-valuemin",1);plot.setAttribute("aria-valuemax",span);
    const reading=box("pulseReading");
    const go=button("在日历中查看",()=>locate(points[index].day,field),"pulseGo");
    const evidence=button("查看当日数据",()=>inspectDay(points[index].day),"pointEvidence");
    const reset=button("定位峰值",()=>{state.day="";plot.focus({preventScroll:true});read(peak);},"quiet");
    function read(p){
      index=points.indexOf(p);
      const x=100*(index+.5)/span+"%",y=(100*(p.value??0)/limit)+"%";
      plot.style.setProperty("--x",x);plot.style.setProperty("--y",y);
      rule.hidden=cursor.hidden=p.value==null;
      plot.setAttribute("aria-valuenow",index+1);
      plot.setAttribute("aria-valuetext",p.day+" · "+(p.value==null?"无记录":fmt(p.value)));
      const detail=h("strong","pulseValue",format(p.value));
      detail.title=fmt(p.value);
      reading.replaceChildren(box("line",h("time","",p.day),label(p===pinned()?"已固定":p===peak?"区间峰值":"预览")),
        detail,...data.map((s,i)=>{
          const row=box("line pulseRow",key(s),h("b","",format(p.items[i])));
          row.title=fmt(p.items[i]);return row;
        }));
      go.disabled=p.value==null;
      evidence.title="核对 "+p.day+" 的读数与来源";
    }
    const step=e=>{
      const rect=plot.getBoundingClientRect();
      const i=Math.max(0,Math.min(span-1,Math.floor(span*(e.clientX-rect.left)/rect.width)));
      if(i!==index)read(points[i]);
    };
    function pin(){state.day=points[index]===pinned()?"":points[index].day;read(points[index]);}
    brushDays(plot,points,ui.brush);
    plot.onpointermove=step;
    plot.onclick=e=>{step(e);plot.focus({preventScroll:true});pin();};
    plot.onpointerleave=()=>{if(!plot.matches(":focus-visible"))read(pinned()||peak);};
    plot.onkeydown=e=>{
      const to={ArrowLeft:index-1,ArrowRight:index+1,Home:0,End:span-1}[e.key];
      if(to!=null){e.preventDefault();read(points[Math.max(0,Math.min(span-1,to))]);}
      if(e.key==="Enter"||e.key===" "){e.preventDefault();pin();}
      if(e.key==="Escape"){state.day="";read(peak);}
    };
    read(pinned()||peak);
    timeline.append(box("pulseBody",box("pulseFrame",axis,plot,ticks),
      box("pulsePanel",reading,evidence,box("line",go,reset))),
      box("line pulseFoot",label("点击固定日期 · 拖选时间范围以筛选全局"),label("斜纹或 — 表示缺少数据 · 0 表示已知记录中没有新增")));
  }
  render();

  const rows=[["会话数","sessions",fmt],["累计 Token","tokens",short],["磁盘占用","bytes",size]];
  mix.append(box("line",h("h4","","客户端构成"),label((ui.brush.scope.range?"所选时间":"全部历史")+" · 每行按该指标的已知总量计算")));
  const matrix=box("shareMatrix");
  matrix.append(label("指标"),label("占比 · 100%"),...clients.map(s=>agentTrigger(link(key(s),board("home",{agent:s.id}),"shareName"),s.id)));
  matrix.style.setProperty("--sources",clients.length);
  for(const [name,field,format] of rows){
    const values=clients.map(s=>s[field]);
    const denominator=total(values);
    const strip=box("shareStrip");
    strip.setAttribute("aria-hidden","true");
    matrix.append(h("strong","",name),strip);
    values.forEach((v,i)=>{
      const ratio=denominator&&v!=null?v/denominator:0;
      const piece=h("i",clients[i].id);
      piece.style.width=100*ratio+"%";strip.append(piece);
      const percent=!denominator||v==null?"—":ratio>0&&ratio<.001?"<0.1%":(100*ratio).toFixed(1)+"%";
      const value=box("shareValue",h("b","",percent),label(v==null?"未提供":format(v)));
      const client=agentNames[clients[i].id];
      const quantity=v==null?"未提供":fmt(v)+({bytes:" B",sessions:" 条",tokens:" Token"})[field];
      value.title=client+" · "+name+" · "+quantity+(percent==="—"?"":" · 占 "+percent);
      value.setAttribute("role","group");
      value.setAttribute("aria-label",value.title);
      matrix.append(value);
    });
  }
  mix.append(matrix,label("各客户端的 Token 记录可能不完整。磁盘占用按当前可识别的文件统计。"));
  return {timeline,mix};
}
