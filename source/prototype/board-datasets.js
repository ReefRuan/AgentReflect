import {uiText} from "./locale.js";
// Bind a board where its inputs are known. A nested board owns its own scope.
import {listDatasets} from "./dataset-client.js";
import {sourceURL} from "./lineage.js";

const bindings=new WeakMap();
export function bindDatasets(node,read){
  if(!read){bindings.delete(node);node.removeAttribute("aria-keyshortcuts");return;}
  bindings.set(node,read);
  if(node.tabIndex<0&&!node.hasAttribute("tabindex"))node.tabIndex=-1;
  node.setAttribute("aria-keyshortcuts","Shift+F10");
}

export function recipeInput(board,root){
  return {title:board.title,tables:[{name:root.dataset,params:root.params}],
    hint:root.method==="materialized"?uiText("离线快照。此处只查看提供者声明的上游数据集。"):uiText("查看原始输入。派生查询和后续转换保留在自定义看板中。")};
}

const storageKey="pd.boardSources";
function remember(id,queries){
  window.dispatchEvent(new Event("pd:leavingBoard"));
  try{
    const entries=JSON.parse(sessionStorage.getItem(storageKey)||"[]");
    const from={id,queries,search:location.search,entry:window.navigation?.currentEntry?.key};
    sessionStorage.setItem(storageKey,JSON.stringify([...entries.slice(-19),from]));
  }catch{} // Private browsing can disable storage. Links still name the requested data.
}

export function boardContext(params){
  const id=params.get("fromBoard");
  if(!id)return null;
  try{
    const from=JSON.parse(sessionStorage.getItem(storageKey)||"[]").find(item=>item.id===id);
    if(!from)return null;
    const rows=from.queries.map(query=>new URLSearchParams(query));
    const back=document.createElement("a");
    back.className="globalReturn";back.textContent=uiText("返回看板");
    const search=new URLSearchParams(from.search);
    if(!["team","protection"].includes(search.get("view")))search.set("restore","board");
    back.href="apollo.html?"+search;
    back.onclick=e=>{
      if(e.ctrlKey||e.metaKey||e.shiftKey||e.altKey)return;
      if(window.navigation?.entries().some(entry=>entry.key===from.entry)){
        e.preventDefault();
        window.navigation.traverseTo(from.entry).committed.catch(()=>location.assign(back.href));
      }
    };
    return {rows,back,catalog:catalogLink(id,rows)};
  }catch{return null;}
}
function catalogLink(id,rows){
  const q=new URLSearchParams({view:"protection",tab:"catalog",fromBoard:id});
  for(const name of new Set(rows.map(row=>row.get("dataset"))))q.append("dataset",name);
  return "apollo.html?"+q;
}

export function datasetLink(query,source=false){
  const q=new URLSearchParams(query);
  if(source)q.set("mode","lineage");else q.delete("mode");
  return "datasets.html?"+q;
}

