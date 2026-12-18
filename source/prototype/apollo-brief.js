import {uiCount,uiText,english} from "./locale.js";
import {agentQuery,sessionQueries} from "./reflection-interface.js";

// A session can write on behalf of someone else. Only label recorded links.
export function handoffPanel(ui, data, active, scope, urls) {
  const {box,el,btn,note,date,copy,link,status,stages}=ui;
  const {work,session,tree}=urls;
  const cards=[...(data.handoff?.tasks||[])].sort((a,b)=>
    Number(a.state==="done")-Number(b.state==="done")||(b.time||"").localeCompare(a.time||""));
  const child=scope.filter(s=>s.parent&&s!==active);
  const outside=child.filter(s=>s.outside);
  const known=scope.filter(s=>s.review?.status==="observed").length;
  const incomplete=scope.length-known;
  const counts=[active?uiText("当前对话及其委派"):scope.length-child.length+uiText(" 条对话"),
    uiCount(child.length," 个子 Agent","subagent"),outside.length+uiText(" 个跨目录"),incomplete+uiText(" 个来源观测不完整")].join(" · ");
  const root=box("brief");
  const source=c=>c.log+" · r"+c.evidenceRev;
  const archived=new URLSearchParams(location.search).get("archived")==="1";
  const range=archived?uiText("包含已归档对话"):uiText("仅未归档对话");
  const emptyReason=data.handoffError||(!data.local?uiText("此项目尚未连接开发工单"):uiText("没有匹配的工单记录"));
  const guidanceEmpty=uiText("可从工具事件、能力记录和委派关系继续核查。目标与负责人仍待确认。");
  const provenance=active?uiText("仅按写入来源匹配，可能由他人代录。工单进度包括其他协作者的记录。"):uiText("按本仓库工单整理，尚未登记的工作可能缺失。");
  const port=location.port&&location.port!=="8840"?" --port "+location.port:"";
  const command="python3 -B read.py"+port+" projects --project "+data.project+
    (active?" --session "+active.id+" --delegated":" --review")+" --handoff"+(archived?" --archived":"");
  const next=c=>c.next|| (c.waits.length?uiText("等待 ")+c.waits.join("、"):
    c.state==="done"?uiText("已完成，查看交付和复验记录。"):uiText("阅读 ")+c.issue+uiText("，核对验收条件与写入范围。"));
  const prior=c=>(c.prior||[]).map(b=>b.id+" · "+(b.evidence?b.evidence+" ("+b.log+" r"+b.rev+")":uiText("暂无交付依据")));
  const follows=cards.filter(c=>c.relation==="follow").length;
  const written=cards.filter(c=>c.relation!=="follow"&&c.recorded?.length).length;
  const taskCount=data.handoffError?uiText("工单不可用"):!data.handoff?uiText("未接入工单"):
    active?written+uiText(" 张有写入记录")+(follows?" · "+follows+uiText(" 张后续工单"):""):cards.length+uiText(" 张项目工单");
  const scopeTitle=(active?uiText("会话接手"):uiText("项目接手"))+" · "+taskCount;
  // Project the visible handoff fields into the document for plain-text readers.
  const host=ui.root.host;
  function field(name,text){
    const span=el("span","",text);
    span.slot="handoff-"+name;
    host.append(span);
    const slot=el("slot","",text);
    slot.name=span.slot;
    return slot;
  }
  const guidance=c=>c.state==="done"?uiText("结单时建议")+(c.time?" · "+date(c.time):""):uiText("下一步");
  const review=uiText("接手前请核对当前授权、交付文件和 git status --short。")+(data.local?uiText("请从项目 README 和当前工单核对开发进度。"):"");
  const successors=c=>cards.filter(t=>t.prior?.some(b=>b.id===c.id));
  const successorLabel=t=>uiText("后续工单 · ")+t.id+" · "+status[t.state]+" · "+t.title;
  const pending=cards.filter(c=>c.state!=="done");
  const projectStatus=pending.length?pending.length+uiText(" 张未完成 · ")+pending.filter(c=>c.state==="blocked").length+uiText(" 张受阻"):uiText("已登记工单均已完成");
  function brief(c) {
    const queue=pending.map(t=>[t.id,t.title,status[t.state],next(t)].join(" · "));
    return [data.projects.find(p=>p.id===data.project)?.name,scopeTitle,range,counts,cards.length?provenance:null,review,
      c&&c.title,c&&[c.id,"r"+c.rev,status[c.state],stages[c.stage]].join(" · "),
      ...(c?[c.relation==="follow"?uiText("后续任务，未关联本对话写入"):null,c.issue,
        c.evidence?uiText("最近依据 · ")+c.evidence+" ("+source(c)+")":null,...prior(c),
        guidance(c)+" · "+next(c),...successors(c).map(successorLabel),...Object.entries(c.artifacts).map(([path,st])=>path+" · "+fileStatus(st)),
        "python3 scripts/team.py show "+c.id]:cards.length?[projectStatus,...queue]:[emptyReason,guidanceEmpty]),
      uiText("复查范围与能力"),command].filter(Boolean).join("\n");
  }
  function fileStatus(s){return ({match:uiText("一致"),changed:uiText("已变化"),missing:uiText("缺失")})[s]||uiText("待核对");}
  const activity=active?sessionActivity():null;
  const queries=active?sessionQueries(data.project,active.id):null;
  const access=active?note(uiText("正在核对 Agent 的会话权限…")):null;
  if(active){
    access.setAttribute("role","status");
    const board=active.archived?uiText("已归档会话"):uiText("会话目录");
    agentQuery(queries.describe,ui.signal).then(async res=>{
      if(res.status===404)return uiText("Agent 未找到此会话。请在「反射 → 共享设置」核对本项目的「")+board+"」。";
      if(!res.ok)throw Error();
      const {object}=await res.json();
      if(object?.ref!==queries.describe.ref)throw Error();
      return object.capabilities.includes("messages")?uiText("Agent 可查询会话和历史消息。"):
        uiText("Agent 可查看会话关联。读取正文需在「反射 → 共享设置」开放历史消息。");
    }).catch(()=>uiText("暂时无法核对 Agent 权限，请检查本机反射服务。"))
      .then(message=>{if(!ui.signal.aborted)access.textContent=message;});
  }
  function sessionCard(c){
    const project=data.projects.find(p=>p.id===data.project)?.name;
    const parent=data.sessions.find(s=>s.id===active.parent);
    const name=project?"「"+project+uiText("」项目的"):"";
    const lead=english?`Continue the session “${active.name}”${project?" in project “"+project+"”":""}.`+
      (parent?" This task was delegated by “"+parent.name+"”.":""):uiText("请接续")+name+"「"+active.name+uiText("」会话。")+
      (parent?uiText("这是「")+parent.name+uiText("」委派的子任务。"):"");
    const request=uiText("请先核对已有记录，概括已完成的工作、尚未解决的问题和建议的下一步。无法确认的内容请标明。");
    const prompt=box("handoffText",el("p","",lead),el("p","",request));
    const title=box("handoffHeading",el("h2","",uiText("Handoff 提示词")));
    const summary=box("briefMain",title,prompt);
    const context=[...activity.facts,scopeTitle,range+" · "+counts];
    if(c){
      const state=status[c.state]||uiText("状态未知");
      const relation=c.relation==="follow"?uiText("后续任务"):uiText("关联任务");
      const task=box("handoffFocus",el("span","",relation),el("strong","",field("title",c.title)),el("small","",state));
      prompt.append(task);
      context.unshift(relation+" · "+c.title+" · "+state+" · "+c.id);
      if(c.evidence)context.push(uiText("最近进展 · ")+c.evidence);
      if(c.next)context.push((c.state==="done"?uiText("结单时的建议"):uiText("待核实的下一步"))+" · "+c.next);
      if(c.waits?.length)context.push(uiText("等待 ")+c.waits.join("、"));
      context.push(...prior(c),...successors(c).map(successorLabel),provenance);
    }
    const reference=[queries.instructions,"",...context].join("\n");
    const text=[lead,request,reference].join("\n\n");
    title.append(btn(uiText("复制 Handoff 信息"),()=>copy(text),"briefCopy"));
    summary.append(access,el("details","handoffDetails",el("summary","",uiText("查看 Agent 查询命令与交接信息")),el("pre","",reference)));
    if(cards.length>1){
      const related=el("section","handoffChoices",el("h3","",uiText("选择要交接的任务")));
      buttons.length=0;
      for(const item of cards){
        const b=btn([el("span","",item.title),el("small","",status[item.state]||uiText("状态未知"))],()=>choose(item),"briefChoice");
        b.setAttribute("aria-pressed",String(c===item));
        buttons.push(b);
      }
      related.append(...buttons);
      summary.append(related);
    }
    return summary;
  }
  function sessionActivity(){
    const {tools=[],skills:read=[],status:observed}=active.review||{};
    const complete=observed==="observed";
    function total(key){
      if((!tools.length&&!complete)||tools.some(t=>!Number.isFinite(t[key])))return null;
      return tools.reduce((n,t)=>n+t[key],0);
    }
    const calls=total("count"),failed=total("failed");
    const turns=active.context?.turns;
    const measures=[];
    function row(name,n,unit){
      const value=n==null?"—":n.toLocaleString("zh-CN")+(english?"":" "+unit);
      if(n!=null)measures.push(name+" "+value);
      return box("activityRow",el("span","",name),el("strong","",value));
    }
    const aside=el("aside","sessionActivity",el("h3","",uiText("本会话活动")),
      row(uiText("对话轮次"),Number.isFinite(turns)&&(turns>0||complete)?turns:null,uiText("轮")),
      row(uiText("工具调用"),calls,uiText("次")),row(uiText("其中明确失败"),failed,uiText("次")),
      row(uiText("读取的 Skill"),(read.length||complete)?read.length:null,uiText("种")),
      row(uiText("直接委派"),data.sessions.filter(s=>s.parent===active.id).length,uiText("个子 Agent")));
    const facts=[uiText("本会话活动 · ")+measures.join(" · ")];
    if(!complete){
      const warning=observed==="partial"?uiText("记录不完整，仅统计可见部分。"):uiText("部分活动没有可用记录。");
      aside.append(note(warning));
      facts.push(warning);
    }
    const recent=[...read].sort((a,b)=>b.line-a.line).slice(0,3);
    if(recent.length)aside.append(box("handoffRecent",el("h3","",uiText("最近读取的 Skill")),recent.map(s=>el("span","",s.name))));
    if(recent.length)facts.push(uiText("最近读取的 Skill · ")+recent.map(s=>s.name).join(english?", ":"、"));
    return {aside,facts};
  }
  function renderCard(c) {
    host.querySelectorAll(':scope > [slot^="handoff-"]').forEach(node=>node.remove());
    if(active)return sessionCard(c);
    const current=box("briefMain");
    current.append(el("div","briefScope",field("scope",scopeTitle)));
    if(!c&&cards.length){
      current.append(el("h2","",projectStatus),note(provenance),
        box("briefActions",btn(uiText("复制项目接手摘要"),()=>copy(brief(null)),"briefCopy")));
      const list=pending.length?pending:cards.slice(0,3);
      current.append(el("h3","otherTitle",pending.length?uiText("待继续的工作"):uiText("最近交付")));
      for(const item of list)current.append(btn([el("strong","",item.title),note(item.id+" · "+status[item.state]),
        el("p","",item.state==="done"?item.evidence||uiText("查看交付记录"):next(item))],()=>choose(item),"handoffTask"));
      current.append(note(review));
      return current;
    }
    if(!c) {
      current.append(el("h2","",field("empty",emptyReason)),
        note(guidanceEmpty),note(review),
        btn(uiText("复制观测范围"),()=>copy(brief(null)),"briefCopy"));
      return current;
    }
    current.append(btn(uiText("返回项目接手摘要"),()=>choose(null),"briefLink"));
    const jump=link(uiText("打开工单 ↗"),work(c.id),"briefLink");
    const state=el("span","workState",field("state",status[c.state]));
    state.dataset.state=c.state;
    current.append(box("briefKicker",state,el("code","",field("id",c.id+" / r"+c.rev)),
      c.state==="done"?null:el("span","",stages[c.stage]||c.stage),c.time?el("time","",date(c.time)):null),
      el("h2","",field("title",c.title)),note(c.relation==="follow"?uiText("后续任务 · 暂无本对话的写入记录"):
        (c.state==="done"?uiText("已结单，后续工作需另行确认"):c.owner?uiText("工单认领人 ")+c.owner:uiText("当前无人认领"))+
        (c.recorded.length?uiText(" · 本对话写入 ")+c.recorded.length+uiText(" 次"):"")),
      box("nextAction",el("h3","",field("step",guidance(c))),el("p","",field("next",next(c)))),
      box("briefActions",btn(uiText("复制接手信息"),()=>copy(brief(c)),"briefCopy"),jump));
    for(const follow of successors(c)){
      const open=btn(field("follow-"+follow.id,successorLabel(follow)),()=>choose(follow),"briefLink");
      current.querySelector(".nextAction").append(open);
    }
    if(c.evidence) current.append(box("briefProof",el("h3","",field("proof",uiText("最近依据 · r")+c.evidenceRev)),
      el("p","",field("evidence",c.evidence)),link(uiText("查看 ")+c.id+" · r"+c.evidenceRev+" ↗",work(c.id,c.evidenceRev),"briefLink")));
    for(const b of c.prior) {
      current.append(box("briefProof",el("h3","",field("prior-title-"+b.id,uiText("前置交付 · ")+b.title)),
        el("p","",field("prior-"+b.id,b.evidence||uiText("暂缺可核对的交付记录"))),link(b.id+(b.rev?" · r"+b.rev:"")+" ↗",work(b.id,b.rev),"briefLink")));
    }
    const files=Object.entries(c.artifacts);
    if(files.length) current.append(el("details","pTools",el("summary","",uiText("交付核对 · ")+files.length+uiText(" 个文件")),
      files.map(([path,st])=>box("pProof",el("code","",path),fileStatus(st)))));
    const writers=c.writers.map(k=>data.sessions.find(s=>s.id===k)).filter(Boolean);
    if(writers.length) current.append(box("briefProof",el("h3","",uiText("记录写入来源")),writers.map(s=>link(s.name+" ↗",session(s),"briefLink"))));
    current.append(el("p","muted",field("review",review)),note(provenance));
    return current;
  }
  const aside=active?activity.aside:el("aside","briefAside",el("h3","",uiText("观测范围")),
    note(range),el("p","",counts),box("scopeTrack",el("i")),note(uiText("已观测工具事件 ")+known+" / "+scope.length+uiText(" 个来源")),
    box("briefActions",link(uiText("查看委派树"),tree,"briefLink")));
  if(active)root.classList.add("sessionBrief");
  else aside.querySelector("i").style.width=(scope.length?known/scope.length*100:0)+"%";
  const choiceKey="briefTask";
  const initial=cards.find(c=>c.id===new URLSearchParams(location.search).get(choiceKey))||(active?cards[0]:null);
  const buttons=[];
  const sheet=box("briefSheet",renderCard(initial));
  function choose(c){
    const url=new URL(location.href);
    if(c)url.searchParams.set(choiceKey,c.id);else url.searchParams.delete(choiceKey);
    history.replaceState(history.state,"",url);
    sheet.replaceChildren(renderCard(c));
    buttons.forEach((b,i)=>b.setAttribute("aria-pressed",String(cards[i]===c)));
    if(active)buttons.find(b=>b.getAttribute("aria-pressed")==="true")?.focus({preventScroll:true});
    sheet.scrollIntoView({block:"nearest"});
  }
  if(!active&&cards.length) {
    aside.append(el("h3","otherTitle",uiText("切换工单")));
    for(const c of cards)buttons.push(btn([el("small","",status[c.state]+"  /  "+c.id),el("span","",c.title)],()=>choose(c),"briefChoice"));
    buttons.forEach((b,i)=>b.setAttribute("aria-pressed",String(cards[i]===initial)));
    aside.append(...buttons);
  }
  root.append(sheet,aside);
  return root;
}

