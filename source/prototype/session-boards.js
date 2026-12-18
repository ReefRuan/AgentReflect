import {uiText} from "./locale.js";
// Data-only templates. Imported files select trusted renderers, never scripts.
import {navigate} from "./navigation.js";

const key="agent-reflect.session-boards.v1";
const official=[{version:1,id:"drawing",title:uiText("绘画复盘"),view:"drawing",description:uiText("查看落笔顺序、笔刷参数、SVG 修改与导出阶段。")}];
const idPattern=/^[a-z][a-z0-9-]{1,40}$/;
export function template(value){
  const {version,id,title,description="",view,match=""}=value||{};
  if(version!==1||typeof id!=="string"||!idPattern.test(id)||official.some(t=>t.id===id)||
    typeof title!=="string"||!title.trim()||title.length>24||
    typeof description!=="string"||description.length>160||
    !["drawing","tools","skills"].includes(view)||typeof match!=="string"||match.length>60)
    throw Error(uiText("模板格式无效，请使用版本 1 的会话看板 JSON。"));
  return {version,id,title:title.trim(),description,view,match};
}
function load(){
  try{
    const state=JSON.parse(localStorage.getItem(key));
    if(state?.version===1&&Array.isArray(state.templates)&&state.templates.length<=36&&Array.isArray(state.rules)){
      const templates=[],ids=new Set(official.map(t=>t.id));
      for(const value of state.templates){
        let t;
        try{t=template(value);}catch{continue;}
        if(ids.has(t.id))continue;
        templates.push(t);ids.add(t.id);
      }
      // A discarded template must not leave a global rule for a future import.
      const rules=state.rules.filter(x=>x&&typeof x.project==="string"&&ids.has(x.id));
      return {version:1,templates,rules};
    }
  }catch{}
  return {version:1,templates:[],rules:[]};
}
export function enabledBoards(project,state=load()){
  return [...official,...state.templates].filter(t=>state.rules.some(r=>r.id===t.id&&(r.project==="*"||r.project===project)));
}
const linkKey=t=>"board-"+t.id;
export function switchScope(state,id,project,scope){
  const rules=state.rules.filter(r=>r.id!==id||r.project!==project&&r.project!=="*");
  if(scope)rules.push({id,project:scope==="global"?"*":project});
  return {...state,rules};
}
export function boardPrompt(project,session,request=""){
  const goal=request.trim()?uiText("观察目标：")+request.trim():uiText("先问我希望观察什么，以及如何判断结果正确。");
  return `${uiText("请为已运行的 Agent Reflect（")}${location.origin}${uiText("）准备会话看板。项目键 ")}${project}${uiText("，会话键 ")}${session}${uiText("，仅用于本机定位。\n")}${goal}${uiText("\n读 docs/DASHBOARDS.md 和 docs/prompts/DASHBOARD.md（便携包见 app/docs/）。先检查会话「＋」中的可选看板，已有合适看板就告诉我如何启用。\n需要新模板时，交付 .session-board.json，例如 {\"version\":1,\"id\":\"my-tools\",\"title\":\"工具记录\",\"view\":\"tools\",\"match\":\"\"}。tools 仅含最近 100 条工具轨迹，skills 看读取记录，drawing 看作品。视图不足时说明缺口与扩展方案。\n用合成数据验证空结果、项目隔离和重新导入。模板不含定位键、私人记录或代码。说明如何导入、应用到当前项目和停用，勿自动全局启用。")}`;
}
function exportTemplate(t){
  const a=document.createElement("a");
  a.download=t.id+".session-board.json";
  a.href=URL.createObjectURL(new Blob([JSON.stringify(t,null,2)],{type:"application/json"}));
  a.click();setTimeout(()=>URL.revokeObjectURL(a.href),2000);
}
export function boardPicker(ui,project,active,sessionUrl,section){
  const {el,box,btn,note,copy}=ui;
  const menu=el("dialog","sessionShelf");
  const close=btn(uiText("关闭"),()=>menu.close(),"sbButton");
  const add=btn("＋",()=>{draw();menu.showModal();},"sbPlus");
  add.title=uiText("添加会话看板");add.setAttribute("aria-label",add.title);
  let state=load();
  const message=el("p","sbNotice");
  message.setAttribute("role","status");
  function save(next){
    try{localStorage.setItem(key,JSON.stringify(next));state=next;return true;}
    catch{message.textContent=uiText("本机存储不可用，设置未保存。");return false;}
  }
  const file=el("input");file.type="file";file.accept=".json";file.hidden=true;
  file.onchange=async()=>{
    const f=file.files[0];file.value="";if(!f)return;
    try{
      if(f.size>16384)throw Error(uiText("模板需小于 16 KiB。"));
      const t=template(JSON.parse(await f.text()));
      state=load();
      if(state.templates.some(x=>x.id===t.id))throw Error(uiText("同 ID 模板已收藏，请更换 ID 或先移除旧模板。"));
      if(state.templates.length>=36)throw Error(uiText("已收藏 36 个模板，请先清理。"));
      if(save({...state,templates:[...state.templates,t]})){draw();message.textContent=uiText("已收藏 ")+t.title+uiText("，尚未启用。");}
    }catch(e){message.textContent=e instanceof SyntaxError?uiText("无法读取 JSON。"):e.message;}
  };
  function card(t){
    const global=state.rules.some(r=>r.id===t.id&&r.project==="*");
    const local=state.rules.some(r=>r.id===t.id&&r.project===project.id);
    const scope=el("select","sbSelect",new Option(uiText("当前项目全部会话"),"project"),new Option(uiText("全局所有项目"),"global"));
    scope.value=global?"global":"project";scope.setAttribute("aria-label",t.title+uiText(" 生效范围"));
    function change(mode){
      if(global&&mode!=="global"&&!confirm(uiText("此操作会取消全局默认。其他项目已单独启用的设置会保留。继续吗？")))return;
      if(!save(switchScope(load(),t.id,project.id,mode)))return;
      menu.close();
      navigate(sessionUrl(mode?linkKey(t):section===linkKey(t)?"brief":section));
    }
    const buttons=box("sbActions",scope,btn(global||local?uiText("应用设置"):uiText("应用"),()=>change(scope.value),"sbPrimary"));
    if(global||local)buttons.append(btn(uiText("停用"),()=>change(null),"sbButton"));
    if(!official.includes(t)){
      buttons.append(btn(uiText("导出"),()=>exportTemplate(t),"sbButton"));
      if(!state.rules.some(r=>r.id===t.id))buttons.append(btn(uiText("移除"),()=>{
        if(confirm(uiText("从本机收藏中移除 ")+t.title+"？")&&save({...state,templates:state.templates.filter(x=>x.id!==t.id)}))draw();
      },"sbButton"));
    }
    return box("sbCard",box("",el("strong","",t.title),el("span","sbBadge",global?uiText("全局启用"):local?uiText("项目启用"):uiText("未启用"))),
      note(t.description||t.view),buttons);
  }
  const request=el("textarea","sbRequest");
  request.rows=2;request.maxLength=1200;
  request.placeholder=uiText("例如，只看这次会话中调用过的绘画工具");
  request.setAttribute("aria-label",uiText("想观察什么（选填）"));
  function draw(){
    state=load();message.textContent="";
    menu.replaceChildren(box("sbLine",el("h2","",uiText("会话看板")),close),
      note(uiText("看板按需启用。选择「当前项目」会覆盖该项目的现有和新会话。设置仅保存在当前浏览器和站点。")),
      el("h3","",uiText("官方模板")),...official.map(card),
      box("sbLine",el("h3","",uiText("我的模板")),btn(uiText("导入模板"),()=>file.click(),"sbButton")),
      file,...state.templates.map(card),state.templates.length?"":note(uiText("导入的模板会留在这里，停用后仍可再次应用。")),
      box("sbPrompt",el("strong","",uiText("让 Agent 帮我添加看板")),request,note(uiText("需求选填。提示词包含本机地址、项目键和会话键。")),
        btn(uiText("复制开发提示词"),()=>{menu.close();copy(boardPrompt(project.id,active.id,request.value));},"sbButton")),message);
  }
  return {menu,add};
}
export function renderBoard(ui,t,active,project){
  const {el,box,note,signal}=ui;
  const target=el("section","sessionBoard");
  if(t.view==="drawing"){
    target.append(note(uiText("正在读取本对话的绘画记录…")));
    import("./drawing-board.js").then(m=>{if(!signal.aborted)return m.mountDrawing(target,ui,t,active,project);})
      .catch(()=>{if(!signal.aborted)target.replaceChildren(note(uiText("绘画模板加载失败，其他会话标签仍可使用。")));});
  }else{
    const rows=t.view==="tools"?active.timeline:active.review?.skills;
    const matches=(rows||[]).filter(x=>x.name.toLowerCase().includes(t.match.toLowerCase()));
    target.append(el("h2","",t.title),note(uiText("当前会话已收录的")+(t.view==="tools"?uiText("工具轨迹（最近 100 条）"):uiText("能力读取"))+" · "+matches.length+uiText(" 条")));
    if(!matches.length)target.append(note(uiText("没有匹配的记录。")));
    for(const x of matches)target.append(box("sbLine",el("code","","L"+x.line),el("strong","",x.name),note(t.view==="skills"?x.reads+uiText(" 次读取"):x.time?ui.date(x.time):uiText("时间未知"))));
  }
  return target;
}
