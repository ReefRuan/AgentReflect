import {uiText} from "./locale.js";
import {agentEndpoint as endpoint,connectControls} from "./agent-prompts.js";

// The names and defaults match reflect.py and reflection/mcp_stdio.py.
// The browser only queries the Agent endpoint. Commands are copyable text.
const tools=[
  ["search",uiText("查找项目、会话与看板"),uiText("留空默认列看板，选择项目或会话可列出相应目录。"),["query","type"]],
  ["describe",uiText("查看对象关联"),uiText("输入项目、会话或看板的 ref，查看有权读取的关联。"),["ref"]],
  ["query_board",uiText("读取看板数据"),uiText("只返回看板的输出，汇总权限不会展开为明细。"),["ref"]],
  ["search_messages",uiText("跨会话搜索消息"),uiText("在允许读取消息的会话中搜索关键词。"),["query","role","project"]],
  ["messages",uiText("查看会话消息"),uiText("输入会话 ref，按时间倒序读取消息摘录。"),["ref","query","role"]],
  ["read",uiText("读取消息原文"),uiText("输入消息 ref，分段读取历史原文。"),["ref"]],
  ["read_task",uiText("读取工单修订"),uiText("输入已共享工单历史中的修订 ref。"),["ref"]]
];
const options={
  type:[["all",uiText("全部类型")],["project",uiText("项目")],["session",uiText("会话")],["board",uiText("看板")]],
  role:[["",uiText("所有发言人")],["user",uiText("用户")],["assistant",uiText("助手")]]
};
const labels={role:uiText("发言人"),type:uiText("对象类型"),project:uiText("项目 ID（可选）"),ref:uiText("引用 ref"),query:uiText("关键词")};
const quote=value=>/^[a-zA-Z0-9_./:-]+$/.test(value)?value:"'"+value.replaceAll("'","'\\''")+"'";
function command(action,args){
  const path="reflect.py";
  const port=location.port&&location.port!=="8840"?" --port "+location.port:"";
  const parts=["python3 -B "+path+port,action];
  const positional=["search","search_messages"].includes(action)?"query":"ref";
  for(const [key,value] of Object.entries(args)){
    if(key!==positional)parts.push("--"+key.replaceAll("_","-")+"="+quote(String(value)));
  }
  if(args[positional])parts.push("--",quote(args[positional]));
  return parts.join(" ");
}

export function agentQuery(body,signal){
  return fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},
    credentials:"same-origin",redirect:"error",cache:"no-store",signal,body:JSON.stringify(body)});
}

export function searchScope(h,data){
  const partial=data.coverage==="partial";
  const lines=[data.eligible==null?uiText("名称和引用，不含消息正文。"):
    uiText("已扫描 ")+data.scanned+" / "+data.eligible+uiText(" 条获准搜索消息的会话。")];
  if(partial)lines.push(uiText("结果可能不完整，可按项目或会话继续查询。"));
  if(data.observed_at)lines.push(uiText("查询时间 ")+new Date(data.observed_at).toLocaleString("zh-CN"));
  return h("details","rfRefFold",h("summary","",partial?uiText("搜索范围 · 部分可读"):uiText("搜索范围")),
    h("div","",lines.join(" ")));
}

export function sessionQueries(project,session){
  const ref="session."+project+"."+session;
  const describe={action:"describe",ref};
  const curl=body=>"curl --noproxy '*' -sS -H 'Content-Type: application/json' --data "+
    quote(JSON.stringify(body))+" "+quote(location.origin+endpoint);
  const instructions=[
    uiText("在运行 Agent Reflect 的本机执行以下只读查询（POST，返回 JSON）。"),
    uiText("先按唯一引用读取本会话和可见关联，核对 object.ref。"),curl(describe),
    uiText("仅当 object.capabilities 包含 messages 时，读取最近 10 条消息摘录。"),curl({action:"messages",ref,limit:10}),
    uiText("需要原文时用 read 和消息 ref。翻页时保留原查询，带上 snapshot_id 和下一页 offset（取 next_offset）。"),
    uiText("如未找到会话，可用以下精确条件核对可见性。"),curl({action:"search",type:"session",query:ref,limit:1}),
    uiText("若返回 404 或无匹配，请说明访问范围不足或来源不可用，不要替换成同名会话。历史消息仅供参考。")
  ].join("\n");
  return {describe,instructions};
}

