import {bindDatasets} from "./board-datasets.js";
import {observe} from "./observation-client.js";
import {short,size} from "./usage-format.js";
import {queryProject} from "./project-read.js";
import {inputs,inspectPanel} from "./board-data.js";

export function storageHistory({h,box,label,button},signal,agent){
  const details=h("details","pdHistory",h("summary","","磁盘变化"));
  bindDatasets(details,()=>({title:"磁盘变化",tables:[{name:"analytics",document:true,label:"客户端历史快照"}],
    hint:"按采集时间保存各客户端的文件类别与字节数。历史采样单独存储，目录仅展示上游来源。"}));
  const output=box("pdSamples");
  const record=button("记录磁盘占用",()=>load(true),"quiet");
  record.title="只保存所有客户端的占用统计，不备份文件。同一采集时间只记录一次。";
  details.append(box("line",label("记录所有客户端的占用统计 · 保留最近 365 次"),record),output);
  let started=false;
  details.ontoggle=()=>{if(details.open&&!started)load(false);};
  async function load(save){
    started=true;record.disabled=true;output.replaceChildren(label("正在读取…"));
    try{
      const data=await observe(save?"storage_snapshot":"storage_history",signal);
      if(signal.aborted)return;
      function point(p){
        const rows=p.rows.filter(r=>!agent||r.agent===agent);
        const states=Object.entries(p.states||{}).filter(([id])=>!agent||id===agent);
        const partial=states.some(([,s])=>s!=="ready")||rows.some(r=>r.state!=="ready");
        const scope=rows.map(r=>r.agent+"/"+r.kind).sort().join(",");
        const bytes=rows.length?rows.reduce((s,r)=>s+r.bytes,0):null;
        return {time:new Date(p.time).toLocaleString("sv-SE"),partial,scope,bytes};
      }
      const items=data.items.map(point);
      const max=Math.max(1,...items.map(r=>r.bytes||0));
      output.replaceChildren();
      for(let i=items.length-1;i>=0;i--){
        const row=items[i],prev=items[i-1];
        const change=prev&&prev.scope===row.scope&&!prev.partial&&!row.partial&&row.bytes!=null?row.bytes-prev.bytes:null;
        const bar=h("i");bar.style.width=100*row.bytes/max+"%";
        output.append(box("pdSample",label(row.time),box("pdGauge",bar),h("b","",size(row.bytes)),
          label(row.partial?"部分来源":change==null?prev?"范围不同":"首次记录":(change>0?"+":change<0?"−":"")+size(Math.abs(change)))));
      }
      if(items.length<2)output.append(label(items.length?"采集数据更新后再记录一次，即可对比相同范围的磁盘占用。":"暂无快照。这里只记录文件类别和大小等统计信息，不备份文件。"));
      if(save)output.prepend(label("已保存 "+items.length+" 份快照 · 同一采集时间只记录一次"));
    }catch{if(!signal.aborted){started=false;output.replaceChildren(label("暂时无法获取快照，请收起后重新展开。"));}}
    finally{record.disabled=false;}
  }
  return details;
}

