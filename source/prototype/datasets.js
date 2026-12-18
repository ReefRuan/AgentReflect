import {backPrefix,uiText,uiHTML} from "./locale.js";
import {agentNames} from "./client-names.js";
import {styleView} from "./navigation.js";
import {boardContext} from "./board-datasets.js";
import {inputQueries} from "./input-queries.js";
import {readConfig,saveConfig} from "./recipes.js";
import {sourceDescription} from "./source-mode.js";
import {lineageView} from "./lineage.js";
import {listDatasets,queryBatch,queryDataset} from "./dataset-client.js";

// The direct data explorer and the management tab share the same controls and query state.
const explorer=`  <div class="workspace">
    <aside>
      <div class="line"><h2>${uiHTML("数据集")}</h2><output id="count"></output><button id="toQuery" class="quiet">${uiHTML("跳到查询")}</button></div>
      <input type="search" id="search" placeholder="${uiHTML("搜索名称或字段")}" aria-label="${uiHTML("搜索数据集与字段")}">
      <nav id="list" aria-label="${uiHTML("数据集目录")}"></nav>
    </aside>
    <section>
      <div class="line">
        <code id="source">LOCAL</code>
        <button class="quiet" id="refresh">${uiHTML("刷新数据")}</button>
      </div>
      <h1 id="title" tabindex="-1">${uiHTML("正在读取目录…")}</h1>
      <p class="muted" id="intro"></p>
      <form id="scope"></form>
      <div class="line" id="actions">
        <div id="switch" aria-label="${uiHTML("数据呈现")}">
          <button data-mode="table" aria-pressed="true">${uiHTML("表格")}</button>
          <button data-mode="bars">${uiHTML("条形图")}</button>
          <button data-mode="schema">${uiHTML("字段")}</button>
          <button data-mode="lineage">${uiHTML("数据血缘")}</button>
          <button data-mode="code">${uiHTML("请求")}</button>
        </div>
        <small id="meta"></small>
      </div>
      <div id="status" role="status"></div>
      <div id="result"></div>
      <div id="paging" class="line"></div>
      <details id="derive" hidden>
        <summary>${uiHTML("保存为派生数据集")}</summary>
        <p>${uiHTML("复用上次成功运行的查询，自动移除分页与快照。仅在此浏览器保存配置和范围，包含筛选值，不保存结果行。")}</p>
        <form id="deriveForm">
          <input aria-label="${uiHTML("派生集名称")}" id="alias" required maxlength="48" pattern="[a-z][a-z0-9_]*" placeholder="${uiHTML("英文标识，例如 daily_total")}">
          <input aria-label="${uiHTML("派生集标题")}" id="derivedTitle" required maxlength="100" placeholder="${uiHTML("看板标题")}">
          <select id="method" aria-label="${uiHTML("计算与呈现")}"></select>
          <button class="primary">${uiHTML("保存并创建看板")}</button>
          <output id="saved"></output>
        </form>
      </details>
      <details id="edit">
        <summary>${uiHTML("查询与转换")}</summary>
        <p id="editHint"></p>
        <textarea id="spec" aria-label="${uiHTML("查询 JSON")}" rows="8" spellcheck="false"></textarea>
        <div class="line">
          <button id="reset">${uiHTML("恢复默认")}</button>
          <button id="example">${uiHTML("填入聚合示例")}</button>
          <button class="primary push" id="run">${uiHTML("运行查询")}</button>
        </div>
      </details>
      <details id="trace">
        <summary>${uiHTML("数据覆盖与快照")}</summary>
        <pre id="coverage"></pre>
      </details>
    </section>
  </div>
`;
export async function mountDatasets(root,lifetime,dataBack=root.getElementById("dataBack")){
const embedded=root!==document;
if(embedded){
  root.innerHTML=explorer;
  styleView(root,["datasets","lineage"]);
  root.getElementById("refresh").insertAdjacentHTML("afterend",'<a class="api" href="/api/v1/datasets">API v1</a>');
}else document.querySelector("main").insertAdjacentHTML("beforeend",explorer);
const origin=new URLSearchParams(location.search);
const back=new URLSearchParams({view:"protection"});
const tabs={catalog:uiText("数据目录"),sources:uiText("数据源"),files:uiText("原始文件"),boards:uiText("派生集与看板"),backup:uiText("备份与恢复")};
const tab=Object.hasOwn(tabs,origin.get("backTab"))?origin.get("backTab"):"catalog";
back.set("tab",tab);
if(origin.has("backAgent"))back.set("agent",origin.get("backAgent"));
if(origin.has("via"))back.set("via",origin.get("via"));
const context=boardContext(origin);
dataBack.href=context?.catalog||"apollo.html?"+back;
if(context)dataBack.before(context.back);
dataBack.textContent=(embedded?backPrefix:uiText("数据管理 · "))+tabs[tab];
let responseMeta,firstMode=origin.get("mode");
const $=id=>root.getElementById(id);
const make=(tag,text,cls)=>{
  const node=document.createElement(tag);
  if(text!=null)node.textContent=text;
  if(cls)node.className=cls;
  return node;
};
const sources=Object.assign(Object.create(null),{
  analytics:[uiText("客户端历史"),uiText("按会话开始日归组，北京时间。Token 取这些会话已报告的累计量。")],
  directory:[uiText("跨项目目录"),uiText("项目用量包括未归档 Codex 会话和按工作目录匹配的 DSH 会话。创建时间不能反映连续工作时长。")],
  projects:[uiText("项目与会话"),uiText("从本机 Codex 索引读取。复盘数据只说明已观察到的记录。")],
  team:[uiText("任务与交互"),uiText("从项目工单与协作事件读取。写入记录无法单独证明实际分工。")],
  protection:[uiText("数据保护"),uiText("检查来源与备份覆盖。仅展示状态，此处没有写入或恢复操作。")],
  device_daily:[uiText("设备日表"),uiText("每行按会话创建日归组。sessions 是总会话数，known 是有用量记录的会话数，tokens 只合计这些会话。刷新可查看设备最近一次完整上报。")],
  rust:["Rust Master",uiText("按事件的 UTC 时间读取本机数据库。明细按库内顺序分页，Token 口径与客户端历史不同。")]
});
let selectedScope={},items=[],item,current,mode="table",request,ctrl,pages=[],scopeController;
lifetime?.addEventListener("abort",()=>{
  ctrl?.abort();scopeController?.abort();
  root.querySelector("dialog[open]")?.close();
});
const fmt=x=>JSON.stringify(x,null,2);
const numeral=n=>n.toLocaleString("zh-CN",{maximumFractionDigits:6});
const isNumeric=f=>["integer","number"].includes(f.type);
function inputSelect(rows,label,change){
  const select=make("select");
  select.setAttribute("aria-label",label);
  for(const [name,value] of rows)select.add(new Option(name,value));
  select.onchange=change;
  return select;
}
function focusQuery(){
  const refresh=$("refresh");
  (refresh.disabled?$("title"):refresh).focus();
}
$("toQuery").onclick=focusQuery;
function list(){
  $("list").replaceChildren();
  const term=$("search").value.trim().toLowerCase();
  let count=0;
  for(const [source,[name]] of Object.entries(sources)){
    const entries=items.filter(d=>d.source===source&&[d.title,d.name,...d.fields.map(f=>f.name)].join(" ").toLowerCase().includes(term));
    if(!entries.length)continue;
    $("list").append(make("h3",name));
    for(const d of entries){
      const node=make("button",d.title);
      node.append(make("span",d.name+(d.enabled?"":uiText(" · 未连接"))));
      if(item===d)node.setAttribute("aria-current","page");
      node.onclick=event=>{
        select(d);
        // Selecting rebuilds the catalog and removes the focused button.
        if(event.detail===0)focusQuery();
      };
      $("list").append(node);
      count++;
    }
  }
  $("count").textContent=count+" / "+items.length;
  if(!count)$("list").append(make("p",uiText("没有匹配的数据集"),"muted"));
}
function example(){
  const group=item.fields.find(f=>f.type==="string");
  const metric=item.fields.find(f=>isNumeric(f)&&["sessions","calls","reads","bytes","tokens","events"].includes(f.name));
  return {group_by:group?[group.name]:[],
          metrics:[metric?{op:"sum",field:metric.name,as:"total"}:{op:"count",as:"total"}],
          order_by:[{field:"total",desc:true}],limit:30};
}
function baseSpec(params={}){
  return {params,...(item.kind==="frame"?{transform:{limit:30}}:{})};
}
function reset(spec){
  $("spec").value=fmt(spec);
}
function runScope(params){
  if(item.name===origin.get("dataset")){
    if(item.source==="projects"&&origin.get("archived")==="1")params.archived="1";
    if(item.source==="projects"&&origin.get("usage")==="1")params.usage="1";
    if(item.source==="team"&&origin.get("task"))params.task=origin.get("task");
    if(params.session&&origin.get("delegated")==="1")params.delegated="1";
  }
  selectedScope=params;
  const body=baseSpec(params);
  if(item.name===origin.get("dataset")&&item.kind==="frame"&&["analytics","directory"].includes(item.source)){
    const agent=origin.get("agent"),period=Number(origin.get("period")),where=[];
    if(Object.hasOwn(agentNames,agent)&&item.fields.some(f=>f.name==="agent"))where.push({field:"agent",op:"eq",value:agent});
    if(["project_models","project_usage"].includes(item.name)&&origin.get("project"))where.push({field:"project",op:"eq",value:origin.get("project")});
    if(item.name==="client_periods"&&[7,14,30,90].includes(period))where.push({field:"period",op:"eq",value:period});
    if(["creation_heatmap","created_activity"].includes(item.name)){
      const kind=origin.get("kind");
      if(["main","child"].includes(kind))where.push({field:"kind",op:"eq",value:kind});
      const hour=origin.get("hour");
      if(/^(?:[0-9]|1[0-9]|2[0-3])$/.test(hour))where.push({field:"hour",op:"eq",value:Number(hour)});
    }
    const weekday=origin.get("weekday"),month=origin.get("month");
    if(/^[0-6]$/.test(weekday)&&item.fields.some(f=>f.name==="weekday"))where.push({field:"weekday",op:"eq",value:Number(weekday)});
    if(/^\d{4}-(0[1-9]|1[0-2])$/.test(month)&&item.fields.some(f=>f.name==="month"))where.push({field:"month",op:"eq",value:month});
    if(item.name==="daily_activity"&&origin.get("readable")==="1")where.push({field:"state",op:"in",value:["ready","partial"]});
    if(["daily_activity","daily_totals","created_activity","project_usage"].includes(item.name)){
      const from=origin.get("fromDay"),to=origin.get("toDay");
      if([from,to].every(v=>/^\d{4}-\d{2}-\d{2}$/.test(v))&&from<=to){
        if(from===to)where.push({field:"day",op:"eq",value:from});
        else where.push({field:"day",op:"gte",value:from},{field:"day",op:"lte",value:to});
      }
    }
    if(where.length)body.transform.where=where;
  }
  reset(body);
  run(body);
}
async function select(d){
  for(const id of ["actions","edit"])$(id).hidden=false;
  $("refresh").onclick=refresh;
  scopeController?.abort();
  scopeController=new AbortController();
  const signal=scopeController.signal;
  ctrl?.abort();
  selectedScope={};
  $("derive").hidden=true;
  current=request=null;
  item=d;pages=[];
  const next=new URLSearchParams({dataset:d.name});
  if(embedded){next.set("view","protection");next.set("tab","interface");}
  for(const k of ["backTab","backAgent","via","fromBoard"])if(origin.has(k))next.set(k,origin.get(k));
  history.replaceState(null,"","?"+(d.name===origin.get("dataset")?origin:next));
  list();
  $("source").textContent=sources[d.source][0]+"  /  "+d.name;
  $("title").textContent=d.title;
  $("intro").textContent=(d.derived_from?uiText("自定义 · 基于 ")+d.derived_from+"。":"")+sources[d.source][1];
  if(d.name==="workstations")$("intro").textContent=uiText("Codex 会话与同项目根目录的 DSH 会话。DSH 仅有目录元数据，工具和 Skill 数量未知。");
  $("scope").replaceChildren();
  $("example").hidden=d.kind!=="frame";
  $("editHint").textContent=uiText("参数 ")+(d.params.join("、")||uiText("无"))+
     (d.kind==="frame"?uiText("。支持 where、group_by、metrics、order_by、select、offset、limit。未提供的值为 null。"):d.kind==="custom"?uiText("。已应用本地配置，仅接受分页与范围。"):uiText("。按时间过滤使用毫秒时间戳，起点包含、终点不包含。"));
  $("edit").open=false;
  $("trace").hidden=true;
  $("coverage").textContent="";
  $("refresh").disabled=$("run").disabled=!d.enabled;
  $("meta").textContent="";
  $("status").textContent="";
  $("paging").replaceChildren();
  reset(baseSpec());
  switchTo("schema");
  if(!d.enabled){
    $("status").textContent=uiText("未配置 Rust 数据源。启动工作区时通过 --master-db 或 --master-socket 选择本机数据源。");
    return;
  }
  if(d.source==="projects"){
    $("status").textContent=uiText("正在读取项目范围…");
    $("result").replaceChildren();
    $("run").disabled=$("refresh").disabled=true;
    try{
      const result=await queryDataset("directory",{},signal);
      if(signal.aborted)return;
      const projects=result.data.projects;
      const target=origin.get("project");
      const same=d.name===origin.get("dataset");
      const scoped=same&&origin.has("session");
      const needSession=d.required?.includes("session")||scoped;
      // The global directory excludes archives. Resolve missing targets against the actual project.
      if(same&&target&&(!projects.some(p=>p.id===target)||origin.get("archived")==="1"||
          (scoped&&!projects.find(p=>p.id===target)?.rows.some(s=>s.id===origin.get("session"))))){
        const {data}=await queryDataset("projects",{project:target,...(origin.get("archived")==="1"?{archived:"1"}:{})},signal);
        if(signal.aborted)return;
        if(data.project!==target)throw Error(uiText("原项目不可用，未切换到其他项目。"));
        const prior=projects.find(p=>p.id===target);
        if(prior)prior.rows=data.sessions;
        else projects.push({id:target,name:data.projects.find(p=>p.id===target)?.name||target,rows:data.sessions});
      }
      if(!projects.length){$("status").textContent=uiText("当前目录没有可用项目。");return;}
      const project=inputSelect(projects.map(p=>[p.name,p.id]),uiText("项目"),configure);
      const session=inputSelect([],uiText("会话"),apply);
      project.value=(projects.find(p=>p.id===origin.get("project"))||projects.find(p=>p.local)||projects[0]).id;
      $("scope").append(uiText("项目"),project);
      if(needSession)$("scope").append(uiText("会话"),session);
      function configure(){
        session.replaceChildren();
        for(const row of projects.find(p=>p.id===project.value).rows){
          session.add(new Option((row.parent?"↳ ":"")+row.name,row.id));
        }
        if(scoped&&(!target||target===project.value)){
          session.value=origin.get("session");
          if(!session.value){$("status").textContent=uiText("原会话不在当前范围内，未切换到其他会话。");return;}
        }
        apply();
      }
      function apply(){
        const params={project:project.value};
        if(needSession){
          if(!session.value){
            ctrl?.abort();current=request=null;
            selectedScope=params;
            $("meta").textContent=$("coverage").textContent="";
            $("paging").replaceChildren();
            $("trace").hidden=true;
            reset(baseSpec(params));switchTo("schema");
            $("status").textContent=uiText("该项目暂无会话，无法读取轨迹。");return;
          }
          params.session=session.value;
        }
        runScope(params);
      }
      $("run").disabled=$("refresh").disabled=false;
      configure();
    }catch(e){
      if(!signal.aborted)$("status").textContent=e.message;
    }finally{
      if(!signal.aborted&&$("refresh").disabled){
        $("refresh").disabled=false;
        $("refresh").onclick=()=>select(d);
        switchTo("schema");
      }
    }
  }else if(d.source==="protection"){
    const select=inputSelect([["Codex","codex"],["DSH","dsh"],["Cursor","cursor"]],uiText("客户端"),()=>runScope({agent:select.value}));
    if(["codex","cursor","dsh"].includes(origin.get("agent")))select.value=origin.get("agent");
    $("scope").append(uiText("客户端"),select);
    runScope({agent:select.value});
  }else runScope({});
}
async function run(body,stack=[]){
  ctrl?.abort();
  ctrl=new AbortController();
  const {signal}=ctrl;
  current=responseMeta=request=null;
  updateModes();
  pages=stack;$("derive").hidden=true;$("saved").textContent="";
  $("status").textContent=uiText("读取中…");
  $("paging").replaceChildren();
  $("meta").textContent="";
  $("trace").hidden=true;
  $("coverage").textContent="";
  $("result").replaceChildren();
  try{
    if(!body||typeof body!=="object"||Array.isArray(body)||Object.keys(body).some(k=>!["params","transform"].includes(k))){
      throw Error(uiText("只接受 params 与 transform。"));
    }
    if(Object.entries(selectedScope).some(([name,value])=>body.params?.[name]!==value)){
      throw Error(uiText("查询范围与选择不符，请用上方选择器切换。"));
    }
    request={refId:"A",dataset:item.name,...body};
    const {A:r}=await queryBatch([request],signal).catch(error=>{
      if(error.name==="TimeoutError")throw Error(uiText("查询超时，请刷新数据重试。"));
      if(error instanceof TypeError)throw Error(uiText("无法连接本机数据服务，请检查服务后刷新数据。"));
      throw error;
    });
    if(signal.aborted)return;
    if(r.status===202)throw Error(uiText("历史索引正在更新，稍后刷新。"));
    if(r.status!==200)throw Error(r.error||uiText("查询失败"));
    current=r.data;responseMeta=r.meta;
    $("derive").hidden=!["frame","custom"].includes(item.kind);
    $("method").replaceChildren(new Option(uiText("原查询 · 自动选择"),"query"),new Option(uiText("原查询 · 表格"),"table"));
    const option={
      collaboration_events:[uiText("协作证据 · 请求与处置"),"handoffs"],
      skill_usage:[uiText("Skill 交并 · 关联矩阵"),"affinity"],
      workstations:[uiText("父子关系 · 关系图"),"relations"],
      wait_intervals:[uiText("等待求交 · 区间图"),"waits"],
      session_context:[uiText("上下文归并 · 证据清单"),"reflect"]
    }[item.name];
    if(option&&!Object.keys(body.transform||{}).some(key=>["group_by","select","metrics"].includes(key))){
      $("method").add(new Option(...option));$("method").value=option[1];
    }
    $("derivedTitle").value=item.title;
    $("alias").value="my_"+item.name.slice(0,45);
    $("meta").textContent=(current.total==null?current.rows.length+uiText(" 行"):current.rows.length+" / "+current.total+uiText(" 行"))+"  ·  "+r.meta.elapsed_ms+" ms";
    $("coverage").textContent=fmt({meta:r.meta,coverage:current.coverage});
    $("trace").hidden=false;
    $("status").textContent=current.truncated?uiText("结果已截断，请缩小查询范围或提高 limit。"):"";
    switchTo(firstMode==="lineage"?"lineage":mode==="bars"?"bars":"table");firstMode=null;
    const prev=make("button",uiText("上一页")), next=make("button",uiText("下一页"));
    prev.disabled=!pages.length;
    next.disabled=current.next_offset==null&&current.next_after==null;
    prev.onclick=()=>run(pages.at(-1),pages.slice(0,-1));
    next.onclick=()=>{
      const pinned={...body,params:{...body.params,snapshot:r.meta.snapshot}};
      const more=current.next_offset!=null?{...pinned,transform:{...body.transform,offset:current.next_offset}}:
        {...pinned,params:{...pinned.params,after:current.next_after}};
      run(more,[...pages,pinned]);
    };
    if(!prev.disabled||!next.disabled)$("paging").append(prev,make("span",uiText("第 ")+(pages.length+1)+uiText(" 页"),"muted"),next);
  }catch(e){
    if(signal.aborted)return;
    $("status").textContent=e.message;
    switchTo("schema");
  }
}
function inspectRows(inputs){
  const tabs=make("div",null,"line");
  let generation=0,index=0;
  const dialog=make("dialog",null,"rowProof");
  const close=make("button",uiText("关闭")),top=make("div",null,"line"),body=make("div"),msg=make("p");
  const scope=new AbortController();
  top.append(make("strong",uiText("聚合输入 · ")+inputs[0].query.dataset),close);
  if(inputs.length>1)inputs.forEach(({label},i)=>{
    const tab=make("button",label);
    tab.onclick=()=>{index=i;page(0);};
    tabs.append(tab);
  });
  dialog.append(top,tabs,msg,body);(embedded?root:document.body).append(dialog);dialog.showModal();
  close.onclick=()=>dialog.close();
  dialog.onclose=()=>{scope.abort();dialog.remove();};
  async function page(offset){
    const {query}=inputs[index],token=++generation;
    Array.from(tabs.children).forEach((tab,i)=>tab.setAttribute("aria-pressed",String(i===index)));
    msg.textContent=uiText("正在核对来源快照…");body.replaceChildren();
    try{
      const {input}=await queryBatch([{...query,transform:{...query.transform,offset}}],scope.signal);
      if(scope.signal.aborted||token!==generation)return;
      if(input.status===409)throw Error(uiText("来源已更新。请关闭窗口并刷新原统计，本次不展示新版明细。"));
      if(input.status!==200||input.meta.snapshot!==query.params.snapshot)throw Error(input.error||uiText("原始快照不可用"));
      const {fields,rows,total,next_offset}=input.data;
      msg.textContent=uiText("同一快照 · ")+query.params.snapshot.slice(0,12)+uiText(" · 共 ")+total+uiText(" 行");
      const nav=make("div",null,"line");
      for(const [name,index] of [[uiText("上一页"),offset-100],[uiText("下一页"),next_offset]]){
        const b=make("button",name);b.disabled=index==null||index<0;b.onclick=()=>page(index);nav.append(b);
      }
      const area=make("div",null,"rowScroll");area.append(table(fields,rows));
      const details=make("details");
      details.append(make("summary",uiText("输入查询及血缘")),make("pre",fmt({...query,transform:{...query.transform,offset}})),lineageView(input.meta));
      if(inputs[index].note)body.append(make("p",inputs[index].note));
      body.append(total?area:make("p",uiText("同一快照中没有匹配的来源行。")),nav,details);
    }catch(error){if(token===generation)msg.textContent=error.message;}
  }
  page(0);
}
function table(fields,rows,inspect=false){
  const t=make("table"), head=t.createTHead().insertRow();
  for(const f of fields)head.append(make("th",f.name,isNumeric(f)?"num":""));
  const drills=inspect?rows.map(row=>inputQueries(item,request,responseMeta,row)):[];
  const show=drills.some(items=>items.length);
  if(show)head.prepend(make("th",uiText("依据")));
  const body=t.createTBody();
  for(const row of rows){
    const tr=body.insertRow();
    if(show){
      const inputs=drills[tr.sectionRowIndex],cell=tr.insertCell();
      if(inputs.length){
        const button=make("button",uiText("查输入"));
        button.onclick=()=>inspectRows(inputs);cell.append(button);
      }else cell.textContent="—";
    }
    for(const field of fields){
      const value=row[field.name],td=tr.insertCell();
      td.className=(isNumeric(field)?"num":"")+(value==null?" null":"");
      td.textContent=value==null?"—":String(value);
      if(value==null)td.title=uiText("无可用值");
    }
  }
  return t;
}
function chart(data){
  const measures=data.fields.filter(f=>isNumeric(f)&&data.rows.every(r=>r[f.name]==null||r[f.name]>=0));
  if(!measures.length)return make("p",uiText("当前结果没有可绘制的非负数值字段。"));
  const label=data.fields.find(f=>f.type==="string")||data.fields[0];
  const pick=inputSelect(measures.map(f=>[f.name,f.name]),uiText("数值字段"),draw);
  const dimension=inputSelect(data.fields.map(f=>[f.name,f.name]),uiText("分类字段"),draw);
  dimension.value=label.name;
  pick.value=measures.find(f=>["sessions","total","calls","reads","bytes"].includes(f.name))?.name||measures[0].name;
  const content=make("div"), options=make("div",null,"line chartOptions"), plot=make("div");
  options.append(uiText("分类"),dimension,uiText("数值"),pick,make("small",uiText("当前页 · 从零开始")));
  content.append(options,plot);
  function draw(){
    plot.replaceChildren();
    const max=Math.max(1,...data.rows.map(r=>r[pick.value]??0));
    for(const row of data.rows){
      const n=row[pick.value],name=make("span",row[dimension.value]??"—"),track=make("div"),bar=make("i");
      name.title=name.textContent;
      bar.style.width=100*(n??0)/max+"%";
      track.append(bar);
      const line=make("div",null,"barRow");
      line.append(name,track,make("b",n==null?"—":numeral(n)));
      plot.append(line);
    }
  }
  draw();return content;
}
// Refresh clears the rows before a new snapshot arrives. Only the schema and
// request can be inspected without a matching response.
function needsRows(next){
  return ["bars","table","lineage"].includes(next);
}
function updateModes(){
  for(const btn of $("switch").children){
    btn.disabled=needsRows(btn.dataset.mode)&&!current;
    btn.setAttribute("aria-pressed",!btn.disabled&&btn.dataset.mode===mode);
  }
}
function switchTo(next){
  if(needsRows(next)&&!current)return;
  mode=next;
  updateModes();
  const result=$("result");
  result.replaceChildren();
  result.scrollTop=0;
  if(mode==="schema"){
    result.append(table([{name:uiText("字段")},{name:uiText("类型")}],item.fields.map(f=>({[uiText("字段")]:f.name,[uiText("类型")]:f.type}))));
  }else if(mode==="lineage"){
    sourceDescription(item.name,result);
    result.append(lineageView(responseMeta));
    if(current.rows.some(row=>inputQueries(item,request,responseMeta,row).length)){
      const show=make("button",uiText("查看结果并追溯输入"));
      show.onclick=()=>switchTo("table");
      result.append(show);
    }
  }else if(mode==="code"){
    const text=fmt({queries:[request||{refId:"A",dataset:item.name}]}),btn=make("button",uiText("复制请求体"));
    const info=make("div",null,"line");
    const block=make("pre",text);
    info.append(make("code","POST /api/v1/query"),btn);
    btn.onclick=async()=>{
      try{await navigator.clipboard.writeText(text);btn.textContent=uiText("已复制");}
      catch{getSelection().selectAllChildren(block);btn.textContent=uiText("请手动复制");}
    };
    result.append(info,block);
  }else if(!current?.rows.length)result.append(make("p",uiText("此范围没有匹配记录。")));
  else result.append(mode==="bars"?chart(current):table(current.fields,current.rows,true));
}
function refresh(){
  if(!request)return select(item);
  const {refId,dataset,...body}=pages[0]||request;
  const params={...body.params};
  delete params.snapshot;
  run({...body,params});
}
$("search").oninput=list;
$("scope").onsubmit=e=>e.preventDefault();
for(const b of $("switch").children)b.onclick=()=>switchTo(b.dataset.mode);
$("reset").onclick=()=>select(item);
$("example").onclick=()=>{
  reset({params:pages[0]?.params||request?.params||selectedScope,transform:example()});$("spec").focus();
};
$("run").onclick=()=>{
  try{
    const value=JSON.parse($("spec").value);
    run(value);
  }catch{$("status").textContent=uiText("JSON 格式有误，保留上次查询结果。");}
};
async function loadCatalog(){
try{
  const catalog=await listDatasets(lifetime);
  if(lifetime?.aborted)return;
  items=catalog.datasets.filter(d=>d.kind!=="document");
  for(const d of items)if(!Object.hasOwn(sources,d.source)){
    sources[d.source]=[d.source,uiText("已登记的扩展数据源。")];
  }
  const name=origin.get("dataset");
  const initial=items.find(d=>d.name===(name??"client_totals"));
  if(initial)await select(initial);
  else{
    list();firstMode=null;
    $("title").textContent=uiText("找不到这个数据集");
    $("source").textContent=name||uiText("未指定数据集");
    $("status").textContent=uiText("数据集可能已移除或更名。请选择左侧数据集，或返回数据目录。");
    $("refresh").onclick=loadCatalog;
    for(const id of ["actions","edit"])$(id).hidden=true;
  }
  // A selected dataset can sit far below the fold. Scroll only the list, never the shell.
  const listNode=$("list"),selected=listNode.querySelector("[aria-current]");
  if(selected)requestAnimationFrame(()=>{
    if(!selected.isConnected)return;
    const delta=selected.getBoundingClientRect().top-listNode.getBoundingClientRect().top;
    if(delta<0||delta+selected.offsetHeight>listNode.clientHeight)
      listNode.scrollTop+=delta-(listNode.clientHeight-selected.offsetHeight)/2;
  });
}catch(e){
  $("status").textContent=e.message;
  $("title").textContent=uiText("无法加载目录");
  $("refresh").onclick=loadCatalog;
}
}
await loadCatalog();

$("deriveForm").onsubmit=e=>{
  e.preventDefault();
  try{
    if(!current||$("derive").hidden)return;
    const config=readConfig(),name=$("alias").value,title=$("derivedTitle").value.trim();
    const params={...request.params},transform={...request.transform};
    for(const key of ["limit","offset","snapshot"]){delete params[key];delete transform[key];}
    if(config.datasets.some(d=>d.name===name))throw Error(uiText("名称已存在，请换一个标识。"));
    config.datasets.push({name,title,params,transform,dataset:item.name,method:"query"});
    const label=current.fields.find(f=>f.type==="string"&&["name","actor","day","month","agent","model","skill","tool"].includes(f.name))?.name??current.fields.find(f=>f.type==="string")?.name;
    const value=current.fields.find(f=>isNumeric(f)&&["total","sessions","calls","tokens","bytes","children","reads"].includes(f.name))?.name??current.fields.find(isNumeric)?.name;
    const method=$("method").value;
    if(["table","query"].includes(method)){
      config.boards.push({from:name,title,view:method==="query"&&label&&value?"bars":"table",label,value});
    }else{
      const output=name+"_result";
      (config.transformations??=[]).push({name:output,method,version:1,from:name});
      config.boards.push({title,from:output,view:{handoffs:"handoff",affinity:"matrix",relations:"graph",waits:"interval",reflect:"document"}[method]});
    }
    saveConfig(config);
    const a=make("a",uiText("打开看板 · ")+title);
    a.href="apollo.html?view=protection&tab=boards&board="+(config.boards.length-1);
    $("saved").replaceChildren(a);
  }catch(err){$("saved").textContent=err.message;}
};
}
