import {uiText} from "./locale.js";
// The source key and selected skill are shareable. Scroll and disclosure state
// are per visit, so looking at another source cannot overwrite an older return.
export function preservePath(host, q, active) {
  const targets=()=>Array.from(host.querySelectorAll("[data-target]"));
  const disclosures=()=>Array.from(host.querySelectorAll("details[data-key]"));
  const save=anchor=>{
    const token=crypto.randomUUID();
    const place={open:disclosures().filter(d=>d.open).map(d=>d.dataset.key),
      filters:disclosures().map(d=>[d.dataset.key,d.querySelector(":scope > .branchFilters [aria-pressed=true]")?.dataset.filter]),
      top:window.scrollY,focus:anchor.dataset.target};
    const source=host.querySelector(".wsSource");
    if(source)place.roles={source:source.value,term:host.querySelector(".wsSearch").value};
    const search=host.querySelector(".cvSearch");
    if(search)place.coverage={query:search.value,top:host.querySelector(".cvRows").scrollTop,
      evidence:host.querySelector(".cvList").scrollTop};
    const rail=host.querySelector(".sessionRail");
    if(rail)place.rail={filter:rail.querySelector(".sessionFind").value,top:rail.querySelector(".bubbleList").scrollTop};
    try {
      sessionStorage.setItem("apollo.path."+token,JSON.stringify(place));
      const index=JSON.parse(sessionStorage.getItem("apollo.index")||"[]");
      index.push(token);
      if(index.length>40) sessionStorage.removeItem("apollo.path."+index.shift());
      sessionStorage.setItem("apollo.index",JSON.stringify(index));
    } catch { /* URL still preserves the selected record. */ }
    history.replaceState({...history.state,place}, "");
    const dest=new URL(anchor.href);
    dest.searchParams.set("visit",token);
    if(anchor.dataset.target.startsWith("pair:"))dest.searchParams.set("pairOrigin",anchor.dataset.target);
    anchor.href=dest;
  };
  if(!active) host.addEventListener("click",event=>{
    const a=event.target.closest("a[data-target]");
    if(a&&event.button===0&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey) save(a);
  },true);
  const place=active?null:projectVisit(q);
  const key=place?.focus||q.get("focus");
  const search=host.querySelector(".cvSearch");
  if(search&&place?.coverage){
    search.value=place.coverage.query;
    search.dispatchEvent(new Event("input"));
    host.querySelector(".cvRows").scrollTop=place.coverage.top;
    host.querySelector(".cvList").scrollTop=place.coverage.evidence;
  }
  for(const d of disclosures()) {
    if(place?.open.includes(d.dataset.key)) d.open=true;
    const chosen=place?.filters?.find(([name])=>name===d.dataset.key)?.[1];
    if(chosen) Array.from(d.querySelectorAll(":scope > .branchFilters button")).find(b=>b.dataset.filter===chosen)?.click();
  }
  const skill=(!active||q.get("section")==="skills")&&q.get("skill");
  const tool=active&&q.get("section")==="skills"&&q.get("tool");
  const proof=tool&&Array.from(host.querySelectorAll("[data-tool]")).find(el=>el.dataset.tool===tool);
  if(proof)proof.classList.add("toolTarget");
  const detail=disclosures().find(d=>d.dataset.key==="skill:"+skill);
  if(skill&&detail) detail.open=true;
  const target=active?proof||detail?.querySelector("summary"):targets().find(a=>a.dataset.target===key);
  if(!target) {
    if((active&&(skill||tool))||(!active&&key)) {
      const info=document.createElement("p");
      info.className="missingTarget";
      info.textContent=uiText("原先选中的证据已不在当前范围。请核对来源或重新选择。");
      host.querySelector(".pContent").prepend(info);
    }
    return;
  }
  if(target.closest("[hidden]")) target.closest(".pBranch")?.querySelector("[data-filter=all]")?.click();
  for(let parent=target.closest("details");parent;parent=parent.parentElement.closest("details")) parent.open=true;
  if(target.closest(".selectedProof")){
    target.focus({preventScroll:true});
    return;
  }
  const list=target.closest(".bubbleList");
  if(list&&(place?.rail||target.hidden)){
    const input=host.querySelector(".sessionFind");
    input.value=place?.rail?.filter||"";
    input.dispatchEvent(new Event("input"));
    if(target.hidden){
      input.value="";
      input.dispatchEvent(new Event("input"));
    }
  }
  const restore=()=>{
    // A late font load must not take focus away from the user editing a filter.
    if(!host.isConnected||host.querySelector(":focus"))return;
    if(list){
      list.scrollTop=place?.rail?.top||0;
      const bounds=list.getBoundingClientRect(),row=target.getBoundingClientRect();
      if(row.top<bounds.top||row.bottom>bounds.bottom)list.scrollTop+=row.top-bounds.top-(bounds.height-row.height)/2;
    }
    target.focus({preventScroll:true});
    if(place) window.scrollTo(0,place.top);
    const rect=target.getBoundingClientRect();
    if(rect.top<0||rect.bottom>innerHeight) target.scrollIntoView({block:"nearest"});
  };
  const ready=()=>document.fonts.ready.then(()=>requestAnimationFrame(restore));
  if(document.readyState==="complete") ready();else window.addEventListener("load",ready,{once:true});
}

export function projectVisit(q){
  let place=history.state?.place;
  if(q.has("visit")) {
    try{place=JSON.parse(sessionStorage.getItem("apollo.path."+q.get("visit")))||place;}catch{}
  }
  return place;
}
