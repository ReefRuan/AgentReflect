import {uiText} from "./locale.js";
import {historyClients} from "./client-names.js";
import {bindDatasets} from "./board-datasets.js";
import {inputs} from "./board-data.js";
import {volume} from "./observations.js";
import {inside} from "./overview-filter.js";
import {short} from "./usage-format.js";

const fmt=n=>n.toLocaleString("zh-CN");
const percent=ratio=>ratio>0&&ratio<.001?"<0.1%":(ratio*100).toFixed(1)+"%";
const clients={codex:"Codex",dsh:"DSH"};
const empty=()=>({tokens:null,known:0,main:0,children:0,sessions:0});
function add(sum,row){
  sum.main+=row.main;
  sum.children+=row.children;
  sum.sessions+=row.main+row.children;
  sum.known+=row.known;
  if(row.known&&row.tokens!=null)sum.tokens=(sum.tokens??0)+row.tokens;
}

// Rows are already attributed and deduplicated by the directory. No project-by-project reads.
export function summarizeProjects(projects,rows,{agent,range}){
  const names=new Map(projects.filter(p=>!p.missing).map(p=>[p.id,p.name]));
  const grouped=new Map(),total=empty();
  let undated=0;
  for(const row of rows){
    if(!names.has(row.project)||(agent&&agent!==row.agent)||!(row.main+row.children))continue;
    if(range&&!row.day)undated+=row.main+row.children;
    if(!inside(row.day,range))continue;
    if(!grouped.has(row.project))grouped.set(row.project,{...empty(),id:row.project,name:names.get(row.project),agents:new Map()});
    const group=grouped.get(row.project);
    if(!group.agents.has(row.agent))group.agents.set(row.agent,empty());
    add(group.agents.get(row.agent),row);
    add(group,row);
    add(total,row);
  }
  const items=[...grouped.values()];
  for(const item of items)item.coverage=item.known/item.sessions;
  return {items,total,undated};
}