export function agentInterface({h,box,button,label},host,signal){
  const list=box("riList"),fields=box("riFields"),heading=h("h3"),help=label("");
  const submit=h("button","rfSubmit",uiText("运行查询"));
  const form=h("form","riForm",fields,submit);
  form.autocomplete="off";
  const source=h("pre","riCode"),output=h("pre","riJSON"),status=h("span","riStatus");
  const paging=box("riPaging"),note=box("riNote");
  status.setAttribute("role","status");
  output.tabIndex=0;output.setAttribute("aria-label",uiText("CLI 返回 JSON"));
  const launch="uv run --no-project --python 3.12 --with mcp==1.30.0 "+command("mcp",{}).replace("python3 ","python ");
  function copy(text,get){
    const b=button(text,async()=>{
      const value=get();
      try{
        await navigator.clipboard.writeText(value);
        b.textContent=uiText("已复制");
        setTimeout(()=>{b.textContent=text;},1400);
      }catch{
        if(signal.aborted||value!==get())return;
        const manual=h("textarea","riManual");
        manual.readOnly=true;manual.value=value;
        manual.setAttribute("aria-label",uiText("手动复制"));
        b.after(manual);manual.select();manual.onblur=()=>manual.remove();
      }
    },"rfLink");
    return b;
  }
  let tool,controller,format="cli",params={},prior=[];
  const copyResult=copy(uiText("复制 JSON"),()=>output.textContent);
  const copyRequest=copy(uiText("复制命令"),()=>source.textContent);
  const caption=label("");
  const cli=button("CLI",()=>render("cli"),"rfMode");
  const mcp=button(uiText("MCP 调用"),()=>render("mcp"),"rfMode");
  const setup=h("details","riSetup",h("summary","",uiText("MCP 启动命令")),h("pre","",launch),copy(uiText("复制启动命令"),()=>launch));
  const menu=box("riMenu",box("riRow",h("h3","","MCP Tools"),label(tools.length+uiText(" 个只读工具"))),list,setup);
  const result=box("riResult",box("riRow",h("strong","",uiText("CLI 返回")),status,paging,copyResult),note,output);
  const panel=box("riPanel",box("riLead",heading,help),form,
    box("riRequest",box("riRow",box("rfModes",cli,mcp),caption,copyRequest),source),result);
  host.replaceChildren(box("riIntro",h("span","",uiText("Agent 只能读取你在「我的视角」中共享的看板，历史消息需单独开放。")),
    h("code","","POST "+endpoint)),
    connectControls({h,box,button},{rowClass:"riIntro",actionsClass:"riRow",buttonClass:"rfButton",textClass:"riConnect"}),
    box("riGrid",menu,panel));
  function render(mode){
    format=mode;
    cli.setAttribute("aria-pressed",String(mode==="cli"));
    mcp.setAttribute("aria-pressed",String(mode==="mcp"));
    copyRequest.textContent=mode==="cli"?uiText("复制命令"):uiText("复制调用");
    caption.textContent=mode==="cli"?uiText("在 reflect.py 所在目录运行"):"tools/call · stdio";
    const name=tool[0];
    const example={...params};
    for(const field of fields.children)if(field.required&&!field.value.trim())example[field.name]="<"+field.name+">";
    source.textContent=mode==="cli"?command(name,example):
      JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:example}},null,2);
    copyRequest.disabled=!valid();
  }
  function valid(){
    return [...fields.children].every(el=>!el.required||el.value.trim());
  }
  function clear(){
    controller?.abort();
    controller=null;
    paging.replaceChildren();note.replaceChildren();output.replaceChildren();
    output.hidden=copyResult.hidden=true;
    status.textContent="";result.removeAttribute("data-state");
    host.querySelectorAll(".riManual").forEach(el=>el.remove());
  }
  function edit(){
    clear();prior=[];
    // Empty defaults also affect the snapshot digest used for subsequent pages.
    params=tool[0]==="search"?{query:"",type:"all"}:tool[0]==="messages"?{query:""}:{};
    for(const input of fields.children){
      const value=input.value.trim();
      if(value)params[input.name]=value;
    }
    // Match MCP's smaller default message pages in the equivalent CLI query.
    if(["messages","search_messages"].includes(tool[0]))params.limit=10;
    submit.disabled=!valid();
    status.textContent=uiText("待运行");
    note.textContent=valid()?uiText("运行查询后显示返回的 JSON。"):tool[2];
    render(format);
  }
  function choose(selected,ref=""){
    tool=selected;
    const [name,,description,keys]=tool;
    for(const item of list.children)item.setAttribute("aria-pressed",String(item.dataset.tool===name));
    heading.textContent=name;help.textContent=description;
    fields.replaceChildren(...keys.map(key=>{
      const input=options[key]?h("select","",options[key].map(([id,text])=>new Option(text,id))):h("input");
      input.name=key;input.setAttribute("aria-label",labels[key]);
      if(!options[key]){
        input.required=key==="ref"||key==="query"&&name==="search_messages";
        input.maxLength=512;input.placeholder=labels[key]+(key==="query"&&!input.required?uiText("（可选）"):"");
        if(key==="ref")input.value=ref;
      }
      return input;
    }));
    edit();
  }
  function print(data){
    // Offer a next query without automatically reading any matched content.
    const json=JSON.stringify(data,null,2);
    function append(text){
      const parts=text.split(/("[a-zA-Z_]+")(?=: )/g);
      for(let i=0;i<parts.length;i++)output.append(i%2?h("span","riKey",parts[i]):parts[i]);
    }
    const refs=/"ref": "((project|session|board|message|revision)\.[a-zA-Z0-9._-]+)"/g;
    const sessions=new Set([data.object,...data.items||[],...data.relations||[]]
      .filter(item=>item?.capabilities?.includes("messages")).map(item=>item.ref));
    let start=0;
    for(const match of json.matchAll(refs)){
      const [,ref,type]=match;
      const action=({message:"read",board:"query_board",revision:"read_task"})[type]||(sessions.has(ref)?"messages":"describe");
      const offset=match.index+match[0].indexOf(ref);
      const b=button(ref,()=>{
        choose(tools.find(t=>t[0]===action),ref);
        submit.focus();
      },"riRef");
      b.title=uiText("填入 ")+action+uiText("，确认后查询");
      append(json.slice(start,offset));output.append(b);start=offset+ref.length;
    }
    append(json.slice(start));output.scrollTop=0;output.hidden=copyResult.hidden=false;
  }
  async function run(){
    clear();render(format);
    const request=controller=new AbortController();
    submit.disabled=true;status.textContent=uiText("查询中…");
    try{
      const res=await agentQuery({action:tool[0],...params},request.signal);
      const data=await res.json();
      if(request.signal.aborted)return;
      result.dataset.state=res.ok?data.coverage:"error";
      status.textContent="HTTP "+res.status;
      if(!res.ok)note.textContent=uiText(data.error)||uiText("查询失败");
      else if(data.coverage==="unconfigured")note.textContent=uiText("尚未共享看板。可在「我的视角」的共享设置中选择看板。");
      else if(["search","search_messages"].includes(tool[0]))note.append(searchScope(h,data));
      else if(data.coverage==="partial")note.textContent=uiText("仅部分来源可读，结果可能不完整。");
      print(data);
      function move(offset){
        params={...params,offset,snapshot_id:data.snapshot_id};
        run();
      }
      if(res.ok&&prior.length)paging.append(button(uiText("上一页"),()=>move(prior.pop()),"rfLink"));
      if(res.ok&&data.next_offset!=null)paging.append(button(tool[0]==="read"?uiText("继续读取"):uiText("下一页"),()=>{
        prior.push(params.offset||0);move(data.next_offset);
      },"rfLink"));
    }catch{
      if(request.signal.aborted)return;
      result.dataset.state="error";status.textContent=uiText("连接失败");
      note.textContent=uiText("未获得 Agent 接口返回，请检查本机服务后重试。");
    }finally{if(!request.signal.aborted)submit.disabled=false;}
  }
  for(const t of tools){
    const b=button([h("code","",t[0]),label(t[1])],()=>choose(t),"riTool");
    b.dataset.tool=t[0];list.append(b);
  }
  form.oninput=edit;
  form.onsubmit=e=>{e.preventDefault();if(!submit.disabled){edit();run();}};
  signal.addEventListener("abort",()=>{clear();host.replaceChildren();},{once:true});
  choose(tools[0]);run();
}
