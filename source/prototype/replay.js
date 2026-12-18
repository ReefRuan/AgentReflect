import {uiText} from "./locale.js";
import {dataButton,inputs} from "./board-data.js";
import {dataset,transform} from "./analysis.js";
import {analyticalView} from "./analysis-views.js";
import {queryDataset} from "./dataset-client.js";


export function replay(ui,frame,data,q,url){
  const {el,box,btn,note,link,actions,stages}=ui;
  const host=box("replay");
  const choose=el("select","",new Option(uiText("选择要回放的工单"),""));
  choose.disabled=true;
  choose.setAttribute("aria-label",uiText("回放范围"));
  const top=frame?note(uiText("显示 Codex 与 DSH 有创建时间的记录，按创建顺序排列。")):box("rxHead",el("strong","",uiText("工单修订")),choose);
  const stage=box("rxStage",note(uiText("正在整理记录…")));
  const modes=box("rxViews",ui.views);
  host.append(modes,top,stage);
  const stamp=t=>new Date(t).toLocaleString("sv-SE",{timeZone:"Asia/Shanghai"});
  const times=(frame?.rows||[]).filter(s=>s.created!=null).sort((a,b)=>a.created-b.created);
  const labels=new Map((frame?.rows||[]).map(s=>[s.session,s.name||s.agent+uiText(" · 未命名")]));
  const entries=times.map((s,i)=>({
    time:s.created,actor:s.agent==="dsh"?"DSH":"Codex",key:s.session,
    action:s.kind==="delegated"?uiText("委派"):s.kind==="linked"?uiText("关联"):uiText("创建"),
    summary:labels.get(s.session),
    detail:s.parent?uiText("父会话 · ")+labels.get(s.parent):s.kind!=="session"?uiText("父会话不在读取范围内"):uiText("未观察到父会话"),
    href:s.agent==="codex"?url("sessions",s.session)+"&from=atlas&mode=events&step="+(i+1):null
  }));
  const scope={project:data.project,...(q.get("archived")==="1"?{archived:1}:{})};
  const stations=frame?[{name:frame.name,frame,meta:frame.meta,params:scope,where:{}}]:[];
  let tasks=[],timer,collaboration,team;
  const inspect=dataButton(()=>{
    const task=choose.value;
    if(task&&team){
      const names=["team_events","collaboration_events"];
      return {title:uiText("工单修订"),tables:inputs(team,names,{task},{team_events:{task},collaboration_events:{task}}),
        note:uiText("仅展示所选工单。请求与处置按关联标识配对，工单说明取自同一响应。")};
    }
    return {title:uiText("会话创建与委派"),tables:stations};
  },host);
  function render(task,first){
    clearInterval(timer);timer=null;
    inspect.disabled=!task&&!frame;
    if(!task&&!frame){stage.replaceChildren(note(uiText("请选择一份有修订记录的工单。")));return;}
    const items=task?task.events.map(e=>({
      time:e.time,actor:e.actor,key:e.writerRef,action:actions[e.action]||e.action,
      summary:e.evidence||e.next||(uiText("进入 ")+(stages[e.stage]||e.stage)+uiText(" 阶段")),detail:e.next&&e.evidence?uiText("下一步 · ")+e.next:"",
      href:url("work")+"&task="+encodeURIComponent(task.id)+"&rev="+e.rev,rev:e.rev
    })):entries;
    stage.replaceChildren();
    if(!items.length){stage.append(note(task?uiText("该工单还没有修订。"):uiText("未读到有创建时间的会话。")));return;}
    const records=task&&collaboration?.rows.filter(x=>x.task===task.id);
    const ledger=records?.length?transform({...collaboration,rows:records},{name:"review_trail",method:"handoffs"}):null;
    const n=items.length,known=new Set(items.map(e=>e.key).filter(Boolean)).size;
    const metric=(name,v)=>box("",el("span","",name),el("b","",String(v)));
    const same=items.filter((e,i)=>i>0&&Math.floor(Date.parse(e.time)/1000)===Math.floor(Date.parse(items[i-1].time)/1000)).length;
    const total=box("rxMetrics",metric(task?uiText("修订"):uiText("已知创建时间"),n),metric(task?uiText("已知写入来源"):uiText("委派与关联"),task?known:items.filter(x=>x.action!==uiText("创建")).length),
      task?metric(uiText("已记录返回工位"),ledger?new Set(records.filter(x=>x.kind==="reply").map(x=>x.actor)).size:uiText("未知")):metric(uiText("缺少时间"),frame.rows.length-n),
      task?metric(uiText("阻塞报告"),items.filter(x=>x.action===actions.block).length):metric(uiText("DSH 会话"),times.filter(x=>x.agent==="dsh").length),task?metric(uiText("同秒相邻修订"),same+uiText(" 对")):null);
    let pos=Number.isInteger(first)&&first>=0?Math.min(n-1,first):-1;
    const range=el("input");range.type="range";range.min=-1;range.max=n-1;
    range.setAttribute("aria-label",uiText("回放位置"));
    const readout=el("output"),info=box("rxInfo"),plot=box("rxPlot");
    const prev=btn(uiText("上一步"),()=>go(pos-1)),next=btn(uiText("下一步"),()=>go(pos+1));
    const play=btn(uiText("播放"),()=>{
      if(timer)return stop();
      if(pos===n-1||pos<0)show(0);
      play.textContent=uiText("暂停");
      timer=setInterval(()=>{if(!host.isConnected||document.hidden)return stop();show(pos+1);},1600);
    },"rxPlay");
    play.disabled=n<2;
    function stop(){clearInterval(timer);timer=null;play.textContent=uiText("播放");}
    function go(i){stop();show(i);}
    range.oninput=()=>go(+range.value);
    const controls=box("rxControls",play,prev,next,range,readout);
    const graph=box("rxGraph",box("rxHead",el("strong","",task?uiText("工单修订 · 按序号"):uiText("创建事件 · 按先后顺序")),el("small","",uiText("等距显示  /  北京时间"))),plot,controls);
    stage.append(total,box("rxBody",graph,info));
    function show(i){
      pos=i;
      if(i===n-1)stop();
      const e=items[i];
      prev.disabled=i<=0;next.disabled=i===n-1;
      range.value=i;readout.textContent=(i<0?uiText("未选中"):i+1)+" / "+n;
      range.setAttribute("aria-valuetext",readout.textContent);
      const start=Math.max(0,Math.min(n-12,i-5)),slice=items.slice(start,start+12);
      const keys=[...new Set(slice.map(x=>x.actor))];
      const focus=plot.contains(plot.getRootNode().activeElement);
      plot.replaceChildren();
      plot.style.gridTemplateColumns="minmax(92px, 1fr) repeat("+slice.length+",minmax(30px, 1fr))";
      plot.append(el("small","",task?uiText("工单别名"):uiText("来源")),...slice.map((x,j)=>el("small",i===start+j?"hot":"",x.rev?"r"+x.rev:String(start+j+1))));
      for(const k of keys){
        plot.append(el("b","",k));
        slice.forEach((x,j)=>{
          const point=x.actor===k?btn(x.action,()=>go(start+j),"rxPoint"):null;
          if(point){
            point.title=stamp(x.time)+" · "+x.actor+" · "+x.action;
            point.setAttribute("aria-label",point.title+" · "+(start+j+1));
            point.setAttribute("aria-pressed",String(i===start+j));
          }
          plot.append(box("rxTrack"+(i===start+j?" active":""),point));
        });
      }
      if(focus)plot.querySelector('[aria-pressed="true"]')?.focus({preventScroll:true});
      const u=new URL(location.href);
      if(!e){
        if(task)ui.views.href=url("work")+"&task="+encodeURIComponent(task.id);
        info.replaceChildren(el("h2","",task?uiText("工单修订概览"):uiText("项目创建记录")),note(uiText("选择事件可查证据，播放从第一条开始。")));
        u.searchParams.delete("step");history.replaceState(history.state,"",u);return;
      }
      info.replaceChildren(el("small","",stamp(e.time)),el("h2","",e.actor+" · "+e.action),
        el("p","",e.summary),e.detail?note(e.detail):"",e.href?link(task?uiText("核验工单证据 · r")+e.rev:uiText("查看会话"),e.href):note(uiText("仅有目录元数据")));
      if(task)ui.views.href=url("work")+"&task="+encodeURIComponent(task.id)+"&rev="+e.rev;
      u.searchParams.set("step",i+1);history.replaceState(history.state,"",u);
    }
    show(pos);
    const source=task?"team_events":"workstations";
    stage.append(box("rxFoot",note(task?
      uiText("角色来自工单。相邻修订的时间差不能说明谁在等待，未记录起止的等待时长未知。"):
      uiText("只按创建时间排列，同一项目下的独立对话不自动建立委派关系。DSH · ")+frame.coverage.dsh),
      link(uiText("查看数据血缘"),"datasets.html?dataset="+source+"&mode=lineage"+(task?"&task="+encodeURIComponent(task.id):"&project="+encodeURIComponent(data.project)+(q.get("archived")==="1"?"&archived=1":"")))));
    if(task)stage.append(link(uiText("查看 Agent 自定义看板"),"apollo.html?view=protection&tab=boards&origin=agent","rxCompare"));
    if(ledger){
      stage.append(analyticalView(ledger),link(uiText("查看协作事件表"),"datasets.html?dataset=collaboration_events&task="+encodeURIComponent(task.id)+"&mode=lineage"));
    }else if(task)stage.append(note(uiText("暂无独立评审记录，无法从工单写入人推断评审和采纳情况。")));
  }
  function change(){
    const task=tasks.find(t=>t.id===choose.value);
    const u=new URL(location.href);
    if(task)u.searchParams.set("task",task.id);else u.searchParams.delete("task");
    ui.views.href=url("work")+(task?"&task="+encodeURIComponent(task.id):"");
    u.searchParams.delete("step");
    history.replaceState(history.state,"",u);
    render(task,-1);
  }
  choose.onchange=change;
  modes.append(inspect);
  async function init(){
    if(!frame&&data.local){
      try{
        const result=await queryDataset("team",{include:"team_events,collaboration_events"});
        collaboration=dataset("collaboration_events",result.frames.collaboration_events,result.meta);
        if(collaboration.coverage.invalid)host.prepend(note(uiText("协作日志有 ")+collaboration.coverage.invalid+uiText(" 条格式异常，当前记录不完整。")));
        team=result;
        const revisions=new Map(result.frames.team_events.rows.map(row=>[row.task+"@"+row.rev,row]));
        for(const t of result.data.tasks)for(const e of t.events){
          const record=revisions.get(t.id+"@"+e.rev);
          if(!record)throw Error(uiText("缺少工单修订"));
          Object.assign(e,{time:record.time,actor:record.actor,action:record.action,stage:record.stage});
        }
        tasks=result.data.tasks.filter(t=>t.events.length).sort((a,b)=>b.events.at(-1).time.localeCompare(a.events.at(-1).time));
        for(const t of tasks)choose.add(new Option(t.id+" · "+t.title,t.id));
      }catch{host.prepend(note(uiText("工单读取失败，请刷新重试。")));}
    }
    const task=tasks.find(t=>t.id===q.get("task"));
    if(!frame&&q.has("task")&&!task)host.prepend(note(uiText("未找到该工单的修订记录。")));
    choose.value=task?.id||"";choose.disabled=!tasks.length;
    render(task,Number.parseInt(q.get("step"),10)-1);
  }
  init();
  return host;
}
