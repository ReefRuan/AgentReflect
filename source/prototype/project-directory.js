// Project rows use the unarchived directory index only. Each timestamp is a
// last update, so one record contributes to at most one local calendar day.
function summarize(project,days,day){
  const parents=new Map(),updates=days.map(()=>0);
  const main=project.rows.filter(s=>!s.parent).sort((a,b)=>(b.updated||0)-(a.updated||0));
  const {outside,depth,unknown_dates:unknownDates,children,delegated}=project.summary;
  for(const s of project.rows){
    if(s.parent){
      if(!parents.has(s.parent))parents.set(s.parent,[]);
      parents.get(s.parent).push(s);
    }
    if(!s.updated)continue;
    const index=days.indexOf(day(s.updated));
    if(index>=0)updates[index]++;
  }
  return {...project,main,parents,outside,depth,unknownDates,updates,children,delegated,
    updated:updates.reduce((n,v)=>n+v,0)};
}

export function projectDirectory(ui,projects,state){
  const {host,h,box,button,link,label,entryLabel,selector,empty,time,day,projectURL,sessionURL,load,notice}=ui;
  const today=new Date();
  const days=Array.from({length:14},(_,i)=>day(new Date(today.getFullYear(),today.getMonth(),today.getDate()-13+i)));
  const rows=projects.map(p=>summarize(p,days,day));
  const maximum=rows.reduce((m,p)=>Math.max(m,p.count,p.children),1);
  const pins=new Set();
  try{for(const id of JSON.parse(localStorage.getItem("pd.pinnedProjects")||"[]"))pins.add(id);}catch{}
  const facets=[
    ["all","全部",()=>true],["updated","近 14 天更新",p=>p.updated>0],
    ["delegated","有委派",p=>p.children>0],["outside","跨目录委派",p=>p.outside>0]
  ];
  state.facet??="all";
  state.sort??="recent";
  const search=h("input","search");
  search.type="search";search.value=state.filter;
  search.placeholder="搜索项目名称";search.setAttribute("aria-label",search.placeholder);
  search.oninput=()=>{state.filter=search.value;state.limit=12;paint();};
  const sort=selector("项目排序",[["recent","最近更新"],["updated","近 14 天更新的会话数"],["count","主会话数量"],
    ["children","子 Agent 数量"],["name","名称"]],state.sort,v=>{state.sort=v;state.limit=12;paint();});
  const filters=box("projectFacets",facets.map(([id,name])=>button([name,h("span")],()=>{
    state.facet=id;state.limit=12;paint();
  },"projectFacet")));
  const list=box("directory projectList");
  const modes=box("segmented projectViews");
  for(const [value,title] of [["directory","项目目录"],["timeline","项目时间线"]]){
    const option=button(title,()=>{state.view=value;paint();},"segment");
    option.dataset.mode=value;modes.append(option);
  }
  host.querySelector(".utilities").prepend(modes);
  host.append(box("controls projectControls",filters,search,sort),list);
  function compare(a,b){
    if(a.missing!==b.missing&&state.sort!=="name")return a.missing?1:-1;
    const order=state.sort==="recent"?Number(pins.has(b.id))-Number(pins.has(a.id))||(b.latest||0)-(a.latest||0):
      state.sort==="name"?0:(b[state.sort]??-1)-(a[state.sort]??-1);
    return order||a.name.localeCompare(b.name,"zh-CN")||a.id.localeCompare(b.id);
  }
  function paint(){
    for(const option of modes.children)option.setAttribute("aria-pressed",String(option.dataset.mode===(state.view||"directory")));
    const term=state.filter.trim().toLowerCase();
    const matches=rows.filter(p=>p.name.toLowerCase().includes(term));
    for(const [i,[id,,test]] of facets.entries()){
      const tab=filters.children[i];
      tab.setAttribute("aria-pressed",String(id===state.facet));
      tab.firstElementChild.textContent=matches.filter(test).length;
    }
    const records=matches.filter(facets.find(([id])=>id===state.facet)[2]).sort(compare);
    if(!records.length){
      list.replaceChildren(empty("没有符合条件的项目",button("清除筛选",()=>{
        state.filter=search.value="";state.facet="all";paint();
      })));
      return;
    }
    if(state.view==="timeline"){
      list.replaceChildren(projectTimeline(ui,records,state,today));
      return;
    }
    const headings=["项目 / 最近更新","最近主会话","主会话","子 Agent","近 14 天更新","操作"];
    const body=h("tbody");
    headings[4]=["近 14 天更新",h("small","dayRange",days[0].slice(5).replace("-","/")+" – "+days[13].slice(5).replace("-","/"))];
    const table=h("table","projectTable",h("thead","",h("tr","",headings.map(name=>h("th","",name)))),body);
    table.setAttribute("aria-label","Codex 项目目录");
    for(const p of records.slice(0,state.limit))body.append(...projectRow(p));
    list.replaceChildren(table);
    if(records.length>state.limit)list.append(button("再显示 "+Math.min(12,records.length-state.limit)+" 个项目",()=>{state.limit+=12;paint();},"expand"));
    list.append(box("projectKey",label("Codex · 未归档会话"+(state.sort==="recent"?" · 置顶优先":"")),
      label("按最后更新时间统计，主会话和子 Agent 各计一次。"),
      box("heatKey",["0","1","2–3","4–7","8+"].map((v,n)=>[h("i","heat"+n),v]))));
  }
  function activity(p){
    const total=p.updated+" 条 · "+p.updates.filter(Boolean).length+" 天"+(p.unknownDates?" · 部分时间未知":"");
    const text=h("span","projectMeta",total);
    text.title="按最后更新日统计主会话与子 Agent，每条只计一次"+(p.unknownDates?"，另有 "+p.unknownDates+" 条时间未知":"");
    const strip=box("projectHeat",p.updates.map((n,i)=>{
      const cell=h("i","heat"+(n===0?0:n===1?1:n<=3?2:n<=7?3:4));
      cell.title=days[i]+" · "+n+" 条";
      cell.onmouseenter=()=>{text.textContent=days[i].slice(5).replace("-","/")+" · "+n+" 条";};
      return cell;
    }));
    strip.onmouseleave=()=>{text.textContent=total;};
    strip.setAttribute("role","img");
    strip.setAttribute("aria-label",days[0]+" 至 "+days[13]+" 每日最后更新记录数 "+p.updates.join("、"));
    return box("projectDays",strip,text);
  }
  function volume(n,meta){
    const fill=h("i");
    fill.style.width=(100*n/maximum)+"%";
    return box("projectCount",box("projectVolume",box("volumeLine",fill),n.toLocaleString("zh-CN")),h("span","projectMeta",meta));
  }
  function pinButton(p){
    const pin=button(entryLabel("","M8 3H16M9 3V10L5 14V15H19V14L15 10V3M12 15V22"),()=>{
      if(pins.has(p.id))pins.delete(p.id);else pins.add(p.id);
      try{localStorage.setItem("pd.pinnedProjects",JSON.stringify([...pins]));}
      catch{notice.textContent="当前浏览器无法持久保存置顶。";}
      paint();list.querySelector('[data-project="'+p.id+'"]')?.focus();
    },"pinProject");
    pin.dataset.project=p.id;pin.setAttribute("aria-label","置顶 "+p.name);
    pin.setAttribute("aria-pressed",String(pins.has(p.id)));
    pin.title=pins.has(p.id)?"取消置顶":"置顶";
    return pin;
  }
  function projectRow(p){
    const recent=p.main[0];
    const folder=entryLabel("","M3 5Q3 4 5 4H10L13 7H20Q21 7 21 9V18Q21 20 19 20H5Q3 20 3 18ZM3 10H21");
    const modelCount=p.models.size?" · "+p.models.size+" 种模型":"";
    const name=link([folder,box("projectText",h("strong","clip",p.name),
      h("span","projectMeta",p.missing?"目录暂不可用":(p.latest?time(p.latest):"暂无更新")+modelCount))],projectURL(p.id),"identity");
    name.title=p.name;
    const title=h("th","",name);title.scope="row";
    const latest=recent?link([h("span","clip",recent.name),
      h("span","projectMeta",(recent.model||"模型未知")+(p.parents.has(recent.id)?" · "+p.parents.get(recent.id).length+" 个子 Agent":""))],
      sessionURL(recent),"latestSession"):label(p.missing?"—":"暂无主会话");
    if(recent)latest.title=recent.name+" · "+time(recent.updated);
    const actions=box("projectActions");
    const values=p.missing?[label("—"),label("—"),label("—")]:[
      volume(p.count,p.delegated?p.delegated+" 条有委派":p.main.length?"无委派":"—"),
      volume(p.children,p.outside?p.outside+" 条跨目录":p.depth?"最深 "+p.depth+" 层":"—"),activity(p)];
    const row=h("tr","projectRow",title,[latest,...values,actions].map(v=>h("td","",v)));
    if(p.missing){actions.append(button("重试",load),pinButton(p));return [row];}
    const atlas=link("协作分析",projectURL(p.id,"collaboration"),"graphLink");
    atlas.setAttribute("aria-label",p.name+" 协作分析");
    const peek=button("速览",()=>{
      state.open=state.open===p.id?null:p.id;
      paint();
      list.querySelector("#peek-"+p.id)?.focus({preventScroll:true});
    },"projectPeek");
    peek.textContent=state.open===p.id?"收起":"速览";
    peek.id="peek-"+p.id;
    peek.setAttribute("aria-label",p.name+" "+peek.textContent);
    peek.setAttribute("aria-expanded",String(state.open===p.id));
    actions.append(peek,atlas,pinButton(p));
    if(state.open!==p.id)return [row];
    const detail=h("td","",projectDetail(p));detail.colSpan=6;
    return [row,h("tr","projectDetail",detail)];
  }
  function projectDetail(p){
    const recent=box("projectRecent",h("h3","","最近主会话"));
    for(const s of p.main.slice(0,3))recent.append(link([h("span","clip",s.name),label(s.model||"模型未知"),label(time(s.updated))],sessionURL(s),"projectRecentLink"));
    if(!p.main.length)recent.append(label("暂无主会话"));
    const models=box("projectModels",h("h3","","模型分布 · 含子 Agent"));
    for(const [model,n] of [...p.models].sort((a,b)=>b[1]-a[1]))models.append(box("line",h("span","clip",model),label(n+" 条")));
    const unknown=p.rows.length-[...p.models.values()].reduce((n,v)=>n+v,0);
    if(unknown)models.append(box("line","型号未知",label(unknown+" 条")));
    if(!p.rows.length)models.append(label("暂无记录"));
    return box("projectPeekGrid",recent,models,box("projectLinks",h("h3","","项目看板"),
      link("能力复盘",projectURL(p.id,"skills")),link("接手摘要",projectURL(p.id,"brief"))));
  }
  paint();
}

