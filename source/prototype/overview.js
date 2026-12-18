import {uiText} from "./locale.js";
import {boardPrompt} from "./agent-prompts.js";
import {bindDatasets,recipeInput} from "./board-datasets.js";
import {agentBoards} from "./dataset-client.js";
import {readConfig,validate,inspection} from "./recipes.js";

// Categories are scroll destinations. Visibility stays with the individual boards.
export const levels=[
  ["global",uiText("全局"),[]],
  ["agent","Agent",["agents","comparison"]],
  ["session",uiText("会话"),["calendar","trend"]],
  ["project",uiText("项目"),["projects"]],
  ["other",uiText("其他"),["storage"]],
  ["custom",uiText("自定义"),["custom"]]
];

export function customShelf({h,box,link,label,board,button},signal,state){
  const studio=params=>board("protection",{tab:"boards",...params});
  const output=box("customOutput"),switcher=box("segmented");
  const panel=h("section","customShelf",box("line",box("utilities",h("h3","",uiText("自定义看板")),switcher),
    link(uiText("管理看板"),studio())),output);
  let sequence=0;
  async function show(external){
    const request=++sequence;
    bindDatasets(panel,null);
    state.externalBoards=external;
    for(const [i,b] of [...switcher.children].entries())b.setAttribute("aria-pressed",String(!!i===external));
    output.replaceChildren(label(uiText("正在加载看板…")));
    try{
      const config=external?await agentBoards(signal):readConfig();
      if(request!==sequence||signal.aborted)return;
      if(external&&config)validate(config);
      if(!config?.boards.length){
        output.replaceChildren(external?label(uiText("未找到 Agent 看板配置。")):
          link([h("b","","+"),uiText("用数据集创建看板")],"datasets.html","customCreate"));
        return;
      }
      const list=box("customList");
      const run=inspection(config,signal);
      bindDatasets(panel,()=>({title:uiText("自定义看板"),
        tables:config.boards.flatMap(item=>recipeInput(item,run.root(item.from)).tables),
        hint:uiText("汇总当前配置声明的上游输入。右键单张看板可单独查看。")}));
      config.boards.forEach((item,i)=>{
        const entry=link([h("strong","",item.title),label(item.from)],
          studio({board:i,...(external?{origin:"agent"}:{})}),"customEntry");
        bindDatasets(entry,()=>recipeInput(item,run.root(item.from)));
        list.append(entry);
      });
      output.replaceChildren(list);
    }catch{
      if(request===sequence&&!signal.aborted)output.replaceChildren(label(uiText("无法读取配置，请在「管理看板」中检查。")));
    }
  }
  switcher.append(button(uiText("浏览器配置"),()=>show(false),"segment"),button(uiText("Agent 配置"),()=>show(true),"segment"));
  show(!!state.externalBoards);
  return panel;
}

export function boardPicker({h,box,button}){
  const overviewPrompt=boardPrompt();
  const trigger=h("summary","plusIcon");
  trigger.title=uiText("管理看板");
  trigger.setAttribute("aria-label",trigger.title);
  const status=h("span","dim");
  status.setAttribute("role","status");
  const fallback=h("textarea","promptText");
  fallback.readOnly=true;
  fallback.hidden=true;
  fallback.setAttribute("aria-label",uiText("看板管理提示词"));
  const copy=button(uiText("复制提示词"),async()=>{
    try{
      await navigator.clipboard.writeText(overviewPrompt);
      fallback.hidden=true;
      status.textContent=uiText("已复制，请粘贴到 Agent 对话中。");
    }catch{
      fallback.value=overviewPrompt;
      fallback.hidden=false;
      status.textContent=uiText("请手动复制下方文字。");
      if(menu.open&&menu.isConnected){fallback.focus();fallback.select();}
    }
  },"copyPrompt");
  const heading=box("pickerTitle",h("strong","",uiText("管理看板")),copy);
  const menu=h("details","panels",trigger,box("panelPicker",heading,status,fallback));
  menu.ontoggle=()=>{
    if(menu.open){
      status.textContent=uiText("勾选显示，点击「定位」直接查看。");
      fallback.hidden=true;
    }
  };
  return menu;
}

// Change geometry without replacing charts, filters, keyboard focus or selections.
export function layoutControls(_ui,modules){
  // Move the actual density controls so the card manager and toolbar share one preference.
  const choices=modules.querySelector(".deckModes");
  choices.classList.add("homeLayout");
  choices.dataset.historyControl="";
  choices.setAttribute("aria-label",uiText("总览布局"));
  for(const [i,b] of [...choices.children].entries()){
    const columns=i===0?uiText("一列"):uiText("两列");
    b.dataset.columns=String(i+1);
    const action=i===0?uiText("展开全部 Agent 动态"):uiText("收起全部 Agent 动态");
    b.title=action+uiText("，活动日历和每日趋势按")+columns+uiText("排列");
    b.setAttribute("aria-label",action+"，"+columns);
  }
  let anchor,before;
  function sync(){
    const value=choices.querySelector('[aria-pressed="true"]').dataset.columns;
    if(modules.dataset.columns===value)return;
    modules.dataset.columns=value;
    if(anchor){
      window.scrollBy({top:anchor.getBoundingClientRect().top-before,behavior:"instant"});
      anchor=null;
    }
  }
  sync();
  // Resizing a card in the manager can also select the full layout.
  new MutationObserver(sync).observe(choices,{subtree:true,attributeFilter:["aria-pressed"]});
  choices.addEventListener("click",event=>{
    const target=event.target.closest("button");
    if(!target||target.dataset.columns===modules.dataset.columns)return;
    // Measure before the density handler resizes the cards above the reading edge.
    const edge=choices.closest(".boardIndex").getBoundingClientRect().bottom;
    anchor=[...modules.children].find(node=>{
      if(node.hidden)return false;
      const rect=node.getBoundingClientRect();
      return rect.top<=edge+20&&rect.bottom>edge;
    });
    if(anchor)before=anchor.getBoundingClientRect().top;
  },true);
  return choices;
}
