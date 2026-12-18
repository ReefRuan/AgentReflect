import {uiText} from "./locale.js";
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
const seconds=n=>n==null?uiText("未知"):n<1000?n+" ms":(n/1000).toLocaleString("zh-CN",{maximumFractionDigits:2})+uiText(" 秒");
const time=s=>s&&Number.isFinite(timestamp(s))?new Date(timestamp(s)).toLocaleString("sv-SE",{timeZone:"Asia/Shanghai"}):uiText("时间未知");

export function analyticalView(result,opts={}){
  visualization(result,{view:result.shape});
  const draw={matrix,interval,document:documents,graph,handoff:handoffView}[result.shape];
  const content=box("av");
  const chain=e("details","avTrace",e("summary","",uiText("来源与计算步骤")),lineageView(result.meta),
    e("pre","",JSON.stringify(result.coverage,null,2)));
  content.append(draw(result,opts),chain);
  return content;
}

function matrix(r,{label=id=>id,href=()=>null}){
  if(!r.skills.length)return small(uiText("没有可核对的 Skill 读取。"));
  const grid=box("avGrid"),proof=box("avProof");
  let offset=0,metric="shared";
  const pageSize=9;
  const count=small("");
  const axis=picker(uiText("固定一个 Skill"),[["",uiText("按覆盖会话数排列")],...r.skills.map(s=>[s,s])],()=>{offset=0;draw();});
  const mode=picker(uiText("矩阵数值"),[["shared",uiText("共同会话数")],["jaccard",uiText("交集占并集 · Jaccard")]],v=>{metric=v;draw();});
  const prev=button(uiText("上一组"),()=>{offset-=pageSize;draw();});
  const next=button(uiText("下一组"),()=>{offset+=pageSize;draw();});
  function select(a,b,node){
    mark(grid,node);
    const c=r.cell(a,b),hits=c.proof();
    proof.replaceChildren(small(a===b?uiText("单项覆盖"):uiText("共同读取")),e("strong","",a===b?a:a+" × "+b),
      e("b","avValue",c.shared+" / "+c.union+" · "+pct(c.jaccard)),small(uiText("交集 / 并集 · 会话去重")));
    if(!hits.length)proof.append(small(uiText("没有同一会话读取两项的证据。")));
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
    count.textContent=uiText("第 ")+(offset/pageSize+1)+" / "+Math.max(1,Math.ceil(names.length/pageSize))+uiText(" 组");
    grid.replaceChildren(small(uiText("行 / 列")));
    grid.style.gridTemplateColumns="minmax(122px,220px) repeat("+slice.length+",minmax(30px,42px))";
    slice.forEach((name,i)=>{const n=small(String(i+1).padStart(2,"0"));n.title=name;grid.append(n);});

    for(const [i,a] of slice.entries()){
      const caption=e("span","avName",String(i+1).padStart(2,"0")+"　"+a);caption.title=a;grid.append(caption);
      for(const b of slice){
        const cell=r.cell(a,b),value=cell[metric];
        const ink=metric==="jaccard"?value:Math.sqrt(value/r.cell(r.skills[0],r.skills[0]).shared);
        const node=button(metric==="shared"?value:Math.round(value*100)+"%",()=>select(a,b,node),"avCell");
        node.title=a+" × "+b+" · "+cell.shared+uiText(" 个共同会话 · ")+pct(cell.jaccard);
        node.setAttribute("aria-label",node.title);
        node.style.setProperty("--ink-level",String(Math.min(1,.09+ink*.85)));
        node.style.color=ink>.55?"white":"#252822";
        if(a===b)node.classList.add("diagonal");
        grid.append(node);

      }
    }
    proof.replaceChildren(small(uiText("选择矩阵交点查看共同会话和读取证据。")));
  }
  draw();
  const misses=r.coverage.reviews?.unavailable;
  return box("",box("avTop",e("h3","",uiText("Skill 关联矩阵")),mode,axis),
    small(r.sessionCount+uiText(" 个会话有读取证据 · ")+r.skills.length+uiText(" 种 Skill")+(misses?" · "+misses+uiText(" 个来源不可读"):"")+uiText("。对角线为单项覆盖，固定一项可跨组比较。")),
    box("avSplit",box("",grid,box("avTop",prev,count,next)),proof));
}

