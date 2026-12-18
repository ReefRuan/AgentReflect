import {uiText} from "./locale.js";
import {agentInterface,searchScope} from "./reflection-interface.js";
import {highlight,excerpt,resultSummary} from "./reflection-results.js";
import {references} from "./references.js";
import {rememberOrigin,returnLink} from "./navigation.js";

const names={all:uiText("全部"),project:uiText("项目"),session:uiText("会话"),board:uiText("看板")};
const relationNames={project:uiText("所属项目"),parent:uiText("上级会话"),child:uiText("子会话"),session:uiText("关联会话"),board:uiText("可读看板")};
const coverage={ready:uiText("已读取"),partial:uiText("部分来源可读"),unconfigured:uiText("尚未开放看板")};
const stamp=value=>value!=null&&Number.isFinite(new Date(value).getTime())
  ?new Date(value).toLocaleString("sv-SE",{hour12:false}).slice(0,16):uiText("时间未知");
const can=(item,action)=>item.capabilities?.includes(action);
const messageRole=role=>({user:uiText("用户"),assistant:uiText("助手")})[role]||role;

async function request(action,params,signal){
  const headers={"Content-Type":"application/json"};
  if(action==="configure")headers["X-PD-Action"]="reflection";
  const response=await fetch("/api/v1/reflection",{method:"POST",headers,signal,
    credentials:"same-origin",cache:"no-store",body:JSON.stringify({action,...params})});
  if(!response.ok)throw Object.assign(new Error("Reflection request failed"),{status:response.status});
  return response.json();
}

// A dashboard count describes a bounded directory slice. Keep its dates and
// parent flags out of the free-text API, which also searches archived names.
function dashboardScope(q){
  const keys=["kind","startedDay","day","project","model"];
  if(!keys.some(key=>q.get(key)))return null;
  return Object.fromEntries(keys.map(key=>[key,q.get(key)]));
}
function sessionSlice({nodes,projects},scope){
  const {startedDay,day,model,project}=scope;
  const kind=scope.kind||"main";
  const types={main:uiText("主会话"),child:uiText("子 Agent"),outside:uiText("跨目录委派"),all:uiText("主会话与子 Agent")};
  const records=nodes.filter(s=>
    (!model||(s.model||uiText("未记录型号"))===model)&&(!project||s.project.id===project)&&
    (startedDay?s.creation?.day===startedDay:!day||s.updated&&new Date(s.updated).toLocaleDateString("sv-SE")===day)&&
    (kind==="all"||(kind==="child"?s.parent:kind==="outside"?s.outside:!s.parent)));
  const title=[project&&projects.find(p=>p.id===project)?.name,types[kind]||types.main,model,
    startedDay?uiText("新建于 ")+startedDay+uiText("（北京时间）"):day&&uiText("更新于 ")+day+uiText("（本地时间）")].filter(Boolean).join(" · ");
  const missing=startedDay&&nodes.filter(s=>!s.creation?.day).length;
  return {title,records,missing};
}

