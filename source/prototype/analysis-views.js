import {packet,interpret} from "./reflection-packet.js";
import {timestamp,visualization} from "./analysis.js";
import {lineageView} from "./lineage.js";

function e(tag,cls,...items){
  const n=document.createElement(tag);
  n.className=cls;
  n.append(...items.flat().filter(x=>x!=null));
  return n;
}
const box=(...xs)=>e("div",...xs);
const small=s=>e("small","",s);
function button(text,click,cls=""){
  const b=e("button",cls,text);b.type="button";b.onclick=click;return b;
}
function link(text,href){
  if(!href)return e("span","",text);
  const a=e("a","",text);a.href=href;return a;
}
function mark(parent,selected){
  for(const b of parent.querySelectorAll("button"))b.setAttribute("aria-pressed",String(b===selected));
}
function picker(label,options,change){
  const select=e("select","",options.map(([v,s])=>new Option(s,v)));
  select.setAttribute("aria-label",label);select.onchange=()=>change(select.value);
  return select;
}
const pct=n=>(n*100).toFixed(1)+"%";
const seconds=n=>n==null?"未知":n<1000?n+" ms":(n/1000).toLocaleString("zh-CN",{maximumFractionDigits:2})+" 秒";
const time=s=>s&&Number.isFinite(timestamp(s))?new Date(timestamp(s)).toLocaleString("sv-SE",{timeZone:"Asia/Shanghai"}):"时间未知";

export function analyticalView(result,opts={}){
  visualization(result,{view:result.shape});
  const draw={matrix,interval,document:documents,graph,handoff:handoffView}[result.shape];
  const content=box("av");
  const chain=e("details","avTrace",e("summary","","来源与计算步骤"),lineageView(result.meta),
    e("pre","",JSON.stringify(result.coverage,null,2)));
  content.append(draw(result,opts),chain);
  return content;
}

function matrix(r,{label=id=>id,href=()=>null}){
  if(!r.skills.length)return small("没有可核对的 Skill 读取。");
  const grid=box("avGrid"),proof=box("avProof");
  let offset=0,metric="shared";
  const pageSize=9;
  const count=small("");
  const axis=picker("固定一个 Skill",[["","按覆盖会话数排列"],...r.skills.map(s=>[s,s])],()=>{offset=0;draw();});
  const mode=picker("矩阵数值",[["shared","共同会话数"],["jaccard","交集占并集 · Jaccard"]],v=>{metric=v;draw();});
  const prev=button("上一组",()=>{offset-=pageSize;draw();});
  const next=button("下一组",()=>{offset+=pageSize;draw();});
  function select(a,b,node){
    mark(grid,node);
    const c=r.cell(a,b),hits=c.proof();
    proof.replaceChildren(small(a===b?"单项覆盖":"共同读取"),e("strong","",a===b?a:a+" × "+b),
      e("b","avValue",c.shared+" / "+c.union+" · "+pct(c.jaccard)),small("交集 / 并集 · 会话去重"));
    if(!hits.length)proof.append(small("没有同一会话读取两项的证据。"));
    for(const [i,h] of hits.entries()){
      if(i===0||hits[i-1].session!==h.session)proof.append(e("b","avSource",label(h.session)));
      proof.append(link(h.skill+" · L"+(h.line??"—"),href(h.session,h.skill)));
    }
  }
  function draw(){
    const names=r.skills.filter(s=>s!==axis.value);
    const slice=names.slice(offset,offset+pageSize);
    if(axis.value)slice.unshift(axis.value);
    prev.disabled=!offset;next.disabled=offset+pageSize>=names.length;
    count.textContent="第 "+(offset/pageSize+1)+" / "+Math.max(1,Math.ceil(names.length/pageSize))+" 组";
    grid.replaceChildren(small("行 / 列"));
    grid.style.gridTemplateColumns="minmax(122px,220px) repeat("+slice.length+",minmax(30px,42px))";
    slice.forEach((name,i)=>{const n=small(String(i+1).padStart(2,"0"));n.title=name;grid.append(n);});

    for(const [i,a] of slice.entries()){
      const caption=e("span","avName",String(i+1).padStart(2,"0")+"　"+a);caption.title=a;grid.append(caption);
      for(const b of slice){
        const cell=r.cell(a,b),value=cell[metric];
        const ink=metric==="jaccard"?value:Math.sqrt(value/r.cell(r.skills[0],r.skills[0]).shared);
        const node=button(metric==="shared"?value:Math.round(value*100)+"%",()=>select(a,b,node),"avCell");
        node.title=a+" × "+b+" · "+cell.shared+" 个共同会话 · "+pct(cell.jaccard);
        node.setAttribute("aria-label",node.title);
        node.style.setProperty("--ink-level",String(Math.min(1,.09+ink*.85)));
        node.style.color=ink>.55?"white":"#252822";
        if(a===b)node.classList.add("diagonal");
        grid.append(node);

      }
    }
    proof.replaceChildren(small("选择矩阵交点查看共同会话和读取证据。"));
  }
  draw();
  const misses=r.coverage.reviews?.unavailable;
  return box("",box("avTop",e("h3","","Skill 关联矩阵"),mode,axis),
    small(r.sessionCount+" 个会话有读取证据 · "+r.skills.length+" 种 Skill"+(misses?" · "+misses+" 个来源不可读":"")+"。对角线为单项覆盖，固定一项可跨组比较。"),
    box("avSplit",box("",grid,box("avTop",prev,count,next)),proof));
}