function interval(r,{label=id=>id,href=()=>null,waitState,onWaitChange}){
  const pane=box("avTime"),proof=box("avProof");
  const days=[...new Set(r.paired.map(x=>time(x.start).slice(0,10)))].reverse();
  const count=small("");
  const period=picker(uiText("按开始日期查看等待"),[["",uiText("全部日期")],...days.map(s=>[s,s])],()=>{draw();onWaitChange?.(period.value,null);});
  if(days.includes(waitState?.day))period.value=waitState.day;
  const missing=r.rows.length-r.paired.length;
  const layout=box("avSplit waitOverview",pane,proof);
  function clear(){
    mark(pane,null);layout.classList.add("waitOverview");proof.replaceChildren();
  }
  function detail(row,node){
    clear();layout.classList.remove("waitOverview");mark(pane,node);
    onWaitChange?.(period.value,row);
    proof.replaceChildren(button(uiText("取消选中"),()=>{clear();onWaitChange?.(period.value,null);}),small(row.tool),e("strong","",label(row.session)),e("b","avValue",seconds(row.elapsed_ms)),
      small(time(row.start)+uiText(" 至 ")+time(row.end)),e("span","",uiText("与其他会话的等待重叠 ")+seconds(row.overlap_ms)),
      link(uiText("证据行 L")+(row.start_line??"—")+" → L"+(row.end_line??"—"),href(row.session)),
      small(uiText("等待对象和解除原因未知。区间相交不证明谁阻塞了谁。")));
  }
  function draw(){
    const rows=r.paired.filter(x=>time(x.start).startsWith(period.value));
    if(!rows.length){pane.textContent=uiText("未观察到可配对的等待。");return;}
    const start=Math.min(...rows.map(x=>timestamp(x.start))),end=Math.max(...rows.map(x=>timestamp(x.end)));
    const span=Math.max(1,end-start);
    count.textContent=rows.length+uiText(" 次 · 北京时间");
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
  const gaps=e("details","",e("summary","",uiText("无法配对或时间异常 · ")+missing));
  for(const row of r.rows.filter(x=>x.elapsed_ms==null))gaps.append(box("avTop",label(row.session),row.tool,row.status,"L"+(row.start_line??row.end_line??"—")));
  return box("",box("avTop",e("h3","",uiText("明确等待")),days.length?period:null,count),
    small(uiText("全范围去重时长 ")+seconds(r.paired.length?r.union:null)+uiText("　/　跨会话重叠 ")+seconds(r.paired.length?r.overlap:null)+"　·　"+r.paired.length+uiText(" 对有效记录，窗口外 ")+(r.coverage.dropped??uiText("未知"))+uiText(" 条，不可读 ")+(r.coverage.unavailable??uiText("未知"))+uiText(" 个会话")),
    r.paired.length?layout:pane,missing?gaps:null);
}

function documents(r,{locate}){
  const list=box("avRecords"),proof=box("avProof");
  function select(row,node){
    mark(list,node);
    proof.replaceChildren(small(row.category),e("strong","",row.name),
      e("span","",row.hits+uiText(" 条记录 · ")+(row.turns?row.turns+uiText(" 个可定位轮次"):uiText("所属轮次未知"))),
      small(row.kind==="mention"?uiText("命令中出现名称，没有对应的读取证据。"):row.kind==="tool"?uiText("明确失败 ")+row.failed+uiText(" 次。"):uiText("已观察到读取，是否影响后续决策未知。")));
    for(const item of r.proof(row)){
      const title="L"+item.line+"　"+time(item.time);
      proof.append(locate?button(title,()=>locate(item)):small(title));
    }
  }
  function draw(type){
    list.replaceChildren();
    for(const row of r.rows.filter(x=>!type||x.kind===type)){
      const b=button([small(row.category),e("span","",row.name),e("strong","",row.hits+uiText(" 次"))],()=>select(row,b),"avRecord");
      list.append(b);
    }
    if(list.firstChild)list.firstChild.click();else proof.replaceChildren(small(uiText("该范围未记录此类线索。")));
  }
  const review=e("details","avNotes",e("summary","",uiText("独立 Agent 反射")));
  const feedback=box("avFeedback"),file=e("input","");
  file.type="file";file.accept="application/json,.json";file.hidden=true;
  const download=button(uiText("导出证据包"),async()=>{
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
      if(f.size>65536)throw Error(uiText("分析文件超过 64 KiB。"));
      const value=JSON.parse(await f.text());
      const findings=interpret(await packet(r),value);
      feedback.replaceChildren(e("b","",uiText("外部判断 · ")+value.author),small(uiText("已核对证据引用，未验证结论。仅当前页面可见。")));
      for(const finding of findings){
        const row=box("avNote",e("p","",finding.claim),small(uiText("局限 · ")+finding.uncertainty));
        for(const ev of finding.evidence){
          const idx=Number(ev.ref.slice(1))-1;
          row.append(button(ev.ref+" · "+ev.name,()=>{filter.value="";draw("");list.children[idx].click();list.children[idx].scrollIntoView({block:"nearest"});}));
        }
        feedback.append(row);
      }
    }catch(err){feedback.textContent=err.message;}
    file.value="";
  };
  review.append(small(uiText("仅导出名称、计数、证据行与校验摘要，不含聊天正文。外部 Agent 填写 response 并单独返回其内容。请在本机私有环境中处理。")),
    box("avTop",download,button(uiText("导入判断"),()=>file.click()),file),feedback);
  const filter=picker(uiText("证据类型"),[["",uiText("全部证据")],["document",uiText("已读文档")],["mention",uiText("仅提及")],["skill","Skill"],["tool",uiText("工具")]],draw);
  draw("");
  return box("",box("avTop",e("h3","",uiText("上下文反射")),filter),
    small(uiText("依据记录类型与名称归并，区分提及、读取和执行。只覆盖可见窗口，同名文件可能来自不同目录。")),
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
    box("avChildren",rows.map(x=>link((x.agent==="dsh"?uiText("关联"):uiText("委派"))+"　"+label(x.session),x.agent==="codex"?href(x.session):null)))));
  return box("",box("avTop",e("h3","",uiText("直接关系")),small(r.nodes.size+uiText(" 个会话 · ")+r.edges.length+uiText(" 条有明确来源的边"))),
    children.size?view:small(uiText("当前范围中未见明确的父子关系。")));
}

