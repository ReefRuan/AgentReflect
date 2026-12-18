// Localize application copy only. Never pass session content or user labels through this table.
import {translations} from "./english.js";

const key="ark.language";
function language(){
  if(typeof window==="undefined")return "zh-CN";
  try{
    const saved=localStorage.getItem(key);
    if(saved==="en"||saved==="zh-CN")return saved;
  }catch{}
  return new URLSearchParams(location.search).get("lang")==="en"?"en":"zh-CN";
}
export const locale=language();
export const english=locale==="en";
export const backPrefix=english?"Back to ":"返回";

export function uiText(source){
  if(!english||typeof source!=="string")return source;
  const key=source.trim();
  if(!Object.hasOwn(translations,key))return source;
  return translations[key] ? source.replace(key,()=>translations[key]) : "";
}

// Only for static markup templates. Catalog entries are plain text.
export function uiHTML(source){
  return uiText(source).replaceAll("&","&amp;").replaceAll("<","&lt;")
    .replaceAll(">","&gt;").replaceAll('"',"&quot;").replaceAll("'","&#39;");
}

export function mountLanguage(){
  document.documentElement.lang=locale;
  const button=document.getElementById("language");
  button.lang=english?"zh-CN":"en";
  button.textContent=english?"中文":"English";
  button.title=english?"Switch to Chinese":"切换到英文";
  button.addEventListener("click",()=>{
    const next=english?"zh-CN":"en";
    const url=new URL(location.href);
    try{
      localStorage.setItem(key,next);
      url.searchParams.delete("lang");
    }catch{
      url.searchParams.set("lang",next);
    }
    // Rebuild all views, including shadow roots, using the same route and filters.
    if(url.href===location.href)location.reload();
    else location.replace(url.href);
  });
  if(!english)return;
  // Only the initial static shell, before mounting any local records.
  for(const root of document.querySelectorAll("title, header, #boot, #authorCard, #skin")){
    const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
    while(walker.nextNode())walker.currentNode.data=uiText(walker.currentNode.data);
    for(const el of root.querySelectorAll("[title],[aria-label]")){
      for(const attr of ["title","aria-label"])if(el.hasAttribute(attr))el.setAttribute(attr,uiText(el.getAttribute(attr)));
    }
  }
}

// Preserve the original Chinese counter. English needs the number before choosing a noun.
export function uiCount(n,suffix,noun,plural=noun+"s"){
  return english?n+" "+(Number(n)===1?noun:plural):n+suffix;
}
