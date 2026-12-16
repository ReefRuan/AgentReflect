import {navigate} from "./navigation.js";
// A design preview only. Project layout will be owned by the Agent-managed configuration.
export const taskBoardName="任务与交互";
export function taskBoardPreference(project){
  const key="apollo.collaboration.work."+project.id;
  let visible=true;
  try{visible=localStorage.getItem(key)!=="hidden";}catch{}
  return {
    get visible(){return visible;},
    toggle(){
      visible=!visible;
      let saved=true;
      try{if(visible)localStorage.removeItem(key);else localStorage.setItem(key,"hidden");}
      catch{saved=false;}
      this.onchange?.();
      return saved;
    }
  };
}

const contentByBoard={
  sessions:["Session 列表","对话历程","分段词云","消息原文","执行记录与能力"],
  collaboration:["协作结构","委派与工作分布","Agent 与模型构成","协作时间线","协作演变"],
  distribution:["委派分布","模型分布","会话生命周期","新建趋势"],
  skills:["主对话与委派","能力覆盖排行","读取与调用证据","Skill 共同读取","工具使用分布"],
  work:["工单统计","修订证据","执行记录"],
  brief:["接手摘要","工单证据"]
};
const atlasContents={
  revisions:["工单修订","评审与采纳"],
  events:["创建与委派"],
  shared:["共同读取"],
  tree:["委派树","子 Agent 信息"],
  map:["关系图","节点详情"],
  time:["活动与等待","时间范围","跨会话重叠","记录详情"],
  flow:["最近工单写入","写入证据"],
  diff:["时段对比","来源详情"]
};
export function projectBoards(ui,nav,project,boards,panel,separateTools,optional){
  const {root,btn,el,box,note}=ui;
  const shortcut=nav.lastElementChild;
  nav.classList.add("projectBoards");
  const plus=()=>el("i","boardPlus");
  const add=btn([plus(),"添加看板"],()=>preview(false,true),"boardAdd");
  add.setAttribute("aria-label","添加看板");
  add.title="添加看板";
  const edit=btn([el("i","boardPen"),"修改布局"],()=>preview(true),"boardEdit");
  edit.title="修改看板内容与布局";
  for(const b of [add,edit])b.setAttribute("aria-haspopup","dialog");
  const tools=box("panelTools",btn([plus(),"添加面板"],()=>preview(false),"panelAdd"),edit);
  tools.firstChild.setAttribute("aria-haspopup","dialog");
  shortcut.before(add);
  if(!separateTools)shortcut.before(tools);
  return tools;

  function preview(editing,newBoard=false){
    const title=newBoard?"添加看板":editing?"修改看板内容与布局":"添加面板";
    const dialog=el("dialog","boardDialog");
    dialog.setAttribute("aria-label",title);
    root.append(dialog);
    dialog.onclose=()=>dialog.remove();
    const close=btn("×",()=>dialog.close(),"boardClose");
    close.setAttribute("aria-label","关闭");
    const query=new URLSearchParams(location.search);
    const mode=query.get("mode")||"map";
    const board=panel==="work"?taskBoardName:boards.find(([key])=>key===panel)?.[1]||"对话列表";
    const parts=(panel==="atlas"||query.has("mode"))&&Object.hasOwn(atlasContents,mode)?atlasContents[mode]:contentByBoard[panel];
    const context=parts&&parts!==contentByBoard[panel]?board+" / "+parts[0]:board;
    const custom=optional&&panel==="collaboration"&&!newBoard;
    const options=newBoard?["新建看板","使用看板模板"]:editing?["整体布局",...(parts||[]),...(custom&&optional.visible?[taskBoardName]:[]),"看板顺序"]:["图表","统计指标","表格","文本说明","从模板添加"];
    const choices=box("boardChoices");
    choices.setAttribute("role","group");
    choices.setAttribute("aria-label",editing?"要修改的内容":"要添加的内容");
    let target;
    const input=el("textarea","boardRequest");
    input.rows=3;
    const label=el("span");
    const status=el("span","boardStatus");
    status.setAttribute("role","status");
    const copy=btn("复制调整要求",async()=>{
      const scope=newBoard||target==="看板顺序"?"项目看板目录":"「"+context+"」看板";
      const instruction=["请调整项目「"+project.name+"」的"+scope+"。",newBoard?"请按「"+target+"」添加一个项目看板。":target==="从模板添加"?"请从模板添加面板。":(editing?"修改":"添加")+"「"+target+"」。",
        input.value.trim(),"通过项目配置定义看板顺序和内容，保留其他设置。仅在配置缺省时使用默认解析。"].join("\n");
      try{
        await navigator.clipboard.writeText(instruction);
        status.textContent="已复制。请粘贴到 Agent 对话中，再确认发送。";
      }catch{
        const fallback=el("textarea","boardRequest");
        fallback.readOnly=true;fallback.value=instruction;
        fallback.setAttribute("aria-label","待复制的要求");
        dialog.append(fallback);fallback.focus();fallback.select();
        status.textContent="请手动复制已选文字";
        copy.disabled=true;
      }
    },"boardCopy");
    function refresh(){
      dialog.querySelector("textarea[readonly]")?.remove();
      copy.disabled=!input.value.trim();
      status.textContent="复制后需自行发送，当前配置不会改变。";
    }
    input.oninput=refresh;
    function choose(type){
      target=type;
      for(const b of choices.children)b.setAttribute("aria-pressed",String(b.textContent===type));
      label.textContent=newBoard?"看板名称与用途":editing?"希望怎样调整":"希望展示什么";
      input.placeholder=({
        "图表":"例如，在看板顶部增加一张最近七天的 会话活动趋势图。",
        "统计指标":"例如，显示本周活跃的子 Agent 数量。",
        "表格":"例如，按会话列出 Skill 读取次数和最近读取时间。",
        "文本说明":"例如，在标题下说明当前统计覆盖的时间范围。",
        "从模板添加":"例如，在能力覆盖排行下方增加工具调用趋势。",
        "看板顺序":"例如，把能力复盘移到对话列表之后。",
        "整体布局":"例如，给主要图表更多宽度，把详情移到下方。"
      })[type]||"描述「"+type+"」要显示的数据、筛选条件或位置。";
      refresh();
    }
    for(const option of options)choices.append(btn(option,()=>choose(option),"boardChoice"));
    choose(options[0]);
    dialog.append(box("boardTop",el("h2","",title),close),
      box("boardSource",el("strong","",project.name+" / "+(newBoard?"项目看板目录":context)),el("span","","起草调整要求")),
      el("h3","",editing?"要修改的内容":"要添加的内容"),choices,
      el("label","boardLabel",label,input),
      note("写好要求后，复制给 Agent 处理。也可以直接管理自定义看板。"),
      btn(editing?"管理自定义看板":"从此项目的数据创建看板",()=>navigate(editing?"apollo.html?view=protection&tab=boards":"datasets.html?dataset=session_directory&project="+encodeURIComponent(project.id)),"textLink"),
      box("boardFooter",status,copy));
    if(custom){
      const hint=el("small");
      const toggle=btn("",()=>{
        const saved=optional.toggle();
        sync(saved);
      },"boardToggle");
      function sync(saved){
        toggle.textContent=optional.visible?"隐藏":"显示";
        toggle.setAttribute("aria-label",(optional.visible?"隐藏":"显示")+taskBoardName);
        hint.textContent=(optional.visible?"已显示":"已隐藏")+" · "+(saved?"仅对本浏览器中的当前项目生效":"仅本次浏览");
        if(editing){
          const previous=[...choices.children].find(b=>b.textContent===taskBoardName);
          if(!optional.visible){
            previous?.remove();
            if(target===taskBoardName)choose(options[0]);
          }else if(!previous)choices.lastChild.before(btn(taskBoardName,()=>choose(taskBoardName),"boardChoice"));
        }
      }
      sync(true);
      dialog.querySelector(".boardSource").after(box("boardVisibility",box("",el("strong","",taskBoardName+" · 我的自定义看板"),hint),toggle));
    }
    dialog.showModal();
    choices.firstElementChild.focus();
  }
}
