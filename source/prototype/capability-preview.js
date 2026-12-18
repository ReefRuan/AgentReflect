import {uiText,english} from "./locale.js";
// The overview and the detailed review share one project snapshot.
import {atlasParams} from "./apollo-atlas.js";

const types={skills:"Skill",tools:uiText("本地工具"),mcp:"MCP"};
const roles=[uiText("仅主对话"),uiText("双方都有"),uiText("仅子 Agent")];
function records(session,metric){
  if(metric==="skills")return session.review?.skills||[];
  return (session.review?.tools||[]).filter(item=>item.name.startsWith("MCP · ")===(metric==="mcp"));
}
function collect(sessions,kids,metric){
  const hits=new Map();
  for(const s of sessions){
    for(const item of records(s,metric)){
      if(!hits.has(item.name))hits.set(item.name,[]);
      hits.get(item.name).push({s,item});
    }
  }
  function branch(root){
    const members=new Set([root]);
    for(const s of members)for(const child of kids(s))members.add(child);
    const names=[[],[],[]];
    for(const [name,list] of hits){
      const main=list.some(({s})=>s===root);
      const child=list.some(({s})=>s!==root&&members.has(s));
      if(main||child)names[main?(child?1:0):2].push(name);
    }
    const missing=[...members].filter(s=>s.review?.status!=="observed");
    return {root,members,names,missing,total:names.flat().length};
  }
  return {hits,branch};
}

