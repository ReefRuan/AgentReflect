import {uiText} from "./locale.js";
import {messageRange,moment} from "./segment-range.js";

const labels={all:uiText("全部"),user:uiText("用户"),assistant:"Agent"};
const spelling=new Map("Codex DSH Agent Agents Skill Skills Apollo UI UX UIUX MCP PR Git GitHub SQL SQLite DuckDB Rust Worker Master Cursor Token API CLI DeepSeek Session Project Dashboard".split(" ").map(s=>[s.toLowerCase(),s]));
spelling.set("agent reflect","Agent Reflect");
spelling.set("project dashboard","Project Dashboard");
spelling.set("claude code","Claude Code");
const display=k=>spelling.get(k)||k;
const stamp=m=>Number.isFinite(m.at)?moment(m.at):uiText("时间未知");

function showText(el,text,term,compact){
  const body=el("span","segText");
  const index=term?text.toLowerCase().indexOf(term):-1;
  const start=compact?Math.max(0,index-45):0;
  const stop=compact?start+135:text.length;
  if(start)body.append("…");
  if(index>=0)body.append(text.slice(start,index),el("mark","",text.slice(index,index+term.length)));
  body.append(text.slice(index<0?start:index+term.length,stop));
  if(stop<text.length)body.append("…");
  return body;
}

