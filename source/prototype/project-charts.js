import {uiText} from "./locale.js";
// Derive structure from explicit parent links. No inference from names or timestamps.
export function distribution({el,box,note,link,btn},roots,kids,parentLink,q,frames){
  const panel=box("distribution");
  if(!roots.length){panel.append(note(uiText("当前范围没有主对话。可勾选显示已归档对话。")));return panel;}
  const models=new Map(frames.model_distribution.rows.map(m=>[m.model||uiText("未记录型号"),m]));
  const branches=new Map(frames.branch_stats.rows.map(row=>[row.session,row]));
  const rows=roots.map(root=>{
    const {depth,descendants:count,outside_count:outside,children:direct}=branches.get(root.id);
    return {root,depth,count,outside,direct};
  });
  function track(a,b,max){
    const line=box("splitScale");
    for(const value of [a,b]){
      const bar=el("i");bar.style.width=100*value/Math.max(1,max)+"%";line.append(bar);
    }
    line.setAttribute("aria-hidden","true");return line;
  }
  const ranked=box("branchRank");
  const order=el("select","branchOrder");
  order.setAttribute("aria-label",uiText("协作分布排序"));
  for(const [field,name] of [["count",uiText("子 Agent 总数")],["depth",uiText("最深层级")],["outside",uiText("跨目录数量")]])order.add(new Option(name,field));
  order.value=["depth","outside"].includes(q.get("rank"))?q.get("rank"):"count";
  const max=Math.max(...rows.map(r=>r.count));
  function draw(){
    const sorted=[...rows].sort((a,b)=>b[order.value]-a[order.value]||b.count-a.count);
    ranked.replaceChildren();
    for(const r of sorted){
      const name=el("strong","",r.root.name);name.title=r.root.name;
      const dest=new URL(parentLink(r.root),location.href);
      dest.searchParams.set("rank",order.value);
      dest.searchParams.set("section","agents");
      ranked.append(link([box("branchName",name,el("small","",r.root.archived?uiText("已归档 · "):"",r.root.model||uiText("未记录型号"))),
        box("branchMeter",track(r.direct,r.count-r.direct,max),el("small","",uiText("直接 ")+r.direct+uiText(" · 间接 ")+(r.count-r.direct))),
        el("b","",r.count),el("span","",r.depth),el("span","",r.outside)],dest.href,"branchResult"));
    }
  }
  order.onchange=()=>{
    const url=new URL(location.href);url.searchParams.set("rank",order.value);
    history.replaceState(history.state,"",url);draw();
  };
  draw();
  const inventory=[...models].sort((a,b)=>b[1].main+b[1].child-a[1].main-a[1].child);
  const maxModel=inventory[0][1].main+inventory[0][1].child;
  const total=rows.reduce((n,r)=>n+r.count,0);
  panel.append(box("distTitle",el("h2","",uiText("委派分布")),order),
    note(roots.length+uiText(" 条主对话中 ")+rows.filter(r=>r.count).length+uiText(" 条有委派，共 ")+total+uiText(" 个子 Agent。选择对话查看委派树。")),
    box("distLayout",box("",box("branchColumns",[uiText("主对话"),uiText("直接 / 间接委派"),uiText("总数"),uiText("层级"),uiText("跨目录")].map(t=>el("span","",t))),ranked),
      box("modelProfile",el("h3","",uiText("模型分布")),note(uiText("按会话记录数统计，含所有层级。")),
        inventory.map(([name,m])=>box("modelBand",el("strong","",name),track(m.main,m.child,maxModel),
          el("small","",uiText("主会话 ")+m.main+uiText(" · 子 Agent ")+m.child))))));
  return panel;
}

export function toolProfile({el,box,btn,note},tools){
  const panel=box("toolProfile");
  if(!tools.size)return box("toolProfile",note(uiText("暂无工具调用记录")));
  let field="count";
  const list=box("toolBands");
  const controls=box("toolSwitch");
  function draw(){
    const values=[...tools].sort((a,b)=>(b[1][field]??-1)-(a[1][field]??-1)||b[1].count-a[1].count);
    const max=values[0][1][field]||1;
    for(const b of controls.children)b.setAttribute("aria-pressed",String(b.dataset.field===field));
    list.replaceChildren();
    for(const [name,t] of values.slice(0,6)){
      const track=box("splitScale");
      for(const n of [field==="count"?t.count-(t.failed??0):0,t.failed??0]){
        const bar=el("i");bar.style.width=n*100/max+"%";track.append(bar);
      }
      const title=el("span","",name);title.title=name;
      list.append(box("toolBand",title,track,el("b","",t.count+uiText(" 次")),el("small","",t.failed==null?uiText("失败数未知"):t.failed+uiText(" 次明确失败"))));
    }
  }
  for(const [key,name] of [["count",uiText("调用量")],["failed",uiText("明确失败")]]){
    const control=btn(name,()=>{field=key;draw();},"");
    control.dataset.field=key;controls.append(control);
  }
  draw();
  panel.append(box("distTitle",el("h3","",uiText("工具使用分布")),controls),list,
    note(uiText("按所选指标独立缩放，橙色标出明确失败。")+(tools.size>6?uiText("显示前 6 项。"):"")));
  return panel;
}

