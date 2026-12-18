import {uiText} from "./locale.js";
// Render matched text as text nodes. Index the original characters even when
// normalization folds full-width characters or several spaces into one.
export function highlight(text,term,compact=false){
  const output=document.createDocumentFragment();
  if(!text||!term)return document.createTextNode(text??"");
  function index(value,positions){
    let result="",space=false,offset=0;
    for(const ch of value){
      for(const c of ch.normalize("NFKC").toLowerCase()){
        const blank=/\s/u.test(c);
        if(compact&&(blank||c==="-"||c==="_")||blank&&space)continue;
        space=blank;
        const token=blank?" ":c;
        result+=token;
        if(positions)for(let i=0;i<token.length;i++)positions.push(offset);
      }
      offset+=ch.length;
    }
    return result;
  }
  const positions=[],key=index(term).trim(),source=index(text,positions);
  if(!key)return document.createTextNode(text);
  let cursor=0,limit=0;
  for(let i=source.indexOf(key);i>=0&&limit<100;i=source.indexOf(key,i+key.length)){
    const start=positions[i],last=positions[i+key.length-1];
    if(start<cursor)continue;
    const end=last+(text.codePointAt(last)>0xffff?2:1);
    const mark=document.createElement("mark");
    mark.textContent=text.slice(start,end);
    output.append(text.slice(cursor,start),mark);cursor=end;limit++;
  }
  output.append(text.slice(cursor));
  return output;
}

export function excerpt(row,term){
  const text=row.text||"",chars=Array.from(text);
  const marked=highlight(text,term);
  const match=marked.querySelector?.("mark");
  const before=match?Array.from(match.previousSibling?.textContent||"").length:0;
  const start=Math.max(0,before-44);
  const end=Math.min(chars.length,Math.max(start+134,before+Array.from(match?.textContent||"").length+32));
  const fragment=document.createDocumentFragment();
  if(start||row.excerpt_start)fragment.append("…");
  fragment.append(highlight(chars.slice(start,end).join(""),term));
  if(end<chars.length||row.truncated)fragment.append("…");
  return fragment;
}

export function resultSummary(ui,items,{title,description,choose,history=false}){
  const {h,box,button,label}=ui;
  const section=box("rfEmpty rfSummary",h("h3","",title),label(description));
  if(!items.length)return section;
  // Search pages can be truncated. Only aggregate the visible page.
  const groups=new Map();
  for(const item of items){
    const key=history?item.session_ref:item.agent||item.type;
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(item);
  }
  const groupNames={project:uiText("项目"),session:uiText("会话"),board:uiText("看板")};
  if(history||groups.size>1){
    const rows=box("rfCounts");
    rows.append(h("h4","",history?uiText("本页命中 · 按会话"):uiText("本页结果 · 按类型和客户端")));
    const sorted=[...groups].sort((a,b)=>b[1].length-a[1].length);
    for(const [key,group] of sorted){
      const first=group[0],bar=h("i");
      bar.style.width=100*group.length/items.length+"%";
      const name=history?first.session_title:groupNames[key]||key;
      const row=button([box("rfCountName",h("strong","",name),history?label(first.project_title):null),box("rfMeter",bar),h("b","",group.length)],
        ()=>choose(first),"rfCountRow");
      row.title=uiText("查看本页首条记录 · ")+name;
      rows.append(row);
    }
    section.append(rows);
  }
  return section;
}
