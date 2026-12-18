import {uiText} from "./locale.js";
import {transform} from "./analysis.js";
import {analyticalView} from "./analysis-views.js";
// A session's recorded inputs, never an inference about adoption or intent.
export function contextPanel({el,box,note,btn,date,link},session,sessionUrl,source){
  const root=el("section","contextReview");
  const {context,review,timeline=[]}=session;
  if(!review||review.status==="unavailable"){
    root.append(el("h2","",uiText("上下文记录不可用")),note(uiText("无法读取这条会话的来源文件。请先检查数据来源。")));
    return root;
  }
  const skillUrl=name=>sessionUrl("skills",false,name);
  const tools=review.tools||[],skills=review.skills||[];
  const calls=tools.reduce((n,t)=>n+t.count,0);
  const failed=tools.every(t=>Number.isFinite(t.failed))?tools.reduce((n,t)=>n+t.failed,0):null;
  const observed=review.status==="observed";
  const stat=(title,value,description)=>box("contextStat",note(title),el("strong","",String(value)),note(description));
  const marks=(context?.events||[]).map(e=>({...e,category:["document","mention"].includes(e.kind)?uiText("文档"):uiText("轮次"),
    title:e.kind==="mention"?uiText("命令提及 · ")+e.name:e.kind==="document"?uiText("读取 · ")+e.name:e.kind==="start"?uiText("开始一轮"):uiText("本轮结束")}));
  for(const item of timeline){
    marks.push({...item,category:uiText("工具"),title:item.name});
    if(item.skills?.length){
      for(const name of item.skills)marks.push({...item,category:"Skill",title:name});
    }
  }
  marks.sort((a,b)=>a.line-b.line);
  const docs=new Set(marks.filter(m=>m.category===uiText("文档")).map(m=>m.name));
  const heading=box("reviewHead",el("h2","",uiText("上下文复盘")),note(uiText("仅本对话 · 本地时间 · 按日志行号排列")));
  root.append(heading,box("contextStats",
    stat(uiText("启动轮次"),context?context.turns:"—",context?context.completed+uiText(" 次结束记录"):uiText("缺少轮次字段")),
    stat(uiText("文档线索"),context?docs.size:"—",uiText("下方记录中去重的文件名")),
    stat(uiText("Skill 读取"),skills.length||observed?skills.length:"—",uiText("按已读 SKILL.md 目录去重")),
    stat(uiText("工具事件"),calls||observed?calls:"—",!calls?uiText("未见可识别的调用"):failed==null?uiText("失败数未知"):failed+uiText(" 次明确失败"))));
  const truncated=review.timeline_dropped!=null?review.timeline_dropped>0:calls>timeline.length;
  if(!context||review.status==="partial"||context.truncated||truncated){
    root.append(el("p","contextWarning",[
      !context?uiText("缺少轮次和文档数据，仅展示可读取的工具记录。"):"",
      review.status==="partial"?uiText("部分事件无法解析。"):"",
      context?.truncated?uiText("轮次与文档仅列最近 100 条。"):"",
      review.evidence_missing?review.evidence_missing+uiText(" 次调用缺少完整轨迹。"):"",
      truncated?uiText("工具事件仅列最近 ")+timeline.length+uiText(" 条。"):""
    ].join(" ")));
  }
  const rail=el("aside","contextAside",el("h3","",uiText("上下文来源")),
    note(uiText("模型 · ")+(session.model||uiText("未记录"))),
    note(session.parent?uiText("从上级会话委派 · 继承范围未知"):uiText("主会话 · 初始输入范围未知")),
    el("h3","",uiText("已观察到的 Skill")),
    ...(skills.length?skills.map(s=>link([el("span","",s.name),el("b","",s.reads+uiText(" 次"))],skillUrl(s.name),"contextSkill")):
      [note(uiText("没有可核对的读取记录。可用清单与实际使用情况未知。"))]),
    el("h3","",uiText("如何解读")),
    note(uiText("仅识别指定文档名。命令提及不代表已读取，同名文件可能来自不同目录。一条工具事件可对应多条线索。")),
    note(uiText("读取不代表采纳。这里不展示提示词、命令正文或聊天内容。")),
    link(uiText("核对工具事件"),sessionUrl("events"),"briefLink"));
  const controls=box("contextFilters"),list=box("contextList"),count=el("output","contextCount");
  controls.setAttribute("role","group");controls.setAttribute("aria-label",uiText("按记录类型筛选"));
  const labels=[uiText("全部"),uiText("轮次"),uiText("文档"),"Skill",uiText("工具")];
  const lanes=labels.slice(1);
  const track=box("contextTrack"),instrument=box("contextInstrument");
  const readout=el("output","contextRead");
  track.tabIndex=0;
  track.setAttribute("role","slider");
  track.setAttribute("aria-label",uiText("按日志顺序浏览线索，左右键选中并定位证据"));
  track.setAttribute("aria-valuemin","1");
  const laneNames=box("contextLanes",lanes.map(l=>el("span","",l)));
  instrument.append(box("contextPlot",laneNames,track),readout);
  let focusLine;
  function plot(rows){
    instrument.hidden=!rows.length;
    if(!rows.length)return;
    const points=rows.map((m,i)=>{
      const point=el("i",m.failed?"traceFailure":"");
      point.style.left=100*(i+.5)/rows.length+"%";
      point.style.top=(lanes.indexOf(m.category)+.5)*25+"%";
      return point;
    });
    track.replaceChildren(...points);
    track.setAttribute("aria-valuemax",rows.length);
    let selected=0;
    function select(index,move){
      points[selected].classList.remove("chosen");
      list.children[selected].classList.remove("chosenEvidence");
      selected=Math.min(rows.length-1,Math.max(0,index));
      const point=points[selected],row=list.children[selected],m=rows[selected];
      point.classList.add("chosen");
      track.style.setProperty("--current",point.style.left);
      row.classList.add("chosenEvidence");
      if(move)list.scrollTop+=row.getBoundingClientRect().top-list.getBoundingClientRect().top-list.clientHeight/2+row.clientHeight/2;
      const detail=[(selected+1)+" / "+rows.length,"L"+m.line,m.category,m.title,m.failed?uiText("明确失败"):null].filter(Boolean).join(" · ");
      readout.textContent=detail;
      track.setAttribute("aria-valuenow",selected+1);
      track.setAttribute("aria-valuetext",detail);
    }
    track.onclick=e=>{
      const bounds=track.getBoundingClientRect();
      select(Math.floor(rows.length*(e.clientX-bounds.left)/bounds.width),true);
    };
    track.onkeydown=e=>{
      const to={Home:0,End:rows.length-1,ArrowLeft:selected-1,ArrowRight:selected+1}[e.key];
      if(to!=null){e.preventDefault();select(to,true);}
    };
    select(0,false);
    focusLine=i=>select(i,true);
  }
  const mcp=m=>m.category===uiText("工具")&&m.name?.startsWith("MCP · ");
  const failures=marks.filter(m=>m.category===uiText("工具")&&m.failed);
  const repeats=new Map();
  for(const m of failures)repeats.set(m.name,(repeats.get(m.name)||0)+1);
  const breakdown=[
    [uiText("已读取文档"),m=>m.kind==="document"],
    [uiText("仅命令提及"),m=>m.kind==="mention"],
    [uiText("MCP 调用"),mcp],[uiText("明确失败"),m=>m.category===uiText("工具")&&m.failed],
    ...[...repeats].filter(([,n])=>n>=2).map(([name])=>[name+uiText(" 重复失败"),m=>m.category===uiText("工具")&&m.failed&&m.name===name])
  ];
  const shortcuts=box("contextChecks");
  for(const [name,match] of breakdown){
    const total=marks.filter(match).length;
    const b=btn([el("span","",name),el("b","",String(total))],()=>paint(name),"contextCheck");
    b.dataset.name=name;b.disabled=!total;shortcuts.append(b);
  }
  rail.prepend(el("h3","",uiText("定位证据")),shortcuts,note(uiText("按下方轨迹内的事件次数统计。同名工具多次失败未必属于同一任务。")));
  function paint(category){
    const match=breakdown.find(([name])=>name===category)?.[1];
    const rows=marks.filter(m=>match?match(m):category===uiText("全部")||m.category===category);
    for(const b of shortcuts.children)b.setAttribute("aria-pressed",String(b.dataset.name===category));
    [...controls.children].forEach((b,i)=>b.setAttribute("aria-pressed",String(labels[i]===category)));
    count.textContent=rows.length+uiText(" 条线索");
    list.replaceChildren(...rows.map(m=>{
      const valid=m.time&&Number.isFinite(Date.parse(m.time));
      return box("contextRow",el("time","",valid?date(m.time):uiText("时间未知")),
        el("span","contextKind",m.category),
        m.category==="Skill"?link(m.title,skillUrl(m.title)):el("span",m.failed?"contextFailure":"",m.title+(m.failed?uiText(" · 明确失败"):"")),
        el("code","","L"+m.line));
    }));
    if(!rows.length)list.append(note(uiText("当前记录范围内没有可核对的")+(category===uiText("全部")?"":category)+uiText("线索。")));
    list.scrollTop=0;plot(rows);
  }
  for(const kind of labels)controls.append(btn(kind,()=>paint(kind),"contextFilter"));
  list.tabIndex=0;list.setAttribute("role","region");list.setAttribute("aria-label",uiText("上下文证据"));
  if(source?.rows?.length){
    const result=transform(source,{name:"context_summary",method:"reflect"});
    root.append(analyticalView(result,{locate:item=>{
      const category=item.kind==="tool"?uiText("工具"):item.kind==="skill"?"Skill":uiText("文档");
      paint(category);
      const index=marks.filter(m=>m.category===category).findIndex(m=>m.line===item.line&&(m.title===item.name||m.name===item.name));
      if(index>=0){focusLine?.(index);list.children[index].scrollIntoView({block:"center"});track.focus({preventScroll:true});}
    }}));
  }
  root.append(box("contextBody",box("contextFeed",box("reviewHead",controls,count),instrument,list),rail));
  paint(uiText("全部"));
  return root;
}