// Pair ranking comes from the same snapshot as the evidence. Resolve links on selection.
export function skillPairs({el,box,note,link,btn},pairs,skills,parentLink){
  const panel=box("pairChart");
  if(!pairs.rows.length)return panel;
  const sorted=pairs.rows.slice(0,8).map(p=>({names:[p.first,p.second],count:p.sessions}));
  const top=sorted[0].count;
  const marks=box("pairRanks"),proof=box("pairEvidence");
  function select(pair,index){
    for(const [i,node] of [...marks.children].entries())node.setAttribute("aria-pressed",String(index===i));
    proof.replaceChildren(el("strong","",uiText("共同读取 · ")+pair.count+uiText(" 个会话")));
    const [first,second]=pair.names;
    const matches=new Set(skills.get(second).map(hit=>hit.s));
    for(const {s} of skills.get(first)){
      if(!matches.has(s))continue;
      const group=box("pairSource",el("strong","",s.name));
      for(const name of pair.names){
        const item=s.review.skills.find(x=>x.name===name);
        const a=link(name+" · L"+(item.line??"—"),parentLink(s,name));
        a.dataset.target="pair:"+JSON.stringify(pair.names)+":"+name+"@"+s.id;
        group.append(a);
      }
      proof.append(group);
    }
  }
  let selected=-1;
  const focus=new URLSearchParams(location.search).get("focus");
  for(const [i,pair] of sorted.entries()){
    const fill=el("i");fill.style.width=100*pair.count/top+"%";
    const row=btn([el("span","",pair.names.join(" + ")),box("pairTrack",fill),el("b","",pair.count)],
      ()=>select(pair,i),"pairItem");
    row.title=pair.names.join(" + ");marks.append(row);
    if(focus?.startsWith("pair:"+JSON.stringify(pair.names)+":"))selected=i;
  }
  if(selected>=0)select(sorted[selected],selected);
  else proof.append(note(uiText("选择一组 Skill 查看对应会话。")));
  panel.append(el("h3","",uiText("Skill 共同读取")),note(pairs.coverage.multiple_sessions+uiText(" 个会话读取过多种 Skill · 按会话数排序，最多显示 8 组。共同读取不代表联合使用。")),
    box("pairLayout",marks,proof));
  return panel;
}

// A span is just the distance between two observed timestamps, including idle periods.
export function lifecycle({el,box,btn,note,link},roots,kids,parentLink,q,frames){
  const byId=new Map(roots.map(s=>[s.id,s]));
  const records=frames.lifecycle.rows.map(r=>({...byId.get(r.session),...r}));
  const pane=box("lifePane");
  if(!records.length){pane.append(note(uiText("当前没有同时具备创建和更新记录的主会话。")));return pane;}
  const hour=3600000;
  const date=t=>new Date(t).toLocaleDateString("sv-SE");
  const stamp=t=>new Date(t).toLocaleString("sv-SE").slice(0,16);
  const start=records[0].created,end=records.reduce((max,s)=>Math.max(max,s.updated),start);
  const position=t=>100*(t-start)/Math.max(1,end-start);
  const bands=[[uiText("全部"),0,Infinity],[uiText("不足 1 小时"),0,1],[uiText("1 小时至不足 1 天"),1,24],[uiText("1 天至不足 7 天"),24,168],[uiText("7 天及以上"),168,Infinity]];
  const controls=box("lifeBands"),lines=box("lifeLines");
  const axis=box("lifeAxis",el("strong","",uiText("主会话 / 记录模型")),box("lifeDates",date(start),el("span","",date(end))),el("span","",uiText("跨度")),el("span","",uiText("直接委派")));
  const bucket=Number(q.get("span"));
  const initial=bands[bucket]?bucket:0;
  function paint(i){
    const [,low,high]=bands[i];
    [...controls.children].forEach((b,j)=>b.setAttribute("aria-pressed",String(j===i)));
    lines.replaceChildren();
    for(const s of records){
      const hours=s.span_ms/hour;
      if(hours<low||hours>=high)continue;
      const strip=el("i");
      strip.style.left=position(s.created)+"%";strip.style.width=(position(s.updated)-position(s.created))+"%";
      const duration=hours>=24?(hours/24).toFixed(1)+uiText(" 天"):hours>=1?hours.toFixed(1)+uiText(" 小时"):Math.floor(hours*60)+uiText(" 分钟");
      const dest=new URL(parentLink(s),location.href);
      dest.searchParams.set("life","1");dest.searchParams.set("span",i);
      const entry=link([box("branchName",el("strong","",s.name),el("small","",s.archived?uiText("已归档 · "):"",s.model||uiText("型号未知"))),
        box("lifeStrip",strip),duration,el("b","",s.children)],dest.href,"lifeLine");
      entry.title=s.name+" · "+stamp(s.created)+" — "+stamp(s.updated);
      entry.setAttribute("aria-label",entry.title+uiText(" · 直接委派 ")+s.children);
      lines.append(entry);
    }
    if(!lines.childElementCount)lines.append(note(uiText("此跨度没有匹配记录。")));
  }
  bands.forEach(([name,low,high],i)=>{
    const count=records.filter(s=>s.span_ms>=low*hour&&s.span_ms<high*hour).length;
    const bar=el("i");bar.style.width=100*count/records.length+"%";
    const b=btn([el("span","",name),el("strong","",count),box("lifeScale",bar)],()=>{
      const url=new URL(location.href);url.searchParams.set("span",i);
      history.replaceState(history.state,"",url);paint(i);
    },"lifeChoice");
    controls.append(b);
  });
  paint(initial);
  pane.append(note(uiText("按本地创建时间排序 · 从创建到最后更新，含空闲间隔。")+frames.lifecycle.coverage.invalid_times+uiText(" 条时间缺失或异常，未绘入。")),
    controls,axis,lines);
  return pane;
}