function handoffView(result){
  const list=box("avHand"),detail=box("avProof");
  const titles={request:uiText("请求"),reply:uiText("返回"),adopt:uiText("采纳"),reject:uiText("退回"),wait_start:uiText("开始等待"),wait_end:uiText("结束等待")};
  list.append(box("avHandRow",...[uiText("参与工位"),uiText("请求"),uiText("返回"),uiText("处置"),uiText("明确等待")].map(small)));
  for(const row of result.rows){
    const facts=result.proof(row);
    function cell(kind){
      const events=facts.filter(x=>x.kind===kind);
      if(events.length!==1)return small(events.length?uiText("冲突"):uiText("未知"));
      return e("span","",events[0].time?time(events[0].time).slice(-8):uiText("有记录"));
    }
    const node=button([e("b","",row.actor),cell("request"),cell("reply"),e("b","",row.outcome),small(seconds(row.wait_ms))],()=>{
      mark(list,node);
      detail.replaceChildren(e("strong","",row.actor),small(row.task+" · "+row.relation),small(uiText("请求至返回 ")+seconds(row.turnaround_ms)));
      for(const event of facts)detail.append(e("b","avSource",titles[event.kind]+" · "+event.actor),
        e("span","",event.evidence),small(time(event.time)+" · "+event.artifact));
    },"avHandRow");
    list.append(node);
  }
  detail.append(small(uiText("选择一组请求查看对应证据。")));
  return box("",box("avTop",e("h3","",uiText("请求、返回与处置")),small(result.rows.length+uiText(" 组 · 北京时间"))),
    small(uiText("按工单及明确关联标识整理。请求至返回包含并行工作，只有显式等待起止才计算等待时间。")),
    result.rows.length?box("avSplit",list,detail):small(uiText("尚无关联记录。")));
}
