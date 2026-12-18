import {uiCount,uiText} from "./locale.js";
import {taskBoardName} from "./project-boards.js";
import {sessionIdentity,modelGroups,modelName,modelTier,tierText,tiers,tierMark,unassigned} from "./branch-models.js";
import {observations} from "./apollo-atlas-data.js";
import {timestamp,waitCoverage} from "./analysis.js";
import {projectTimeline,readWindow,intersects,formatMoment} from "./timeline-window.js";

const keys=["branch","client","zoom","shape","measure","lo","hi","follow","event","layers","compare","detail","period","mix","trendBy"];
export const collabParams=q=>new URLSearchParams([...q].filter(([k])=>keys.includes(k))).toString();
const client=r=>({codex:"Codex",dsh:"DSH",cursor:"Cursor"})[r.agent]||r.agent;
const clock=t=>new Date(t+28800000).toISOString().slice(0,10);
const sum=(rows,value)=>rows.reduce((acc,r)=>acc+value(r),0);
const eventId=e=>[e.id,e.time,e.kind,e.wait?.start_line||e.proof||""].join("/");
const kinds=["创建","委派","关联","读取","更新","工单","等待","跨度"];
const titles={structure:uiText("协作结构"),rank:uiText("委派与工作分布"),mix:uiText("Agent 与模型构成"),time:uiText("协作时间线"),trend:uiText("协作演变")};

// Follow only explicit project-scoped parent IDs supplied by the dataset.
// A matching directory, task, model or timestamp cannot establish a link.
function organization(rows){
  const index=new Map(rows.map(r=>[r.session,r]));
  const groups=new Map(),owners=new Map();
  for(const r of rows){
    let root=r;
    const path=new Set([r.session]);
    while(index.has(root.parent)&&!path.has(root.parent)){
      path.add(root.parent);root=index.get(root.parent);
    }
    if(path.has(root.parent))root=r;
    owners.set(r.session,root.session);
    if(!groups.has(root.session))groups.set(root.session,{root,members:[]});
    groups.get(root.session).members.push(r);
  }
  return {index,owners,groups:[...groups.values()].sort((a,b)=>b.members.length-a.members.length)};
}
function activity(data,actions,rows,waiting){
  const {events}=observations(data,actions);
  for(const r of rows){
    if(r.created)events.push({id:r.session,time:r.created,kind:r.parent?r.agent==="codex"?"委派":"关联":"创建",title:client(r)+" · "+r.name});
    if(r.agent!=="codex"&&r.updated)events.push({id:r.session,time:r.updated,kind:"更新",title:uiText("最近更新 · ")+client(r)});
    if(r.created&&r.updated>r.created)events.push({id:r.session,time:r.created,end:r.updated,kind:"跨度",title:uiText("创建至最近更新，含空闲")});
  }
  for(const w of waiting.paired)events.push({id:w.session,time:timestamp(w.start),end:timestamp(w.end),kind:"等待",wait:w,
    title:w.tool+" · "+(w.elapsed_ms/1000).toFixed(2)+uiText(" 秒"),proof:"L"+w.start_line+" → L"+w.end_line});
  return events.sort((a,b)=>a.time-b.time);
}

