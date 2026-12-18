import {uiText} from "./locale.js";
// History-only clients participate in the overview, without implying backup or project support.
export const historyClients={workbuddy:"WorkBuddy",kimi:"Kimi"};
export const agentNames={codex:"Codex",dsh:"DSH",cursor:"Cursor",...historyClients};
export const storageNames={ide:uiText("IDE 对话库"),acp:uiText("ACP 数据库及元数据"),cli:uiText("CLI 会话文件"),
  log:uiText("会话日志"),compressed:uiText("压缩日志"),sqlite:uiText("会话数据库"),text:uiText("会话状态文件")};
export function storageKeys(id){
  if(id==="cursor")return ["ide","acp","cli"];
  if(id==="workbuddy")return ["log","sqlite"];
  if(id==="kimi")return ["log","text"];
  return ["log","compressed"];
}