function orderedEvents(active) {
  const timelineRows=active.timeline||[];
  const events=[...timelineRows];
  if(events.every(e=>Number.isFinite(Date.parse(e.time))))events.sort((a,b)=>Date.parse(a.time)-Date.parse(b.time)||a.line-b.line);
  return events;
}

export function eventTrace(ui,active,onSelect) {
  const {box,el,date}=ui, events=orderedEvents(active);
  if(!events.length)return null;
  const track=box("traceTrack"), readout=box("traceReading");
  const axis=box("traceAxis",[uiText("文件变更"),"MCP","Shell"].map(label=>el("span","",label)));
  const timeline=box("trace",box("traceCaption",el("span","",uiText("■ 明确失败")),el("span","",uiText("最近 ")+events.length+uiText(" 条 · 按记录顺序 →"))),
    box("traceGrid",axis,track),readout);
  const lane=e=>e.name===uiText("文件变更")?0:e.name==="Shell"?2:1;
  const describe=e=>[Number.isFinite(Date.parse(e.time))?date(e.time):uiText("时间未知"),e.name,"L"+e.line,
    e.failed?uiText("明确失败"):"",e.skills.join("、")].filter(Boolean).join(" · ");
  let selected=events.length-1;
  const markers=events.map((e,i)=>{
    const mark=el("i",e.failed?"failed":"");
    mark.style.left=(i+.5)/events.length*100+"%";
    mark.style.top=(lane(e)+.5)/3*100+"%";
    mark.title=describe(e);
    return mark;
  });
  const cross=el("span","traceCross");
  track.append(...markers,cross);
  track.tabIndex=0;
  track.setAttribute("role","slider");
  track.setAttribute("aria-label",uiText("按记录顺序选择事件"));
  track.setAttribute("aria-valuemin","1");
  track.setAttribute("aria-valuemax",events.length);
  function select(index) {
    selected=Math.max(0,Math.min(index,events.length-1));
    const e=events[selected], mark=markers[selected];
    track.style.setProperty("--x",mark.style.left);
    track.style.setProperty("--y",mark.style.top);
    track.setAttribute("aria-valuenow",selected+1);
    track.setAttribute("aria-valuetext",describe(e));
    readout.replaceChildren(el("code","",(selected+1)+" / "+events.length),el("span","",describe(e)));
    onSelect?.(selected,e);
  }
  track.onclick=e=>{
    const rect=track.getBoundingClientRect();
    select(Math.floor((e.clientX-rect.left)/rect.width*events.length));
  };
  track.onkeydown=e=>{
    const choice={ArrowLeft:selected-1,ArrowRight:selected+1,Home:0,End:events.length-1}[e.key];
    if(choice!=null) {e.preventDefault();select(choice);}
  };
  if(!onSelect)select(selected);
  return {timeline,select,events};
}

