import {uiText,uiHTML} from "./locale.js";
import {enableTrace,queryTrace} from "./dataset-client.js";

// Static development controls. Runtime data is attached through textContent below.
enableTrace();
document.head.insertAdjacentHTML("beforeend",'<link rel="stylesheet" href="query-trace.css">');
document.querySelector("#dataKind").insertAdjacentHTML("afterend",`<div class="queryLinks"><button id="openTrace" aria-haspopup="dialog">${uiHTML("查询记录")}</button><a href="datasets.html">${uiHTML("数据接口")}</a></div>`);
document.body.insertAdjacentHTML("beforeend",`<dialog id="queryTrace" aria-labelledby="traceTitle">
  <div class="traceTop"><h2 id="traceTitle">${uiHTML("看板查询记录")}</h2><form method="dialog"><button autofocus>${uiHTML("关闭")}</button></form></div>
  <p>${uiHTML("本页最近 16 次读取，刷新后清空。点击表名按默认范围重新查询。")}</p>
  <div class="traceList"></div>
</dialog>`);

const dialog=document.querySelector("#queryTrace");
const list=dialog.querySelector(".traceList");
function node(tag,text){
  const out=document.createElement(tag);
  out.textContent=text;
  return out;
}
const names={directory:uiText("项目目录"),analytics:uiText("客户端历史"),projects:uiText("项目与会话"),team:uiText("任务与交互"),protection:uiText("数据保护")};
document.querySelector("#openTrace").onclick=()=>{
  const entries=queryTrace();
  list.replaceChildren();
  if(!entries.length)list.append(node("p",uiText("暂无已完成的查询。")));
  for(const {name,frames,at,status,ms,version} of entries){
    const group=document.createElement("section");
    const summary=document.createElement("div");
    summary.append(node("time",new Date(at).toLocaleTimeString("zh-CN",{hour12:false})),
      node("strong",names[name]||name),node("code",name),node("span",ms+" ms"),
      node("code",version?"#"+version:"—"),node("b",status===202?uiText("索引中"):status));
    if(status!==200)summary.lastChild.className="warn";
    group.append(summary);
    for(const {table,rows,fields} of frames){
      const link=node("a",table);
      link.append(node("span",rows+uiText(" 行 · ")+fields+uiText(" 列")));
      link.href="datasets.html?dataset="+encodeURIComponent(table);
      group.append(link);
    }
    list.append(group);
  }
  list.scrollTop=0;
  dialog.showModal();
};
