import {observe} from "./observation-client.js";

export function sourceDescription(name,parent){
  const block=document.createElement("section");block.className="methodOrigin";
  block.textContent="正在查找来源说明…";parent.append(block);
  observe("source_info").then(data=>{
    const row=data.items.find(r=>r.dataset===name);
    if(!row)throw Error();
    block.replaceChildren();
    for(const [label,value] of [["可能的文件类别",row.file_kinds?.join("、")],["直接上游",row.inputs?.join("、")||row.source],["处理方法",row.method]]){
      const title=document.createElement("strong"),text=document.createElement("span");
      title.textContent=label;text.textContent=value||"未登记";block.append(title,text);
    }
    block.title="当前登记的处理方法和可能的文件类别。实际计算记录见下方血缘。";
  }).catch(()=>{block.textContent="暂无来源类别说明，仍可核对本次请求的计算记录。";});
}
