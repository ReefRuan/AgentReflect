import {uiText,english} from "./locale.js";
const compact=new Intl.NumberFormat("en-US",{notation:"compact",maximumFractionDigits:2});
export const short=n=>english&&n!=null?compact.format(n):n==null?uiText("未提供"):n>=1e8?(n/1e8).toFixed(2)+" 亿":n>=1e4?(n/1e4).toFixed(1)+" 万":n.toLocaleString("zh-CN");
export function size(n){
  if(n==null)return uiText("未读取");
  const k=Math.min(4,Math.floor(Math.log2(Math.max(1,n))/10));
  return (n/1024**k).toFixed(k?2:0)+" "+["B","KiB","MiB","GiB","TiB"][k];
}

// Independent, duration-weighted samples. Text and turn windows need not match.
export function outputSpeed(rate){
  const parts=[];
  function add(label,count,unit,tokens,ms,note){
    if(!count||!(ms>0)||!(tokens>0))return;
    const tps=1000*tokens/ms;
    const number=tps<.05?"<0.1":tps.toFixed(1);
    const detail=label+" "+number+" tok/s · "+count.toLocaleString()+unit+" · "+
      tokens.toLocaleString()+" Token ÷ "+(ms/1000).toFixed(3)+uiText(" 秒。")+note;
    parts.push({label,number,detail});
  }
  add(uiText("正文"),rate?.messages,uiText(" 条消息"),rate?.textOutput,rate?.textMs,
    uiText("正文速度为估算值。仅计持续至少 1 秒的助手正文，排除消息间隔。消息内停顿仍计时。"));
  add(uiText("整轮"),rate?.turns,uiText(" 轮"),rate?.output,rate?.elapsedMs,
    uiText("包含工具执行和等待，仅计有完整用量和计时的轮次。"));
  if(!parts.length)return null;
  return {parts,detail:uiText("近 24 小时，按耗时加权。\n")+parts.map(p=>p.detail).join("\n")+(rate.tailOnly?uiText("\n部分大文件仅读取末尾 256 MiB，可能未覆盖全天。"):"")};
}
