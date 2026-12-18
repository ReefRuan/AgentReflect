import {uiText} from "./locale.js";
import {navigate} from "./navigation.js";
import {projectTimeline,readWindow,intersects,formatMoment} from "./timeline-window.js";
import {timestamp} from "./analysis.js";
import {observations,patterns,extensions} from "./apollo-atlas-data.js";

const modes={map:uiText("关系图"),matrix:uiText("能力矩阵"),time:uiText("时间轴"),flow:uiText("工作流"),diff:uiText("时段对比")};
// Chart implementations and saved templates are shared across project boards.
const owners={matrix:"skills",shared:"skills",diff:"distribution"};
export const modeOwner=mode=>Object.hasOwn(owners,mode)?owners[mode]:"atlas";
export function migrateProjectView(q){
  const key=q.has("session")?"from":"panel";
  if(q.get(key)==="replay"){
    const analysis=q.get("analysis");
    const task=q.get("task");
    const mode=["relations","waits"].includes(analysis)?analysis:
      ["time","flow"].includes(q.get("mode"))?q.get("mode"):
      task&&task!=="sessions"?"revisions":task==="sessions"||q.has("step")?"events":"time";
    q.set(key,mode==="revisions"?"work":"atlas");
    q.set("mode",mode);q.delete("analysis");
    if(mode!=="revisions")q.delete("task");
    if(!["events","revisions"].includes(mode))q.delete("step");
  }
  if(q.get(key)==="atlas"&&q.get("mode")==="waits"){
    q.set("mode","time");
    if(q.has("waitDay"))q.set("range",q.get("waitDay"));
    const start=timestamp(q.get("waitStart"));
    if(Number.isFinite(start)&&q.has("waitSession")){
      q.set("pick",q.get("waitSession"));q.set("instant",start);q.set("waitAt",q.get("waitLine")||"");
    }
    for(const k of ["waitDay","waitStart","waitSession","waitLine"])q.delete(k);
  }
  if(q.get(key)==="atlas")q.set(key,modeOwner(q.get("mode")));
}
const descriptions={
  tree:uiText("按父子关系展开委派路径"),
  map:uiText("沿委派、交接和评审关系逐层探索"),matrix:uiText("对照每条会话的 Skill、工具与 MCP"),
  time:uiText("按发生时间定位记录与来源"),flow:uiText("回看交接、工单写入与下一步"),diff:uiText("比较两个时段留下的观测记录"),
  git:uiText("查看提交、工作树与会话引用"),sources:uiText("检查来源覆盖与看板依赖")
};
const params=["mode","center","pick","rel","metric","cap","scope","tick","page","preset","range","split","overview","instant","eventKey","lo","hi","waitAt"];
export function atlasParams(q){
  return new URLSearchParams([...q].filter(([k])=>params.includes(k))).toString();
}
const pageSize=7;
function neighbors(edges,id){
  return [...new Set(edges.filter(e=>e.a===id||e.b===id).map(e=>e.a===id?e.b:e.a))];
}
const clamp=(num,max)=>Math.max(0,Math.min(max,Math.floor(+num||0)));
const short=(s,n)=>s.length>n?s.slice(0,n)+"…":s;
const formatter=new Intl.DateTimeFormat("zh-CN",{timeZone:"Asia/Shanghai",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
const stamp=t=>formatter.format(new Date(t));
const status={observed:uiText("有工具记录"),unknown:uiText("无可识别事件"),partial:uiText("记录不完整"),unavailable:uiText("文件不可读")};
const none=n=>n.review.status==="observed"?uiText("未见读取"):uiText("未知");
const names={skills:"Skill",tools:uiText("工具"),mcp:"MCP"};
function reads(n,kind) {
  return kind==="skills"?n.review.skills:n.review.tools.filter(t=>t.name.startsWith("MCP · ")===(kind==="mcp"));
}

export function atlas(ui,content,data,q,demo) {
  const {el,box,btn,link,url,note,root,actions}=ui;
  const {nodes,edges,events,changes}=demo?data.example:observations(data,actions);
  if(!demo&&q.get("mode")==="time"){
    for(const n of nodes)if(n.created)events.push({id:n.id,time:n.created,kind:"创建",title:n.parent?uiText("子会话创建"):uiText("主对话创建")});
    for(const w of ui.waiting?.paired||[])events.push({id:w.session,time:timestamp(w.start),end:timestamp(w.end),kind:"等待",wait:w,
      title:w.tool+uiText(" · 等待 ")+(w.elapsed_ms/1000).toFixed(1)+uiText(" 秒"),proof:"L"+w.start_line+" → L"+w.end_line});
    events.sort((a,b)=>a.time-b.time);
  }
  const index=new Map(nodes.map(n=>[n.id,n]));
  const first=nodes.find(n=>edges.some(e=>e.a===n.id))||nodes[0];
  const found=patterns(nodes,edges);

  const key="apollo.atlas.1."+data.project;

  const allowedEdges=["全部",...new Set(edges.map(e=>e.type))];
  let prefs={templates:[],pinned:[]};
  try {
    const saved=JSON.parse(localStorage.getItem(key));
    if(Array.isArray(saved?.templates)&&Array.isArray(saved?.pinned)) prefs=saved;
  } catch {}
  const stored=()=>prefs.templates.find(p=>p.id===q.get("preset"));
  const wrap=box("atlas");
  content.append(wrap);
  const title=t=>el("h3","",t);
  const mono=t=>el("span","aMono",t);
  const small=t=>el("span","aDim",t);
  const button=(text,click,on,cls="aBtn")=>{
    const b=btn(text,click,cls);
    if(on!=null)b.setAttribute("aria-pressed",String(on));
    return b;
  };
  const selector=(label,items,current,change)=>{
    const s=el("select","aSelect");
    for(const [id,name] of items)s.add(new Option(name,id));
    s.value=current;
    s.setAttribute("aria-label",label);
    s.onchange=()=>change(s.value);
    return s;
  };
  const store=next=>{
    try{localStorage.setItem(key,JSON.stringify(next));prefs=next;return true;}
    catch {return false;}
  };
  const empty=(text,action)=>box("aBlank",note(text),action);
  const toggle=()=>demo?link(uiText("样例目录"),"index.html","aText"):null;
  const route=(values={})=>{
    if("tick" in values&&!("instant" in values)){values.instant=null;values.eventKey=null;}
    const to=new URLSearchParams(q);
    for(const [k,v] of Object.entries(values))v==null||v===""?to.delete(k):to.set(k,v);
    for(const k of ["visit","focus","skill","originSkill"])to.delete(k);
    return to;
  };
  function update(values,focus=null) {
    if("tick" in values)values.waitAt=null;
    const to=route(values);
    if(!demo&&values.mode&&values.mode!==(q.get("mode")||"map")){
      if(!Object.hasOwn(values,"pick")){
        for(const k of ["pick","tick","instant","cap"])to.delete(k);
      }
      to.set("panel",modeOwner(values.mode));
      navigate("?"+to);
      return;
    }
    for(const k of [...new Set(q.keys())])q.delete(k);
    for(const [k,v] of to)q.append(k,v);
    history.replaceState(null,"","?"+q);
    render();
    const target=focus&&wrap.querySelector(focus);
    if(target)target.focus({preventScroll:true});
  }
  const openMode=mode=>update({mode,tick:null,page:null,cap:null},'.aModes [aria-pressed=true]');
  function modal(heading,...children) {
    const d=el("dialog","aModal");
    const close=btn("×",()=>d.close(),"aClose");
    close.setAttribute("aria-label",uiText("关闭"));
    d.append(box("aBetween",el("h2","",heading),close),...children.flat());
    root.append(d);
    d.onclose=()=>d.remove();
    d.showModal();
    return d;
  }
  function render(){
    const enabled=extensions.filter(ext=>prefs.enabled?.includes(ext.id));
    const views={map:modes.map,...(demo?{}:{tree:uiText("委派树")}),...modes,...(demo?{git:uiText("代码变更")}:{}),...Object.fromEntries(enabled.map(ext=>[ext.id,ext.name]))};
    if(!demo)delete views.matrix;
    if(!demo)Object.assign(views,{time:uiText("活动与等待"),flow:uiText("最近工单写入")});
    const menu={...views,sources:uiText("数据源"),catalog:uiText("看板目录")};
    const mode=Object.hasOwn(menu,q.get("mode"))?q.get("mode"):"map";
    if(!demo&&q.get("mode")==="shared"&&!enabled.some(e=>e.id==="shared")){
      wrap.replaceChildren(ui.views,note(uiText("此项目未启用共同读取扩展。")),link(uiText("管理扩展"),url("atlas")+"&mode=catalog"));return;
    }
    const extension=enabled.find(ext=>ext.id===mode);
    const center=index.get(q.get("center"))||index.get(q.get("pick"))||first;
    const overview=q.get("overview")==="1"||(!demo&&!index.has(q.get("center"))&&!index.has(q.get("pick")));
    const kind=Object.hasOwn(names,q.get("metric"))?q.get("metric"):"skills";
    const relation=allowedEdges.includes(q.get("rel"))?q.get("rel"):"全部";
    const visible=edges.filter(e=>relation==="全部"||relation===e.type);
    const adjacent=visible.filter(e=>e.a===center?.id||e.b===center?.id);
    const adjacentIds=neighbors(adjacent,center?.id);
    const members=new Set([center?.id,...adjacent.flatMap(e=>[e.a,e.b])]);
    const single=q.get("scope")==="one"&&index.has(q.get("center"));
    const whole=!single&&(q.get("scope")!=="near"||!demo&&!index.has(q.get("center")));
    const rows=nodes.filter(n=>single?n.id===center.id:whole||members.has(n.id));
    const included=new Set(rows.map(n=>n.id));
    const preset=stored();
    const matches=t=>!t.rule||edges.filter(e=>t.rule==="全部"||e.type===t.rule).length>=t.minimum;
    const matchCount=prefs.templates.filter(t=>t.rule&&matches(t)).length;
    const day=t=>new Date(t).toLocaleDateString("sv-SE",{timeZone:"Asia/Shanghai"});
    const dates=[...new Set(events.map(e=>day(e.time)))].sort().reverse();
    const range=dates.includes(q.get("range"))?q.get("range"):"";
    const scoped=events.filter(e=>included.has(e.id));
    const windowed=!demo&&mode==="time";
    const series=windowed?scoped:scoped.filter(e=>!range||day(e.time)===range);
    const windowRange=windowed&&series.length?readWindow(series,q):null;
    const flow=series.filter(e=>demo?!["读取","更新"].includes(e.kind)&&(e.kind==="工单"||relation==="全部"||e.kind===relation):e.kind==="工单");
    const sequence=mode==="flow"?flow:series;
    const savedTime=q.has("instant")&&["flow","time"].includes(mode);
    const eventKey=e=>e.kind+"-"+(e.proof||"");
    const savedIndex=savedTime?sequence.findIndex(e=>(!q.has("waitAt")||e.wait&&String(e.wait.start_line)===q.get("waitAt"))&&e.id===q.get("pick")&&e.time===Number(q.get("instant"))&&
      (e.skill||"")===(q.get("cap")||"")&&(!q.has("eventKey")||eventKey(e)===q.get("eventKey"))):-1;
    const pos=savedTime?savedIndex:!demo&&!q.has("tick")?-1:clamp(q.get("tick")??sequence.length-1,sequence.length-1);
    const pickEvent=(i,target)=>{
      const e=sequence[i];
      update({tick:String(i),instant:String(e.time),eventKey:eventKey(e),pick:e.id,cap:e.skill||null},target);
    };
    const point=["flow","time"].includes(mode)&&(!windowRange||intersects(sequence[pos],windowRange))?sequence[pos]:null;
    const picked=rows.find(n=>n.id===q.get("pick"));
    const offGraph=mode==="map"&&!overview&&!members.has(picked?.id);
    const temporal=["time","flow"].includes(mode);
    const current=point?index.get(point.id):demo?(offGraph?center:picked||center):
      temporal||offGraph||mode==="map"&&overview?null:
      mode==="diff"&&!series.some(e=>e.id===picked?.id)?null:picked;
    const jump=n=>update({overview:null,scope:null,center:n.id,pick:n.id,page:null,cap:null,mode:"map",tick:null},".aHub");
    const focus=n=>update({pick:n.id,cap:null},".aNode[aria-pressed=true]");
    const selectorRows=nodes.map(n=>[n.id,(n.parent?"↳ ":"")+n.name]);
    const order=([a],[b])=>Number(prefs.pinned.includes(b))-Number(prefs.pinned.includes(a));
    const chooseMode=demo?box("aModes",Object.entries(views).sort(order).map(([k,v])=>button(v,()=>openMode(k),mode===k,"aTab"))):ui.views;
    const buttons=box("aActions",button(uiText("组织模板")+(matchCount?" · "+matchCount:""),()=>templates(),!!preset),
      button(uiText("数据源"),()=>openMode("sources"),mode==="sources"),button(uiText("▦ 看板目录"),()=>openMode("catalog"),mode==="catalog"));
    const header=box("aHead",chooseMode,buttons);
    wrap.replaceChildren(header);
    if(temporal&&!demo)wrap.append(ui.timelineViews);
    if(mode==="tree"){wrap.append(ui.tree());return;}
    if(mode==="catalog")return catalog();
    if(mode==="sources")return sources();
    if(!nodes.length){wrap.append(empty(uiText("该项目暂无可用对话。"),toggle()));return;}
    const roots=nodes.filter(n=>!n.parent).length;
    const scopeOptions=[["all",demo?uiText("全项目 · ")+nodes.length:uiText("全项目 · ")+roots+uiText(" 主对话 + ")+(nodes.length-roots)+uiText(" 委派")]];
    if(index.has(q.get("center"))||picked||demo){
      scopeOptions.push(["near",uiText("中心及相邻 · ")+members.size+uiText(" 个来源")]);
      if(!demo)scopeOptions.push(["one",uiText("仅看中心对话")]);
    }
    const scope=selector(uiText("观测范围"),scopeOptions,single?"one":whole?"all":"near",
      v=>update({lo:null,hi:null,scope:v==="all"?null:v,center:v==="all"?null:center.id,tick:null,pick:null,cap:null,page:null},uiText('[aria-label="观测范围"]')));
    const relations=selector(uiText("关系类型"),allowedEdges.map(x=>[x,x==="全部"?uiText("全部关系"):uiText(x)]),relation,
      rel=>update({rel,page:null,pick:center.id,tick:null},uiText('[aria-label="关系类型"]')));
    const calendar=selector(uiText("记录日期"),[["",windowed&&q.has("lo")?uiText("跳至日期"):uiText("全部日期")],...dates.map(d=>[d,d])],range,
      v=>update({lo:null,hi:null,range:v,tick:null,split:null,pick:null,cap:null},uiText('[aria-label="记录日期"]')));
    const patternText=preset?preset.name:found.map(p=>p[0]).join(" · ");
    const pattern=demo?button(patternText+"  ⌄",()=>templates(),null,"aPattern"):el("span","aPattern",patternText);
    const tools=box("aFilters",demo||mode==="map"||preset?pattern:null);
    if(mode==="map"){
      if(demo)tools.append(button(overview?uiText("返回节点"):uiText("全项目"),()=>update({overview:overview?null:"1",page:null,pick:center.id}),overview));
      if(!demo&&!overview)tools.append(button(uiText("返回全项目"),()=>update({overview:"1",scope:null,center:null,pick:null,page:null}),null,"aText"));
      if(!demo||!overview)tools.append(selector(uiText("中心对话"),overview?[["",uiText("全项目 · 选择中心对话")],...selectorRows]:selectorRows,overview?"":center.id,id=>id&&jump(index.get(id))));
      if(allowedEdges.length>2)tools.append(relations);
    }
    else if(mode!=="git"){
      tools.append(scope);
      if(!demo||!whole)tools.append(selector(uiText("筛选对话"),whole?[["",uiText("筛选单个对话")],...selectorRows]:selectorRows,whole?"":center.id,
        id=>update({lo:null,hi:null,scope:id?(whole?"one":q.get("scope")):null,center:id||null,pick:null,tick:null,cap:null})));
      if(mode==="matrix")tools.append(selector(uiText("能力类型"),Object.entries(names),kind,
        metric=>update({metric,cap:null,page:null},uiText('[aria-label="能力类型"]'))));
      else if(!extension)tools.append(calendar);
      if(mode==="flow"&&demo)tools.append(relations);
    }
    tools.append(button(uiText("重置"),()=>update(Object.fromEntries(params.map(p=>[p,p==="mode"?mode:null]))),null,"aText"));
    wrap.append(tools);
    if(preset)wrap.append(box("aNotice",(preset.rule?(matches(preset)?uiText("满足条件 · "):uiText("条件未满足 · ")):"")+(preset.question||uiText("已应用本地视图偏好")),button(uiText("退出模板"),()=>update({preset:null,rel:null,scope:null}),null,"aText")));
    if(savedTime&&savedIndex<0)wrap.append(note(uiText("原记录已不在当前快照中。请重新核对选中的记录。")));
    if(q.has("pick")&&!index.has(q.get("pick")))wrap.append(note(uiText("之前的对话已不在项目中，请重新选择。")));
    const stage=box("aStage");
    const inspector=el("aside","aInspector");
    const showDetail=demo||!!current||!!extension;
    const grid=box("aGrid"+(showDetail?"":" aFull"),stage,showDetail?inspector:null);
    wrap.append(grid);
    if(mode==="map")overview?overviewGraph():graph();
    if(mode==="matrix")matrix();
    if(mode==="time"&&demo)timeline();
    if(mode==="diff")compare();
    if(mode==="flow")workflow();
    if(mode==="git")git();
    if(extension)shared();
    if(showDetail){
      if(!demo&&!extension){
        const clear=button(uiText("取消选中"),()=>update({pick:null,cap:null,tick:null}),null,"aText");
        inspector.append(box("aBetween aSelected",title(uiText("当前选中")),clear));
      }
      inspect();
    }
    if(windowed)timeline();
    const details=button(uiText("详情 ↓"),()=>inspector.scrollIntoView({block:"start"}),null,"aMobile");
    const back=button(uiText("↑ 返回图表"),()=>stage.scrollIntoView({block:"start"}),null,"aMobile");
    if(showDetail)stage.querySelector(".aCaption")?.append(details);
    inspector.append(back);
    wrap.append(box("aFoot",small(demo?uiText("虚构样例 · 仅用于体验跨来源关系"):
      uiText("本机快照 · ")+nodes.filter(n=>!n.parent).length+uiText(" 条对话 / ")+edges.length+uiText(" 条委派 / ")+nodes.filter(n=>n.review.status!=="observed").length+uiText(" 个来源记录不完整")),toggle()));

    function templates(){
      const reset=()=>Object.fromEntries(params.map(k=>[k,null]));
      const activate=(view,rel)=>{dialog.close();update({...reset(),mode:view,rel,overview:view==="map"&&rel!=="全部"?"1":null});};
      const items=found.map(([label,desc,view,rel])=>box("aOption",box("",title(label),note(desc)),button(uiText("查看"),()=>activate(view,rel))));
      const mine=box("aMine");
      const message=el("p","aError");
      message.setAttribute("role","status");
      const name=el("input"),question=el("input");
      const rule=selector(uiText("匹配关系"),[["",uiText("不限结构")],...allowedEdges.map(k=>[k,k==="全部"?uiText("任意关系"):uiText(k)])],preset?.rule||"",()=>{minimum.disabled=!rule.value;});
      const minimum=el("input");minimum.type="number";minimum.min=1;minimum.max=9999;
      minimum.value=preset?.minimum||1;minimum.disabled=!rule.value;
      const rulePanel=box("aRule",el("label","",uiText("匹配关系"),rule),el("label","",uiText("项目中至少几条"),minimum));
      name.placeholder=uiText("模板名称");name.maxLength=32;name.required=true;
      question.placeholder=uiText("复盘问题，例如谁独立验证了修改？");question.maxLength=120;
      const save=button(uiText("保存当前视图"),()=>{
        const value=name.value.trim();
        if(!value||prefs.templates.some(p=>p.name===value)){message.textContent=uiText("请输入未重复的模板名称。");name.focus();return;}
        if(rule.value&&(!minimum.value||!minimum.checkValidity())){message.textContent=uiText("请填写 1 到 9999 的整数。");return;}
        const item={rule:rule.value,minimum:+minimum.value,overview:overview?"1":null,name:value,id:crypto.randomUUID(),question:question.value.trim(),mode:views[mode]?mode:"map",rel:relation,metric:kind,scope:whole?"all":"near"};
        if(!store({...prefs,templates:[...prefs.templates,item]})){message.textContent=uiText("浏览器未允许本地保存。");return;}
        dialog.close();update({preset:item.id,mode:item.mode});
      },null,"aDark");
      const dialog=modal(uiText("组织模板"),note(uiText("从全项目的明确关系识别结构线索，可同时匹配多种。应用模板只改变视图。")),
        items,box("aOption",title(uiText("通用视图 · 全部关系")),button(uiText("恢复默认"),()=>activate("map","全部"))),
        el("h3","aSection",uiText("我的模板 · 仅保存在此浏览器的当前项目")),mine,
        note(uiText("保存视图、关系、范围和能力类型。日期、对话与原始记录不会写入模板。")),
        el("label","",uiText("名称"),name),rulePanel,el("label","",uiText("复盘问题（可选）"),question),message,save);
      function list(){
        mine.replaceChildren(...prefs.templates.map(t=>{
          const del=button(uiText("删除"),()=>{
            if(del.textContent!==uiText("确认删除")){del.textContent=uiText("确认删除");return;}
            if(!store({...prefs,templates:prefs.templates.filter(p=>p.id!==t.id)})){message.textContent=uiText("删除失败。");return;}
            if(t.id===q.get("preset"))update({preset:null});
            list();
          },null,"aText");
          return box("aOption",box("",title(t.name),small([views[t.mode]||uiText("扩展已停用，回退到关系图"),t.rel,t.rule?t.rule+" ≥ "+t.minimum+(matches(t)?uiText(" 已匹配"):uiText(" 未匹配")):"",t.question].filter(Boolean).join(" · "))),
            button(uiText("应用"),()=>{dialog.close();update({...reset(),mode:t.mode,overview:t.overview,preset:t.id,rel:t.rel,scope:t.scope,metric:t.metric});}),del);
        }));
      }
      list();
    }
    function catalog(){
      const group=box("aLibrary");
      const ordered=Object.keys({...views,sources:1}).sort((a,b)=>Number(prefs.pinned.includes(b))-Number(prefs.pinned.includes(a)));
      const error=note("");
      const home={skills:uiText("能力复盘"),distribution:uiText("协作分析"),atlas:uiText("协作分析")};
      for(const k of ordered){
        const pinned=prefs.pinned.includes(k);
        group.append(box("aOption",button([title((demo?"":home[modeOwner(k)]+" / ")+menu[k]),small(descriptions[k]||enabled.find(ext=>ext.id===k)?.description)],()=>openMode(k),null,"aOpen"),
          button(pinned?uiText("已固定"):uiText("固定"),()=>{
            if(store({...prefs,pinned:pinned?prefs.pinned.filter(p=>p!==k):[...prefs.pinned,k]}))render();
            else error.textContent=uiText("浏览器未允许保存。");
          },pinned)));
      }
      wrap.append(box("aBetween",el("h2","",uiText("看板目录")),small(uiText("固定到目录前排 · 当前项目"))),group,error);
      for(const ext of extensions){
        const active=enabled.includes(ext);
        wrap.append(box("aOption",box("",title(uiText("内置扩展 · ")+ext.name),small(ext.description+uiText("。仅读取当前范围的 Skill 摘要。"))),
          button(active?uiText("停用扩展"):uiText("启用扩展"),()=>{
            const ids=enabled.filter(x=>x!==ext).map(x=>x.id);
            if(!active)ids.push(ext.id);
            if(store({...prefs,enabled:ids}))render();
            else error.textContent=uiText("浏览器未允许保存设置。");
          },active)));
      }
      if(!demo)wrap.append(box("aLibrary",...[["skills",uiText("能力复盘")],["brief",uiText("接手摘要")],...(data.local?[["work",uiText("任务与交互")]]:[])].map(([k,v])=>link(v+" ↗",url(k),"aOption"))));
      wrap.append(box("aFoot",small(demo?uiText("样例设置与本机项目隔离"):uiText("仅展示已接入的本机来源")),toggle()));
    }
    function shared(){
      const groups=extension.group(rows);
      stage.append(box("aBetween aCaption",mono("07  /  SHARED"),small(groups.length+uiText(" 种共同读取的 Skill"))),
        note(uiText("同名 Skill 可能存在多个版本。共同读取不代表协作或效果。选择对话可定位矩阵交点。")));
      if(!groups.length)stage.append(empty(uiText("当前范围没有两条来源同时读取同名 Skill 的记录。")));
      const list=box("aOverview");
      if(!visible.length)stage.append(empty(uiText("未观测到相符关系，以下对话仍可单独查看。")));
      for(const [name,hits] of groups)list.append(box("aGroup",box("",title(name),small(hits.length+uiText(" 个来源"))),
        box("aTags",hits.map(hit=>button(index.get(hit.id).name+" ×"+hit.reads,
          ()=>update({mode:"matrix",metric:"skills",pick:hit.id,cap:name},".aDot[aria-pressed=true]"),null,"aChip")))));
      stage.append(list);
    }
    function sources(){
      const list=demo?[
        [uiText("Codex 与 DSH"),uiText("虚构"),uiText("委派、交接、评审与能力读取"),"map"],
        [uiText("Git 与工作树"),uiText("虚构"),uiText("两次提交与一份未跟踪文件"),"git"]
      ]:[
        ["Codex",uiText("本机只读"),nodes.length+uiText(" 个来源 · ")+edges.length+uiText(" 条委派"),"map"],
        [uiText("Skill 与工具记录"),uiText("本机只读"),nodes.filter(n=>n.review.status==="observed").length+uiText(" 个来源有可识别工具事件"),"matrix"],
        [uiText("任务与交互"),data.handoff?uiText("工单快照"):uiText("不可用"),data.handoff?data.handoff.tasks.length+uiText(" 张工单 · 可追踪写入来源"):data.handoffError||uiText("只在本仓库提供"),"flow"],
        [uiText("Git 与工作树"),uiText("未接入"),uiText("代码变更、未提交工作、会话引用"),"git"],
        [uiText("其他 Agent"),uiText("未接入"),uiText("跨产品评审与任务交接"),"map"]
      ];
      wrap.append(el("h2","",uiText("数据源")),...list.map(([label,state,desc,k])=>box("aOption",
        box("",title(label),small(state+"  /  "+desc)),state===uiText("未接入")?small(uiText("未接入")):
        state===uiText("不可用")?null:button(uiText("查看"),()=>openMode(k)))),note(uiText("读取 Skill 文件不能证明授权、实际采纳或效果。缺少记录时保留未知。")),toggle());
    }
    function inspect(){
      if(extension){
        inspector.append(mono("EXTENSION"),el("h2","",extension.name),note(extension.description),
          box("aEvidence",title(uiText("读数说明")),note(uiText("每组按来源去重，名称后的数字为该来源的读取次数。点击名称打开原始矩阵。"))));
        return;
      }
      const n=current;
      const rels=edges.filter(e=>e.a===n.id||e.b===n.id);
      const incoming=rels.filter(e=>e.b===n.id).length;
      const cap=q.get("cap"), hit=reads(n,kind).find(s=>s.name===cap);
      const skill=point?.skill||(mode==="matrix"&&kind==="skills"&&hit?.name);
      const origin=point?route({instant:String(point.time),tick:String(pos),pick:point.id,cap:point.skill||null}):q;
      const deep=which=>url("sessions",n.id)+"&from="+modeOwner(mode)+"&"+atlasParams(origin)+(which==="brief"?"":"&section="+which)+
        (which==="skills"&&skill?"&skill="+encodeURIComponent(skill):"");
      inspector.append(box("aBetween",mono(demo?"SAMPLE / "+n.model:"CODEX / "+String(nodes.indexOf(n)+1).padStart(2,"0")),
        small(status[n.review.status])),el("h2","",n.name),
        small([n.model,n.outside?uiText("跨目录"):null,incoming+uiText(" 入向"),rels.length-incoming+uiText(" 出向")].filter(Boolean).join(" · ")));
      if(!demo)inspector.append(link(uiText("进入 Session  ↗"),deep(point?.kind==="等待"?"context":skill||mode==="matrix"?"skills":"brief"),"aDeep"));
      if(point)inspector.append(box("aEvidence",mono(point.wait?formatMoment(point.time)+" → "+formatMoment(point.end):stamp(point.time)),title(point.title),small(point.proof||uiText(point.kind)),
        point.task?link(uiText("工单记录 ↗"),url("work")+"&task="+encodeURIComponent(point.task.id)+"&rev="+point.task.rev,"aText"):null));
      if(point?.wait)inspector.append(box("aEvidence waitDetail"),small(uiText("时间相交不能证明阻塞关系。")));
      if(mode==="matrix"&&cap)inspector.append(box("aEvidence",title(cap),small(hit?
        (hit.reads?hit.reads+uiText(" 次读取")+(hit.line?" · L"+hit.line:""):hit.count+uiText(" 次调用")):uiText("未发现该项记录，实际使用未知"))));
      if(mode==="map"&&!overview&&current!==center){
        const selected=adjacent.filter(e=>e.a===current.id||e.b===current.id);
        for(const e of selected)inspector.append(box("aEvidence",title(uiText(e.type)+" · "+index.get(e.a).name+" → "+index.get(e.b).name),small(e.proof)));
      }
      if(mode==="git"){
        const chosen=changes[clamp(q.get("tick"),changes.length-1)];
        inspector.replaceChildren(mono("SAMPLE / "+(chosen.sha||"WORKTREE")),el("h2","",chosen.file),title(chosen.title),note(chosen.proof));
        if(chosen.id)inspector.append(button(uiText("查看关联对话 · ")+index.get(chosen.id).name,()=>jump(index.get(chosen.id)),null,"aDark"));
        return;
      }
      if(center!==n||mode!=="map"||overview)inspector.append(button(uiText("查看相邻关系"),()=>jump(n),null,"aText"));
      if(!demo&&mode==="map")inspector.append(link(uiText("查看此对话时间线"),url("atlas")+"&mode=time&scope=one&center="+encodeURIComponent(n.id),"aText"));
      if(!demo&&mode!=="matrix"){
        const previous=new URLSearchParams(atlasParams(origin));
        previous.set("mode",mode);
        if(q.has("dashboard"))previous.set("dashboard",q.get("dashboard"));
        const reviewLink=link(uiText("查看能力复盘"),url("skills")+"&center="+encodeURIComponent(n.id)+"&graph="+encodeURIComponent(previous),"aText");
        reviewLink.title=uiText("查看所属主对话及全部委派的能力");
        inspector.append(reviewLink);
      }
      if(demo||mode==="matrix"){
        const skills=n.review.skills;
        inspector.append(box("aBetween aLimit",title(uiText("Skill 读取")),small(skills.length?skills.length+uiText(" 种"):none(n))));
        const records=skills.map(s=>box("aRead",el("span","",s.name),mono("×"+s.reads)));
        if(records.length) {
          inspector.append(...records.slice(0,4));
          if(records.length>4)inspector.append(el("details","aMore",el("summary","",uiText("展开其余 ")+(records.length-4)+uiText(" 种")),records.slice(4)));
        } else inspector.append(note(uiText("没有可核对的读取记录，授权情况未知。")));
      }
      if(demo)inspector.append(el("details","aMore",el("summary","",uiText("样例对话轨迹")),
        ...events.filter(e=>e.id===n.id).map(e=>box("aRead",small(stamp(e.time)),e.title))));
      if(mode==="map"&&center===n&&adjacent.length===0&&relation!=="全部")
        inspector.append(button(uiText("恢复全部关系"),()=>update({rel:null}),null,"aText"));
    }
    function overviewGraph(){
      const list=box("aOverview");
      if(!visible.length)stage.append(empty(uiText("未观测到相符关系，以下对话仍可单独查看。")));
      const targets=new Set(visible.map(e=>e.b));
      const sources=new Set(visible.map(e=>e.a));
      for(const n of nodes){
        if(!sources.has(n.id)&&targets.has(n.id))continue;
        const outgoing=visible.filter(e=>e.a===n.id);
        const group=box("aCluster",button([el("strong","",n.name),small(outgoing.length+uiText(" 条出向关系"))],()=>jump(n),false,"aNode"));
        const tags=box("aTags");
        if(!outgoing.length)tags.append(small(uiText("未观测到相符关系")));
        for(const edge of outgoing){
          const to=index.get(edge.b);
          const tag=button(to.name,()=>{
            const page=Math.floor(neighbors(visible,n.id).indexOf(to.id)/pageSize);
            update({overview:null,center:n.id,pick:to.id,page:String(page)},".aNode[aria-pressed=true]");
          },current===to,"aChip");
          tag.title=uiText(edge.type)+" → "+to.name+" · "+edge.proof;
          if(demo)tag.prepend(edge.type+" → ");
          tags.append(tag);
        }
        list.append(box("aGroup",group,tags));
      }
      stage.append(box("aBetween aCaption",mono("01  /  OVERVIEW"),small(nodes.length+uiText(" 个来源 · ")+visible.length+uiText(" 条关系"))),list,
        note(uiText("按发起方分组，点击名称聚焦对应关系。一个对话可以出现在多组。")));
    }
    function graph(){
      const limit=pageSize,total=Math.ceil(adjacentIds.length/limit),page=clamp(q.get("page"),total-1);
      const part=adjacentIds.slice(page*limit,(page+1)*limit);
      const plane=box("aPlane");
      const node=(n,hub,edge)=>{
        const body=button([el("strong","",n.name),small((edge?uiText(edge.type)+" · ":"")+
          (n.review.skills.length?n.review.skills.length+uiText(" 种 Skill"):none(n))+(n.outside?uiText(" · 跨目录"):""))],()=>focus(n),n===current,"aNode"+(hub?" aHub":""));
        body.title=n.name;
        return body;
      };
      plane.append(node(center,true));
      if(!part.length)plane.append(empty(uiText("未观测到相符关系"),relation!=="全部"?button(uiText("显示全部"),()=>update({rel:null})):null));
      else {
        const stack=box("aStack");
        const ns="http://www.w3.org/2000/svg";
        const svg=document.createElementNS(ns,"svg");
        svg.setAttribute("viewBox","0 0 100 "+(part.length*60));
        svg.style.height=part.length*60+"px";
        svg.setAttribute("preserveAspectRatio","none");
        svg.setAttribute("aria-hidden","true");
        part.forEach((id,i)=>{
          const links=adjacent.filter(e=>e.a===id||e.b===id);
          const out=links.some(e=>e.a===center.id),incoming=links.some(e=>e.b===center.id);
          const n=index.get(id);
          const path=document.createElementNS(ns,"path");
          const start=part.length*30,end=i*60+30;
          path.setAttribute("d","M0 "+start+" C54 "+start+" 46 "+end+" 100 "+end);
          if(n===current)path.setAttribute("class","hot");
          svg.append(path);
          const row=box("aArm",el("span","aArrow",out?(incoming?"↔":"→"):"←"),node(n,false,{type:links.map(e=>e.type).join(" / ")}));
          row.title=links.map(e=>index.get(e.a).name+" → "+index.get(e.b).name+" · "+e.proof).join("\n");
          stack.append(row);
        });
        plane.append(svg,stack);
      }
      const pager=box("aPages");
      if(total>1) {
        const pageBtn=(name,d)=>{
          const b=button(name,()=>update({page:String(page+d),pick:center.id}),null,"aBtn");
          b.disabled=page+d<0||page+d>=total;return b;
        };
        pager.append(pageBtn(uiText("上一组"),-1),mono((page+1)+" / "+total),pageBtn(uiText("下一组"),1));
      }
      stage.append(box("aBetween aCaption",mono("01  /  NETWORK"),small(uiText("直接相邻 · ")+adjacent.length+uiText(" 条关系"))),plane,
        box("aBetween aLegend",small(uiText("箭头指向接收方 · 选中节点查看证据")),pager));
    }
    function matrix(){
      const coverage=new Map();
      for(const n of rows)for(const item of reads(n,kind))coverage.set(item.name,(coverage.get(item.name)||0)+1);
      const columns=[...coverage.keys()].sort((a,b)=>coverage.get(b)-coverage.get(a)||a.localeCompare(b));
      if(!columns.length){stage.append(empty(uiText("该范围暂无 ")+names[kind]+uiText(" 记录。")));return;}
      const tbl=el("table","aTable"), frame=box("aScroll",tbl);
      const head=el("tr","",el("th","",uiText("对话 / ")+names[kind]),columns.map((c,i)=>{
        const h=el("th","",el("span","",short(c,23)));h.title=c;h.dataset.col=i;return h;
      }));
      tbl.append(el("thead","",head));
      let last=null;
      function aim(cell){
        if(last!=null)tbl.querySelectorAll(".aAim").forEach(t=>t.classList.remove("aAim"));
        if(!cell)return;
        last=cell.dataset.col;
        tbl.querySelectorAll('[data-col="'+last+'"]').forEach(t=>t.classList.add("aAim"));
        cell.closest("tr").classList.add("aAim");
        reading.textContent=cell.title;
      }
      const reading=el("p","aReading",uiText("选择交点查看会话与记录"));
      const body=el("tbody");
      rows.forEach(n=>{
        const row=el("tr","",el("th","",(n.parent?"↳ ":"")+n.name));
        const hits=reads(n,kind);
        columns.forEach((c,i)=>{
          const h=hits.find(x=>x.name===c);
          const selected=current===n&&q.get("cap")===c;
          const text=n.name+"  /  "+c+"  ·  "+(h?(h.reads?h.reads+uiText(" 次读取"):h.count+uiText(" 次调用")):uiText("无记录"));
          const b=button(h?"●":n.review.status==="observed"?"·":"?",()=>{
            update({cap:c,pick:n.id},".aDot[aria-pressed=true]");
          },selected,"aDot"+(h?" aHit":""));
          b.dataset.col=i;b.title=text;b.setAttribute("aria-label",text);
          b.onmouseenter=b.onfocus=()=>aim(b);
          b.onkeydown=e=>{
            const d={ArrowRight:1,ArrowLeft:-1,ArrowDown:columns.length,ArrowUp:-columns.length}[e.key];
            if(!d)return;
            e.preventDefault();
            const dots=Array.from(tbl.querySelectorAll(".aDot"));
            const next=dots[dots.indexOf(b)+d];
            if(next){b.tabIndex=-1;next.tabIndex=0;next.focus();}
          };
          b.tabIndex=selected?0:-1;
          const td=el("td","",b);td.dataset.col=i;row.append(td);
        });
        body.append(row);
      });
      tbl.append(body);
      const chosen=tbl.querySelector('[aria-pressed=true]');
      if(!chosen)tbl.querySelector(".aDot").tabIndex=0;
      frame.onmouseleave=()=>{aim(chosen);if(!chosen)reading.textContent=uiText("选择交点查看会话与记录");};
      stage.append(box("aBetween aCaption",mono("02  /  MATRIX"),small(rows.length+uiText(" 个来源 × ")+columns.length+uiText(" 项"))),reading,frame,
        small(uiText("● 有记录　· 未观测到　? 来源不完整　方向键移动准星")));
      if(chosen){
        aim(chosen);
        frame.scrollLeft=chosen.offsetLeft-frame.clientWidth/2;
        frame.scrollTop=chosen.offsetTop-frame.clientHeight/2;
      }
    }
    function timeline(){
      if(!series.length){stage.append(empty(uiText("没有带时间的记录。")));return;}
      if(!demo)return projectTimeline({el,box,button,note,index,stage,series,pos:point?pos:-1,windowRange,
        waiting:ui.waiting,inspector,pickEvent,update});
      const start=series[0].time,end=series.at(-1).time;
      const x=t=>end===start?50:(t-start)/(end-start)*100;
      const plot=box("aPlot");
      const cursor=box("aCursor");cursor.style.left=x(point.time)+"%";
      plot.append(cursor);
      series.forEach((e,i)=>{
        const dot=button("",()=>pickEvent(i,".aSlider"),pos===i,"aPoint");
        dot.tabIndex=-1;
        dot.title=stamp(e.time)+" · "+index.get(e.id).name+" · "+e.title;
        dot.setAttribute("aria-label",dot.title);
        dot.style.left=x(e.time)+"%";
        dot.style.top=(e.kind==="读取"?25:e.kind==="更新"?75:50)+"%";plot.append(dot);
      });
      const slider=el("input","aSlider");
      slider.type="range";slider.min=0;slider.max=series.length-1;slider.value=pos;
      slider.setAttribute("aria-label",uiText("按时间逐条定位"));
      slider.setAttribute("aria-valuetext",stamp(point.time)+" "+point.title);
      slider.oninput=()=>{
        const selected=series[+slider.value];
        cursor.style.left=x(selected.time)+"%";
        plot.querySelector('[aria-pressed=true]').setAttribute("aria-pressed","false");
        plot.querySelectorAll(".aPoint")[+slider.value].setAttribute("aria-pressed","true");
        slider.setAttribute("aria-valuetext",stamp(selected.time)+" "+selected.title);
        readout.textContent=stamp(selected.time)+" · "+index.get(selected.id).name+" · "+selected.title;
      };
      const readout=el("p","aReading",stamp(point.time)+" · "+current.name+" · "+point.title);
      slider.onchange=()=>pickEvent(+slider.value,".aSlider");
      stage.append(box("aBetween aCaption",mono("03  /  TIMELINE"),small(uiText("第 ")+(pos+1)+" / "+series.length+uiText(" 条"))),
        box("aChart",box("aLanes","读取",el("span","",uiText("协作")),"更新"),plot),
        box("aBetween",mono(stamp(start)),mono(stamp(end))),slider,readout,
        note(uiText("上图按时间分布，滑杆按记录逐条定位，同刻可逐条切换。")),
        entries(series.slice(Math.max(0,pos-2),pos+3)),note(demo?uiText("样例包含 Git 提交与工作流事件。"):uiText("仅展示最近更新、每项 Skill 最近读取与最近工单写入，不代表完整活动量。")));
    }
    function entries(list){
      return box("aEntries",list.map(e=>button([mono(stamp(e.time)),box("",title(index.get(e.id).name),small(e.title)),small(uiText(e.kind))],
        ()=>pickEvent(sequence.indexOf(e),".aEvent[aria-pressed=true]"),e===point,"aEvent")));
    }
    function workflow(){
      stage.append(box("aBetween aCaption",mono("04  /  WORKFLOW"),small(demo?uiText("交接与交付"):uiText("各来源最近一次工单写入"))));
      if(flow.length)stage.append(entries(flow));
      else stage.append(empty(uiText("当前范围没有可对应的工作流记录。"),toggle()));
      if(!demo)stage.append(note(uiText("写入者未必是执行者。选择一条记录，可从该版本回放工单。")),
        data.local&&point?.task?link(uiText("回放所选工单"),url("work")+"&mode=revisions&task="+encodeURIComponent(point.task.id)+"&step="+point.task.rev,"aText"):null);
    }
    function compare(){
      const times=[...new Set(series.map(e=>e.time))];
      if(times.length<2){stage.append(empty(uiText("需要至少两个不同的记录时间。")));return;}
      const split=Math.max(1,clamp(q.get("split")??Math.floor(times.length/2),times.length-1));
      const t=times[split];
      const cut=selector(uiText("分界时间"),times.slice(1).map((t,i)=>[String(i+1),new Date(t).toLocaleString("zh-CN",{hour12:false,timeZone:"Asia/Shanghai"})]),String(split),
        v=>update({split:v},uiText('[aria-label="分界时间"]')));
      const comparison=box("aComparison",box("aDiff",title(uiText("有记录的来源")),small(uiText("此前")),small(uiText("从此刻起"))));
      stage.append(box("aBetween aCaption",mono("05  /  COMPARE"),small(uiText("分界时间")),cut),comparison);
      for(const n of rows) {
        const list=series.filter(e=>e.id===n.id);
        if(!list.length)continue;
        const a=list.filter(e=>e.time<t).length;
        comparison.append(button([el("span","",n.name),mono(a||"—"),mono(list.length-a||"—")],()=>update({pick:n.id},".aDiff[aria-pressed=true]"),current===n,"aDiff"));
      }
      const marked=comparison.querySelector("[aria-pressed=true]");
      if(marked)comparison.scrollTop=marked.offsetTop-comparison.clientHeight/2;
      stage.append(note(uiText("数字为两个时段可见的记录条数。横线表示未见记录，无法判断当时是否在运行。")));
    }
    function git(){
      stage.append(box("aBetween aCaption",mono("06  /  CHANGES"),small(uiText("虚构仓库 · Apollo"))),...changes.map((e,i)=>
        button([mono(stamp(e.time)),box("",title(e.title),small(e.file+" · "+(e.diff||uiText("状态快照")))),mono(e.sha||uiText("未跟踪"))],
          ()=>update({tick:String(i)},".aEvent[aria-pressed=true]"),i===clamp(q.get("tick"),changes.length-1),"aEvent")),
        note(uiText("提交号、会话引用和工作树分开核对。文件修改时间无法证明由哪个 Agent 完成。")));
    }
  }
  render();
}
