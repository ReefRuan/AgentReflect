import {uiText} from "./locale.js";
import {boardPrompt} from "./agent-prompts.js";
import {navigate} from "./navigation.js";
// A design preview only. Project layout will be owned by the Agent-managed configuration.
export const taskBoardName=uiText("任务与交互");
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
  sessions:[uiText("Session 列表"),uiText("对话历程"),uiText("分段词云"),uiText("消息原文"),uiText("执行记录与能力")],
  collaboration:[uiText("协作结构"),uiText("委派与工作分布"),uiText("Agent 与模型构成"),uiText("协作时间线"),uiText("协作演变")],
  distribution:[uiText("委派分布"),uiText("模型分布"),uiText("会话生命周期"),uiText("新建趋势")],
  skills:[uiText("主对话与委派"),uiText("能力覆盖排行"),uiText("读取与调用证据"),uiText("Skill 共同读取"),uiText("工具使用分布")],
  work:[uiText("工单统计"),uiText("修订证据"),uiText("执行记录")],
  brief:[uiText("接手摘要"),uiText("工单证据")]
};
const atlasContents={
  revisions:[uiText("工单修订"),uiText("评审与采纳")],
  events:[uiText("创建与委派")],
  shared:[uiText("共同读取")],
  tree:[uiText("委派树"),uiText("子 Agent 信息")],
  map:[uiText("关系图"),uiText("节点详情")],
  time:[uiText("活动与等待"),uiText("时间范围"),uiText("跨会话重叠"),uiText("记录详情")],
  flow:[uiText("最近工单写入"),uiText("写入证据")],
  diff:[uiText("时段对比"),uiText("来源详情")]
};
export function projectBoards(ui,nav,project,boards,panel,separateTools,optional){
  const {root,btn,el,box,note}=ui;
  const shortcut=nav.lastElementChild;
  nav.classList.add("projectBoards");
  const plus=()=>el("i","boardPlus");
  const add=btn([plus(),uiText("添加看板")],()=>preview(false,true),"boardAdd");
  add.setAttribute("aria-label",uiText("添加看板"));
  add.title=uiText("添加看板");
  const edit=btn([el("i","boardPen"),uiText("修改布局")],()=>preview(true),"boardEdit");
  edit.title=uiText("修改看板内容与布局");
  for(const b of [add,edit])b.setAttribute("aria-haspopup","dialog");
  const tools=box("panelTools",btn([plus(),uiText("添加面板")],()=>preview(false),"panelAdd"),edit);
  tools.firstChild.setAttribute("aria-haspopup","dialog");
  shortcut.before(add);
  if(!separateTools)shortcut.before(tools);
  return tools;

  function preview(editing,newBoard=false){
    const title=newBoard?uiText("添加看板"):editing?uiText("修改看板内容与布局"):uiText("添加面板");
    const dialog=el("dialog","boardDialog");
    dialog.setAttribute("aria-label",title);
    root.append(dialog);
    dialog.onclose=()=>dialog.remove();
    const close=btn("×",()=>dialog.close(),"boardClose");
    close.setAttribute("aria-label",uiText("关闭"));
    const query=new URLSearchParams(location.search);
    const mode=query.get("mode")||"map";
    const board=panel==="work"?taskBoardName:boards.find(([key])=>key===panel)?.[1]||uiText("对话列表");
    const parts=(panel==="atlas"||query.has("mode"))&&Object.hasOwn(atlasContents,mode)?atlasContents[mode]:contentByBoard[panel];
    const context=parts&&parts!==contentByBoard[panel]?board+" / "+parts[0]:board;
    const custom=optional&&panel==="collaboration"&&!newBoard;
    const options=newBoard?[uiText("新建看板"),uiText("使用看板模板")]:editing?[uiText("整体布局"),...(parts||[]),...(custom&&optional.visible?[taskBoardName]:[]),uiText("看板顺序")]:[uiText("图表"),uiText("统计指标"),uiText("表格"),uiText("文本说明"),uiText("从模板添加")];
    const choices=box("boardChoices");
    choices.setAttribute("role","group");
    choices.setAttribute("aria-label",editing?uiText("要修改的内容"):uiText("要添加的内容"));
    let target;
    const input=el("textarea","boardRequest");
    input.rows=3;
    const label=el("span");
    const status=el("span","boardStatus");
    status.setAttribute("role","status");
    const copy=btn(uiText("复制调整要求"),async()=>{
      const scope=newBoard||target===uiText("看板顺序")?uiText("项目看板目录"):"「"+context+uiText("」看板");
      const action=newBoard?uiText("添加项目看板，方式为「")+target+"」":(editing?uiText("修改"):uiText("添加"))+"「"+target+"」";
      const instruction=boardPrompt(project.id,scope+" · "+action+"。\n"+input.value.trim());
      try{
        await navigator.clipboard.writeText(instruction);
        status.textContent=uiText("已复制。请粘贴到 Agent 对话中，再确认发送。");
      }catch{
        const fallback=el("textarea","boardRequest");
        fallback.readOnly=true;fallback.value=instruction;
        fallback.setAttribute("aria-label",uiText("待复制的要求"));
        dialog.append(fallback);fallback.focus();fallback.select();
        status.textContent=uiText("请手动复制已选文字");
        copy.disabled=true;
      }
    },"boardCopy");
    function refresh(){
      dialog.querySelector("textarea[readonly]")?.remove();
      copy.disabled=!input.value.trim();
      status.textContent=uiText("复制后需自行发送，当前配置不会改变。");
    }
    input.oninput=refresh;
    function choose(type){
      target=type;
      for(const b of choices.children)b.setAttribute("aria-pressed",String(b.textContent===type));
      label.textContent=newBoard?uiText("看板名称与用途"):editing?uiText("希望怎样调整"):uiText("希望展示什么");
      input.placeholder=({
        [uiText("图表")]:uiText("例如，在看板顶部增加一张最近七天的 会话活动趋势图。"),
        [uiText("统计指标")]:uiText("例如，显示本周活跃的子 Agent 数量。"),
        [uiText("表格")]:uiText("例如，按会话列出 Skill 读取次数和最近读取时间。"),
        [uiText("文本说明")]:uiText("例如，在标题下说明当前统计覆盖的时间范围。"),
        [uiText("从模板添加")]:uiText("例如，在能力覆盖排行下方增加工具调用趋势。"),
        [uiText("看板顺序")]:uiText("例如，把能力复盘移到对话列表之后。"),
        [uiText("整体布局")]:uiText("例如，给主要图表更多宽度，把详情移到下方。")
      })[type]||uiText("描述「")+type+uiText("」要显示的数据、筛选条件或位置。");
      refresh();
    }
    for(const option of options)choices.append(btn(option,()=>choose(option),"boardChoice"));
    choose(options[0]);
    dialog.append(box("boardTop",el("h2","",title),close),
      box("boardSource",el("strong","",project.name+" / "+(newBoard?uiText("项目看板目录"):context)),el("span","",uiText("起草调整要求"))),
      el("h3","",editing?uiText("要修改的内容"):uiText("要添加的内容")),choices,
      el("label","boardLabel",label,input),
      note(uiText("写好要求后，复制给 Agent 处理。也可以直接管理自定义看板。")),
      btn(editing?uiText("管理自定义看板"):uiText("从此项目的数据创建看板"),()=>navigate(editing?"apollo.html?view=protection&tab=boards":"datasets.html?dataset=session_directory&project="+encodeURIComponent(project.id)),"textLink"),
      box("boardFooter",status,copy));
    if(custom){
      const hint=el("small");
      const toggle=btn("",()=>{
        const saved=optional.toggle();
        sync(saved);
      },"boardToggle");
      function sync(saved){
        toggle.textContent=optional.visible?uiText("隐藏"):uiText("显示");
        toggle.setAttribute("aria-label",(optional.visible?uiText("隐藏"):uiText("显示"))+taskBoardName);
        hint.textContent=(optional.visible?uiText("已显示"):uiText("已隐藏"))+" · "+(saved?uiText("仅对本浏览器中的当前项目生效"):uiText("仅本次浏览"));
        if(editing){
          const previous=[...choices.children].find(b=>b.textContent===taskBoardName);
          if(!optional.visible){
            previous?.remove();
            if(target===taskBoardName)choose(options[0]);
          }else if(!previous)choices.lastChild.before(btn(taskBoardName,()=>choose(taskBoardName),"boardChoice"));
        }
      }
      sync(true);
      dialog.querySelector(".boardSource").after(box("boardVisibility",box("",el("strong","",taskBoardName+uiText(" · 我的自定义看板")),hint),toggle));
    }
    dialog.showModal();
    choices.firstElementChild.focus();
  }
}