export function segmentView(ui,host,source,state,signal){
  const {el,box,btn,note}=ui;
  const items=source.messages.map(m=>({...m,at:Date.parse(m.time),terms:[]}));
  if(source.partial)host.append(note(uiText("记录不完整，仅分析已读取的消息。")));
  if(!items.length){
    host.append(note(uiText("这次读取没有可分析的对话正文。")));
    return;
  }
  // Retain the range and speaker on return, never text or search strings in storage.
  const key="pd.segment."+source.project+"."+source.session;
  if(!state.role){
    try{Object.assign(state,JSON.parse(sessionStorage.getItem(key)));}catch{}
  }
  if(!Object.hasOwn(labels,state.role))state.role="all";
  const range=messageRange(ui,items,state,schedule);
  const roles=box("segRoles");
  const total=el("span","segSummary");
  const resultTitle=el("h3","",uiText("消息原文"));
  const clear=btn(uiText("清除选词"),()=>pick(""),"segReset");
  const results=box("segResults");
  const body=box("segCloud",note(uiText("正在本机提取关键词…")));
  const hitsLabel=el("span","segCount");
  const find=el("input","segFind");
  find.type="search";find.placeholder=uiText("在选区内查原文");find.setAttribute("aria-label",find.placeholder);
  const evidence=box("segMatches",box("segHead",el("span","coNo","03"),resultTitle,hitsLabel,clear,find),results);
  let loaded=false,filtered=[],frame=0;
  const buttons=Object.entries(labels).map(([id,label])=>{
    const b=btn(label,()=>{state.role=id;state.word="";find.value="";update();},"segRole");
    b.dataset.role=id;
    roles.append(b);
    return b;
  });
  host.append(range.root,box("segHead",el("span","coNo","02"),el("h3","",uiText("分段词云")),total,roles),
    body,box("segFoot",el("span","",uiText("字号按提及该词的消息数 · 点词定位原文")),el("span","segSelected"),
      el("details","segMethod",el("summary","",uiText("统计口径")),note(
        uiText("时间轴按全部消息统计，时间为 UTC+8。词云只统计所选时段和发言人的正文，按提及消息数显示前 24 个词，同一条消息内重复只计一次。使用本机分词和项目术语，过滤常用词、网址及围栏代码块。原文搜索保留这些内容。")))),evidence);
  function schedule(){
    if(!frame)frame=requestAnimationFrame(()=>{frame=0;if(!signal.aborted)update();});
  }
  function update(){
    const scope=items.filter(range.includes);
    filtered=scope.filter(m=>state.role==="all"||state.role===m.role);
    const users=scope.filter(m=>m.role==="user").length;
    total.textContent=state.role==="all"?scope.length+uiText(" 条消息"):filtered.length+" / "+scope.length+uiText(" 条消息");
    for(const b of buttons){
      const role=b.dataset.role;
      b.textContent=labels[role]+(role==="all"?"":" "+(role==="user"?users:scope.length-users));
      b.setAttribute("aria-pressed",String(role===state.role));
    }
    try{sessionStorage.setItem(key,JSON.stringify({lo:state.lo,hi:state.hi,role:state.role}));}catch{}
    if(loaded){
      const counts=new Map();
      for(const m of filtered)for(const w of m.terms)counts.set(w,(counts.get(w)||0)+1);
      const ranked=[...counts].sort((a,b)=>b[1]-a[1]).slice(0,24);
      if(!counts.has(state.word))state.word="";
      body.replaceChildren();
      if(!ranked.length)body.append(note(filtered.length?uiText("选区内没有可展示的关键词"):uiText("这段时间没有匹配的消息")));
      // Fixed reading rows keep the largest terms near the centre without random packing.
      const layout=ranked.length<9?[ranked.map((_,i)=>i)]:[
        [17,10,7,12,18,22],[14,4,0,2,9,20],[19,8,1,3,6,16],[23,13,5,11,15,21]
      ];
      for(const indices of layout){
        const row=box("segCloudRow");
        for(const i of indices){
          if(i>=ranked.length)continue;
          const [term,count]=ranked[i];
          const b=btn(display(term),()=>pick(state.word===term?"":term),"segWord");
          const weight=(count-ranked.at(-1)[1])/Math.max(1,ranked[0][1]-ranked.at(-1)[1]);
          b.style.setProperty("--weight",weight);
          b.dataset.term=term;
          b.title=display(term)+" · "+count+uiText(" 条消息");
          b.setAttribute("aria-label",b.title);
          row.append(b);
        }
        if(row.childElementCount)body.append(row);
      }
    }
    renderMatches();
  }

  function pick(term){
    state.word=term;find.value="";
    renderMatches();
    const bounds=evidence.getBoundingClientRect();
    if(term&&bounds.top>innerHeight-145)window.scrollBy(0,bounds.top-innerHeight+215);
  }
  find.oninput=()=>{state.word="";renderMatches();};
  function renderMatches(){
    const search=find.value.trim().toLowerCase(),word=state.word||search;
    const matches=word?filtered.filter(m=>search?m.text.toLowerCase().includes(search):m.terms.includes(word)):filtered;
    range.highlight(word?matches:[]);
    for(const b of body.querySelectorAll(".segWord"))b.setAttribute("aria-pressed",String(b.dataset.term===state.word));
    host.querySelector(".segSelected").textContent=word&&matches.length&&items.some(m=>m.at!==items[0].at&&Number.isFinite(m.at))?uiText("时间轴橙色柱标出命中位置"):"";
    resultTitle.textContent=word?uiText("原文 · ")+display(word):uiText("消息原文");
    hitsLabel.textContent=matches.length+uiText(" 条");
    clear.hidden=!word;
    results.replaceChildren();
    if(!matches.length)results.append(note(uiText("选区内没有匹配的原文")));
    let shown=0;
    function more(){
      for(const m of matches.slice(shown,shown+6)){
        const line=el("span","segLine","L"+m.line);
        const summary=el("summary","",box("segByline",el("strong","",labels[m.role]),stamp(m),line),
          showText(el,m.text,word,true));
        const item=el("details","segMessage",summary);
        item.ontoggle=()=>{
          if(item.open&&!item.querySelector(".segFull"))item.append(box("segFull",showText(el,m.text,word,false)));
        };
        results.append(item);
      }
      shown+=6;
      if(shown<matches.length)results.append(btn(uiText("继续查看 · 余 ")+(matches.length-shown)+uiText(" 条"),e=>{
        e.currentTarget.remove();more();
      },"aText"));
    }
    more();
  }
  update();
  let worker;
  try{worker=new Worker(new URL("./segment-terms.js",import.meta.url));}
  catch{
    body.replaceChildren(note(uiText("当前浏览器不支持本机分词，仍可查找原文。")));
    return;
  }
  const stop=()=>worker.terminate();
  signal.addEventListener("abort",stop,{once:true});
  worker.onerror=()=>{
    stop();
    body.replaceChildren(note(uiText("分词暂不可用，仍可在选区内查找原文。")));
  };
  worker.onmessage=({data})=>{
    stop();
    if(signal.aborted)return;
    items.forEach((m,i)=>m.terms=data[i]);
    loaded=true;update();
  };
  worker.postMessage(items.map(m=>m.text));
}