function interval(r,{label=id=>id,href=()=>null,waitState,onWaitChange}){
  const pane=box("avTime"),proof=box("avProof");
  const days=[...new Set(r.paired.map(x=>time(x.start).slice(0,10)))].reverse();
  const count=small("");
  const period=picker("按开始日期查看等待",[["","全部日期"],...days.map(s=>[s,s])],()=>{draw();onWaitChange?.(period.value,null);});
  if(days.includes(waitState?.day))period.value=waitState.day;
  const missing=r.rows.length-r.paired.length;
  const layout=box("avSplit waitOverview",pane,proof);
  function clear(){
    mark(pane,null);layout.classList.add("waitOverview");proof.replaceChildren();
  }
  function detail(row,node){
    clear();layout.classList.remove("waitOverview");mark(pane,node);
    onWaitChange?.(period.value,row);
    proof.replaceChildren(button("取消选中",()=>{clear();onWaitChange?.(period.value,null);}),small(row.tool),e("strong","",label(row.session)),e("b","avValue",seconds(row.elapsed_ms)),
      small(time(row.start)+" 至 "+time(row.end)),e("span","","与其他会话的等待重叠 "+seconds(row.overlap_ms)),
      link("证据行 L"+(row.start_line??"—")+" → L"+(row.end_line??"—"),href(row.session)),
      small("等待对象和解除原因未知。区间相交不证明谁阻塞了谁。"));
  }
  function draw(){
    const rows=r.paired.filter(x=>time(x.start).startsWith(period.value));
    if(!rows.length){pane.textContent="未观察到可配对的等待。";return;}
    const start=Math.min(...rows.map(x=>timestamp(x.start))),end=Math.max(...rows.map(x=>timestamp(x.end)));
    const span=Math.max(1,end-start);
    count.textContent=rows.length+" 次 · 北京时间";
    pane.replaceChildren(box("avAxis",small(time(new Date(start).toISOString()).slice(5)),small(time(new Date(end).toISOString()).slice(5))));
    for(const id of new Set(rows.map(x=>x.session))){
      const track=box("avLane"),name=e("span","avName",label(id));name.title=label(id);
      const group=rows.filter(x=>x.session===id);
      const lanes=[];
      for(const row of group){
        const left=(timestamp(row.start)-start)/span;
        const width=row.elapsed_ms/span;
        let y=lanes.findIndex(t=>t<=left);if(y<0)y=lanes.length;
        lanes[y]=left+Math.max(width,.022);
        const block=button("",()=>detail(row,block),"avBlock");
        Object.assign(block.style,{left:(left*98)+"%",width:(width*98)+"%",top:(7+y*22)+"px"});
        block.title=label(id)+" · "+row.tool+" · "+time(row.start)+" · "+seconds(row.elapsed_ms);
        block.setAttribute("aria-label",block.title);

        if(waitState?.session===row.session&&waitState.start===row.start&&String(row.start_line)===waitState.line)block.dataset.resume="true";
        track.append(block);
      }
      track.style.height=(14+22*lanes.length)+"px";
      pane.append(box("avLaneRow",name,track));
    }
    clear();
  }
  draw();
  const resumed=pane.querySelector("[data-resume]");
  if(resumed){
    resumed.click();requestAnimationFrame(()=>resumed.scrollIntoView({block:"nearest"}));
  }
  const gaps=e("details","",e("summary","","无法配对或时间异常 · "+missing));
  for(const row of r.rows.filter(x=>x.elapsed_ms==null))gaps.append(box("avTop",label(row.session),row.tool,row.status,"L"+(row.start_line??row.end_line??"—")));
  return box("",box("avTop",e("h3","","明确等待"),days.length?period:null,count),
    small("全范围去重时长 "+seconds(r.paired.length?r.union:null)+"　/　跨会话重叠 "+seconds(r.paired.length?r.overlap:null)+"　·　"+r.paired.length+" 对有效记录，窗口外 "+(r.coverage.dropped??"未知")+" 条，不可读 "+(r.coverage.unavailable??"未知")+" 个会话"),
    r.paired.length?layout:pane,missing?gaps:null);
}