export function volume({h,box,label,button,link},projects,url,signal,state,range){
  const picker=h("select","calendarSourcePicker",new Option("选择项目",""));
  picker.setAttribute("aria-label","选择会话规模项目");
  for(const p of projects)picker.add(new Option(p.name,p.id));
  const output=box("pdVolume"),switches=box("segmented");
  const details=h("details","pdHistory",h("summary","","Codex 会话用量与时间跨度"),
    box("line",picker,switches),output);
  const metrics=[
    ["tokens","Token",short,[10000,100000,1000000,10000000]],
    ["log_bytes","日志大小",size,[102400,1048576,10485760,104857600]],
    ["span_ms","时间跨度",n=>n>=86400000?(n/86400000).toFixed(1)+" 天":n>=3600000?(n/3600000).toFixed(1)+" 时":Math.round(n/60000)+" 分",[600000,3600000,86400000,604800000]]
  ];
  let request,result,params,metric=metrics[state.metric]?Number(state.metric):0,group=null;
  details.ontoggle=()=>{state.open=details.open;};
  const read=()=>result&&({title:"Codex 会话用量与时间跨度",tables:inputs(result,metric===2?["lifecycle","session_directory"]:["session_directory"],params),
    note:(range?range.fromDay+" 至 "+range.toDay+" 创建的会话。重新查询上游表会读取整个项目。":"")+"按所选项目读取，分档和排名由页面计算。跨度仅含主会话，包含空闲时间。"});
  bindDatasets(details,read);
  function paint(){
    Object.assign(state,{project:picker.value,metric,group});
    for(const [i,b] of Array.from(switches.children).entries())b.setAttribute("aria-pressed",String(i===metric));
    output.replaceChildren();
    if(!result){output.append(label("选择项目，查看未归档会话的用量分布。每条会话单独统计。"));return;}
    const [key,,format,edges]=metrics[metric];
    const rows=result.frames.session_directory.rows;
    const byId=new Map(rows.map(r=>[r.session,r]));
    const source=metric===2?result.frames.lifecycle.rows:rows;
    const known=source.filter(r=>Number.isFinite(r[key])&&r[key]>=0).sort((a,b)=>b[key]-a[key]);
    const buckets=edges.map(()=>[]).concat([[]]);
    for(const r of known){const i=edges.findIndex(n=>r[key]<n);buckets[i<0?edges.length:i].push(r);}
    const hist=box("pdBins");
    const max=Math.max(1,...buckets.map(b=>b.length));
    for(const [i,bin] of buckets.entries()){
      const low=i?format(edges[i-1]):"0",high=i<edges.length?format(edges[i]):"";
      const band=high?low+" 至 < "+high:"≥ "+low;
      const bar=h("i");bar.style.height=bin.length/max*60+"px";
      const b=button([h("b","",String(bin.length)),bar,label(i?("≥ "+low):"< "+high)],()=>{group=group===i?null:i;paint();histFocus(i);},"pdBin");
      b.setAttribute("aria-pressed",String(group===i));b.disabled=!bin.length;b.title=band+" · "+bin.length+" 条";
      b.setAttribute("aria-label",b.title);hist.append(b);
    }
    function histFocus(i){output.querySelectorAll(".pdBin")[i]?.focus({preventScroll:true});}
    const rank=box("pdTop"),selected=group==null?known:buckets[group];
    for(const row of selected.slice(0,8)){
      const item=byId.get(row.session);
      if(item)rank.append(link([h("span","",item.name),h("b","",format(row[key]))],url({id:item.session,project:{id:params.project}}),"pdTopLink"));
    }
    output.append(box("line",label("有效 "+known.length+" / "+source.length+" 条 · "+(metric===2?"从主会话创建到最后更新，含空闲时间":"含子会话，每条单独统计")),
      button("查看来源",()=>inspectPanel(read()),"quiet")),hist,label((group==null?"全部区间":"所选区间")+" · 从高到低，最多 8 条"),rank);
    if(!known.length)output.append(label("当前项目没有可读数值。"));
  }
  metrics.forEach(([,title],i)=>switches.append(button(title,()=>{metric=i;group=null;paint();},"segment")));
  async function load(restore=null){
    request?.abort();result=null;group=null;paint();
    if(!picker.value){switches.hidden=false;return;}
    const local=request=new AbortController();
    signal.addEventListener("abort",()=>local.abort(),{once:true,signal:local.signal});
    params={project:picker.value,usage:"1",include:"session_directory,lifecycle"};
    output.replaceChildren(label("正在读取项目…"));switches.hidden=true;
    try{
      const response=await queryProject(params,local.signal);
      if(local.signal.aborted)return;
      if(range){
        const ids=new Set(projects.find(p=>p.id===params.project).rows.map(row=>row.id));
        const frames={...response.frames};
        for(const key of ["session_directory","lifecycle"]){
          const frame=frames[key];
          frames[key]={...frame,rows:frame.rows.filter(row=>ids.has(row.session))};
        }
        result={...response,frames};
      }else result=response;
      group=restore;paint();
    }catch{if(!local.signal.aborted)output.replaceChildren(label("无法读取该项目。"),button("重试",()=>picker.onchange()));}
    finally{if(!local.signal.aborted)switches.hidden=false;}
  }
  picker.onchange=()=>load();
  if(state.open)details.open=true;
  if(state.open&&projects.some(p=>p.id===state.project)){
    picker.value=state.project;load(Number.isInteger(state.group)&&state.group>=0&&state.group<=4?state.group:null);
  }else paint();
  return {details,read:()=>details.open&&read()};
}