export function projectUsage(ui,{picker,projects,directoryRead,selection,filters,signal,state,volumeState,retry}){
  const {h,box,button,link,label,board,projectURL,sessionURL}=ui;
  const {agent,range}=filters;
  const frame=directoryRead?.frames.project_usage;
  const title=uiText("项目用量");
  const heading=box("utilities",h("h3","",title));
  const panel=h("section","projectShelf",box("line",heading,box("utilities",picker,link(uiText("项目目录"),board("projects")))));
  const where={...range,...(agent?{agent}:{})};
  const note=uiText("按创建日筛选，累计整段会话的已记录 Token。Codex 统计未归档会话，DSH 按项目工作目录匹配。");
  const read=(scope={})=>({title,tables:frame?inputs(directoryRead,["project_usage"],{},{project_usage:{...where,...scope}}):[],
    note:frame?note:uiText("当前服务未提供项目用量数据。")});
  const result={panel,read};
  if(historyClients[agent]){
    panel.append(label(historyClients[agent]+uiText(" 暂仅提供本机会话汇总，未接入项目用量。")));
    return result;
  }
  if(agent==="cursor"){
    panel.append(label(uiText("Cursor 暂无可靠的项目归属。切换 Agent 可查看其他来源。")));
    return result;
  }
  if(!frame){
    panel.append(box("line usageEmpty",label(directoryRead?uiText("当前服务未提供项目用量，请更新本机服务。"):uiText("项目目录暂不可用。")),button(uiText("重新读取"),retry)));
    return result;
  }
  const {items,total,undated}=summarizeProjects(projects,frame.rows,filters);
  const dsh=agent==="codex"?null:frame.coverage?.dsh;
  if(agent==="dsh"&&(dsh==="loading"||dsh==="missing")&&!items.length){
    panel.append(box("line usageEmpty",label(dsh==="loading"?uiText("正在建立 DSH 项目索引。"):uiText("DSH 项目数据暂不可用。")),button(uiText("重新读取"),retry)));
    return result;
  }
  const status={missing:uiText("DSH 未接入"),loading:uiText("DSH 索引生成中"),partial:uiText("DSH 仅有部分记录")}[dsh];
  const warnings=[status,!agent?uiText("Cursor 暂无项目归属"):null,
    frame.coverage?.missing_projects?fmt(frame.coverage.missing_projects)+uiText(" 个目录不可用"):null,
    undated?fmt(undated)+uiText(" 条缺少创建日期"):null].filter(Boolean);
  const summary=label(fmt(items.length)+uiText(" 个项目 · ")+fmt(total.sessions)+uiText(" 条会话")+(total.tokens==null?"":uiText(" · 已记录 ")+short(total.tokens)+" Token"));
  summary.title=fmt(total.known)+" / "+fmt(total.sessions)+uiText(" 条会话有 Token 记录")+(total.tokens==null?"":" · "+fmt(total.tokens)+" Token");
  heading.append(summary);
  if(!items.length){
    panel.append(box("line usageEmpty",label([uiText("当前范围内没有可归属到项目的会话"),...warnings].join(" · ")),
      dsh==="loading"?button(uiText("重新读取"),retry):null));
    return result;
  }
  const max=items.reduce((v,item)=>Math.max(v,item.tokens??0),0);
  const head=h("tr"),body=h("tbody");
  const table=h("table","usageTable",h("thead","",head),body);
  table.setAttribute("aria-label",uiText("按项目比较 Token 与会话数量"));
  const columns=[["name",uiText("项目")],["tokens",uiText("已记录 Token")],["share",uiText("占比")],["sessions",uiText("Agent · 会话数")],
    ["main",uiText("主会话")],["children",uiText("子 Agent")],["coverage",uiText("有 Token 记录")]];
  const buttons=new Map();
  if(!columns.some(([key])=>key===state.sort&&key!=="share")){
    state.sort="tokens";state.desc=true;
  }
  for(const [key,text] of columns){
    const cell=h("th","",text);
    cell.scope="col";
    if(key==="share")cell.title=uiText("当前项目占筛选范围内所有项目已记录 Token 的比例");
    else{
      const trigger=button(text,()=>{
        state.desc=state.sort===key?!state.desc:key!=="name";
        state.sort=key;
        paint();
      },"usageSort");
      trigger.dataset.sort=key;
      if(key==="coverage")trigger.title=uiText("有 Token 记录的会话数 / 会话总数，按比例排序");
      cell.replaceChildren(trigger);
      buttons.set(key,cell);
    }
    head.append(cell);
  }
  const more=button("",()=>{
    state.all=!state.all;
    paint();
    if(!state.all)panel.scrollIntoView({block:"nearest"});
  },"usageMore");
  const foot=box("usageFoot",label([agent==="codex"?uiText("Codex 未归档"):agent==="dsh"?uiText("按工作目录匹配"):uiText("Codex 未归档 · DSH 按工作目录匹配"),
    range?uiText("按创建日筛选，累计整段会话用量"):null,...warnings].filter(Boolean).join(" · ")),dsh==="loading"?button(uiText("重新读取"),retry):null,more);
  const limit=6;
  const expanded=new Set(state.expanded||[]);
  function cells(item,meter,agents){
    const share=total.tokens&&item.tokens!=null?percent(item.tokens/total.tokens):"—";
    const coverage=h("td","usageKnown",fmt(item.known),h("span",""," / "+fmt(item.sessions)));
    coverage.title=fmt(item.sessions)+uiText(" 条会话中，")+fmt(item.known)+uiText(" 条有 Token 记录");
    return [h("td","",meter),h("td","",share),h("td","",agents),h("td","",fmt(item.main)),h("td","",fmt(item.children)),coverage];
  }
  function detailRows(item,agents){
    return agents.map(([id,counts])=>{
      const name=h("th","usageClientName",clients[id]||id);
      name.scope="row";name.dataset.client=id;
      const tokens=counts.tokens==null?uiText("未提供"):fmt(counts.tokens);
      const row=h("tr","usageDetail",name,cells(counts,tokens,fmt(counts.sessions)+uiText(" 条会话")));
      bindDatasets(row,()=>read({project:item.id,agent:id}));
      return row;
    });
  }
  function paint(){
    for(const [key,cell] of buttons)cell.setAttribute("aria-sort",key!==state.sort?"none":state.desc?"descending":"ascending");
    items.sort((a,b)=>{
      const x=a[state.sort],y=b[state.sort];
      if((x==null)!==(y==null))return x==null?1:-1;
      const delta=state.sort==="name"?x.localeCompare(y,"zh-CN"):(x??0)-(y??0);
      return (state.desc?-delta:delta)||b.sessions-a.sessions||a.name.localeCompare(b.name,"zh-CN");
    });
    body.replaceChildren();
    for(const [index,item] of items.slice(0,state.all?items.length:limit).entries()){
      const project=link(item.name,agent==="dsh"?board("team",{project:item.id,panel:"collaboration",client:"dsh"}):projectURL(item.id),"usageProject clip");
      project.title=item.name;
      const track=box("usageTrack");
      track.setAttribute("aria-hidden","true");
      const agents=[...item.agents].sort(([a],[b])=>a.localeCompare(b));
      const details=agents.length>1?detailRows(item,agents):[];
      const split=details.length?button([],()=>{
        if(expanded.has(item.id))expanded.delete(item.id);
        else expanded.add(item.id);
        state.expanded=[...expanded];
        toggle();
      },"usageAgents"):box("usageAgents");
      function toggle(){
        const open=expanded.has(item.id);
        split.setAttribute("aria-expanded",String(open));
        split.setAttribute("aria-label",(open?uiText("收起"):uiText("展开"))+item.name+uiText(" 的 Agent 用量明细，共 ")+fmt(item.sessions)+uiText(" 条会话"));
        if(open)row.after(...details);
        else for(const detail of details)detail.remove();
      }
      for(const [id,counts] of agents){
        const label=clients[id]||id;
        const chip=h("span","usageClient",label," ",h("b","",fmt(counts.sessions)));
        chip.dataset.client=id;
        chip.title=label+" · "+fmt(counts.main)+uiText(" 条主会话 · ")+fmt(counts.children)+uiText(" 个子 Agent · ")+
          (counts.tokens==null?uiText("未提供 Token"):fmt(counts.tokens)+" Token")+" · "+fmt(counts.known)+" / "+fmt(counts.sessions)+uiText(" 条会话有 Token 记录");
        chip.setAttribute("aria-label",chip.title);
        split.append(chip);
        if(counts.tokens){
          const bar=h("i");bar.dataset.client=id;bar.style.width=100*counts.tokens/max+"%";
          track.append(bar);
        }
      }
      const value=h("strong","",short(item.tokens));
      value.title=item.tokens==null?uiText("无用量记录"):fmt(item.tokens)+" Token";
      const meter=box("usageMeter",item.tokens==null?null:track,value);
      const name=h("th","",box("usageName",h("span","usageIndex",String(index+1).padStart(2,"0")),project));
      name.scope="row";
      const row=h("tr","",name,cells(item,meter,split));
      bindDatasets(row,()=>read({project:item.id}));
      body.append(row);
      if(details.length)toggle();
    }
    more.hidden=items.length<=limit;
    more.setAttribute("aria-expanded",String(!!state.all));
    more.textContent=state.all?uiText("收起"):uiText("查看全部 ")+fmt(items.length)+uiText(" 个项目");
  }
  paint();
  panel.append(box("usageScroll",table),foot);
  if(!agent||agent==="codex"){
    const available=selection.projects.filter(p=>!p.missing&&p.rows.length);
    if(available.length)panel.append(volume(ui,available,sessionURL,signal,volumeState,range).details);
  }
  return result;
}