function el(tag,text,cls){
  const node=document.createElement(tag);
  if(cls)node.className=cls;
  if(text)node.textContent=text;
  return node;
}
export function installDatasetMenu(root,lifetime,inspect){
  let dispose;
  lifetime.addEventListener("abort",()=>dispose?.());
  // A stationary primary press opens the same actions as a secondary click.
  // Release must not activate the card, date or metric underneath the menu.
  let hold,consumed=false;
  function cancelHold(){
    if(hold)clearTimeout(hold.timer);
    hold=null;
  }
  const capture={capture:true,signal:lifetime};
  lifetime.addEventListener("abort",cancelHold);
  window.addEventListener("blur",cancelHold,{signal:lifetime});
  for(const type of ["pointerup","pointercancel","dragstart","scroll","keydown"])
    window.addEventListener(type,cancelHold,capture);
  window.addEventListener("pointermove",e=>{
    if(hold&&(hold.id!==e.pointerId||Math.hypot(e.clientX-hold.x,e.clientY-hold.y)>=5))cancelHold();
  },capture);
  window.addEventListener("pointerdown",()=>{cancelHold();consumed=false;},capture);
  window.addEventListener("click",e=>{
    if(!consumed||!e.detail)return;
    consumed=false;e.preventDefault();e.stopImmediatePropagation();
  },capture);
  function open(event){
    const keyboard=event.type==="keydown",press=event.type==="pointerdown";
    if(press&&(!event.isPrimary||event.button!==0||event.ctrlKey||event.metaKey||event.altKey))return;
    if(event.type==="contextmenu"){
      cancelHold();
      if(consumed&&dispose){event.preventDefault();return;}
    }
    if(keyboard&&!(event.key==="ContextMenu"||event.shiftKey&&event.key==="F10"))return;
    if(event.defaultPrevented||!keyboard&&event.shiftKey)return;
    const target=event.target;
    if(target.isContentEditable||target.closest("input,textarea,select,[contenteditable=true]"))return;
    // Keep browser actions for regular links. Some entire charts are stretched links.
    const anchor=target.closest("a[href]");
    if(!keyboard&&(!window.getSelection().isCollapsed||
      anchor&&!anchor.matches(".customEntry,.cardName,.projectFigure,.usageProject,.rankRow,.sessionLink,.metric")))return;
    const owner=event.composedPath().find(node=>bindings.has(node));
    if(!owner)return;
    const {clientX,clientY}=event;
    if(press){
      const timer=setTimeout(()=>{
        hold=null;
        if(!owner.contains(target)||!owner.isConnected||!window.getSelection().isCollapsed)return;
        consumed=!!show(target,owner,clientX,clientY,false);
      },550);
      hold={timer,x:clientX,y:clientY,id:event.pointerId};
    }else if(show(target,owner,clientX,clientY,keyboard))event.preventDefault();
  }
  function show(target,owner,clientX,clientY,keyboard){
    const panel=bindings.get(owner)?.(target);
    if(!panel)return;
    const tables=panel.tables.filter(t=>t.name&&(!("frame" in t)||t.frame));
    if(!tables.length)return;
    dispose?.();
    const id=crypto.randomUUID(),rows=[],seen=new Set();
    const ctrl=new AbortController(),{signal}=ctrl;
    const menu=el("div",null,"pdDatasetMenu");
    menu.setAttribute("role","menu");menu.setAttribute("aria-label",uiText("看板数据集"));
    const head=el("div",null,"pdDataHead");
    head.append(el("b",uiText("查看数据集")),el("span",panel.title));
    menu.append(head);
    function link(text,href){
      const a=el("a",text);a.href=href;
      a.setAttribute("role","menuitem");a.tabIndex=-1;
      return a;
    }
    if(panel.explanation||panel.note){
      const note=el("div",null,"pdBoardNote");
      for(const text of [panel.explanation,panel.note])if(text)note.append(el("p",text));
      if(panel.coverageURL)note.append(link(uiText("检查来源"),panel.coverageURL));
      menu.append(note);
    }
    if(tables.some(t=>t.frame)){
      const snapshot=el("button",uiText("查看本次数据与血缘"),"pdInspect");
      snapshot.type="button";snapshot.tabIndex=-1;
      snapshot.setAttribute("role","menuitem");
      snapshot.setAttribute("aria-haspopup","dialog");
      snapshot.onclick=()=>{close(true);inspect({...panel,tables});};
      menu.append(snapshot);
    }
    const labels=new Map();
    for(const t of tables){
      const q=new URL(sourceURL(t.name,t.params,t.where),location.href).searchParams;
      q.set("fromBoard",id);
      if(seen.has(String(q)))continue;
      seen.add(String(q));
      rows.push(q);
      const line=el("div",null,"pdDataRow"),name=el("strong",t.label);
      const show=link(null,t.document?catalogLink(id,[q]):datasetLink(q));
      show.setAttribute("aria-label",uiText("查看数据集 ")+(t.label||t.name));
      show.append(name,el("code",t.name));
      if(!t.label)labels.set(name,t.name);
      if(t.document){
        show.className="pdDocLink";show.append(el("span",uiText("查看来源")));
        line.append(show);
      }else{
        const source=link(uiText("查看来源"),datasetLink(q,true));
        source.setAttribute("aria-label",uiText("查看来源 ")+(t.label||t.name));
        line.append(show,source);
      }
      menu.append(line);
    }
    menu.append(el("small",panel.hint||uiText("打开数据集时会重新查询。")));
    if(rows.length!==1||!tables[0].document)menu.append(link(uiText("在数据目录中查看"),catalogLink(id,rows)));
    const previous=root.activeElement;
    const dialog=owner.closest("dialog[open]");
    (dialog||document.body).append(menu);
    const close=(restore=false)=>{
      ctrl.abort();menu.remove();dispose=null;
      if(restore)(previous||owner).focus({preventScroll:true});
    };
    dispose=close;
    dialog?.addEventListener("close",()=>close(),{once:true,signal});
    const bounds=target.getBoundingClientRect();
    const x=keyboard?bounds.left+16:clientX,y=keyboard?bounds.top+24:clientY;
    function position(){
      menu.style.left=Math.max(8,Math.min(x,innerWidth-menu.offsetWidth-8))+"px";
      menu.style.top=Math.max(8,Math.min(y,innerHeight-menu.offsetHeight-8))+"px";
    }
    position();
    const links=[...menu.querySelectorAll('[role="menuitem"]')];
    if(keyboard)links[0].focus({preventScroll:true});
    const initialScroll=window.scrollY;
    function away(e){
      // A scroll bringing the target into view can be delivered after contextmenu.
      if(e.type==="scroll"&&e.target===document&&window.scrollY===initialScroll)return;
      if(!e.composedPath().includes(menu))close();
    }
    for(const type of ["pointerdown","scroll","focusin","resize","pagehide"])
      window.addEventListener(type,away,{capture:true,signal});
    window.addEventListener("keydown",e=>{
      if(e.key==="Escape"){e.stopPropagation();e.preventDefault();close(true);return;}
      if(e.key==="Tab"){close(true);return;}
      const i=links.indexOf(menu.getRootNode().activeElement);
      const next={Home:0,End:links.length-1,ArrowDown:(i+1)%links.length,ArrowUp:i<=0?links.length-1:i-1};
      if(Object.hasOwn(next,e.key)){e.preventDefault();links[next[e.key]].focus();}
    },{capture:true,signal});
    const save=e=>{
      if(e.target.closest("a")&&e.button!==2){
        if(!e.target.closest(".pdBoardNote"))remember(id,rows.map(String));
        close();
      }
    };
    menu.addEventListener("click",save);
    menu.addEventListener("auxclick",save);
    if(labels.size)listDatasets(signal).then(({datasets})=>{
      if(signal.aborted)return;
      const titles=new Map(datasets.map(d=>[d.name,d.title]));
      for(const [node,key] of labels){
        const title=titles.get(key);
        if(title&&title!==key)node.title=node.textContent=title;
      }
      position();
    }).catch(()=>{}); // Stable names remain usable if the catalog is offline.
    return true;
  }
  for(const type of ["contextmenu","keydown","pointerdown"])root.addEventListener(type,open,{signal:lifetime});
}
