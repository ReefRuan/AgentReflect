import {uiText} from "./locale.js";
import {projectVisit} from "./apollo-path.js";
// Membership comes from the project index. Only explicit links describe delegation.
const seed=new Map([
  ["UIUX",uiText("产品体验与界面设计")],
  [uiText("后端架构 · 轻量数据底座与转换"),uiText("后端架构与 Rust 引擎")],
  [uiText("数据接口与看板接入"),uiText("数据接口与看板接入")],
  [uiText("性能基准与独立验收"),uiText("性能基准与独立验收")],
  [uiText("Rust 陪练 · 从采集器读到 Master"),uiText("Rust 学习与讲解")]
]);
const day=ms=>Number.isSafeInteger(ms)&&ms>0&&ms<253402272000000?new Date(ms+28800000).toISOString().slice(0,10):null;
const stamp=ms=>day(ms)?new Date(ms+28800000).toISOString().slice(5,16).replace("T"," "):uiText("时间未知");

export function workstations({el,box,note,btn,link,parentLink,listLink},frame,data,q){
  const rows=frame.rows.slice().sort((a,b)=>(b.updated||0)-(a.updated||0));
  const byId=new Map(rows.map(r=>[r.session,r])), children=new Map();
  const localKey="pd.station.roles.v1."+data.project;
  const roles=new Map();
  const independent=rows.filter(r=>r.kind==="session");
  const key=r=>r.agent+"/"+r.session;
  if(data.local){
    for(const [name,role] of seed){
      const matches=independent.filter(r=>r.agent==="codex"&&r.name===name);
      if(matches.length===1)roles.set(key(matches[0]),role);
    }
  }
  let saved={};
  try{
    const object=JSON.parse(localStorage.getItem(localKey)||"{}");
    if(object&&typeof object==="object"&&!Array.isArray(object))saved=object;
  }catch{}
  for(const row of rows){
    if(row.parent){
      if(!children.has(row.parent))children.set(row.parent,[]);
      children.get(row.parent).push(row);
    }
    if(typeof saved[key(row)]==="string")roles.set(key(row),saved[key(row)]);
  }

  const role=r=>roles.get(key(r))?.trim()||"";
  const wrap=box("ws"),list=box("wsList"),detail=box("wsDetail"),status=note("");
  status.setAttribute("role","status");
  const search=el("input","wsSearch");
  search.type="search";search.placeholder=uiText("搜索职责、对话或模型");search.setAttribute("aria-label",search.placeholder);
  const source=el("select","wsSource");
  source.setAttribute("aria-label",uiText("工位来源"));
  for(const [k,name] of [["all",uiText("全部来源")],["codex","Codex"],["dsh","DSH"]])source.add(new Option(name,k));
  const choices=el("datalist");choices.id="stationRoles";
  const summary=el("strong");
  wrap.append(box("wsTop",summary,status),choices,
    box("wsPane",box("wsLeft",box("wsControls",search,source),list),detail),scopeNote(note,frame));
  const picked=byId.get(q.get("focus")?.split("@").pop());
  let focused=picked?.parent?byId.get(picked.parent):picked;
  const filters=projectVisit(q)?.roles;
  if(filters&&focused){
    source.value=filters.source;
    search.value=filters.term;
  }
  let selected=focused?role(focused):null;
  function clearVisit(){
    if(!q.has("visit")&&!q.has("focus")&&!history.state?.place)return;
    q.delete("visit");q.delete("focus");
    history.replaceState({...history.state,place:null},"","?"+q);
  }
  search.oninput=source.onchange=()=>{clearVisit();selected=null;focused=null;render()};
  function render(){
    const groups=new Map(), term=search.value.trim().toLowerCase();
    for(const row of independent){
      if(source.value!=="all"&&source.value!==row.agent)continue;
      const name=role(row);
      if(![name||uiText("未标记"),title(row),row.model,row.agent].join(" ").toLowerCase().includes(term))continue;
      if(!groups.has(name))groups.set(name,[]);
      groups.get(name).push(row);
    }
    const names=[...groups.keys()].filter(Boolean);
    summary.textContent=names.length+uiText(" 个工位 · ")+[...groups.values()].flat().length+uiText(" 条独立对话");
    choices.replaceChildren(...[...new Set(independent.map(role).filter(Boolean))].map(name=>new Option(name,name)));
    if(groups.has(""))names.push("");
    if(!groups.has(selected))selected=names[0];
    list.replaceChildren();detail.replaceChildren();
    if(!names.length){detail.append(note(uiText("没有匹配的独立对话。")));return}
    for(const name of names){
      const members=groups.get(name);
      const sources=[...new Set(members.map(r=>r.agent==="codex"?"Codex":"DSH"))];
      const row=btn([el("i",name?"ws-main":"ws-empty"),box("",el("strong","",name||uiText("未标记")),el("span","",sources.join(" · "))),
        el("small","",members.length+uiText(" 条"))],()=>{
        clearVisit();focused=null;selected=name;
        for(const item of list.children)item.setAttribute("aria-pressed",String(item===row));
        show(members);
      },"wsRow");
      row.setAttribute("aria-pressed",String(name===selected));list.append(row);
    }
    show(groups.get(selected));
  }
  function show(members){
    const current=members.includes(focused)?focused:members.find(r=>r.agent==="codex");
    const destination=new URL(listLink.href);
    if(current?.agent==="codex")destination.searchParams.set("focus","@"+current.session);
    else destination.searchParams.delete("focus");
    listLink.href=destination;
    detail.replaceChildren(el("h2","",selected||uiText("未标记")),note(uiText("同名职责归为一个工位，仅保存在当前浏览器。清空后保存可移除标记。")));
    const ordered=members.includes(focused)?[focused,...members.filter(r=>r!==focused)]:members;
    for(const r of ordered){
      const input=el("input");
      input.value=role(r);input.maxLength=64;input.setAttribute("list",choices.id);
      input.setAttribute("aria-label",uiText("工位职责"));input.placeholder=uiText("填写或选择职责");
      const save=btn(uiText("保存职责"),()=>{
        const val=input.value.trim(),next={...saved,[key(r)]:val};
        try{localStorage.setItem(localKey,JSON.stringify(next))}
        catch{status.textContent=uiText("未能保存，请检查浏览器存储权限。");return}
        saved=next;roles.set(key(r),val);
        clearVisit();selected=val;focused=r;search.value="";render();
        status.textContent=val?uiText("职责已保存"):uiText("已取消工位标记");
        detail.querySelector("input")?.focus({preventScroll:true});
      },"wsSave");
      input.onkeydown=e=>{if(e.key==="Enter"&&!e.isComposing)save.click()};
      const member=box("wsMember",el("span","wsKicker",label[category(r)]+(r.archived?uiText(" · 已归档"):"")+" · "+(r.model||uiText("型号未知"))+" · "+stamp(r.updated)),
        el("h3","",title(r)),box("wsEdit",input,save));
      if(r.agent==="codex"){
        const href=parentLink({id:r.session});
        member.append(box("wsLinks",link(uiText("查看会话"),href),link(uiText("能力复盘"),href+"&section=skills")));
      }else member.append(note(uiText("仅会话头与文件元数据 · ")+(r.size==null?uiText("大小未知"):(r.size/1024).toFixed(1)+" KiB")));
      const direct=children.get(r.session)||[];
      if(direct.length)member.append(el("details","",el("summary","",(r.agent==="codex"?uiText("直接委派"):uiText("DSH 关联"))+" · "+direct.length),
        box("wsChildren",...direct.map(c=>c.agent==="codex"?link(title(c),parentLink({id:c.session}),"wsChip"):el("span","wsChip",title(c))))));
      detail.append(member);
    }
    detail.scrollTop=0;
  }
  render();
  return wrap;
}