// Count observed starts rather than estimating a duration from two timestamps.
function projectTimeline({box,h,label,button,link,projectURL,sessionURL,day},projects,state,today){
  const days=Array.from({length:28},(_,i)=>day(new Date(today.getFullYear(),today.getMonth(),today.getDate()-27+i)));
  const panel=box("projectTimeline"),grid=box("activityGrid"),detail=box("activityDetail");
  const modes=box("segmented creationScope");
  const range=h("strong","",days[0]+" — "+days.at(-1));
  const jump=button("",()=>{
    detail.focus({preventScroll:true});
    detail.scrollIntoView({block:"nearest",behavior:matchMedia("(prefers-reduced-motion: reduce)").matches?"instant":"smooth"});
  },"activityJump");
  detail.tabIndex=-1;
  panel.append(box("line",range,modes),box("line",label("仅含未归档的 Codex 会话 · 按本机创建日期统计"),jump),grid,detail);
  for(const [id,name] of [["all","全部会话"],["main","主会话"],["child","委派"]]){
    const option=button(name,()=>{state.creationScope=id;draw();},"segment");
    option.dataset.scope=id;modes.append(option);
  }
  function draw(){
    const scope=state.creationScope||"all";
    for(const b of modes.children)b.setAttribute("aria-pressed",String(b.dataset.scope===scope));
    const counts=days.map(()=>0);
    const rows=projects.filter(p=>!p.missing).map(p=>{
      const bins=days.map(()=>[]);
      for(const s of p.rows){
        if(!Number.isFinite(s.created)||s.created<=0||scope!=="all"&&(scope==="child")!==Boolean(s.parent))continue;
        const i=days.indexOf(day(s.created));
        if(i<0)continue;
        if(!bins[i].length)counts[i]++;
        bins[i].push(s);
      }
      return {p,bins,total:bins.reduce((n,a)=>n+a.length,0)};
    });
    const peak=Math.max(...counts);
    const chart=box("activityDays",h("strong","","新增涉及项目数"));
    const lines=rows.map(({p,bins,total})=>{
      const name=link(p.name,projectURL(p.id),"activityName clip");
      name.title=p.name;
      return box("activityRow",name,bins.map((items,i)=>{
        const n=items.length;
        const tile=button(n?String(n):"",()=>select(i,p.id),"activityCell level"+(n>=8?4:n>=4?3:n>=2?2:n?1:0));
        tile.setAttribute("aria-label",p.name+" "+days[i]+" · "+n+" 条");
        tile.disabled=!n;
        return tile;
      }),h("b","",String(total)));
    });
    function select(i,id){
      state.activityDay=days[i];state.activityProject=id;
      for(const [j,b] of [...chart.querySelectorAll("button")].entries())b.setAttribute("aria-pressed",String(i===j));
      lines.forEach((line,r)=>{
        line.querySelector(".inspected")?.classList.remove("inspected");
        if(rows[r].bins[i].length&&(!id||rows[r].p.id===id))line.children[i+1].classList.add("inspected");
      });
      const entries=rows.flatMap(({p,bins})=>!id||id===p.id?bins[i]:[]).sort((a,b)=>b.created-a.created);
      const title=rows.find(row=>row.p.id===id)?.p.name||counts[i]+" 个项目";
      jump.textContent=days[i]+" · "+title+" · "+entries.length+" 条"+(entries.length?"　查看明细":"");
      jump.disabled=!entries.length;
      const head=box("line",h("strong","",days[i]+" · "+title+" · "+entries.length+" 条"),
        id?button("查看当天全部项目",()=>select(i,null),"quiet"):label("按创建时间倒序"));
      const items=box("activityLinks");
      detail.replaceChildren(head,items);
      function append(offset){
        for(const s of entries.slice(offset,offset+8)){
          const stamp=new Date(s.created).toLocaleTimeString("zh-CN",{hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
          items.append(link([h("time","",stamp),h("span","clip",s.name),label(s.parent?"委派":"主会话"),h("span","clip",s.project.name)],sessionURL(s),"activityLink"));
        }
        if(entries.length>offset+8){
          const more=button("继续显示",()=>{more.remove();append(offset+8);},"expand");
          detail.append(more);
        }
      }
      append(0);
    }
    counts.forEach((n,i)=>{
      const bar=h("i");bar.style.height=(peak?38*n/peak:0)+"px";
      const b=button([h("b","",n||""),bar,h("time","",days[i].slice(-2))],()=>select(i,null),"activityDate");
      b.title=days[i]+" · "+n+" 个项目有新增";b.setAttribute("aria-label",b.title);
      b.onkeydown=e=>{
        const delta={ArrowLeft:-1,ArrowRight:1}[e.key];
        if(delta&&days[i+delta]){e.preventDefault();select(i+delta,null);chart.children[i+delta+1].focus();}
      };
      chart.append(b);
    });
    chart.append(label("合计"));
    grid.replaceChildren(chart,...lines);
    const i=days.includes(state.activityDay)?days.indexOf(state.activityDay):counts.lastIndexOf(peak);
    const id=rows.find(row=>row.p.id===state.activityProject&&row.bins[i].length)?.p.id;
    select(i,id||null);
    if(!peak)detail.replaceChildren(label("最近 28 天没有符合条件且已知创建时间的会话。"));
  }
  draw();return panel;
}
