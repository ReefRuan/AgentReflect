import {uiText} from "./locale.js";
// One record per source. An edge needs its own evidence, even when two nodes share a task.
export function observations(data, actions) {
  const nodes=data.sessions, edges=[], events=[];
  for(const {parent,session} of data.delegations){
    if(parent)edges.push({a:parent,b:session,type:"委派",proof:uiText("Codex 父子记录")});
  }
  for(const n of nodes) {
    if(n.updated) events.push({id:n.id,time:n.updated,kind:"更新",title:uiText("最近一次更新")});
    for(const s of n.review?.skills||[]) {
      if(s.time) events.push({id:n.id,time:Date.parse(s.time),kind:"读取",title:s.name,proof:uiText("最近读取 · L")+s.line,skill:s.name});
    }
    const h=data.handoff?.recent[n.id];
    if(h?.time) events.push({id:n.id,time:Date.parse(h.time),kind:"工单",title:(actions[h.action]||h.action)+" · "+h.title,task:h});
  }
  return {nodes,edges,events:ordered(events)};
}

const ordered=rows=>rows.filter(r=>Number.isFinite(r.time)).sort((a,b)=>a.time-b.time);
// Keep overlapping signals. No assignment of intent or quality from the graph shape.
export function patterns(nodes,edges) {
  const patterns=[];
  const links=edges.filter(e=>e.type==="委派");
  const parents=new Set(links.map(e=>e.a));
  const count=links.filter(e=>parents.has(e.b)).length;
  const forks=Array.from(parents).filter(id=>links.filter(e=>e.a===id).length>1).length;
  if(forks) patterns.push([uiText("分支委派"),forks+uiText(" 个来源分别委派了多个子 Agent。仅凭委派无法判断是否并行。"),"map","委派"]);
  if(count) patterns.push([uiText("多层委派"),count+uiText(" 个子 Agent 继续发起委派。"),"map","委派"]);
  if(edges.some(e=>e.type==="评审"&&edges.some(f=>f.type==="返工"&&f.b===e.a&&f.a===e.b)))
    patterns.push([uiText("评审循环"),uiText("同一对话间同时有评审请求和反向返工记录。"),"flow","全部"]);
  const passes=edges.filter(e=>e.type==="交接");
  if(passes.length) patterns.push([uiText("任务交接"),passes.length+uiText(" 条有记录的交接关系。"),"flow","交接"]);
  if(!patterns.length) patterns.push([links.length?uiText("直接委派"):uiText("通用视图"),links.length?uiText("有直接委派，组织模式未定。"):uiText("没有足够的关系记录，仍可查看各对话与能力。"),"map","全部"]);
  return patterns;
}

// Bundled read-only extensions receive scoped summaries, never a connection or write handle.
export const extensions=[
  {
    id:"shared",name:uiText("共同读取"),description:uiText("从两条以上对话读过的 Skill 回到各自证据"),
    group(rows){
      const bySkill=new Map();
      for(const n of rows)for(const s of n.review?.skills||[]){
        if(!bySkill.has(s.name))bySkill.set(s.name,[]);
        bySkill.get(s.name).push({id:n.id,reads:s.reads});
      }
      return [...bySkill].filter(([,hits])=>hits.length>1).sort((a,b)=>b[1].length-a[1].length);
    }
  }
];
