import {atlas} from "../apollo-atlas.js";
import {example} from "./atlas-data.js";

const root=document.querySelector("#teamView").attachShadow({mode:"open"});
root.innerHTML=`<link rel="stylesheet" href="../apollo-team.css">
<link rel="stylesheet" href="../apollo-project.css">
<link rel="stylesheet" href="../apollo-atlas.css">
<div id="project" class="hasAtlas"><div class="pContent"></div></div>`;
function el(tag,cls,...children) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  node.append(...children.flat(Infinity).filter(v=>v!=null));
  return node;
}
const box = (cls,...kids) => el("div",cls,...kids);
const note = value => el("p","muted",value);
function btn(label, run, cls="textLink") {
  const b = el("button",cls,label);
  b.type="button";
  b.addEventListener("click",run);
  return b;
}
function link(text,href,cls){
  const a=el("a",cls,text);
  a.href=href;
  return a;
}
atlas({root,el,box,note,btn,link,url:()=>"atlas.html"},root.querySelector(".pContent"),
  {project:"sample",example:example()},new URLSearchParams(location.search),true);