// Only an opaque key goes into the navigation history. Never persist a query or a response.
let lastSearch;
export function discovery(host,ui,q,restored){
  const {root,h,box,button,label,board}=ui;
  let resume=restored&&restored===lastSearch?.key?lastSearch:null;
  let drill=resume?.scope||dashboardScope(q);
  document.title=uiText("反射搜索 · Agent Reflect");
  const source=document.getElementById("dataKind");
  const page=box("rfPage");
  const owner=button(uiText("我的视角"),()=>preview&&switchScope(false),"rfScope");
  const agent=button(uiText("Agent 接口"),()=>!preview&&switchScope(true),"rfScope");
  const settings=button(uiText("共享设置"),()=>configure(),"rfButton rfSettings");
  const scope=box("rfScopes",owner,agent);
  scope.setAttribute("role","group");scope.setAttribute("aria-label",uiText("反射视图"));
  const title=box("rfTitle",h("h2","",uiText("反射搜索")),scope);
  settings.setAttribute("aria-haspopup","dialog");
  const query=h("input","rfQuery");
  query.type="search";query.placeholder=uiText("搜索项目、会话或看板，也可粘贴引用");query.autocomplete="off";
  query.setAttribute("aria-label",query.placeholder);
  const searchForm=h("form","rfSearch",h("i","rfLens"),query,h("kbd","","/"),h("button","rfSubmit",uiText("搜索")));
  searchForm.dataset.metal="";
  const filters=box("rfFilters"),results=box("rfResults"),pager=box("rfPager");
  const info=box("rfInfo"),notice=box("rfNotice"),inspector=h("section","rfInspector");
  const left=box("rfDirectory",filters,results,pager);
  const main=box("rfLayout",left,inspector);
  inspector.setAttribute("aria-label",uiText("对象详情"));
  notice.setAttribute("role","status");
  info.setAttribute("aria-live","polite");
  const back=returnLink(q);
  if(back)title.insertBefore(back,scope);
  const refs=references(ui,openReference,copy,run);
  title.insertBefore(refs.toggle,scope);
  title.insertBefore(settings,scope);
  const mode=h("select","rfFind",new Option(uiText("名称或引用"),"objects"),new Option(uiText("历史消息"),"messages"));
  mode.setAttribute("aria-label",uiText("搜索范围"));
  const speaker=h("select","rfFind",new Option(uiText("所有发言人"),""),new Option(uiText("用户"),"user"),new Option(uiText("助手"),"assistant"));
  speaker.setAttribute("aria-label",uiText("筛选消息角色"));
  const limit=button("",()=>{project=null;syncMode();if(query.value.trim())submit();},"rfLink");
  let project;
  const placeholder=query.placeholder;
  function syncMode(){
    const history=mode.value==="messages";
    page.classList.toggle("rfHistory",history);
    speaker.hidden=!history;limit.hidden=!history||!project;
    limit.textContent=project?project.title+" ×":"";
    limit.title=project?uiText("移除项目筛选，搜索所有可读会话"):"";
    limit.setAttribute("aria-label",project?uiText("取消项目筛选 ")+project.title:uiText("取消项目筛选"));
    query.placeholder=history?uiText("输入关键词搜索历史消息"):placeholder;
    query.setAttribute("aria-label",query.placeholder);
  }
  searchForm.prepend(mode,speaker,limit);syncMode();
  const consoleView=box("riConsole");
  const browse=button(uiText("项目目录"),()=>search({term:"",type:"project",offset:0,prior:[]}),"rfBrowse");
  const boards=button(uiText("看板目录"),()=>search({term:"",type:"board",offset:0,prior:[]}),"rfBrowse");
  const actions=box("rfSearchActions",browse,boards);
  const personal=box("rfPersonal",refs.panel,box("rfSearchArea",searchForm,actions),info,notice,main);
  function showResults(active){
    main.hidden=!active;
    page.classList.toggle("rfIdle",!active);
    browse.hidden=boards.hidden=active||mode.value==="messages";
    refs.toggle.hidden=!active&&!refs.hasSelection&&refs.panel.hidden;
  }
  page.append(title,personal,consoleView);
  host.replaceChildren(page);

  let agentRequest,preview=false,revision=null,epoch=0,policyDialog,summary;
  const changes=typeof BroadcastChannel==="function"?new BroadcastChannel("pd.reflection.scope"):null;
  if(changes)changes.onmessage=()=>{
    switchScope(preview);
    notice.textContent=uiText("共享范围已更新，请重新搜索。");
  };
  let list={term:"",type:"all",offset:0,prior:[]},trail=[],current;
  // Only ephemeral navigation references survive a return. Never retain payloads.
  const pending=new Map();
  function abort(key){
    pending.get(key)?.abort();
    pending.delete(key);
  }
  function cancel(){
    for(const key of pending.keys())abort(key);
  }
  function leaveSlice(){
    if(!drill)return;
    drill=null;resume=null;
    query.placeholder=placeholder;
    query.setAttribute("aria-label",placeholder);
    history.replaceState(null,"",board("reflect",back?{via:q.get("via")}:{}));
  }
  function reset(){
    agentRequest?.abort();
    cancel();epoch++;summary=null;revision=null;refs.reset();mode.value="objects";speaker.value="";project=null;syncMode();
    trail=[];current=null;list={term:"",type:"all",offset:0,prior:[]};
    query.value="";
    for(const node of [info,notice,filters,results,pager,inspector])node.replaceChildren();
    policyDialog?.close();showResults(false);
  }
  function switchScope(value){
    // Closing a tall reference list must not clamp scroll and move the switch under the pointer.
    const top=title.getBoundingClientRect().top;
    page.style.minHeight=scrollY>0&&top>=0?"calc(100vh - "+top+"px)":"";
    leaveSlice();lastSearch=resume=null;reset();preview=value;
    const href=board("reflect",{...(preview?{preview:1}:{}),...(!preview&&back?{via:q.get("via")}:{})});
    history.replaceState(null,"",href);
    document.querySelector('.globalNav [data-page="reflect"]').href=href;
    owner.setAttribute("aria-pressed",String(!preview));
    agent.setAttribute("aria-pressed",String(preview));
    settings.hidden=refs.toggle.hidden=personal.hidden=preview;
    consoleView.hidden=!preview;
    title.firstChild.textContent=preview?uiText("Agent 只读接口"):uiText("反射搜索");
    document.title=title.firstChild.textContent+" · Agent Reflect";
    if(back)back.hidden=preview;
    source.textContent=preview?uiText("Agent 接口 · 仅共享历史"):uiText("我的视角 · 历史记录");
    if(preview){
      agentRequest=new AbortController();
      agentInterface(ui,consoleView,agentRequest.signal);
    }
  }
  function failure(status){
    if(status===409)return uiText("来源或共享范围已变化，请重新查询。");
    if(status===404||status===403)return uiText("找不到这条记录，或当前视角无权查看。");
    if(status===503)return uiText("历史来源暂不可用，请稍后重试。");
    return uiText("反射服务暂不可用，请检查本机服务。");
  }
  async function run(key,action,body,success){
    if(preview)return;
    abort(key);
    const controller=new AbortController(),start=epoch;
    pending.set(key,controller);
    const stale=()=>start!==epoch||controller.signal.aborted;
    try{
      const data=await request(action,body,controller.signal);
      if(stale())return;
      if(revision!=null&&data.policy_revision!=null&&revision!==data.policy_revision)
        throw Object.assign(new Error("Scope changed"),{status:409});
      revision=data.policy_revision??revision;
      success(data);
    }catch(error){
      if(stale())return;
      const status=error.status;
      reset();
      notice.replaceChildren(h("span","",failure(status)),button(uiText("重新加载目录"),()=>search(),"rfLink"));
    }finally{if(pending.get(key)===controller)pending.delete(key);}
  }
  function savePosition(){
    list.scroll=results.scrollTop;
    if(current)current.scroll=inspector.scrollTop;
  }
  function copy(ref){
    const btn=button(uiText("复制引用"),async()=>{
      const start=epoch;
      try{
        await navigator.clipboard.writeText(ref);
        if(start===epoch&&btn.isConnected)btn.textContent=ref.startsWith("{")?uiText("已复制"):uiText("已复制引用");
      }catch{
        if(start!==epoch||!btn.isConnected)return;
        const input=h("input","rfFallback");input.readOnly=true;input.value=ref;
        input.setAttribute("aria-label",ref.startsWith("{")?uiText("手动复制内容"):uiText("手动复制引用"));btn.replaceWith(input);input.select();
      }
    },"rfButton rfCopy");
    btn.title=uiText("仅复制当前引用，不包含消息内容或访问权限");
    return btn;
  }
  function pagination(data,state,load){
    const wrap=box("rfPagination");
    const prev=button(uiText("上一页"),()=>load({...state,offset:state.prior.at(-1),prior:state.prior.slice(0,-1),scroll:0}),"rfLink");
    const next=button(uiText("下一页"),()=>load({...state,offset:data.next_offset,prior:[...state.prior,state.offset],snapshot:data.snapshot_id,scroll:0}),"rfLink");
    prev.disabled=!state.prior.length;next.disabled=data.next_offset==null;
    if(!prev.disabled||!next.disabled)wrap.append(prev,label(uiText("第 ")+(state.prior.length+1)+uiText(" 页")),next);
    return wrap;
  }
  const pageParams=s=>({offset:s.offset,limit:30,...(s.snapshot?{snapshot_id:s.snapshot}:{})});
  function sessionLink(item){
    if(item.type!=="session"||item.agent!=="Codex"||item.archived||!item.project||!item.session)return null;
    const a=h("a","rfLink rfOpenSession",uiText("进入会话"));
    a.href=board("team",{project:item.project,session:item.session});
    a.onclick=event=>{
      if(event.metaKey||event.ctrlKey||event.shiftKey||event.altKey||list.sensitive)return;
      savePosition();
      const key=crypto.randomUUID();
      lastSearch={key,scope:drill,list:{...list,previewRef:item.ref}};
      const state={via:q.get("via"),discovery:key};
      history.replaceState({workspace:state},"");
      rememberOrigin(a,"reflect",state);
    };
    return a;
  }
  function itemNode(item,term=""){
    const kind=h("span","rfKind",names[item.type]||item.type);
    kind.dataset.kind=item.type;
    const title=h("strong","",highlight(item.title,term,true));
    const details=box("rfItemText",title);
    if(item.matched_title)details.append(h("span","rfAlias",uiText("旧名 · "),highlight(item.matched_title,term,true),
      item.matched_time?" · "+stamp(item.matched_time):""));
    if(item.type==="session"){
      const projectName=item.subtitle?.split(" · ").slice(1,-1-(item.archived?1:0)).join(" · ");
      details.append(label([item.agent,projectName||item.subtitle,item.model].filter(Boolean).join(" · ")));
      const state=item.directoryRole||(can(item,"messages")?uiText("可查消息"):uiText("仅目录"));
      details.append(box("rfMeta",label(item.updated!=null?stamp(item.updated):uiText("时间未知")),
        item.archived?h("span","rfArchived",uiText("已归档")):null,label(state)));
    }else{
      details.append(label(item.subtitle||item.ref));
    }
    const node=button([kind,details],()=>openObject(item.ref),"rfItem");
    node.dataset.ref=item.ref;
    node.title=[item.title,item.subtitle,item.model,item.ref].filter(Boolean).join(" · ");
    node.disabled=!can(item,"describe");
    node.setAttribute("aria-pressed","false");
    return node;
  }
  query.addEventListener("keydown",event=>{
    if(event.key!=="ArrowDown"||event.isComposing)return;
    const row=results.querySelector('button[data-ref][aria-pressed="true"]')||results.querySelector("button[data-ref]:enabled");
    if(row){event.preventDefault();row.focus();}
  });
  results.addEventListener("keydown",event=>{
    if(!["ArrowDown","ArrowUp"].includes(event.key))return;
    const rows=[...results.querySelectorAll("button[data-ref]:enabled")];
    const index=rows.indexOf(event.target);
    if(index<0)return;
    event.preventDefault();
    if(!index&&event.key==="ArrowUp")query.focus();
    else rows[index+(event.key==="ArrowDown"?1:-1)]?.focus();
  });
  // On phones the inspector follows the results, outside the initial viewport.
  const stacked=matchMedia("(max-width:960px)");
  function reveal(target){
    if(stacked.matches)requestAnimationFrame(()=>{
      if(target?.isConnected)target.scrollIntoView({behavior:"instant",block:target===inspector?"start":"nearest"});
    });
  }
  function backToResults(){
    if(!summary)return null;
    return button(uiText("结果概览"),()=>{
      const last=results.querySelector('[aria-pressed="true"]');
      abort("body");abort("detail");current=null;trail=[];
      for(const row of results.querySelectorAll("[aria-pressed]"))row.setAttribute("aria-pressed","false");
      inspector.replaceChildren(summary);inspector.scrollTop=0;
      last?.focus({preventScroll:true});reveal(last);
    },"rfLink rfBackResults");
  }
  function overview(items,title,description,history=false,term=""){
    const rows=new Map([...results.querySelectorAll("[data-ref]")].map(n=>[n.dataset.ref,n]));
    function choose(item){
      const row=rows.get(item.ref);
      if(row){row.scrollIntoView({block:"nearest"});row.focus({preventScroll:true});row.click();}
    }
    summary=resultSummary(ui,items,{title,description,history,choose});
    if(items.length){
      const preview=box("rfFirst");
      const display=item=>{
        if(!preview.isConnected||preview.dataset.ref===item.ref)return;
        rows.get(preview.dataset.ref)?.removeAttribute("data-preview");
        preview.dataset.ref=item.ref;
        rows.get(item.ref).setAttribute("data-preview","");
        const actions=box("rfPreviewActions",button(history?uiText("查看原文"):uiText("查看关联记录"),()=>choose(item),"rfButton"));
        actions.firstChild.disabled=rows.get(item.ref).disabled;
        const metadata=history?[item.project_title,messageRole(item.role),stamp(item.time),"L"+item.line]:
          [item.subtitle,item.model,item.updated?stamp(item.updated):null];
        preview.replaceChildren(h("span","rfKind",history?uiText("消息摘录"):names[item.type]+uiText("预览")),
          h("strong","",history?item.session_title:item.title),label(metadata.filter(Boolean).join(" · ")));
        if(history){
          const text=h("p","rfPreviewText",highlight(item.text,term));
          preview.append(text);
          const mark=text.querySelector("mark");
          if(mark)text.scrollTop=mark.getBoundingClientRect().top-text.getBoundingClientRect().top-text.clientHeight/2;
        }
        if(item.type==="project")actions.append(button(uiText("搜索项目消息"),()=>startMessages(item),"rfLink"));
        if(can(item,"messages")||can(item,"query_board")){
          const messages=can(item,"messages");
          actions.append(button(messages?uiText("查看历史消息"):uiText("查看看板数据"),()=>{
            savePosition();openObject(item.ref,{ref:item.ref,mode:messages?"messages":"query_board"});
          },"rfLink"));
        }
        const open=sessionLink(item);
        if(open)actions.prepend(open);
        preview.append(actions);
      };
      summary.insertBefore(preview,summary.querySelector(".rfCounts"));
      inspector.replaceChildren(summary);
      for(const item of items){
        const row=rows.get(item.ref);
        row.onfocus=row.onpointerenter=()=>display(item);
      }
      display(items.find(i=>i.ref===list.previewRef)||items[0]);
    }else inspector.replaceChildren(summary);
    inspector.scrollTop=0;
  }
  function unselect(){
    abort("detail");abort("body");current=null;trail=[];summary=null;
    inspector.replaceChildren(box("rfEmpty",h("i","rfTarget"),h("h3","",uiText("从左侧选择项目、会话或看板")),
      label(uiText("选择后可查看详情和关联记录。"))));
  }
  function clearSearch(){
    leaveSlice();lastSearch=resume=null;
    abort("search");unselect();
    list={term:"",type:"all",offset:0,prior:[]};
    query.value="";info.title="";
    for(const node of [info,notice,filters,results,pager,inspector])node.replaceChildren();
    showResults(false);
  }
  async function showSlice(state={offset:0,prior:[],term:"",type:"session"}){
    showResults(true);abort("search");
    const controller=new AbortController();
    pending.set("search",controller);
    info.textContent=uiText("正在读取看板记录…");
    query.placeholder=uiText("在全部项目、会话和看板中搜索");
    query.setAttribute("aria-label",query.placeholder);
    try{
      const data=await ui.directory(controller.signal,{withDates:!!drill.startedDay});
      if(controller.signal.aborted)return;
      const {records,title,missing}=sessionSlice(data,drill);
      const clear=button(uiText("清除范围"),()=>{clearSearch();query.focus();},"rfLink");
      info.replaceChildren(label(uiText("Codex · 未归档 · ")+title+" · "+records.length+uiText(" 条")),clear);
      if(missing)info.insertBefore(label(uiText("目录中 ")+missing+uiText(" 条缺少新建日期，未纳入")),clear);
      filters.replaceChildren(h("h3","",uiText("看板关联会话")),label(uiText("最近更新优先")));
      function paint(next){
        unselect();list=next;
        const end=next.offset+30;
        const items=records.slice(next.offset,end).map(s=>({
          type:"session",agent:"Codex",project:s.project.id,session:s.id,ref:"session."+s.project.id+"."+s.id,
          title:s.name,subtitle:"Codex · "+s.project.name+" · "+s.project.id.slice(0,8),
          directoryRole:s.outside?uiText("跨目录委派"):s.parent?uiText("子 Agent"):uiText("主会话"),
          model:s.model,updated:s.updated,capabilities:["describe"]
        }));
        results.replaceChildren(...items.map(item=>itemNode(item)));
        if(!items.length)results.append(box("rfBlank",uiText("当前范围没有会话")));
        overview(items,title,uiText("上方搜索会在全部可读记录中查找。"));
        results.scrollTop=next.scroll||0;
        pager.replaceChildren(pagination({next_offset:end<records.length?end:null},next,paint));
      }
      paint(state.offset<records.length?state:{...state,offset:0,prior:[]});
    }catch{
      if(controller.signal.aborted)return;
      info.replaceChildren(label(uiText("看板记录暂不可用。")),button(uiText("重试"),()=>showSlice(state),"rfLink"),button(uiText("清除范围"),clearSearch,"rfLink"));
    }finally{if(pending.get("search")===controller)pending.delete("search");}
  }
  function search(next={term:query.value.trim(),type:query.value.trim()?"all":"project",offset:0,prior:[]}){
    leaveSlice();showResults(true);abort("search");unselect();list=next;
    info.title="";query.value=list.term;notice.replaceChildren();pager.replaceChildren();filters.replaceChildren();
    info.textContent=uiText("正在搜索…");
    results.replaceChildren();
    run("search","search",{query:list.term,type:list.type,...pageParams(list)},data=>{
      const {counts,items}=data;
      list.snapshot=data.snapshot_id;
      info.replaceChildren(label((list.term?uiText("共找到 ")+counts.all+uiText(" 项"):list.type==="project"?uiText("可查看 ")+counts.project+uiText(" 个项目"):uiText("可查看 ")+counts.board+uiText(" 块看板"))),searchScope(h,data));
      if(list.term){
        for(const [type,title] of Object.entries(names)){
          const b=button([title,h("span","",String(counts[type]))],()=>search({term:list.term,type,offset:0,prior:[],sensitive:list.sensitive}),"rfFilter");
          b.setAttribute("aria-pressed",String(type===list.type));filters.append(b);
        }
      }else for(const type of ["project","board"]){
        const b=button(names[type]+uiText("目录"),()=>search({term:"",type,offset:0,prior:[]}),"rfFilter");
        b.setAttribute("aria-pressed",String(type===list.type));filters.append(b);
      }
      if(list.term){
        const term=list.term;
        info.firstChild.after(button(uiText("在历史消息中搜索"),()=>{
          mode.value="messages";syncMode();query.value=term;findMessages();
        },"rfLink rfCrossSearch"));
      }
      if(list.term&&list.type==="all"&&new Set(items.map(i=>i.type)).size>1){
        for(const type of new Set(items.map(i=>i.type))){
          results.append(h("h4","",names[type]),...items.filter(i=>i.type===type).map(i=>itemNode(i,list.term)));
        }
      }else results.replaceChildren(...items.map(item=>itemNode(item,list.term)));
      if(!items.length){
        const empty=data.coverage==="unconfigured";
        results.append(box("rfBlank",h("strong","",empty?uiText("尚未开放看板"):uiText("没有匹配结果")),
          empty?label(uiText("请在「共享设置」中查看可用看板。")):
            !list.term&&list.type==="project"?button(uiText("查看看板目录"),()=>search({term:"",type:"board",offset:0,prior:[]}),"rfLink"):
            button(uiText("清空搜索"),clearSearch,"rfLink")));
      }
      const total=counts[list.type];
      const caption=list.term?(list.type==="all"?uiText("全部结果"):names[list.type])+" · "+total:
        list.type==="project"?uiText("项目目录 · ")+total:uiText("看板目录 · ")+total;
      overview(items,caption,!items.length?uiText("调整关键词或切换搜索范围。"):list.term?
        uiText("选择左侧结果查看关联记录，也可以用同一关键词搜索历史消息。"):
        list.type==="project"?uiText("选择项目，查看关联会话、看板，或在项目内搜索历史消息。"):uiText("选择看板，查看可访问的关联记录和数据。"));
      pager.append(pagination(data,list,search));
      results.scrollTop=list.scroll||0;
    });
  }
  function openObject(ref,restore){
    if(restore!==current)savePosition();
    abort("body");
    if(!restore&&current&&current.ref!==ref)trail.push(current);
    current=restore||{ref};
    for(const node of results.querySelectorAll(".rfItem"))node.setAttribute("aria-pressed",String(node.dataset.ref===ref));
    inspector.replaceChildren(label(uiText("正在加载详情…")));
    run("detail","describe",{ref,...pageParams(current.relations||{offset:0})},data=>{
      const obj=data.object;
      const back=button(uiText("上一步"),()=>{const prev=trail.pop();openObject(prev.ref,prev);},"rfLink rfPrevious");
      back.hidden=!trail.length;
      const head=box("rfLine",h("span","rfKind",names[obj.type]),back,backToResults(),refs.pin(ref,names[obj.type]+" · "+obj.title),copy(ref));
      const open=sessionLink(obj);
      if(open)head.insertBefore(open,head.lastChild);
      if(obj.type==="project")head.insertBefore(button(uiText("搜索项目消息"),()=>startMessages(obj),"rfLink"),head.lastChild);
      const subtitle=[obj.subtitle,obj.model].filter(Boolean);
      if(obj.type==="session")subtitle.push(uiText("创建 ")+stamp(obj.created),uiText("最后活动 ")+stamp(obj.updated));
      else if(obj.updated!=null)subtitle.push(uiText("最后记录 ")+stamp(obj.updated));
      const refLine=h("details","rfRefFold",h("summary","",uiText("定位引用")),h("code","rfReference",ref));
      const body=box("rfBody"),modeBar=box("rfModes");
      inspector.replaceChildren(head,h("h3","rfObject",obj.title),label(subtitle.join(" · ")),refLine,modeBar,body);
      reveal(inspector);
      const modes=[["relations",uiText("关联记录")]];
      if(can(obj,"query_board"))modes.push(["query_board",uiText("看板数据")]);
      if(can(obj,"messages"))modes.push(["messages",uiText("历史消息")]);
      for(const [key,title] of modes){
        const b=button(title,()=>show(key),"rfMode");b.dataset.mode=key;
        modeBar.append(b);
      }
      function show(key){
        abort("body");current.mode=key;
        for(const b of modeBar.children)b.setAttribute("aria-pressed",String(b.dataset.mode===key));
        body.replaceChildren();
        if(key==="relations")relations(data);
        if(key==="query_board")table(body,ref,current.table);
        if(key==="messages")messages(body,ref);
      }
      function relations(page){
        const groups=new Map();
        for(const r of page.relations){
          if(!groups.has(r.relation))groups.set(r.relation,[]);
          groups.get(r.relation).push(r);
        }
        for(const [key,rows] of groups)body.append(h("h4","",relationNames[key]||uiText("关联对象")),...rows.map(r=>itemNode(r)));
        if(!groups.size)body.append(label(can(obj,"query_board")?uiText("没有关联记录。切换到「看板数据」查看内容。"):uiText("当前范围内没有关联记录。")));
        const state=current.relations||{offset:0,prior:[]};
        state.snapshot=page.snapshot_id;
        body.append(pagination(page,state,next=>{
          current.relations=next;current.scroll=0;
          openObject(ref,current);
        }));
      }
      const key=modes.some(([k])=>k===current.mode)?current.mode:"relations";
      show(key);inspector.scrollTop=current.scroll||0;
    });
  }

  function table(body,ref,state={offset:0,prior:[]}){
    current.table=state;
    body.replaceChildren(label(uiText("正在读取看板…")));
    run("body","query_board",{ref,...pageParams(state)},data=>{
      state.snapshot=data.snapshot_id;
      const headers=h("tr","",data.fields.map(f=>h("th","",f.name)));
      const rows=data.rows.map(row=>h("tr","",data.fields.map(({name})=>{
        const val=row[name];
        if(name==="ref"&&ref==="board.task_history")return h("td","",button(uiText("查看修订"),()=>openReference(val),"rfLink"));
        return h("td",typeof val==="number"?"rfNumber":"",val==null?"—":typeof val==="object"?JSON.stringify(val):String(val));
      })));
      const result=h("table","",h("thead","",headers),h("tbody","",rows));
      body.replaceChildren(label(data.total+uiText(" 条记录 · ")+(coverage[data.coverage]||uiText("覆盖未知"))),
        rows.length?box("rfTable",result):box("rfBlank",uiText("当前看板没有可见记录。")),
        pagination(data,state,next=>table(body,ref,next)));
    });
  }

  function messages(body,ref){
    const keyword=h("input");keyword.type="search";keyword.maxLength=512;
    keyword.placeholder=uiText("搜索这条会话的历史消息");keyword.setAttribute("aria-label",keyword.placeholder);
    const role=h("select","",new Option(uiText("所有发言人"),""),new Option(uiText("用户"),"user"),new Option(uiText("助手"),"assistant"));
    role.setAttribute("aria-label",uiText("发言人"));
    const form=h("form","rfMsgForm",role,keyword,h("button","rfButton",uiText("查找")));
    const output=box("rfMessages");
    body.replaceChildren(form,output);
    const load=(s={offset:0,prior:[],query:keyword.value.trim(),role:role.value},top=0)=>{
      current.messages=s;
      keyword.value=s.query;role.value=s.role;
      output.replaceChildren(label(uiText("正在读取历史消息…")));
      run("body","messages",{ref,query:s.query,role:s.role,...pageParams(s)},data=>{
        s.snapshot=data.snapshot_id;
        output.replaceChildren(label(data.total+uiText(" 条消息 · 最近记录在前")+(data.coverage==="partial"?uiText(" · 部分可读"):"")));
        for(const m of data.items){
          const meta=box("rfLine",h("strong","",messageRole(m.role)),label(stamp(m.time)),label("L"+m.line));
          const row=button([meta,h("span","rfExcerpt",excerpt(m,s.query))],()=>read(m),"rfMessage");
          output.append(row);
        }
        if(!data.items.length)output.append(box("rfBlank",uiText("当前范围内没有匹配的历史消息。")));
        output.append(pagination(data,s,load));
        inspector.scrollTop=top;
      });
    };
    function read(hit){
      const messageRef=hit.ref;
      const prev=inspector.scrollTop;
      const goBack=button(uiText("返回消息列表"),()=>{form.hidden=false;load(current.messages,prev);},"rfLink");
      const head=box("rfLine",goBack,copy(messageRef));
      const content=h("pre","rfFull");
      const more=button(uiText("继续读取"),()=>chunk(next,snapshot),"rfButton");
      let next=0,snapshot,start=hit.excerpt_start||0;
      function chunk(offset,snapshot_id){
        more.disabled=true;
        run("body","read",{ref:messageRef,offset,snapshot_id},page=>{
          const m=page.message;
          if(offset===start&&!snapshot_id){
            if(start)head.append(button(uiText("从头阅读"),e=>{e.currentTarget.remove();start=0;content.replaceChildren();chunk(0,snapshot);},"rfLink"));
            const meta=messageRole(m.role)+" · "+stamp(m.time)+" · L"+m.line;
            head.lastChild.before(label(meta),refs.pin(messageRef,inspector.querySelector(".rfObject").textContent+" · "+meta));
          }
          content.append(highlight(m.text,current.messages.query));
          next=page.next_offset;snapshot=page.snapshot_id;
          more.hidden=next==null;more.disabled=false;
        });
      }
      form.hidden=true;more.hidden=true;
      output.replaceChildren(head,content,more);inspector.scrollTop=0;chunk(start);
    }
    form.onsubmit=e=>{e.preventDefault();load();};
    role.onchange=()=>load();
    keyword.onsearch=()=>{if(!keyword.value)load();};
    load(current.messages);
  }

  function openReference(ref,hit,term=""){
    if(!/^(message|revision)\./.test(ref)){openObject(ref);return;}
    abort("detail");abort("body");
    savePosition();
    const previous=current;current=null;
    const isTask=ref.startsWith("revision.");
    const content=h("pre","rfFull"),head=box("rfLine"),more=button(uiText("继续读取"),()=>chunk(next,snapshot),"rfButton");
    let next,snapshot,start=hit?.excerpt_start||0;
    more.hidden=true;
    inspector.replaceChildren(label(uiText("正在核对引用…")));
    function chunk(offset,snapshot_id){
      more.disabled=true;
      run("body",isTask?"read_task":"read",isTask?{ref}:{ref,offset,snapshot_id},page=>{
        if(!snapshot_id){
          const row=page.record||page.message;
          const meta=isTask?row.task+" · r"+row.rev:messageRole(row.role)+" · "+stamp(row.time)+" · L"+row.line;
          head.append(h("strong","",meta),refs.pin(ref,(hit?hit.session_title+" · ":"")+meta),copy(ref));
          if(summary)head.append(backToResults());
          if(previous)head.append(button(uiText("返回详情"),()=>openObject(previous.ref,previous),"rfLink"));
          inspector.replaceChildren(head,h("details","rfRefFold",h("summary","",uiText("定位引用")),h("code","rfReference",ref)));
          reveal(inspector);
          if(isTask)inspector.append(label(uiText("以下是工单当时的记录，文件可能已更改。")));
          if(hit){
            const path=button([label(hit.project_title),h("h3","rfObject",hit.session_title)],()=>{
              savePosition();openObject(hit.session_ref);
            },"rfHitPath");
            path.title=uiText("查看所属会话");
            inspector.prepend(path);
            if(start)head.append(button(uiText("从头阅读"),e=>{e.currentTarget.remove();start=0;content.replaceChildren();chunk(0,snapshot);},"rfLink"));
          }
          inspector.append(content,more);inspector.scrollTop=0;
        }
        content.append(isTask?document.createTextNode(JSON.stringify(page.record,null,2)):highlight(page.message.text,term));
        next=page.next_offset;snapshot=page.snapshot_id;more.hidden=next==null;more.disabled=false;
      });
    }
    chunk(start);
  }
  function startMessages(obj){
    leaveSlice();
    project=obj;mode.value="messages";syncMode();query.value="";info.title="";
    showResults(!!project);
    if(!project){clearSearch();query.focus();return;}
    abort("search");unselect();list={sensitive:true};
    info.textContent=uiText("只搜索当前视角可读的消息。输入关键词开始搜索。");
    overview([],uiText("搜索历史消息"),uiText("可按发言人筛选。选择一条匹配的消息，查看原文或加入引用清单。"));
    notice.replaceChildren();filters.replaceChildren(h("h3","",uiText("历史消息")));results.replaceChildren();pager.replaceChildren();query.focus();
  }
  function findMessages(state={term:query.value.trim(),role:speaker.value,offset:0,prior:[]}){
    query.value=state.term;speaker.value=state.role;
    filters.replaceChildren(h("h3","",uiText("历史消息")));
    if(!state.term){startMessages(project);return;}
    showResults(true);unselect();list={sensitive:true};results.replaceChildren();pager.replaceChildren();notice.replaceChildren();
    info.textContent=uiText("正在检索历史消息…");
    run("search","search_messages",{query:state.term,...(project?{project:project.project}:{}),role:state.role,...pageParams(state)},data=>{
      state.snapshot=data.snapshot_id;
      info.replaceChildren(label(uiText("找到 ")+data.total+uiText(" 条消息")),searchScope(h,data),
        button(uiText("按名称查找"),()=>{mode.value="objects";project=null;syncMode();query.value=state.term;search({term:state.term,type:"all",offset:0,prior:[],sensitive:true});},"rfLink"));
      info.title=uiText("最近更新的会话优先，最多扫描 24 条，每条从开头最多读 8 MiB，最多 2,000 个命中。");
      const groups=new Map();
      for(const item of data.items){
        if(!groups.has(item.session_ref))groups.set(item.session_ref,[]);
        groups.get(item.session_ref).push(item);
      }
      filters.replaceChildren(h("h3","",uiText("历史消息")),label(uiText("本页 ")+groups.size+uiText(" 条会话")));
      for(const group of groups.values()){
        const first=group[0];
        const groupTitle=box("rfGroupTitle",h("strong","",first.session_title),label(first.project_title+uiText(" · 本页 ")+group.length+uiText(" 条")));
        results.append(groupTitle);
        for(const item of group){
          const meta=box("rfMeta",h("strong","",messageRole(item.role)),label(stamp(item.time)),label("L"+item.line));
          const row=button([meta,h("span","rfExcerpt",excerpt(item,state.term))],()=>{
            for(const b of results.querySelectorAll(".rfHit"))b.setAttribute("aria-pressed",String(b===row));
            openReference(item.ref,item,state.term);
          },"rfMessage rfHit");
          row.dataset.ref=item.ref;
          row.setAttribute("aria-pressed","false");
          results.append(row);
        }
      }
      results.scrollTop=0;
      overview(data.items,uiText("消息分布 · 本页 ")+data.items.length+uiText(" 条"),data.items.length?
        uiText("选择摘录查看原文，或用上下键浏览匹配结果。"):uiText("更换关键词或调整发言人筛选。"),true,state.term);
      if(!data.items.length)results.append(box("rfBlank",data.eligible?uiText("已搜索的消息中没有匹配项"):uiText("当前范围内没有可读取的消息")));
      pager.append(pagination(data,state,findMessages));
    });
  }
  function submit(){
    leaveSlice();
    if(mode.value==="messages")return findMessages();
    const term=query.value.trim();
    if(/^(message|revision)\.[a-z0-9.]+$/i.test(term)){
      showResults(true);abort("search");unselect();list={sensitive:true};results.replaceChildren();pager.replaceChildren();filters.replaceChildren();
      info.textContent=uiText("根据引用查看原始记录");
      filters.append(h("h3","",uiText("当前引用")));
      results.append(button(term,()=>openReference(term),"rfMessage rfHit"));
      openReference(term);return;
    }
    search();
  }
  mode.onchange=()=>{
    const term=query.value.trim();
    if(mode.value==="messages"){
      startMessages();
      if(term){query.value=term;findMessages();}
    }else{project=null;syncMode();clearSearch();}
  };
  speaker.onchange=()=>findMessages();

  function configure(){
    if(preview||policyDialog)return;
    const modal=policyDialog=h("dialog","rfDialog");
    modal.setAttribute("aria-label",uiText("共享设置"));
    const status=h("p","rfStatus",uiText("正在读取共享范围…"));
    status.setAttribute("role","status");
    const cancel=button(uiText("取消"),()=>modal.close(),"rfButton");
    const apply=button(uiText("保存共享设置"),save,"rfSubmit");
    const filter=h("input","rfPolicyFilter");
    filter.type="search";filter.placeholder=uiText("查找项目或看板");filter.setAttribute("aria-label",filter.placeholder);
    filter.hidden=true;
    const body=box("rfPolicyList");
    let writing=false,version,entries=[];
    const toggleAll=button(uiText("全选看板"),()=>{
      const check=!entries.every(x=>x.enabled.checked);
      for(const {enabled,updateMessages} of entries){
        enabled.checked=check;
        updateMessages();
      }
      sync();
    },"rfButton");
    toggleAll.disabled=true;
    status.id="rfSharingScope";
    apply.setAttribute("aria-describedby",status.id);
    const footer=box("rfLine",toggleAll,cancel,apply);
    apply.disabled=true;
    modal.append(h("h2","",uiText("选择与 Agent 共享的看板")),
      h("p","dim",uiText("Agent 只能查看勾选的看板。共享汇总数据不会开放明细，历史消息需单独勾选。")),
      filter,body,status,footer);
    root.append(modal);
    modal.oncancel=e=>{if(writing)e.preventDefault();};
    modal.onclose=()=>{abort("policy");modal.remove();policyDialog=null;};
    modal.showModal();
    const sync=()=>{
      const selected=entries.filter(({enabled})=>enabled.checked);
      const hidden=selected.filter(e=>e.row.hidden).length;
      const histories=selected.filter(e=>e.messages.checked).length;
      const count=selected.length===entries.length?uiText("全部 ")+selected.length:selected.length;
      status.textContent=selected.length
        ?uiText("保存后将共享")+count+uiText(" 块看板")+(hidden?uiText("（含筛选隐藏的 ")+hidden+uiText(" 块）"):"")+"，"+
          (histories?uiText("其中 ")+histories+uiText(" 块开放历史消息。"):uiText("不开放历史消息。"))
        :uiText("保存后将停止共享所有看板和历史消息。");
      apply.textContent=selected.length?uiText("保存并共享 ")+selected.length+uiText(" 块看板"):uiText("保存并停止共享");
      toggleAll.textContent=selected.length&&selected.length===entries.length?uiText("取消全选"):uiText("全选看板");
      toggleAll.disabled=!entries.length;
    };
    run("policy","policy",{},data=>{
      version=data.policy_revision;
      entries=data.boards.map(item=>{
        const enabled=h("input"),messages=h("input");
        enabled.type=messages.type="checkbox";
        enabled.checked=version==="initial"||!!item.enabled;
        messages.checked=version!=="initial"&&!!item.messages;
        const updateMessages=()=>{
          messages.disabled=!enabled.checked||!item.can_messages;
          if(messages.disabled)messages.checked=false;
        };
        updateMessages();
        enabled.onchange=()=>{updateMessages();sync();};
        messages.onchange=sync;
        const row=box("rfPolicy",
          h("label","",enabled,box("",h("strong","",item.title),label(item.subtitle||item.ref))),
          item.can_messages?h("label","",messages,uiText("历史消息")):label(uiText("仅共享看板数据")));
        body.append(row);
        return {ref:item.ref,enabled,messages,row,updateMessages};
      });
      if(!entries.length)body.append(label(uiText("暂无可配置看板。")));
      else{
        const empty=label(uiText("没有匹配的看板，清空搜索可查看全部。"));
        empty.hidden=true;body.append(empty);
        filter.hidden=false;
        filter.oninput=()=>{
          const term=filter.value.trim().toLowerCase();
          toggleAll.hidden=!!term;
          for(const {row,ref} of entries)row.hidden=!(row.textContent+" "+ref).toLowerCase().includes(term);
          empty.hidden=entries.some(e=>!e.row.hidden);
          sync();
          body.scrollTop=0;
        };
      }
      apply.disabled=!entries.length;sync();
    });
    async function save(){
      if(writing||preview)return;
      writing=true;apply.disabled=cancel.disabled=toggleAll.disabled=filter.disabled=true;
      apply.textContent=uiText("正在保存…");
      const grants=entries.filter(x=>x.enabled.checked).map(x=>({ref:x.ref,messages:x.messages.checked}));
      for(const field of body.querySelectorAll("input"))field.disabled=true;
      try{
        const result=await request("configure",{policy_revision:version,grants});
        if(!modal.open)return;
        modal.close();
        changes?.postMessage("changed");
        switchScope(false);
        const shared=result.boards.filter(b=>b.enabled);
        const histories=shared.filter(b=>b.messages).length;
        notice.textContent=shared.length?uiText("已保存 · 共享 ")+shared.length+uiText(" 块看板 · ")+
          (histories?histories+uiText(" 块开放历史消息"):uiText("未开放历史消息")):uiText("已保存 · 已停止共享所有看板和历史消息");
      }catch(error){
        if(!modal.open)return;
        writing=false;cancel.disabled=false;
        status.textContent=error.status===409?uiText("共享设置已更新，请关闭后重新打开。"):uiText("无法确认是否保存成功，请重新打开共享设置核对。");
      }
    }
  }

  query.maxLength=512;
  searchForm.onsubmit=e=>{e.preventDefault();if(stacked.matches)query.blur();submit();};

  query.oninput=()=>{if(!query.value)clearSearch();};
  document.addEventListener("keydown",e=>{
    if(preview)return;
    if(e.key==="Escape"&&!policyDialog&&!root.activeElement?.matches("input,select,textarea")&&inspector.querySelector(".rfBackResults")){
      e.preventDefault();inspector.querySelector(".rfBackResults").click();return;
    }
    if(e.key==="/"&&!policyDialog&&!e.metaKey&&!e.ctrlKey&&!e.altKey&&
      !root.activeElement?.matches("input,select,textarea")){
      e.preventDefault();query.focus();query.select();
    }
  },{signal:ui.signal});
  ui.signal.addEventListener("abort",()=>{reset();changes?.close();});
  window.addEventListener("pagehide",event=>{reset();if(!event.persisted)changes?.close();},{signal:ui.signal});
  window.addEventListener("pageshow",e=>{
    if(!e.persisted)return;
    if(preview)switchScope(true);
    else{
      if(drill)showSlice();
      else if(resume)search(resume.list);
    }
  },{signal:ui.signal});
  owner.setAttribute("aria-pressed","true");agent.setAttribute("aria-pressed","false");
  source.textContent=uiText("我的视角 · 历史记录");
  if(q.get("preview")==="1")switchScope(true);
  else if(drill)showSlice(resume?.list);
  else if(resume)search(resume.list);
  else showResults(false);
}
