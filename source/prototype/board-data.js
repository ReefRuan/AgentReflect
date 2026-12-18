import {uiText} from "./locale.js";
import {bindDatasets} from "./board-datasets.js";
import {sourceDescription} from "./source-mode.js";
// Keep the rendered response with its panel. Never resolve a panel by "last request".
// Only the visible page of rows is mounted, and the dialog is released on close.
import {lineageView,sourceURL} from "./lineage.js";

function element(tag,text,cls){
  const node=document.createElement(tag);
  if(text!=null)node.textContent=text;
  if(cls)node.className=cls;
  return node;
}
function action(text,run){
  const button=element("button",text);
  button.type="button";button.onclick=run;
  return button;
}

export function dataButton(getPanel,owner){
  if(owner)bindDatasets(owner,getPanel);
  const button=action(uiText("数据与血缘"),()=>inspectPanel(getPanel()));
  button.className="panelData";
  button.setAttribute("aria-haspopup","dialog");
  return button;
}

// View filters only slice the response. No extra request or materialized table.
export function inputs(response,names,params={},where={}){
  return names.map(name=>{
    const frame=response?.frames?.[name];
    return {name,frame,meta:response?.meta,params,where:where[name]||{}};
  });
}

export function inspectPanel({title,tables:allTables,note,focus},{sources=false}={}){
  let tables=allTables;
  const dialog=element("dialog",null,"lineDialog boardRead");
  dialog.setAttribute("aria-label",title+uiText(" · 数据与血缘"));
  const header=element("div"),tabs=element("div",null,"readTabs"),body=element("section");
  header.append(element("h2",title+uiText(" · 数据与血缘")),action(uiText("关闭"),()=>dialog.close()));
  dialog.append(header);
  if(focus){
    const summary=element("div",null,"readFocus");
    const point=action(focus.label,()=>choose(true)),range=action(uiText("看板范围"),()=>choose(false));
    const value=element("strong",focus.value),description=element("span",focus.description);
    function choose(selected){
      point.setAttribute("aria-pressed",String(selected));
      range.setAttribute("aria-pressed",String(!selected));
      value.hidden=description.hidden=!selected;
      load(selected?focus.tables:allTables);
    }
    summary.append(point,range,value,description);
    dialog.append(summary);
    choose(true);
  }else load(allTables);
  if(note)dialog.append(element("p",note));
  dialog.append(tabs,body);
  dialog.onclose=()=>dialog.remove();
  document.body.append(dialog);
  function present(index){
    [...tabs.children].forEach((b,i)=>b.setAttribute("aria-pressed",String(i===index)));
    const {name,frame,meta,params,where}=tables[index];
    body.replaceChildren();
    if(!frame){body.append(element("p",uiText("尚未读取这张表。")));return;}
    const predicates=Object.entries(where);
    const matches=(row,[field,value])=>field==="fromDay"?row.day!=null&&row.day>=value:
      field==="toDay"?row.day!=null&&row.day<=value:field==="readable"?["ready","partial"].includes(row.state):row[field]===value;
    const rows=predicates.length?frame.rows.filter(r=>predicates.every(p=>matches(r,p))):frame.rows;
    const exact=where.fromDay&&where.fromDay===where.toDay;
    const filter=predicates.map(([k,v])=>{
      if(k==="fromDay")return (exact?"day = ":"day ≥ ")+v;
      if(k==="toDay")return exact?"":"day ≤ "+v;
      if(k==="readable")return uiText("可读来源");
      return k+" = "+v;
    }).filter(Boolean).join("　");
    const line=element("div",null,"readTools"),open=element("a",uiText("在数据接口中重新查询"));
    open.href=sourceURL(name,params,where);
    const info=element("span",rows.length.toLocaleString("zh-CN")+uiText(" 行 · ")+frame.fields.length+uiText(" 列")+
      (filter?"　"+filter:""));
    line.append(info,open);
    const wrap=element("div",null,"readRows"),table=element("table"),head=table.createTHead().insertRow();
    for(const f of frame.fields)head.append(element("th",f.name));
    const list=table.createTBody();
    const controls=element("div",null,"readTools"),page=element("span");
    const size=40,last=Math.max(0,Math.ceil(rows.length/size)-1);
    let offset=0;
    const prev=action(uiText("上一页"),()=>draw(offset-1)),next=action(uiText("下一页"),()=>draw(offset+1));
    function draw(i){
      offset=i;prev.disabled=!i;next.disabled=i>=last;
      page.textContent=(i+1)+" / "+(last+1);
      list.replaceChildren();
      for(const row of rows.slice(i*size,(i+1)*size)){
        const tr=list.insertRow();
        for(const f of frame.fields){
          const v=row[f.name],cell=tr.insertCell();
          cell.textContent=v==null?"—":String(v);
          if(v==null)cell.title=uiText("未提供");
        }
      }
      wrap.scrollTop=0;
    }
    controls.append(prev,page,next);
    draw(0);
    wrap.append(rows.length?table:element("p",uiText("该范围没有记录。")));
    if(sources)sourceDescription(name,body);
    body.append(line,wrap);
    if(last)body.append(controls);
    const trace=lineageView(meta,meta?.lineage?.frames?.[name]?name:undefined);
    if(filter){
      const item=element("li");
      item.append(element("code",uiText("看板筛选")),element("span",filter+"　·　"+frame.rows.length+uiText(" 行 → ")+rows.length+uiText(" 行")));
      trace.querySelector("ol")?.append(item);
    }
    body.append(element("h3",uiText("计算血缘")),trace);
    const coverage=element("details");
    coverage.append(element("summary",uiText("覆盖范围与缺失记录")),element("pre",JSON.stringify(frame.coverage||{},null,2)));
    body.append(coverage,element("p",uiText("表格和计算步骤来自同一次查询。重新查询会读取最新数据，各来源的更新时间可能不同。")));
  }
  function load(entries){
    tables=entries;
    tabs.replaceChildren(...tables.map(({name},i)=>action(name,()=>present(i))));
    if(tables.length)present(0);else body.replaceChildren(element("p",uiText("此看板暂无可查看的数据表。")));
  }
  dialog.showModal();
}
