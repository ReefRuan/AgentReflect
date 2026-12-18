import {backPrefix,uiText} from "./locale.js";
import {agentNames} from "./client-names.js";
// Both programmatic controls and unmodified internal links use the same navigation path.
let changeView;
export function installNavigation(render,views){
  changeView=url=>{
    if(url.origin!==location.origin)return false;
    if(url.pathname===new URL("datasets.html",location.href).pathname){
      url.pathname=location.pathname;
      url.searchParams.set("view","protection");
      url.searchParams.set("tab","interface");
    }
    if(url.pathname!==location.pathname||!views.includes(url.searchParams.get("view")))return false;
    if(url.search===location.search&&url.hash!==location.hash)return false;
    if(url.href!==location.href){
      window.dispatchEvent(new Event("pd:leavingBoard"));
      const from=location.href;
      history.pushState(null,"",url);
      window.scrollTo({top:0,behavior:"instant"});
      render(from);
    }
    return true;
  };
  document.addEventListener("click",event=>{
    if(event.defaultPrevented||event.button||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
    const a=event.composedPath().find(el=>el instanceof HTMLAnchorElement);
    // The developer trace explicitly tests the standalone explorer.
    if(!a||a.closest("#queryTrace")||!a.hasAttribute("href")||a.target||a.hasAttribute("download"))return;
    if(changeView(new URL(a.href)))event.preventDefault();
  });
  window.addEventListener("popstate",()=>render());
}

export function navigate(href){
  if(!changeView?.(new URL(href,location.href)))location.assign(href);
}

// Local static styles live for this document only. Data reads never go through this map.
const styles=new Map();
function sheet(name){
  if(!styles.has(name)){
    const read=fetch(name+".css").then(response=>{
      if(!response.ok)throw Error(name);
      return response.text();
    }).then(css=>new CSSStyleSheet().replace(css));
    styles.set(name,read);
    read.catch(()=>styles.delete(name));
  }
  return styles.get(name);
}

export function styleView(root,names){
  const host=root.host;
  if(host.id==="teamView"){
    host.dataset.skin=document.documentElement.dataset.skin;
    names=[...names,"dark-layout","mobile"];
  }
  host.style.visibility="hidden";
  const reveal=()=>host.style.removeProperty("visibility");
  return Promise.all(names.map(sheet)).then(sheets=>{
    root.adoptedStyleSheets=sheets;
    reveal();
  }).catch(()=>{
    // Retry transient failures with ordinary links, also supporting older WebViews.
    const links=names.map(name=>{
      const link=document.createElement("link");
      link.rel="stylesheet";link.href=name+".css";
      return link;
    });
    const ready=Promise.all(links.map(link=>new Promise(resolve=>{
      link.onload=link.onerror=resolve;
    }))).then(reveal);
    root.prepend(...links);
    return ready;
  });
}

// Stable object paths are independent of the per-tab search that opened them.
export function crumbs(...parts){
  const nav=document.createElement("nav");
  nav.className="crumbs";nav.setAttribute("aria-label",uiText("面包屑"));
  for(const [index,[title,href]] of parts.entries()){
    if(nav.childElementCount){
      const slash=document.createElement("span");
      slash.textContent="/";slash.setAttribute("aria-hidden","true");nav.append(slash);
    }
    const item=document.createElement(href?"a":index===parts.length-1?"strong":"span");
    item.textContent=title;item.title=title;
    if(href)item.href=href;
    else if(index===parts.length-1)item.setAttribute("aria-current","page");
    else item.classList.add("pathLabel");
    nav.append(item);
  }
  return nav;
}
const labels={home:uiText("总览"),projects:uiText("项目目录"),sessions:uiText("反射搜索"),agents:"Agent",reflect:uiText("反射搜索"),protection:uiText("数据保护")};
export function rememberOrigin(anchor,view,state){
  const dest=new URL(anchor.href);
  if(dest.searchParams.get("view")==="agents"&&!dest.searchParams.has("agent"))return;
  if(dest.origin!==location.origin||dest.pathname!==location.pathname||
    (!["team","agents","protection","sessions","projects","reflect"].includes(dest.searchParams.get("view"))&&
      !(dest.searchParams.get("view")==="home"&&dest.searchParams.has("agent"))))return;
  try{
    const key=crypto.randomUUID();
    const recent=JSON.parse(sessionStorage.getItem("pd.origins")||"[]");
    sessionStorage.setItem("pd.origin."+key,JSON.stringify({view,state}));
    recent.push(key);
    while(recent.length>40)sessionStorage.removeItem("pd.origin."+recent.shift());
    sessionStorage.setItem("pd.origins",JSON.stringify(recent));
    dest.searchParams.set("via",key);anchor.href=dest;
  }catch{}
}
export function originFor(key){
  if(!key)return null;
  try{
    const place=JSON.parse(sessionStorage.getItem("pd.origin."+key));
    if(place&&Object.hasOwn(labels,place.view))return place;
  }catch{}
  return null;
}
export function returnLink(q){
  const key=q.get("via"),place=originFor(key);
  if(!place)return null;
  const a=document.createElement("a");
  a.className="globalReturn";
  a.textContent=backPrefix+(["agents","home"].includes(place.view)&&place.state.agent?(agentNames[place.state.agent]||"Agent"):labels[place.view]);
  a.href="?"+new URLSearchParams({view:place.view,restore:key,...(place.state.via?{via:place.state.via}:{}),...(place.state.agent?{agent:place.state.agent}:{}),...(place.state.range?{from:place.state.range.fromDay,to:place.state.range.toDay}:{}),...(place.view==="protection"?{tab:"backup",legacy:"1"}:{})});
  return a;
}

// Real links preserve browser history, scroll restoration and modifier clicks.
const reduced=()=>matchMedia("(prefers-reduced-motion: reduce)").matches;
export function slideMarker(from,to,plate=false){
  if(!from||!to||from===to||reduced()||!to.animate)return;
  const a=from.getBoundingClientRect(),b=to.getBoundingClientRect();
  if(!a.width||!b.width||Math.abs(a.top-b.top)>10)return;
  const dx=a.left-b.left+(a.width-b.width)/2;
  to.animate([
    {transform:"translateX("+dx+"px) scaleX("+a.width/b.width+")"},
    {transform:"translateX("+dx*.42+"px) scaleX(1.14)",offset:.43},
    {transform:"none"}
  ],{pseudoElement:plate?"::before":"::after",duration:265,easing:"cubic-bezier(.22,.72,.26,1)"});
}
export function animateNavigation(nav,read,key,body,previous){
  if(reduced()||(!previous&&(!document.referrer||performance.getEntriesByType("navigation")[0]?.type!=="navigate")))return;
  const source=new URL(previous||document.referrer);
  if(source.origin!==location.origin||source.pathname!==location.pathname)return;
  const prev=source.searchParams,now=new URLSearchParams(location.search);
  if(key!=="page"&&(prev.get("view")!=="team"||prev.get("project")!==now.get("project")||prev.get("session")!==now.get("session")))return;
  const from=[...nav.querySelectorAll("a")].find(a=>a.dataset[key]===read(prev));
  const to=nav.querySelector("[aria-current]");
  if(!from||!to||from===to)return;
  requestAnimationFrame(()=>{
    if(!nav.isConnected)return;
    slideMarker(from,to,key==="page");
    if(body&&body.animate)body.animate([
      {opacity:.58,transform:"translateX("+(from.offsetLeft<to.offsetLeft?8:-8)+"px)"},
      {opacity:1,transform:"none"}
    ],{duration:210,easing:"ease-out"});
  });
}
