import {uiText} from "./locale.js";
// Project display preferences, not a price feed. Only assign known models.
export const tiers=[
  {label:uiText("高"),shape:"square",models:["gpt-6.3-astra"]},
  {label:uiText("中"),shape:"cut",models:["gpt-6.2-sol"]},
  {label:uiText("低"),shape:"triangle",models:["gpt-6-luna","deepseek-v4.1-flash-1017","deepseek-flash"]}
];
export const unassigned={label:uiText("未定档"),shape:"outline-triangle"};
export const modelName=r=>r.model?.trim()||uiText("模型未知");
export function modelTier(r){
  const id=modelName(r).toLowerCase();
  return tiers.find(t=>t.models.includes(id))||unassigned;
}
export function tierText(r){
  const tier=modelTier(r);
  return tier===unassigned?uiText("价格未定档"):uiText("相对价格 · ")+tier.label;
}
export function tierMark(el,tier,agent){
  const mark=el("i","coSymbol");
  if(agent)mark.dataset.agent=agent;
  mark.dataset.shape=tier.shape;
  mark.setAttribute("aria-hidden","true");
  return mark;
}

export function modelGroups(records){
  const buckets=new Map();
  for(const r of records){
    const key=JSON.stringify([r.agent,modelName(r)]);
    if(!buckets.has(key))buckets.set(key,[]);
    buckets.get(key).push(r);
  }
  return [...buckets.values()].sort((a,b)=>b.length-a.length||modelName(a[0]).localeCompare(modelName(b[0])));
}

// One identity in the project directory and the relationship map.
export function sessionIdentity(el,record,count){
  const client={codex:"Codex",dsh:"DSH",cursor:"Cursor"}[record.agent]||record.agent;
  const title=el("strong","",record.name);
  title.title=record.name;
  const model=el("small","railMeta",tierMark(el,modelTier(record),record.agent),
    el("span","",client+" · "+modelName(record)));
  model.title=client+" · "+modelName(record)+" · "+tierText(record);
  const number=el("b","",String(count));
  number.title=count+uiText(" 条下级记录（含间接下级）");
  number.setAttribute("aria-label",number.title);
  return {title,model,number};
}