export function collaboration(ui,content,data,rows,waiting,q,tools,optional,loadEvidence){
  const {el,box,btn,note,link,url}=ui;
  const symbol=r=>tierMark(el,modelTier(r),r.agent);
  let index,owners,groups,codex,events;
  function indexSnapshot(){
    rows=rows.map(r=>r.name?r:{...r,name:client(r)+uiText(" · 未命名会话")});
    ({index,owners,groups}=organization(rows));
    codex=new Map(data.sessions.map(s=>[s.id,s]));
    events=waiting?activity(data,ui.actions,rows,waiting).filter(e=>index.has(e.id)):[];
  }
  indexSnapshot();
  const board=box("atlas coBoard");
  // Cross-highlight the matching client/model pair without changing the scope.
  function matchModel(node,record){
    node.dataset.modelKey=JSON.stringify([record.agent,modelName(record)]);
    function highlight(on){
      for(const other of board.querySelectorAll("[data-model-key]")){
        if(other.dataset.modelKey===node.dataset.modelKey)other.classList.toggle("match",on);
      }
    }
    node.onpointerenter=()=>highlight(true);
    node.onpointerleave=()=>highlight(false);
    node.addEventListener("focusin",()=>highlight(true));
    node.addEventListener("focusout",()=>highlight(false));
  }
  function page(label,dest){
    const a=link(label,dest+"&dashboard="+encodeURIComponent(collabParams(q)),"aText");
    a.title=uiText("查看项目明细，返回协作分析后恢复筛选");
    return a;
  }
  content.append(board);
  const span=t=>el("span","",t);
  const text=(s,cls="coSub")=>el("span",cls,s);
  const button=(value,run,cls,on)=>{
    const b=btn(value,run,cls);
    if(on!=null)b.setAttribute("aria-pressed",String(on));
    return b;
  };
  function select(label,options,value,run){
    const s=el("select","coSelect",options.map(([k,v])=>new Option(v,k)));
    s.setAttribute("aria-label",label);s.value=value;
    s.onchange=()=>run(s.value);return s;
  }
  function update(patch,focus){
    for(const [k,v] of Object.entries(patch))v==null||v===""?q.delete(k):q.set(k,v);
    q.delete("visit");q.delete("focus");
    history.replaceState(history.state,"","?"+q);
    draw();
    if(focus)board.querySelector(focus)?.focus({preventScroll:true});
  }
  const branch=id=>update({branch:q.get("branch")===id?null:id,detail:null,event:null,period:null});
  function evidence(r,section="brief"){
    const a=r.agent==="codex"&&codex.has(r.session)
      ?link(uiText("深入观察"),url("sessions",r.session)+"&from=collaboration&"+collabParams(q)+"&section="+section,"coExplore")
      :button(uiText("深入观察"),()=>observe(r),"coExplore");
    a.setAttribute("aria-label",uiText("深入观察 · ")+r.name);
    return a;
  }
  // External sessions have no Codex evidence page. Keep the selected tree in
  // place and read the same personal history as Reflection, only on demand.
  function observe(r){
    const parent=index.get(r.parent);
    const children=rows.filter(row=>row.parent===r.session);
    const close=button(uiText("返回协作分析"),()=>dialog.close(),"aText");
    const status=el("p","coSub");
    status.setAttribute("role","status");
    const log=box("coTranscript");
    const dialog=el("dialog","coObservation",
      box("coHead",el("h2","",uiText("深入观察")),close),
      el("h3","",r.name),note(identity(r)),
      note([r.created&&uiText("创建于 ")+formatMoment(r.created),r.updated&&uiText("更新于 ")+formatMoment(r.updated)].filter(Boolean).join(" · ")),
      parent?note(uiText("上级对话 · ")+parent.name):null,
      children.length?el("details","",el("summary","",children.length+uiText(" 个直接关联的子对话")),
        children.map(child=>note(child.name))):null,
      el("h4","",uiText("历史消息")),status,log);
    dialog.setAttribute("aria-label",uiText("深入观察 · ")+r.name);
    const controller=new AbortController();
    const dismiss=()=>dialog.close();
    ui.signal.addEventListener("abort",dismiss,{once:true});
    dialog.onclose=()=>{
      controller.abort();ui.signal.removeEventListener("abort",dismiss);dialog.remove();
    };
    content.append(dialog);dialog.showModal();
    const ref="session."+data.project+"."+r.session;
    async function load(params){
      status.textContent=uiText("正在读取历史消息…");
      try{
        const res=await fetch("/api/v1/reflection",{method:"POST",headers:{"Content-Type":"application/json"},
          signal:controller.signal,redirect:"error",cache:"no-store",body:JSON.stringify(params)});
        if(res.status===409)throw Error("changed");
        if(!res.ok)throw Error();
        return await res.json();
      }catch(error){
        if(controller.signal.aborted)return;
        status.textContent=error.message==="changed"?uiText("记录已更新，请重新读取。"):uiText("暂时无法读取历史消息，仍可查看上方的会话资料。");
        status.append(button(uiText("重新读取"),()=>{log.replaceChildren();more();},"aText"));
      }
    }
    async function more(page={}){
      const result=await load({action:"messages",ref,limit:10,...page});
      if(!result)return;
      status.textContent=(result.total?uiText("共 ")+result.total+uiText(" 条消息 · 最近优先"):uiText("未找到可读消息"))+
        (result.coverage==="partial"?uiText(" · 记录可能不完整"):"");
      for(const item of result.items){
        const body=el("p","",item.text);
        const stamp=item.time?new Date(item.time).toLocaleString("zh-CN",{hour12:false}):uiText("时间未知");
        const row=el("article","",text((item.role==="user"?uiText("用户"):uiText("助手"))+" · "+stamp),body);
        if(item.truncated){
          const expand=button(uiText("查看原文"),async()=>{
            expand.disabled=true;
            const part=await load({action:"read",ref:item.ref,offset});
            expand.disabled=false;
            if(!part)return;
            status.textContent=uiText("共 ")+result.total+uiText(" 条消息 · 最近优先");
            body.textContent=(offset?body.textContent:"")+part.message.text;
            offset=part.next_offset;
            if(offset==null)expand.remove();else expand.textContent=uiText("继续阅读");
          },"aText");
          let offset=0;
          row.append(expand);
        }
        log.append(row);
      }
      if(result.next_offset!=null){
        const next=button(uiText("更早的消息"),()=>{
          next.remove();more({offset:result.next_offset,snapshot_id:result.snapshot_id});
        },"aText");
        log.append(next);
      }
    }
    more();
  }
  const identity=r=>client(r)+" · "+modelName(r);
  const detail=r=>button([symbol(r),span(r.name)],()=>update({detail:q.get("detail")===r.session?null:r.session},
    '.coNode[aria-pressed=true]'),"coName coNode",q.get("detail")===r.session);
  function inspect(r){
    const parent=index.get(r.parent);
    return box("coEvidence",symbol(r),el("strong","",r.name),text([identity(r),tierText(r),parent?(parent.agent!==r.agent?uiText("跨客户端上级 ")+client(parent)+" · ":r.agent==="codex"?uiText("委派自 "):uiText("关联自 "))+parent.name:null,r.created&&clock(r.created),r.skills!=null?r.skills+uiText(" 种 Skill"):null].filter(Boolean).join(" · ")),
      box("coActions",button(uiText("关闭"),()=>update({detail:null}),"aText"),evidence(r)));
  }
  const insert=tools.querySelector(".panelAdd");
  let failed=false;
  function pending(){
    const status=box("pendingCaption coPending",failed?uiText("复盘记录暂不可用"):uiText("正在读取工具与等待记录…"));
    status.setAttribute("role","status");
    if(failed)status.append(button(uiText("重试"),complete,"aText"));
    return status;
  }
  function refreshStatus(){
    for(const node of board.querySelectorAll(".coPending"))node.replaceWith(pending());
  }
  async function complete(){
    if(ui.signal.aborted)return;
    if(failed){failed=false;refreshStatus();}
    let result;
    try{
      result=await loadEvidence();
    }catch{
      if(ui.signal.aborted)return;
      failed=true;
      refreshStatus();
      return;
    }
    if(ui.signal.aborted)return;
    // Keep the live graph, scroll and focus when its inputs are unchanged.
    const fields=["agent","session","name","parent","model","kind","created","updated","archived"];
    const stable=rows.length===result.rows.length&&rows.every((r,i)=>
      fields.every(key=>(r[key]??null)===(result.rows[i][key]??null)));
    ({data,rows,waiting}=result);
    indexSnapshot();
    draw(stable);
  }
  function workPanel(){
    const open=page(uiText("查看全部工单"),url("work"));
    const title=el("h2","",taskBoardName);
    const head=box("coHead",text("06","coNo"),title,text(uiText("我的自定义看板"),"customBoardTag"),
      text(uiText("全项目 · 不随上方筛选变化")),open);
    const card=el("section","coPanel co-work",head);
    card.setAttribute("aria-label",taskBoardName);
    card.id="task-board";
    if(!waiting){card.append(pending());return card;}
    const tasks=data.handoff?.tasks;
    if(!tasks?.length){
      card.append(note(data.handoffError||(!tasks?uiText("工单快照暂不可用。"):uiText("尚未登记工单。"))));
      return card;
    }
    const counts=[
      [uiText("受阻"),tasks.filter(t=>t.state==="blocked").length],
      [uiText("其他未完成"),tasks.filter(t=>!["blocked","done"].includes(t.state)).length],
      [uiText("已完成"),tasks.filter(t=>t.state==="done").length]
    ];
    const bar=box("workTrack"),legend=box("workLegend");
    counts.forEach(([name,n],i)=>{
      const part=el("i","workColor"+i);
      part.style.width=100*n/tasks.length+"%";
      if(n)bar.append(part);
      legend.append(box("workColor"+i,span(name),el("b","",String(n))));
    });
    bar.setAttribute("aria-hidden","true");
    const summary=box("workBreakdown",box("workTotal",el("strong","",String(tasks.length)),text(uiText("张工单"))),bar,legend);
    const recent=box("workRecent");
    const ordered=[...tasks].sort((a,b)=>(Date.parse(b.time)||0)-(Date.parse(a.time)||0));
    for(const t of ordered.slice(0,3)){
      const item=page([text(ui.status[t.state]||uiText("状态未知"),"workState "+t.state),
        el("strong","",t.title),text(Number.isFinite(Date.parse(t.time))?ui.date(t.time).slice(0,-3):uiText("时间未知")),text("r"+t.rev)],url("work")+"&task="+encodeURIComponent(t.id)+"&rev="+t.rev);
      item.className="workRecentItem";
      item.title=t.title+uiText(" · 查看修订 r")+t.rev;
      recent.append(item);
    }
    recent.setAttribute("aria-label",uiText("最近更新的工单"));
    card.append(box("workSnapshot",summary,recent));
    return card;
  }
  let beforeZoom=0;
  function draw(enrich=false){
    const agent=rows.some(r=>r.agent===q.get("client"))?q.get("client"):"";
    const inClient=r=>!agent||r.agent===agent;
    const all=groups.filter(g=>g.members.some(inClient));
    const selected=all.find(g=>g.root.session===q.get("branch"));
    const scope=selected?[selected]:all;
    const scoped=scope.flatMap(g=>g.members.filter(inClient));
    const ids=new Set(scoped.map(r=>r.session));
    const source=events.filter(e=>ids.has(e.id));
    const bounds=source.length?readWindow(source,q):null;
    // Keep an explicit project brush when moving into a quiet branch.
    if(bounds&&q.has("lo")&&q.has("hi")){
      const lo=Number(q.get("lo")),hi=Number(q.get("hi"));
      if(Number.isSafeInteger(lo)&&Number.isSafeInteger(hi)&&lo>0&&lo<hi&&hi<8640000000000000){
        Object.assign(bounds,{start:Math.min(bounds.start,lo),end:Math.max(bounds.end,hi),lo,hi});
      }
    }
    const partial=bounds&&q.has("lo")&&q.has("hi")&&+q.get("lo")===bounds.lo&&+q.get("hi")===bounds.hi;
    const follow=q.get("follow")!=="0";
    const timed=follow&&partial;
    const range=timed?bounds:{lo:-Infinity,hi:Infinity};
    const visible=source.filter(e=>e.kind!=="跨度"&&intersects(e,range));
    const active=new Set(visible.map(e=>e.id));
    const included=r=>inClient(r)&&(!timed||active.has(r.session));
    const current=scoped.filter(included);
    const relevant=scope.map(g=>({...g,shown:g.members.filter(included)})).filter(g=>g.shown.length);
    const picked=current.find(r=>r.session===q.get("detail"))||selected?.root;
    ui.syncReview(picked&&codex.has(picked.session)?picked.session:null);
    const zoom=Object.hasOwn(titles,q.get("zoom"))?q.get("zoom"):null;
    if(enrich){
      const time=board.querySelector(".co-time .coBody");
      if(time){
        time.replaceChildren();
        timeline(time,source,bounds,ids);
      }
      const rank=board.querySelector(".co-rank .coBody");
      const metric=q.get("measure");
      if(rank&&["calls","wait"].includes(metric)){
        rank.replaceChildren();
        ranking(rank,codexBranches(),metric,visible,timed,zoom,selected);
      }
      const work=board.querySelector(".co-work");
      if(work)work.replaceWith(workPanel());
      const info=board.querySelector(".co-structure .coEvidence .coSub");
      if(info&&picked)info.textContent=inspect(picked).querySelector(".coSub").textContent;
      return;
    }
    function codexBranches(){
      return scope.filter(g=>inClient(g.root)&&g.root.agent==="codex")
        .map(g=>({...g,members:g.members.filter(r=>r.agent==="codex")}));
    }
    const grid=box("coGrid"+(zoom?" isZoom":""));
    const reset=button(uiText("重置"),()=>update(Object.fromEntries(keys.filter(k=>k!=="zoom").map(k=>[k,null]))),"aText");
    const filters=box("coBar",select(uiText("客户端"),[["",uiText("全部客户端")],...[...new Map(rows.map(r=>[r.agent,client(r)]))]],agent,v=>update({client:v,branch:null,event:null,detail:null,period:null})),
      select(uiText("协作分支"),[["",uiText("全项目 · 所有分支")],...all.map(g=>[g.root.session,g.root.name])],selected?.root.session||"",v=>update({branch:v,event:null,detail:null,period:null})),
      text(uiCount(current.length," 条记录","record")+" · "+uiCount(new Set(current.map(r=>r.agent)).size," 个客户端","client")),
      partial?button((timed?uiText("联动中"):uiText("仅时间线"))+" · "+formatMoment(bounds.lo).slice(0,11)+" — "+formatMoment(bounds.hi).slice(0,11)+" ×",()=>update({lo:null,hi:null,period:null}),"coWindow"):null,
      keys.some(k=>k!=="zoom"&&q.has(k))?reset:null,tools);
    const prevTop=board.querySelector(".sessionTracks")?.scrollTop;
    const mapTop=board.querySelector(".coMap")?.scrollTop;
    const before=board.querySelector(".co-time")?.getBoundingClientRect().top;
    board.replaceChildren(filters,grid);
    if(q.has("branch")&&!selected||q.has("client")&&!agent){
      filters.after(note(uiText("所选来源已不在当前范围，现展示可用分支。")));
    }
    function panel(key,...controls){
      if(zoom&&key!==zoom)return;
      const expand=button(zoom?uiText("返回协作分析"):el("i","coCorners"),()=>{
        if(!zoom)beforeZoom=window.scrollY;
        update({zoom:zoom?null:key});
        window.scrollTo(0,zoom?beforeZoom:Math.max(0,window.scrollY+board.getBoundingClientRect().top-16));
        board.querySelector(".co-"+key+" .coExpand")?.focus({preventScroll:true});
      },"coExpand");
      expand.title=zoom?uiText("返回协作分析"):uiText("放大")+titles[key];expand.setAttribute("aria-label",expand.title);
      const body=box("coBody");
      const section=el("section","coPanel co-"+key,box("coHead",text("0"+(Object.keys(titles).indexOf(key)+1),"coNo"),el("h2","",titles[key]),controls,expand),body);
      section.setAttribute("aria-label",titles[key]);grid.append(section);return body;
    }
    const tree=q.get("shape")==="tree";
    const graph=panel("structure",box("coSwitch",...[[uiText("关系图"),false],[uiText("委派树"),true]].map(([label,on])=>button(label,()=>update({shape:on?"tree":null}),"coMode",tree===on))));
    if(graph)structure(graph,relevant,tree,zoom,selected,timed);
    const metrics={delegates:uiText("子 Agent"),direct:uiText("直接委派"),outside:uiText("跨目录"),calls:uiText("工具调用"),wait:uiText("等待秒数")};
    const metric=Object.hasOwn(metrics,q.get("measure"))?q.get("measure"):"delegates";
    const rank=panel("rank",select(uiText("分布指标"),Object.entries(metrics),metric,v=>update({measure:v})));
    if(rank&&!waiting&&["calls","wait"].includes(metric))rank.append(pending());
    else if(rank)ranking(rank,codexBranches(),metric,visible,timed,zoom,selected);
    const mix=panel("mix",select(uiText("构成维度"),[["model",uiText("模型")],["role",uiText("会话类型")]],q.get("mix")||"model",v=>update({mix:v})));
    if(mix)composition(mix,current,zoom);
    const time=panel("time",button(uiText("联动其他面板"),()=>update({follow:follow?0:null,period:null}),"coToggle",follow));
    if(time&&!waiting)time.append(pending());
    else if(time)timeline(time,source,bounds,ids);
    const trend=panel("trend",select(uiText("趋势分组"),[["roles",uiText("客户端与类型")],["models",uiText("创建会话的模型")]],q.get("trendBy")||"roles",v=>update({trendBy:v})),button(uiText("对比前期"),()=>update({compare:q.has("compare")?null:1,period:null}),"coToggle",q.has("compare")));
    if(trend)evolution(trend,scoped,range);
    if(!zoom){
      if(optional?.visible)grid.append(workPanel());
      grid.append(insert);
    }
    if(mapTop&&graph)graph.querySelector(".coMap").scrollTop=mapTop;
    if(time&&before!=null&&before<100&&!zoom){
      const shift=time.parentNode.getBoundingClientRect().top-before;
      if(shift)window.scrollBy(0,shift);
    }
    if(prevTop&& !q.has("event")&&time?.querySelector(".sessionTracks"))time.querySelector(".sessionTracks").scrollTop=prevTop;
  }

  function structure(body,groups,tree,zoom,selected,timed){
    const linked=groups.filter(g=>g.members.length>1);
    const lone=groups.filter(g=>g.members.length===1);
    const linkedCount=sum(linked,g=>g.shown.filter(r=>r.session!==g.root.session).length);
    const deep=linked.some(g=>g.shown.some(r=>r.parent&&r.parent!==g.root.session));
    const mixed=linked.some(g=>g.shown.some(r=>r.agent!==g.root.agent));
    const map=box("coMap"+(tree?" tree":""));
    const agents=new Map();
    for(const g of groups)for(const r of g.shown)agents.set(r.agent,client(r));
    const legend=[...agents].map(([agent,name])=>{
      const swatch=el("i","coAgentKey");swatch.dataset.agent=agent;
      return el("span","coAgentLegend",swatch,name+({codex:uiText(" 委派"),dsh:uiText(" 关联")}[agent]||""));
    });
    const priceKey=box("coPriceKey",text(uiText("相对价格")),tiers.map(t=>el("span","",tierMark(el,t),t.label)));
    if(groups.some(g=>g.shown.some(r=>modelTier(r)===unassigned))){
      priceKey.append(el("span","",tierMark(el,unassigned),uiText("未定档")));
    }
    priceKey.title=uiText("项目自定档位 · 每个图形表示一个子对话，面积不等于实际费用");
    body.append(box("coKey",text(uiCount(linked.length," 个分支","branch","branches")+" · "+uiCount(linkedCount," 条下级记录","child record")),
      deep&&!tree?text(uiText("虚线框为间接下级")):null,mixed?text(uiText("含跨客户端关系")):null,legend,priceKey),map);
    if(!groups.length)map.append(note(uiText("当前范围没有可见的会话记录。")));
    const node=(r,compact=false)=>{
      const b=detail(r);
      b.dataset.agent=r.agent;
      b.title=r.name+" · "+identity(r)+" · "+tierText(r);
      b.setAttribute("aria-label",b.title);
      if(compact)b.classList.add("coCell");
      return b;
    };
    for(const {root,shown,members} of linked){
      const sub=shown.filter(r=>r!==root);
      const {title,model,number}=sessionIdentity(el,root,sub.length);
      const head=button([box("coRootText",title,model),number],()=>branch(root.session),"coRoot",!!selected);
      head.dataset.agent=root.agent;
      head.title=(selected?uiText("返回全项目"):uiText("联动此分支"))+" · "+root.name+" · "+identity(root)+" · "+tierText(root);
      head.setAttribute("aria-label",head.title+" · "+uiCount(sub.length," 条下级记录","child record"));
      const lane=box("coLane");
      if(tree){
        const paths=new Map(members.map(r=>[r.session,r]));
        for(const r of sub){
          const n=node(r);
          let parent=r.parent,depth=0;
          while(paths.has(parent)&&depth<12){depth++;parent=paths.get(parent).parent;}
          n.style.paddingLeft=12*Math.max(1,depth)+"px";
          n.append(text(identity(r)+uiText(" · 上级 ")+(paths.get(r.parent)?.name||uiText("未知"))));
          lane.append(n);
        }
      }else{
        for(const records of modelGroups(sub)){
          const first=records[0];
          const label=box("coRunLabel",text(client(first),"coClient"),span(modelName(first)),el("b","","× "+records.length));
          const marks=box("coMarks");
          const compact=!zoom&&!selected;
          const run=box("coRun"+(compact?"":" named"),label,marks);
          run.dataset.agent=first.agent;
          matchModel(run,first);
          run.setAttribute("role","group");
          run.setAttribute("aria-label",identity(first)+" · "+tierText(first)+" · "+records.length+uiText(" 条"));
          for(const r of records){
            const n=node(r,compact);
            if(r.parent!==root.session){
              n.classList.add("indirect");
              n.title+=uiText(" · 间接下级");
              n.setAttribute("aria-label",n.title);
            }
            marks.append(n);
          }
          lane.append(run);
        }
      }
      if(!sub.length)lane.append(text(uiText("选区内无下级活动")));
      map.append(box(!tree&&lane.childElementCount>1?"coBranch multi":"coBranch",head,lane));
    }
    if(lone.length){
      const list=el("details","coLone",el("summary","",uiCount(lone.length," 条未见分支的记录","record without a visible branch","records without a visible branch")),box("coSolo",lone.map(g=>{const n=node(g.root);n.append(text(identity(g.root)));return n;})));
      list.open=!linked.length||!!selected||!!zoom||lone.some(g=>g.root.session===q.get("detail"));map.append(list);
    }
    const r=index.get(q.get("detail"));
    if(r&&groups.some(g=>g.shown.includes(r)))body.append(inspect(r));
    else if(selected)body.append(box("coEvidence",el("strong","",selected.root.name),box("coActions",button(uiText("取消联动"),()=>branch(selected.root.session),"aText"),evidence(selected.root))));
    body.append(box("coFoot",text(timed?uiText("仅统计窗内有记录的会话，保留分支名定位"):tree||zoom||selected?uiText("选择对话可深入观察 · 点分支联动"):uiText("每个图形代表一个子对话 · 点分支查看名称"))));
  }

  function ranking(body,scope,metric,visible,timed,zoom,selected){
    const waits=new Map();
    for(const e of visible)if(e.wait){
      const id=owners.get(e.id);
      if(!waits.has(id))waits.set(id,[]);
      waits.get(id).push(e.wait);
    }
    const eligible=new Set(visible.filter(e=>e.kind==="委派").map(e=>e.id));
    let missingCalls=0;
    const values=scope.map(g=>{
      const kids=g.members.filter(r=>r!==g.root&&(!timed||eligible.has(r.session)));
      let value=kids.length;
      if(metric==="direct")value=kids.filter(r=>r.parent===g.root.session).length;
      if(metric==="outside")value=kids.filter(r=>codex.get(r.session)?.outside).length;
      if(metric==="calls"){
        missingCalls+=g.members.filter(r=>r.calls==null).length;
        value=g.members.every(r=>r.calls==null)?null:sum(g.members,r=>r.calls??0);
      }
      if(metric==="wait")value=waitCoverage(waits.get(g.root.session)||[],timed?+q.get("lo"):-Infinity,timed?+q.get("hi"):Infinity).union/1000;
      return {root:g.root,value};
    }).sort((a,b)=>b.value-a.value);
    const total=sum(values,r=>r.value);
    const list=box("coRanks");
    for(const {root,value} of values.filter(r=>zoom||r.value>0||selected)){
      const fill=el("i");fill.style.width=100*value/(values[0].value||1)+"%";
      const b=button([span(root.name),box("coMeter",fill),el("b","",value==null?"—":value.toLocaleString("zh-CN",{maximumFractionDigits:2})),text(total&&value!=null?(100*value/total).toFixed(1)+"%":"—")],
        ()=>branch(root.session),"coRank",!!selected);
      b.title=root.name;list.append(b);
    }
    if(metric==="wait"){
      const intervals=[...waits.values()].flat().filter(r=>r.start&&r.end);
      const measured=waitCoverage(intervals,timed?+q.get("lo"):-Infinity,timed?+q.get("hi"):Infinity);
      const seconds=n=>(n/1000).toLocaleString("zh-CN",{maximumFractionDigits:2})+uiText(" 秒");
      if(measured.union>0){
        const bar=box("coOverlap"),fill=el("i");
        fill.style.width=100*measured.overlap/measured.union+"%";bar.append(fill);
        body.append(box("coWaitSummary",box("coFoot",text(uiText("等待覆盖 ")+seconds(measured.union)),text(uiText("多会话同时等待 ")+seconds(measured.overlap))),
          bar,note(uiText("按时间去重 · 最多 ")+measured.peak+uiText(" 条会话同时等待。下方按分支独立计时，不能据此推断哪条会话造成阻塞。"))));
      }
    }
    if(!list.children.length)list.append(note(values.length?uiText("所选范围内未观测到该指标。"):uiText("此指标只覆盖 Codex 分支。")));
    body.append(list,box("coFoot",text("Codex · "+(metric==="calls"?uiText("全时段 · ")+missingCalls+uiText(" 条未提供调用量"):metric==="wait"?uiText("每分支等待去重"):timed?uiText("窗内新增委派"):values.filter(r=>r.value).length+" / "+values.length+uiText(" 个主对话有记录"))),
      page(uiText("委派明细"),url("distribution")+"&rank=count")));
  }
  function composition(body,current,zoom){
    const buckets=new Map(),clients=new Map();
    for(const r of current){
      const name=q.get("mix")==="role"?r.parent?r.agent==="codex"?uiText("委派子 Agent"):uiText("关联会话"):r.kind==="session"?uiText("主对话"):uiText("上级未知"):r.model||uiText("型号未知");
      const key=r.agent+" / "+name;
      if(!buckets.has(key))buckets.set(key,{name,agent:r.agent,count:0});
      buckets.get(key).count++;
      clients.set(r.agent,(clients.get(r.agent)||0)+1);
    }
    if(!current.length){body.append(note(uiText("当前范围没有可统计的会话。")));return;}
    const strip=box("coStrip"),labels=box("coClients");
    for(const [agent,n] of clients){
      const piece=el("i",agent);piece.style.flex=n;strip.append(piece);
      labels.append(text(client({agent})+"  "+n+" · "+(100*n/current.length).toFixed(1)+"%","coKey-"+agent));
    }
    const list=box("coModels");
    const sorted=[...buckets.values()].sort((a,b)=>b.count-a.count);
    for(const {name,count,agent} of sorted){
      const fill=el("i",agent);fill.style.width=100*count/sorted[0].count+"%";
      const nameTag=span(name);
      if(q.get("mix")!=="role")nameTag.prepend(symbol({agent,model:name}));
      const row=box("coModel",nameTag,box("coMeter",fill),el("b","",String(count)),zoom?text(client({agent})+" · "+(100*count/current.length).toFixed(1)+"%"):null);
      if(q.get("mix")!=="role")matchModel(row,{agent,model:name});
      row.title=client({agent})+" · "+name+" · "+count+uiText(" 条记录")+(q.get("mix")==="role"?"":" · "+tierText({model:name}));
      row.setAttribute("aria-label",row.title);list.append(row);
    }
    body.append(labels,strip,list);
  }

  function timeline(body,source,bounds,ids){
    if(!bounds){body.append(note(uiText("当前范围缺少可定位的时间记录。")));return;}
    const enabled=new Set((q.get("layers")||"").split(",").filter(k=>kinds.includes(k)));
    if(!enabled.size)for(const k of kinds)if(k!=="跨度")enabled.add(k);
    const layers=box("coLayers",kinds.map(k=>{
      const b=button(uiText(k),()=>{
        if(enabled.has(k))enabled.delete(k);else enabled.add(k);
        update({layers:[...enabled].join(","),event:null});
      },"coLayer kind"+k,enabled.has(k));
      b.disabled=enabled.size===1&&enabled.has(k);
      if(k==="跨度")b.title=uiText("创建到最近更新，包含空闲时间");
      return b;
    }));
    const series=source.filter(e=>enabled.has(e.kind));
    const pos=series.findIndex(e=>eventId(e)===q.get("event")&&intersects(e,bounds));
    const point=series[pos],stage=box("coTimeline"),inspector=box("coProof");
    if(point){
      const r=index.get(point.id);
      inspector.append(el("strong","",r.name),text(uiText(point.kind)+" · "+formatMoment(point.time)+(point.end?" → "+formatMoment(point.end):"")),
        span(point.title),text(point.proof||""),point.wait?box("waitDetail"):"",evidence(r,"context"),
        button(uiText("取消选择"),()=>update({event:null}),"aText"));
    }
    const dates=[...new Set(source.map(e=>clock(e.time)))].reverse();
    layers.append(select(uiText("定位日期"),[["",uiText("跳至日期")],...dates.map(d=>[d,d])],"",v=>{
      const t=Date.parse(v+"T00:00:00+08:00");
      if(v)update({lo:t,hi:t+86400000-1,event:null,period:null});
    }));
    body.append(layers,inspector,stage);
    projectTimeline({el,box,button:(v,f,on,c)=>button(v,f,c,on),note,index,stage,series,pos,windowRange:bounds,
      waiting:enabled.has("等待")&&rows.some(r=>r.agent==="codex"&&ids.has(r.session))?{...waiting,rows:waiting.rows.filter(w=>ids.has(w.session))}:null,
      inspector,pickEvent:(i,focus)=>update({event:eventId(series[i])},focus),
      update:({lo,hi,pick},focus)=>update({lo,hi,period:null,...(pick===null?{event:null}:{})},focus),
      layered:true});
    if(point){
      const mark=stage.querySelector(".trackDot[aria-pressed=true]");
      const rect=mark.getBoundingClientRect();
      const nearby=new Set([...mark.parentNode.querySelectorAll(".trackDot:not([hidden])")].filter(other=>{
        const box=other.getBoundingClientRect();
        return box.right>=rect.left-3&&box.left<=rect.right+3;
      }));
      if(nearby.size>1){
        const marks=stage.querySelectorAll(".trackDot");
        const options=series.flatMap((e,i)=>nearby.has(marks[i])?
          [[eventId(e),uiText(e.kind)+" · "+formatMoment(e.time)+" · "+e.title]]:[]);
        inspector.prepend(el("label","coNearby",uiText("附近记录 ")+options.length,
          select(uiText("附近记录"),options,eventId(point),event=>update({event},'.coNearby select'))));
      }
    }
    body.append(box("coFoot",text(uiText("等待、Skill 与工单仅覆盖 Codex · 跨度含空闲 · 重叠不代表阻塞")),
      page(uiText("生命周期"),url("distribution")+"&life=1"),page(uiText("创建顺序"),url("atlas")+"&mode=events"),
      page(uiText("等待详情"),url("atlas")+"&mode=time")));
  }
  function evolution(body,scoped,range){
    const day=86400000;
    const known=scoped.filter(r=>r.created);
    if(!known.length){body.append(note(uiText("当前范围缺少创建日期。")));return;}
    const first=known.reduce((n,r)=>Math.min(n,r.created),Infinity);
    const last=known.reduce((n,r)=>Math.max(n,r.created),0);
    const compare=q.has("compare"),byModel=q.get("trendBy")==="models";
    let start=Number.isFinite(range.lo)?range.lo:Date.parse(clock(first)+"T00:00:00+08:00");
    const end=Number.isFinite(range.hi)?range.hi:Date.parse(clock(last)+"T00:00:00+08:00")+day-1;
    // Without a brush, compare the latest week (or half of a shorter history).
    if(compare&&!Number.isFinite(range.lo)){
      const days=Math.floor((end-start+1)/day);
      start=end+1-(days<2?Math.floor(day/2):Math.min(7,Math.floor(days/2))*day);
    }
    const width=end-start+1;
    const unit=width<2*day?Math.ceil(width/12):Math.ceil(width/(day*28))*day;
    const buckets=Array.from({length:Math.ceil(width/unit)},(_,i)=>({time:start+i*unit,prev:0,rows:[]}));
    for(const r of known){
      const offset=r.created-start;
      if(offset>=0&&offset<width)buckets[Math.floor(offset/unit)].rows.push(r);
      else if(offset<0&&offset>=-width)buckets[Math.floor((width+offset)/unit)].prev++;
    }
    const total=sum(buckets,b=>b.rows.length),prior=sum(buckets,b=>b.prev);
    const peak=Math.max(1,...buckets.map(b=>Math.max(b.rows.length,compare?b.prev:0)));
    const plot=box("coTrend");
    const label=t=>unit<day?formatMoment(t).slice(6,unit<1000?18:unit<60000?14:11):clock(t).slice(5);
    const period=q.get("period");
    const codexColors=["light-dark(#222823,#edf1fa)","light-dark(#59665b,#9caebf)","light-dark(#929c91,#c4d2e8)","light-dark(#43494c,#76889b)","light-dark(#727a77,#b8c3cd)","light-dark(#b4b9b3,#8f94ac)"];
    const dshColors=["light-dark(#2758ad,#7aa8ff)","light-dark(#82a6df,#427dde)","light-dark(#22437c,#a3cdff)","light-dark(#547fc4,#568ef2)","light-dark(#adc4df,#6499bd)","light-dark(#6788ae,#90b6d6)"];
    const counts=new Map();
    for(const r of known)counts.set(r.model||uiText("型号未知"),(counts.get(r.model||uiText("型号未知"))||0)+1);
    const models=[...counts].sort((a,b)=>b[1]-a[1]).map(([name])=>name);
    const labels=byModel?(models.length>6?[...models.slice(0,5),uiText("其他模型")]:models):[uiText("Codex 主对话"),uiText("委派"),uiText("DSH 主对话"),uiText("关联")];
    const agents=new Map();
    for(const r of known){
      const name=r.model||uiText("型号未知");
      if(!agents.has(name))agents.set(name,r.agent);
      else if(agents.get(name)!==r.agent)agents.set(name,"mixed");
    }
    let ci=0,di=0;
    const colors=byModel?labels.map(name=>agents.get(name)==="codex"?codexColors[ci++]:agents.get(name)==="dsh"?dshColors[di++]:"#ac8261"):["var(--codex)","var(--child)","var(--dsh)","var(--linked)"];
    function category(r){
      if(byModel){
        const i=models.indexOf(r.model||uiText("型号未知"));
        return Math.min(i,5);
      }
      return (r.agent==="codex"?0:2)+(r.parent||r.kind==="linked"?1:0);
    }
    const legend=labels.map((name,i)=>{
      const t=text(name,"coLegend");t.style.setProperty("--hue",colors[i]);return t;
    });
    if(compare)legend.push(text(uiText("前期合计"),"coLegend"));
    plot.classList.toggle("dense",buckets.length>18);
    body.append(box("coTrendHead",el("strong","",total+uiText(" 条新建")),text((unit<day?formatMoment(start).slice(0,11):clock(start))+" — "+(unit<day?formatMoment(end).slice(0,11):clock(end))),compare?text(prior?uiText("前期 ")+prior+uiText(" 条 · 差值 ")+(total>prior?"+":"")+(total-prior):uiText("前期没有可对比的记录")):null,legend),plot);
    for(const b of buckets){
      const stack=box("coStack");
      const bars=box("coBars",stack);
      const composition=[];
      labels.forEach((name,i)=>{
        const n=b.rows.filter(r=>category(r)===i).length;
        if(!n)return;
        const bar=el("i");bar.style.setProperty("--hue",colors[i]);
        bar.style.height=100*n/peak+"%";stack.append(bar);
        composition.push(name+" "+n);
      });
      if(compare){
        const prev=el("i","coPrior");prev.style.height=100*b.prev/peak+"%";bars.prepend(prev);
      }
      const active=period===String(b.time);
      const cell=button([el("strong","",b.rows.length?String(b.rows.length):""),bars,text(label(b.time))],()=>update({period:active?null:b.time}),"coBin",active);
      cell.title=formatMoment(b.time)+uiText(" 至 ")+formatMoment(Math.min(b.time+unit-1,end))+" · "+b.rows.length+uiText(" 条")+(compare?uiText(" · 前期 ")+b.prev+uiText(" 条"):"")+" · "+composition.join(" / ");
      cell.setAttribute("aria-label",cell.title);
      plot.append(cell);
    }
    const chosen=buckets.find(b=>period===String(b.time));
    if(chosen)body.append(box("coDaily",chosen.rows.length?chosen.rows.map(r=>box("coEvidence",text(client(r)+" · "+(r.model||uiText("型号未知"))),span(r.name),evidence(r))):note(uiText("该时段没有新建记录。"))));
    body.append(box("coFoot",text(uiText("北京时间 · 点击柱查看会话")+(compare?uiText(" · 前期 ")+formatMoment(start-width).slice(0,11)+uiText(" 至 ")+formatMoment(start-1).slice(0,11):"")+" · "+(scoped.length-known.length)+uiText(" 条缺少创建时间")),
      page(uiText("按日明细"),url("distribution")+"&trend=1"),page(uiText("时段对比"),url("distribution")+"&mode=diff")));
  }
  if(optional)optional.onchange=()=>draw();
  draw();
  if(loadEvidence)requestAnimationFrame(complete);
  if(location.hash==="#task-board"){
    requestAnimationFrame(()=>{
      const target=board.querySelector(".co-work .aText")||insert;
      target.focus({preventScroll:true});
      target.scrollIntoView({block:"center"});
    });
  }
}
