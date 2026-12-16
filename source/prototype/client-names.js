// History-only clients participate in the overview, without implying backup or project support.
export const historyClients={workbuddy:"WorkBuddy",kimi:"Kimi"};
export const agentNames={codex:"Codex",dsh:"DSH",cursor:"Cursor",...historyClients};
export const storageNames={ide:"IDE 对话库",acp:"ACP 数据库及元数据",cli:"CLI 会话文件",
  log:"会话日志",compressed:"压缩日志",sqlite:"会话数据库",text:"会话状态文件"};
export function storageKeys(id){
  if(id==="cursor")return ["ide","acp","cli"];
  if(id==="workbuddy")return ["log","sqlite"];
  if(id==="kimi")return ["log","text"];
  return ["log","compressed"];
}