function documents(r,{locate}){
  const list=box("avRecords"),proof=box("avProof");
  function select(row,node){
    mark(list,node);
    proof.replaceChildren(small(row.category),e("strong","",row.name),
      e("span","",row.hits+" 条记录 · "+(row.turns?row.turns+" 个可定位轮次":"所属轮次未知")),
      small(row.kind==="mention"?"命令中出现名称，没有对应的读取证据。":row.kind==="tool"?"明确失败 "+row.failed+" 次。":"已观察到读取，是否影响后续决策未知。"));
    for(const item of r.proof(row)){
      const title="L"+item.line+"　"+time(item.time);
      proof.append(locate?button(title,()=>locate(item)):small(title));
    }
  }
  function draw(type){
    list.replaceChildren();
    for(const row of r.rows.filter(x=>!type||x.kind===type)){
      const b=button([small(row.category),e("span","",row.name),e("strong","",row.hits+" 次")],()=>select(row,b),"avRecord");
      list.append(b);
    }
    if(list.firstChild)list.firstChild.click();else proof.replaceChildren(small("该范围未记录此类线索。"));
  }
  const review=e("details","avNotes",e("summary","","独立 Agent 反射"));
  const feedback=box("avFeedback"),file=e("input","");
  file.type="file";file.accept="application/json,.json";file.hidden=true;
  const download=button("导出证据包",async()=>{
    try{
      const value=await packet(r);
      const a=e("a","");a.download="context-evidence.json";
      a.href=URL.createObjectURL(new Blob([JSON.stringify(value,null,2)],{type:"application/json"}));
      a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
    }catch(err){feedback.textContent=err.message;}
  });
  file.onchange=async()=>{
    try{
      const f=file.files[0];if(!f)return;
      if(f.size>65536)throw Error("分析文件超过 64 KiB。");
      const value=JSON.parse(await f.text());
      const findings=interpret(await packet(r),value);
      feedback.replaceChildren(e("b","","外部判断 · "+value.author),small("已核对证据引用，未验证结论。仅当前页面可见。"));
      for(const finding of findings){
        const row=box("avNote",e("p","",finding.claim),small("局限 · "+finding.uncertainty));
        for(const ev of finding.evidence){
          const idx=Number(ev.ref.slice(1))-1;
          row.append(button(ev.ref+" · "+ev.name,()=>{filter.value="";draw("");list.children[idx].click();list.children[idx].scrollIntoView({block:"nearest"});}));
        }
        feedback.append(row);
      }
    }catch(err){feedback.textContent=err.message;}
    file.value="";
  };
  review.append(small("仅导出名称、计数、证据行与校验摘要，不含聊天正文。外部 Agent 填写 response 并单独返回其内容。请在本机私有环境中处理。"),
    box("avTop",download,button("导入判断",()=>file.click()),file),feedback);
  const filter=picker("证据类型",[["","全部证据"],["document","已读文档"],["mention","仅提及"],["skill","Skill"],["tool","工具"]],draw);
  draw("");
  return box("",box("avTop",e("h3","","上下文反射"),filter),
    small("依据记录类型与名称归并，区分提及、读取和执行。只覆盖可见窗口，同名文件可能来自不同目录。"),
    box("avSplit",list,proof),review);
}

function graph(r,{label=id=>r.nodes.get(id)?.name||id,href=()=>null}){
  const view=box("avGraph");
  const children=new Map();
  for(const x of r.edges){
    if(!children.has(x.parent))children.set(x.parent,[]);
    children.get(x.parent).push(x);
  }
  for(const [parent,rows] of children)view.append(box("avBranch",link(label(parent),r.nodes.get(parent)?.agent==="codex"?href(parent):null),
    box("avChildren",rows.map(x=>link((x.agent==="dsh"?"关联":"委派")+"　"+label(x.session),x.agent==="codex"?href(x.session):null)))));
  return box("",box("avTop",e("h3","","直接关系"),small(r.nodes.size+" 个会话 · "+r.edges.length+" 条有明确来源的边")),
    children.size?view:small("当前范围中未见明确的父子关系。"));
}

function handoffView(result){
  const list=box("avHand"),detail=box("avProof");
  const titles={request:"请求",reply:"返回",adopt:"采纳",reject:"退回",wait_start:"开始等待",wait_end:"结束等待"};
  list.append(box("avHandRow",...["参与工位","请求","返回","处置","明确等待"].map(small)));
  for(const row of result.rows){
    const facts=result.proof(row);
    function cell(kind){
      const events=facts.filter(x=>x.kind===kind);
      if(events.length!==1)return small(events.length?"冲突":"未知");
      return e("span","",events[0].time?time(events[0].time).slice(-8):"有记录");
    }
    const node=button([e("b","",row.actor),cell("request"),cell("reply"),e("b","",row.outcome),small(seconds(row.wait_ms))],()=>{
      mark(list,node);
      detail.replaceChildren(e("strong","",row.actor),small(row.task+" · "+row.relation),small("请求至返回 "+seconds(row.turnaround_ms)));
      for(const event of facts)detail.append(e("b","avSource",titles[event.kind]+" · "+event.actor),
        e("span","",event.evidence),small(time(event.time)+" · "+event.artifact));
    },"avHandRow");
    list.append(node);
  }
  detail.append(small("选择一组请求查看对应证据。"));
  return box("",box("avTop",e("h3","","请求、返回与处置"),small(result.rows.length+" 组 · 北京时间")),
    small("按工单及明确关联标识整理。请求至返回包含并行工作，只有显式等待起止才计算等待时间。"),
    result.rows.length?box("avSplit",list,detail):small("尚无关联记录。"));
}