const title=r=>r.name||(r.agent==="codex"?"Codex":"DSH")+uiText(" 会话 · ")+stamp(r.created);
const category=r=>r.agent==="dsh"?(r.kind==="linked"?"related":"dsh"):r.parent?"child":"main";
const label={dsh:uiText("DSH 主对话"),related:uiText("DSH 关联"),child:uiText("Codex 委派"),main:uiText("Codex 主对话")};
function scopeNote(note,frame){
  const warning={missing:uiText("DSH 来源未连接"),partial:uiText("DSH 目录部分可读"),loading:uiText("DSH 仍在建立索引")}[frame.coverage.dsh];
  return note(uiText("归档筛选仅对 Codex 生效。DSH 按项目根目录匹配，关联仅限 DSH 内部。")+(warning||""));
}

export function creationTrend({box,el,btn,link,parentLink,note},frame,q){
  const rows=frame.rows,types=Object.keys(label);
  const byId=new Map(rows.map(r=>[r.session,r]));
  const known=rows.filter(r=>day(r.created));
  if(!known.length)return box("ws",note(uiText("未读到创建时间，无法绘制趋势。")),scopeNote(note,frame));
  const last=known.reduce((latest,r)=>Math.max(latest,r.created),0);
  const dates=Array.from({length:14},(_,i)=>day(last-(13-i)*86400000));
  const bins=dates.map(date=>({date,main:0,child:0,dsh:0,related:0}));
  for(const r of known){
    const i=dates.indexOf(day(r.created));
    if(i>=0)bins[i][category(r)]++;
  }
  const total=b=>types.reduce((n,k)=>n+b[k],0);
  const peak=Math.max(1,...bins.map(total));
  const bars=box("wsBars"),legend=box("wsLegend"),summary=box("wsSummary"),detail=box("wsResults");
  const picked=byId.get(q.get("focus")?.split("@").pop());
  let selected=day(picked?.created)||dates[13],series=types.includes(q.get("series"))?q.get("series"):null;
  for(const k of types){
    const toggle=btn(label[k],()=>{series=series===k?null:k;render()},"ws-"+k);
    toggle.dataset.series=k;legend.append(toggle);
  }
  for(const b of bins){
    const bar=btn([],()=>{selected=b.date;render()},"wsDay");
    const stack=box("wsStack");
    for(const k of types)stack.append(el("i","ws-"+k));
    bar.append(el("b"),stack,el("small","",b.date.slice(5).replace("-",".")));
    bars.append(bar);
  }
  function render(){
    const count=b=>series?b[series]:total(b);
    summary.replaceChildren(el("span","wsKicker",(label[series]||uiText("全部来源"))+uiText(" · 14 天新建")),
      box("wsFigure",el("strong","",String(bins.reduce((n,b)=>n+count(b),0)))),
      note(dates[0]+uiText(" 至 ")+dates[13]+uiText(" · 北京时间")));
    for(const t of legend.children){
      t.setAttribute("aria-pressed",String(series===t.dataset.series));
      t.classList.toggle("dim",!!series&&series!==t.dataset.series);
    }
    bins.forEach((b,i)=>{
      const bar=bars.children[i];
      bar.setAttribute("aria-pressed",String(b.date===selected));
      bar.title=b.date+" · "+types.filter(k=>!series||series===k).map(k=>label[k]+" "+b[k]).join(" · ");
      bar.setAttribute("aria-label",bar.title);
      bar.firstChild.textContent=count(b)||"·";
      bar.querySelectorAll("i").forEach((segment,j)=>segment.style.height=(!series||series===types[j]?b[types[j]]/peak*100:0)+"%");
    });
    const result=known.filter(r=>day(r.created)===selected&&(!series||series===category(r))).sort((a,b)=>b.created-a.created);
    detail.replaceChildren(el("h3","",selected+uiText(" · 新建 ")+result.length+uiText(" 条")));
    for(const r of result){
      const parent=byId.get(r.parent);
      const name=r.agent==="codex"?link(title(r),parentLink({id:r.session})):el("strong","",title(r));
      if(series&&r.agent==="codex"){
        const dest=new URL(name.href);
        dest.searchParams.set("series",series);
        name.href=dest;
      }
      detail.append(box("wsEvent",el("time","",stamp(r.created).slice(-5)),el("span","",label[category(r)]),
        box("",name,parent?note(uiText("上级 · ")+title(parent)):null)));
    }
  }
  render();
  return box("ws",box("wsGraphs",summary,box("wsChart",box("wsTop",el("strong","",uiText("按创建日期")),legend),bars)),
    note(uiText("截至最近一次新建。点击日期查看明细，点击图例筛选来源。")+(rows.length-known.length)+uiText(" 条缺少创建时间。")),detail,scopeNote(note,frame));
}