export function eventPanel(ui, active) {
  const {box,el,btn,note,date}=ui;
  let count=12,failuresOnly=false;
  const list=box("eventList");
  const chart=eventTrace(ui,active,(selected,e)=>{
    for(const [i,row] of rows.entries()) row.setAttribute("aria-pressed",String(i===selected));
    if(failuresOnly&&!e.failed){failuresOnly=false;paint();}
    if(selected<events.length-count) {count=events.length-selected;paint();}
  });
  const events=chart?.events||[];
  const panel=box("eventsPane",el("h2","",uiText("工具事件")),note(uiText("仅当前对话 · 最近 ")+events.length+uiText(" 条可识别记录，列表最近在前")));
  if(!events.length) { panel.append(note(uiText("没有可核对的工具事件，执行情况未知。")));return panel; }
  const {timeline,select}=chart;
  const rows=events.map((e,index)=>{
    const row=btn([el("time","",Number.isFinite(Date.parse(e.time))?date(e.time):uiText("时间未知")),
      el("i"),box("",el("strong","",e.name),e.skills.length?el("p","",uiText("读取 ")+e.skills.join("、")):null),
      el("code","","L"+e.line)],()=>select(index),"eventItem");
    if(e.failed) row.append(el("span","failure",uiText("明确失败")));
    return row;
  });
  function paint() {
    const visible=failuresOnly?rows.filter((_,i)=>events[i].failed):rows;
    list.replaceChildren(...visible.slice(-count).reverse());
    filter.setAttribute("aria-pressed",String(failuresOnly));
    more.hidden=count>=visible.length;
  }
  const more=btn(uiText("展开更多事件 ↓"),()=>{count+=12;paint();},"pMore");
  const failures=events.reduce((n,e)=>n+Number(!!e.failed),0);
  const filter=btn(uiText("仅看明确失败 · ")+failures,()=>{
    failuresOnly=!failuresOnly;count=12;paint();
    select(failuresOnly?events.findLastIndex(e=>e.failed):events.length-1);
  },"eventFilter");
  paint();select(events.length-1);
  panel.append(timeline);
  if(failures)panel.append(filter);
  panel.append(list,more);
  return panel;
}
