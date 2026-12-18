import {uiText,english} from "./locale.js";
// A page-local selection. Never persist transcripts or silently grant access.
export function references({h,box,button,label},open,copy,run){
  const selected=new Map(),drafts=[];
  const kinds=["决策","约束","偏好","否决","待办"];
  const toggle=button("",show,"rfButton rfCollection");
  const panel=box("rfCollectionPanel");
  const reset=()=>{
    selected.clear();drafts.length=0;panel.replaceChildren();panel.hidden=true;sync();
  };
  function sync(){
    toggle.textContent=uiText("引用清单 · ")+selected.size;
    toggle.setAttribute("aria-expanded",String(!panel.hidden));
    for(const b of toggle.getRootNode().querySelectorAll(".rfPin")){
      const n=drafts.filter(d=>d.refs.includes(b.dataset.ref)).length;
      b.textContent=selected.has(b.dataset.ref)?uiText("移出清单"):uiText("加入清单");
      b.title=n?uiText("移出后会一并移除关联的 ")+n+uiText(" 条记忆候选"):b.textContent;
      b.setAttribute("aria-pressed",String(selected.has(b.dataset.ref)));
    }
  }
  function remove(ref){
    selected.delete(ref);
    for(let i=drafts.length-1;i>=0;i--)if(drafts[i].refs.includes(ref))drafts.splice(i,1);
    render();
  }
  function referenceLink(ref){
    const link=button(selected.get(ref)||ref,()=>open(ref),"rfLink");
    link.title=ref;return link;
  }
  function pin(ref,title=ref){
    const b=button(selected.has(ref)?uiText("移出清单"):uiText("加入清单"),()=>{
      if(selected.has(ref))return remove(ref);
      selected.set(ref,title);if(panel.hidden)sync();else render();
    },"rfLink rfPin");
    b.dataset.ref=ref;b.setAttribute("aria-pressed",String(selected.has(ref)));
    return b;
  }
  function show(){panel.hidden=!panel.hidden;if(panel.hidden)sync();else render();}
  function render(){
    const refs=[...selected.keys()];
    const intro=box("rfLine",label(uiText("清单只保留在本页，切换视角后清空。复制清单不包含原文，Agent 仍需相应权限。")),
      button(uiText("收起"),show,"rfLink"));
    panel.replaceChildren(intro);
    sync();
    if(!refs.length){panel.append(label(uiText("打开项目、会话、看板、消息或工单修订，点击「加入清单」。")));return;}
    const list=box("rfRefs"),review=box("rfReview");
    const manifest=copy(JSON.stringify({refs},null,2));manifest.textContent=uiText("复制引用清单");manifest.title=uiText("仅复制清单中的引用，不含原文或权限");
    list.append(manifest);
    for(const ref of refs){
      const affected=drafts.filter(d=>d.refs.includes(ref)).length;
      list.append(box("rfLine",referenceLink(ref),button(affected?uiText("一并移除 ")+affected+uiText(" 条候选"):uiText("移除"),()=>remove(ref),"rfLink")));
    }
    const input=h("textarea");input.placeholder=(english?"Paste extracted candidates, e.g. ":"粘贴独立 Agent 提炼的候选，例如 ")+
      JSON.stringify({items:[{kind:uiText("决策"),claim:"…",refs:[refs[0]]}]});
    input.setAttribute("aria-label",uiText("记忆候选 JSON"));
    const status=label("");status.setAttribute("role","status");
    const extract=button(uiText("从用户消息提取候选"),async()=>{
      extract.disabled=true;
      const proposals=[];
      for(const ref of refs.filter(r=>r.startsWith("message."))){
        if(!extract.isConnected)return;
        await run("extract","read",{ref},({message})=>{
          if(message.role!=="user")return;
          for(const sentence of message.text.split(/[。！？\n]+/)){
            const claim=sentence.trim();
            if(claim.length<5||claim.length>240)continue;
            const kind=[["否决",/不要|取消|不需要|否决/],["约束",/必须|只允许|禁止|需要保证/],["偏好",/希望|喜欢|偏好|最好/],
              ["待办",/下一步|之后|待办|接下来/],["决策",/确定|决定|同意|就这么做/]].find(([,pattern])=>pattern.test(claim))?.[0];
            if(kind&&!drafts.concat(proposals).some(d=>d.claim===claim&&d.refs.includes(ref)))
              proposals.push({kind,claim,refs:[ref],confirmed:false});
            if(proposals.length>=40)break;
          }
        });
        if(proposals.length>=40)break;
      }
      if(!extract.isConnected)return;
      if(proposals.length){drafts.push(...proposals);render();}
      else{status.textContent=uiText("未识别到新的候选，可导入 Agent 的提炼结果。");extract.disabled=false;}
    },"rfButton");
    extract.hidden=!refs.some(r=>r.startsWith("message."));
    extract.title=uiText("按关键词筛选所选用户消息首段的原句，每轮至多 40 条，不调用模型。请逐条核对。");
    const imported=button(uiText("导入候选"),()=>{
      try{
        const {items}=JSON.parse(input.value);
        if(!Array.isArray(items)||!items.length||items.length>100||!items.every(x=>x&&(kinds.includes(x.kind)||kinds.map(uiText).includes(x.kind))&&
          typeof x.claim==="string"&&x.claim.trim()&&Array.isArray(x.refs)&&x.refs.length&&x.refs.every(r=>selected.has(r))))throw Error();
        for(const {kind,claim,refs} of items)drafts.push({kind:kinds.find(k=>k===kind||uiText(k)===kind),claim,refs:[...new Set(refs)],confirmed:false});
        render();
      }catch{status.textContent=uiText("请检查 JSON 格式和类别。每条候选至少要有一个引用，且引用都在清单中。");}
    },"rfButton");
    const exportArea=box("rfLine");
    const refresh=()=>{
      const items=drafts.filter(d=>d.confirmed).map(({kind,claim,refs})=>({kind,claim,refs}));
      exportArea.replaceChildren(label(uiText("已确认 ")+items.length+" / "+drafts.length));
      if(items.length){
        const out=copy(JSON.stringify({items},null,2));out.textContent=uiText("复制已确认记忆");out.title=uiText("包含已确认内容和引用");
        exportArea.append(out);
      }
    };
    const paste=h("details","rfImport",h("summary","",uiText("导入独立 Agent 的候选")),input,imported);
    review.append(h("strong","",uiText("独立记忆复核")),label(kinds.map(uiText).join(english?", ":"、")+uiText(" · 确认后可复制，不会自动保存到客户端")),extract);
    if(!extract.hidden)review.append(label(uiText("按关键词从每条用户消息开头摘取原句，最多 40 条。请逐条核对。")));
    review.append(paste,status,exportArea);
    for(const draft of drafts){
      const edit=h("textarea");edit.value=draft.claim;edit.setAttribute("aria-label",uiText("修订候选"));
      const check=h("input");check.type="checkbox";check.checked=draft.confirmed;
      check.onchange=()=>{draft.confirmed=check.checked;refresh();};
      edit.oninput=()=>{draft.claim=edit.value.trim();check.disabled=!draft.claim;check.checked=false;check.onchange();};
      review.append(box("rfDraft",box("rfLine",h("strong","",uiText(draft.kind)),h("label","",check,uiText(" 确认")),
        button(uiText("舍弃"),()=>{drafts.splice(drafts.indexOf(draft),1);render();},"rfLink")),edit,
        ...draft.refs.map(ref=>referenceLink(ref))));
    }
    refresh();panel.append(box("rfPair",list,review));
  }
  reset();return {toggle,panel,pin,reset,get hasSelection(){return selected.size>0;}};
}
