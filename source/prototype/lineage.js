import {uiText} from "./locale.js";
function node(tag,text){
  const n=document.createElement(tag);
  n.textContent=text??"";
  return n;
}
export function lineageView(meta,frame){
  const view=node("div"),line=meta?.lineage;
  view.className="lineage";
  if(!line){view.append(node("p",uiText("这份响应没有血缘记录，请检查服务版本。")));return view;}
  const title=node("strong",frame||line.dataset);
  const code=node("code",uiText("结果快照  ")+meta.snapshot);
  const metric=metricRule(frame||line.dataset);
  const steps=node("ol");
  for(const step of (frame?line.frames[frame]:line.steps)||[]){
    const li=node("li");
    li.append(node("code",step.op),node("span",step.label+(step.output_rows!=null?" · "+step.output_rows.toLocaleString("zh-CN")+uiText(" 行"):"")));
    steps.append(li);
  }
  const details=node("details");
  details.append(node("summary",uiText("查看转换参数与指纹")),node("pre",JSON.stringify(frame?{source:line.source,source_snapshot:line.source_snapshot,steps:line.frames[frame]}:line,null,2)));
  view.append(title,code,steps);
  if(metric)view.append(node("p",metric));
  view.append(details);
  return view;
}

// Carry only known navigation and period controls. Never serialize an arbitrary query.
export function sourceURL(name,params={},where={}){
  const url=new URLSearchParams({dataset:name,mode:"lineage"});
  for(const key of ["project","session","agent","archived","delegated","task","usage"]){
    const value=params[key];
    if(value)url.set(key,value);
  }
  if(where.readable)url.set("readable","1");
  if(where.project)url.set("project",where.project);
  if(where.agent)url.set("agent",where.agent);
  for(const key of ["period","kind","weekday","hour","month"]){
    if(where[key]!=null)url.set(key,where[key]);
  }
  if(where.fromDay&&where.toDay){
    url.set("fromDay",where.fromDay);
    url.set("toDay",where.toDay);
  }
  return "datasets.html?"+url;
}

// Keep only server-redacted derivation metadata. Debug timings stay opt-in.
export function installLineage(){
  const recent=new Map(),dialog=node("dialog"),top=node("div"),select=node("select"),close=node("button",uiText("关闭")),content=node("div");
  dialog.className="lineDialog";dialog.setAttribute("aria-label",uiText("近期查询血缘"));
  select.setAttribute("aria-label",uiText("选择本页读取"));
  top.append(select,close);
  dialog.append(top,content,node("p",uiText("只保留当前页面最近 64 项查询，刷新后清空。来源之间没有共同快照，打开数据集会重新查询。")));
  document.body.append(dialog);
  function show(){
    const key=select.value,entry=recent.get(key);
    if(!entry)return;
    const {meta,frame,scope}=entry;
    content.replaceChildren(lineageView(meta,frame));
    if(frame){
      const a=node("a",uiText("在数据接口中重新查询"));
      a.href=sourceURL(frame,scope);
      content.append(a);
    }
  }
  function options(frames){
    const keys=Array.from(recent.keys()).reverse();
    const list=frames?[...new Set(frames)].map(frame=>keys.find(key=>recent.get(key).frame===frame)).filter(Boolean):keys;
    select.replaceChildren(...list.map(key=>new Option(key,key)));
    if(!list.length){content.replaceChildren(node("p",uiText("暂无可显示的血缘记录。")));return;}
    show();
  }
  window.addEventListener("pd:lineage",({detail:{lineage,snapshot,scope}})=>{
    const meta={lineage,snapshot};
    for(const frame of [null,...Object.keys(lineage.frames||{})]){
      const name=(frame||lineage.dataset)+" · "+String(snapshot).slice(0,10);
      recent.delete(name);recent.set(name,{meta,frame,scope});
      if(recent.size>64)recent.delete(recent.keys().next().value);
    }
  });
  window.addEventListener("pd:open-lineage",e=>{options(e.detail);dialog.showModal();});
  select.onchange=show;
  close.onclick=()=>dialog.close();
}

function metricRule(name){
  if(["client_totals","history_totals","daily_totals","daily_activity","monthly_activity","monthly_totals","weekday_activity","weekday_totals"].includes(name))
    return uiText("按北京时间的会话创建日分组。会话总数（sessions）包含没有 Token 记录的会话。有记录的会话（known）按整段会话累计 Token，跨日用量也归到创建日。日期未知的会话只计入总量。");
  if(name==="project_summary")return uiText("Codex 项目统计默认仅计未归档会话，archived=1 时包含已归档会话。跨目录委派计入子 Agent。");
  if(["creation_heatmap","created_activity","project_models"].includes(name))
    return uiText("来自未归档的 Codex 目录。创建时间只能定位会话开始，不能据此计算工作时长。");
  return ({
    project_usage:uiText("按项目、Agent 和北京时间创建日汇总。未归档 Codex 按目录归属，DSH 按工作目录匹配。仅累计有 Token 记录的会话（known）上报的用量。"),
    client_periods:uiText("以快照的北京时间为结束日，向前取 7、14、30 或 90 个自然日。previous 为前一等长窗口的新增，change 为本期减前期。缺日期单列，Token 按会话开始日归组。"),
    session_directory:uiText("项目目录保留主会话与委派记录。父子关系基于明确的上级标识，归档范围跟随当前项目。"),
    wait_intervals:uiText("仅配对明确的等待调用。开始与结束行可能来自同一条记录。重叠无法证明因果关系。"),
    collaboration_events:uiText("工单与关联标识共同定位请求和返回，时间未知时保留空值。"),
    storage_usage:uiText("按来源已识别的文件或数据库记录计字节。Cursor 共享数据库只统计对话相关内容。"),
    team_events:uiText("一行对应一次工单修订。按工单和修订号排序，同秒写入可区分顺序，无法判断操作耗时。"),
    workstations:uiText("Codex 按项目索引归属，DSH 按工作目录精确匹配。未读到 Skill 或调用记录时保留未知。"),
    skill_usage:uiText("按会话和 Skill 汇总有证据的读取，不推断实际掌握或生效。"),
    lifecycle:uiText("首次与末次记录之差包含空闲，不能视为执行时间。"),
    protection_versions:uiText("快照清单与最近校验标记分列，清单存在本身无法证明能成功恢复。")
  })[name];
}