export function capabilityCoverage({el,box,btn,link,url,syncCollaboration},content,sessions,top,kids,q,boardTools,extra){
  let query="";
  let rankScroll=0;
  const board=box("cvBoard");
  content.append(board);
  const label=(v,c="")=>el("span",c,v);
  const num=n=>el("b","",String(n));
  function action(value,cls,pressed,run){
    const button=btn(value,run,cls);
    if(pressed!=null)button.setAttribute("aria-pressed",pressed);
    return button;
  }
  function change(values,focus){
    for(const [key,value] of Object.entries(values))value?q.set(key,value):q.delete(key);
    for(const k of ["focus","visit","skill"])q.delete(k);
    const state={...history.state};
    delete state.place;
    history.replaceState(state,"","?"+q);
    const scroll=board.querySelector(".cvRows").scrollTop;
    const treeScroll=board.querySelector(".cvMembers")?.scrollTop;
    const projectScroll=board.querySelector(".cvProjectList")?.scrollTop;
    if(values.cap)rankScroll=board.querySelector(".cvList").scrollTop;
    else if("center" in values||"metric" in values)rankScroll=0;
    render();
    if(!("metric" in values))board.querySelector(".cvRows").scrollTop=scroll;
    if(!q.has("cap"))board.querySelector(".cvList").scrollTop=rankScroll;
    if(treeScroll!=null&&!("center" in values)&&board.querySelector(".cvMembers"))board.querySelector(".cvMembers").scrollTop=treeScroll;
    if(projectScroll!=null&&!("metric" in values)&&board.querySelector(".cvProjectList"))board.querySelector(".cvProjectList").scrollTop=projectScroll;
    const target=focus&&board.querySelector(focus);
    target?.focus({preventScroll:true});
    if(values.center)board.querySelector(".cvDrill")?.scrollIntoView({block:"nearest"});
  }
  function render(){
    const metric=Object.hasOwn(types,q.get("metric"))?q.get("metric"):"skills";
    const {hits,branch}=collect(sessions,kids,metric);
    const branches=top.map(branch).sort((a,b)=>b.total-a.total);
    const center=q.get("center");
    const chosen=branches.find(g=>[...g.members].some(s=>s.id===center));
    // center locates the group, pick identifies a single session (including its root).
    if(chosen&&chosen.root.id!==center){
      q.set("pick",center);q.set("center",chosen.root.id);
      history.replaceState(history.state,"","?"+q);
    }
    const member=chosen&&[...chosen.members].find(s=>s.id===q.get("pick"));
    syncCollaboration(chosen?.root.id,member?.id);
    const current=member?new Set([member]):chosen?.members||new Set(sessions);
    const byCoverage=([a,x],[b,y])=>y.length-x.length||a.localeCompare(b);
    const projectRank=[...hits].sort(byCoverage);
    const times=item=>metric==="skills"?item.reads:item.count;
    const ranked=chosen?projectRank.map(([name,items])=>[name,items.filter(({s})=>current.has(s))])
      .filter(([,list])=>list.length).sort(member?([a,x],[b,y])=>times(y[0].item)-times(x[0].item)||a.localeCompare(b):byCoverage):projectRank;
    const active=ranked.find(([name])=>name===q.get("cap"));
    const switches=box("cvSwitch",Object.entries(types).map(([k,t])=>action(t,"",k===metric,
      ()=>change({metric:k,cap:null},".cvSwitch [aria-pressed=true]"))));
    switches.setAttribute("role","group");switches.setAttribute("aria-label",uiText("能力类型"));
    const coverageLabel=metric==="skills"?"sessions with reads":"sessions with calls";
    const count=metric==="skills"?uiText("读取"):uiText("调用");
    function totals(group,items,cls){
      const observed=new Set(items.flatMap(([,list])=>list.map(({s})=>s)));
      const unknown=[...group].filter(s=>s.review?.status!=="observed");
      return box("cvTotals "+cls,box("",num(items.length),label(english?(metric==="skills"?"skills":metric==="tools"?"tools":"MCP tools"):uiText("种 ")+types[metric])),
        box("",num(observed.size),label("/ "+group.size+(english?" "+coverageLabel:uiText(" 会话有")+count+uiText("记录")))),
        box("",num(unknown.length),label(uiText("会话观测不完整"))));
    }
    extra.hidden=Boolean(chosen||active);
    const stats=totals(new Set(sessions),projectRank,chosen?"cvProjectStats":"cvProjectStats cvStats");
    stats.setAttribute("aria-label",uiText("全项目"));
    const header=box("cvTop",el("h2","",uiText("能力概览")),switches,stats,boardTools);
    const legend=box("cvLegend",roles.map((name,i)=>label(name,"cvType cvRole"+i)));
    const search=el("input","cvSearch");
    search.type="search";search.placeholder=uiText("搜索对话或模型");
    search.setAttribute("aria-label",uiText("搜索对话名称、曾用名或模型"));
    search.value=query;
    const left=el("section","cvCompare",box("cvTitle",label("01","cvNo"),el("h2","",uiText("主对话与委派")),search));
    const rows=box("cvRows");
    const empty=el("p","cvNote",uiText("没有匹配的对话"));
    const filters=[];
    search.oninput=()=>{
      query=search.value;
      const key=query.trim().toLowerCase();
      for(const {row,text} of filters)row.hidden=!text.includes(key);
      empty.hidden=filters.some(({row})=>!row.hidden);
    };
    const max=Math.max(1,...branches.map(g=>g.total));
    const step=Math.max(1,Math.ceil(max/5)),scale=step*Math.ceil(max/step);
    const axis=box("cvTicks",Array.from({length:scale/step+1},(_,i)=>label(i*step)));
    left.append(box("cvLine cvLabels",label(uiText("主对话")),axis,label(uiText("种类")),label(uiText("不完整"))));
    for(const g of branches){
      const isSelected=g===chosen;
      const bar=box("cvBar");
      const info=[];
      for(const [i,names] of g.names.entries()){
        if(!names.length)continue;
        const seg=label(names.length/scale>.095?names.length:"","cvPart cvRole"+i);
        seg.style.width=100*names.length/scale+"%";bar.append(seg);
        info.push(roles[i]+" "+names.length+uiText(" 种"));
      }
      bar.style.backgroundSize=100*step/scale+"% 100%";
      const missing=g.missing.length;
      const title=label(g.root.name,"cvName");
      if(g.root.archived)title.prepend(label(uiText("已归档"),"archiveMark"));
      const row=action([title,bar,num(g.total===0&&missing===g.members.size?"—":g.total),label(missing?missing+" / "+g.members.size:"—","cvMissing")],
        "cvLine cvBranch",isSelected,()=>change({center:isSelected?null:g.root.id,pick:null,cap:null},'.cvBranch[data-branch="'+CSS.escape(g.root.id)+'"]'));
      row.dataset.branch=g.root.id;
      row.title=g.root.name+" · "+(info.join(" · ")||uiText("未见记录"))+(missing?" · "+missing+uiText(" 个会话观测不完整"):"");
      row.setAttribute("aria-label",row.title);
      if(active&&!g.names.some(group=>group.includes(active[0])))row.classList.add("cvDim");
      const text=[...g.members].flatMap(s=>[s.name,s.model,...(s.nameHistory||[]).map(n=>n.name)]).join(" ").toLowerCase();
      filters.push({row,text});
      rows.append(row);
    }
    search.oninput();
    left.append(rows,empty,legend);
    const clear=()=>change({center:null,pick:null,cap:null},".cvSearch");
    const overview=el("section",chosen?"cvProjectRank":"cvRank cvProjectRank",
      box("cvTitle",label("02","cvNo"),el("h2","",types[metric]+uiText(" 覆盖排行")),label(uiText("全项目 · 按会话数"),"cvNote")));
    if(chosen||!active)overview.append(box("cvRankLabels cvLabels",label(types[metric]+uiText(" 名称")),label(english?"Sessions":uiText("有")+count+uiText("记录的会话数"))));
    const right=chosen?el("section","cvRank cvInspector"):overview;

    const grids=[box("cvGrid cvOverview",left,overview)];
    const hiddenSelection=q.has("center")&&!chosen||q.has("pick")&&!member;
    if(hiddenSelection)grids.push(el("p","cvNote",uiText("所选会话不在当前范围内。")));
    function rankItems(items,global){
      const rows=box(global?"cvProjectList":"cvList");
      for(const [name,entries] of items){
        const compact=name.replace(/^MCP · /,"");
        const line=member&&!global?entries[0].item:null;
        const value=line?times(line):entries.length;
        const max=line?times(items[0][1][0].item):items[0][1].length;
        const fill=el("i");fill.style.width=100*value/Math.max(1,max)+"%";
        const role=!global&&chosen&&!member?chosen.names.findIndex(names=>names.includes(name)):0;
        const entry=action([label(compact,"cvName"),box("cvSmall",fill),num(value)],
          "cvRankRow "+(global?"cvProjectItem":"cvItem")+" cvRole"+role,null,
          ()=>change(global?{center:null,pick:null,cap:name}:{cap:name},".cvDetail button"));
        entry.title=name+" · "+(line?count+" "+value+uiText(" 次"):entries.length+uiText(" 个会话")+(global||!chosen?"":" · "+roles[role]));
        entry.setAttribute("aria-label",entry.title);
        rows.append(entry);
      }
      if(!items.length)rows.append(el("p","cvNote",uiText("当前范围没有可核对的")+count+uiText("记录。")));
      return rows;
    }
    if(chosen){
      overview.append(rankItems(projectRank,true),el("p","cvNote",uiText("选择名称可查看全项目记录。")));
      const tree=el("section","cvTree",box("cvTitle",label("03","cvNo"),el("h2","",uiText("委派树")),
        label(chosen.members.size+uiText(" 个会话"),"cvNote"),action(uiText("收起"),"cvClear",null,clear)));
      const columns=Object.keys(types);
      tree.append(box("cvMember cvLabels",label(uiText("会话 · 按能力种类统计")),columns.map(k=>label(types[k],k===metric?"cvCurrent":""))));
      const members=box("cvMembers");
      const seen=new Set();
      function appendSession(s,depth,parent){
        if(seen.has(s))return;
        seen.add(s);
        const selected=s===member;
        const identity=box("cvIdentity",label(s.name,"cvName"),
          label([depth?uiText("子 Agent"):uiText("主对话"),s.model,s.review?.status!=="observed"?uiText("观测不完整"):""].filter(Boolean).join(" · "),"cvNote"));
        identity.style.setProperty("--depth",Math.min(depth,6));
        const entry=action([identity,columns.map(k=>{
          const size=new Set(records(s,k).map(item=>item.name)).size;
          return label((size||s.review?.status==="observed")?size:"—",k===metric?"cvCurrent":"");
        })],"cvMember cvSession",selected,()=>change({pick:selected?null:s.id,cap:null},'.cvSession[data-id="'+CSS.escape(s.id)+'"]'));
        entry.dataset.id=s.id;
        entry.title=s.name+(parent?uiText(" · 上级 ")+parent.name:"");
        members.append(entry);
        for(const child of kids(s))appendSession(child,depth+1,s);
      }
      appendSession(chosen.root,0);
      tree.append(members);
      grids.push(box("cvGrid cvDrill",tree,right));
      const subject=member||chosen.root;
      const toggle=member?action(uiText("查看整组"),"cvClear",null,()=>change({pick:null,cap:null},".cvInspector .cvClear")):null;
      const deep=member&&!active?link(uiText("深入观察"),url("sessions",member.id)+"&section=skills&from=skills&"+atlasParams(q),"cvExplore"):null;
      const title=el("h2","",subject.name);title.title=subject.name;
      right.append(box("cvTitle",title,toggle,deep),
        box("cvScope",label(member?uiText("仅本会话"):uiText("含全部委派"),"cvNote"),
          member?box("cvTotals cvStats",label(ranked.length+uiText(" 种 ")+types[metric],"cvNote"),
            label(member.review?.status==="observed"?uiText("按")+count+uiText("次数排序"):uiText("观测不完整 · 仅列已记录的")+count,"cvNote")):
          totals(current,ranked,"cvStats")));
      if(!member){
        const parts=chosen.names.map((names,i)=>box("cvBreak",label(roles[i],"cvType cvRole"+i),num(names.length)));
        right.append(box("cvParts",parts));
      }
    }
    if(active){
      const list=box("cvList");
      const [name,items]=active;
      right.append(box("cvDetail",el("strong","",name),action(member?uiText("返回列表"):uiText("返回排行"),"cvClear",null,()=>change({cap:null}))));
      const roots=new Map();
      for(const g of branches)for(const member of g.members)roots.set(member,g.root);
      for(const {s,item} of items){
        const href=url("sessions",s.id)+"&from=skills&section=skills&"+atlasParams(q)+"&"+(metric==="skills"?"skill":"tool")+"="+encodeURIComponent(name);
        const line=metric==="skills"?item.reads+uiText(" 次读取 · L")+item.line:item.count+uiText(" 次调用")+(item.failed==null?"":" · "+item.failed+uiText(" 次明确失败"));
        const root=roots.get(s);
        const role=root&&root!==s?(chosen?uiText("子 Agent"):root.name+uiText(" 的子 Agent")):uiText("主对话");
        const proof=link([box("cvSource",label(s.name),label(role+" · "+line,"cvNote")),label(uiText("深入观察"),"cvGo")],href,"cvProof");
        proof.setAttribute("aria-label",s.name+" · "+role+" · "+line+uiText(" · 深入观察"));
        list.append(proof);
      }
      right.append(list);
    }else right.append(rankItems(ranked,false));
    if(active||ranked.length)right.append(el("p","cvNote",active?uiText("深入观察后可返回此处。"):member?uiText("数字为")+count+uiText("次数，点击名称查看记录。"):chosen?uiText("数字为组内有")+count+uiText("记录的会话数。"):uiText("选择名称可查看全项目记录。")));
    board.replaceChildren(header,...grids,
      el("p","cvNote",uiText("Codex 主对话及其委派 · ")+(metric==="skills"?uiText("仅统计成功读取的 SKILL.md。读取不代表采纳。"):uiText("按已记录的工具名称去重。调用不代表成功。"))+uiText(" 记录不全时，可能遗漏部分使用情况。")));
    const picked=board.querySelector(".cvSession[aria-pressed=true]");
    if(picked&&picked.offsetTop+picked.offsetHeight>picked.parentElement.clientHeight)
      picked.parentElement.scrollTop=picked.offsetTop-picked.parentElement.clientHeight/2;
    const selected=rows.querySelector("[aria-pressed=true]");
    if(selected&&!selected.hidden){
      const offset=selected.getBoundingClientRect().top-rows.getBoundingClientRect().top;
      if(offset+selected.offsetHeight>rows.clientHeight)rows.scrollTop=offset-rows.clientHeight/2;
    }
  }
  render();
}
