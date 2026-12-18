import {uiText} from "./locale.js";
import {short,size} from "./usage-format.js";
import {queryProject} from "./project-read.js";

function sum(rows,key){
  let amount=0,known=0,partial=false;
  for(const row of rows){
    if(!Number.isSafeInteger(row[key])||row[key]<0)continue;
    amount+=row[key];known++;
    if(key==="text_chars"&&row.text_partial)partial=true;
  }
  return {value:known?amount:null,known,total:rows.length,complete:known===rows.length&&!partial};
}
const exact=n=>n.toLocaleString("zh-CN");
function amount(stat,format=exact){
  if(!stat.known)return uiText("未提供");
  return (stat.complete?"":uiText("已知 "))+format(stat.value);
}
const coverage=stat=>stat.known+" / "+stat.total+uiText(" 条会话");

// The directory is the scope: archived and out-of-project rows cannot sneak
// back in through the usage index. Character counts are a separate unit.
export function sessionUsage({box,el,btn,note},data,rows){
  const root=rows[0],tokens=sum(rows,"tokens"),logs=sum(rows,"log_bytes");
  const badge=el("span","railUsage");
  const panel=box("railUsagePanel");
  const label=el("span","usageLabel",rows.length>1?uiText("含下级"):uiText("本对话"));
  let text,loading=false;
  const value=el("span","usageValue");
  const calc=btn(uiText("统计正文字符"),measure,"usageCalc");
  const textRow=box("usageText");
  const pair=(name,val)=>box("usagePair",el("span","",name),el("b","",val));
  badge.append(label,value);
  function paint(){
    if(tokens.known&&!text?.complete||tokens.complete){
      value.textContent=amount(tokens,short)+" Token";
      if(!tokens.complete)value.append(el("span","usageMissing"," · "+tokens.known+"/"+tokens.total));
      badge.title=amount(tokens)+" Token · "+coverage(tokens)+uiText(" 有记录");
    }else if(text?.known){
      value.textContent=amount(text,short)+uiText(" 正文字符");
      badge.title=amount(text)+uiText(" 字符 · ")+coverage(text)+uiText(" 可读")+
        (tokens.known?uiText(" · 已知 ")+exact(tokens.value)+uiText(" Token，覆盖 ")+coverage(tokens):"");
    }else{
      value.textContent=logs.known?uiText("日志 ")+amount(logs,size):uiText("用量未知");
      badge.title=uiText("未提供 Token · 日志包含工具记录等内容");
    }
    if(text){
      textRow.replaceChildren(pair(uiText("正文字符"),amount(text)));
      if(!text.complete)textRow.append(note(coverage(text)+uiText(" 有可读正文，统计不完整")));
      textRow.append(note(uiText("仅统计用户与 Agent 消息，不含工具输出。")));
    }
  }
  panel.append(pair(uiText("累计 Token"),amount(tokens)));
  if(rows.length>1){
    const own=sum([root],"tokens"),subs=sum(rows.slice(1),"tokens");
    if(tokens.complete&&tokens.value){
      const bar=box("usageSplit",el("i"));
      bar.firstChild.style.width=100*own.value/tokens.value+"%";
      bar.setAttribute("aria-hidden","true");
      panel.append(bar);
    }
    panel.append(pair(uiText("主对话"),amount(own)),pair(uiText("下级合计"),amount(subs)));
  }
  if(!tokens.complete)panel.append(note(coverage(tokens)+uiText(" 有 Token 记录")));
  panel.append(pair(uiText("日志大小"),amount(logs,size)),textRow);
  if(logs.known&&!logs.complete)panel.append(note(coverage(logs)+uiText(" 可读取文件大小")));
  if(logs.known){
    textRow.append(calc);
    calc.title=uiText("按本对话及下级的用户与 Agent 消息统计，不计工具日志");
  }
  async function measure(){
    if(loading||text||!logs.known)return;
    loading=true;calc.disabled=true;calc.textContent=uiText("正在统计正文…");
    try{
      const {data:result}=await queryProject({usage:1,measure:root.id,project:data.project,
        include:"session_directory",...(data.sessions.some(r=>r.archived)?{archived:1}:{})});
      const fresh=new Map(result.sessions.map(r=>[r.id,r]));
      const measured=rows.map(r=>fresh.get(r.id));
      if(measured.some((m,i)=>!m||m.parent!==rows[i].parent))throw Error();
      text=sum(measured,"text_chars");
      paint();
    }catch{
      calc.textContent=uiText("统计失败，重新读取");calc.disabled=false;
    }finally{loading=false;}
  }
  paint();
  return {badge,panel,fillMissing:()=>{if(!tokens.complete)measure();}};
}
