import {hasInventory} from "./management.js";
import {glyph} from "./agent-cards.js";
import {agentNames} from "./client-names.js";

// The running gateway keeps its original roots until the next launch.
const fields={CODEX_HOME:"Codex 目录",DSH_HOME:"DSH 目录",CURSOR_HOME:"Cursor 目录",
  CURSOR_STATE_DB:"IDE 数据库",AR_WORKBUDDY_HOME:"WorkBuddy 目录",AR_KIMI_HOME:"Kimi Code 目录",
  AR_KIMI_DESKTOP:"桌面端目录",AR_KIMI_LEGACY:"旧版目录"};
const errors={
  restricted:"仅可修改已有数据源的路径和启用状态。请保留来源标识、任务和实例设置。",
  toml:"请检查 TOML 语法和字段类型。",
  too_large:"配置文件不能超过 256 KiB。",
  rollback:"新配置启动失败，已回到上一次运行配置。请重新读取并检查路径。",
  restart_required:"当前实例需要从本机重新启动一次才能应用此配置。",
  scan_failed:"配置已加载，采集未完成。请检查来源与索引后再试。",
  scan_timeout:"采集尚未确认完成，请重新读取状态。",
  database_busy:"数据库仍有未合并的日志。请正常退出 IDE 后再试，保留日志文件。",
  overlap:"来源路径与本实例目录重叠，或路径是链接。请另选独立目录。",
  changed:"复制时文件发生变化。请关闭正在写入的客户端后重试。",
  corrupt:"文件校验失败，请检查备份是否完整。未覆盖原始文件。",
  copy_failed:"复制未完成。请检查文件权限、剩余空间和路径。",
  backup_busy:"正在执行另一项备份或恢复，请稍后刷新记录。",
  stale:"其他页面已更新配置，或实例已重启。请重新读取后再修改。",
  identity:"标识已被使用，请换一个标识。",
  conflict:"同一客户端只能启用一个来源。请先停用已有来源，或取消勾选启用。",
  invalid:"配置未通过校验。请检查路径、标识和配置文件权限。",
  busy:"配置暂时不可用，请稍后重新读取。",origin:"请从本机看板打开此页。"
};
const status={present:"已找到",missing:"未找到",wrong_type:"类型不符",unavailable:"无法访问",link:"链接路径"};
const optional={cursor:[["cursor_db","IDE 数据库文件"]],kimi:[["kimi_desktop","桌面端目录"],["kimi_legacy","旧版目录"]]};
const blank=adapter=>({adapter,id:adapter,path:"",enabled:false,cursor_db:null,kimi_desktop:null,kimi_legacy:null});

export function quickRegistration({h,box,button},run){
  const find=button("一键注册数据源",run,"srButton srQuick");
  const hint="只读采集，不修改已有文件";
  find.setAttribute("aria-description",hint);
  const tip=h("span","srQuickHint",hint);
  tip.setAttribute("aria-hidden","true");
  return box("srQuickWrap",find,tip);
}

export function sourceRegistry(host,{h,box,button,signal,link,board,catalogState,quickStart=false},legacy=null){
  host.classList.add("sr");
  const backupPage=!!legacy;
  let state,modal,promptPanel,loading=false;
  const feedback=h("div","srFeedback");
  feedback.setAttribute("role","status");
  const content=box("srBody");
  host.append(feedback,content);
  const action=(name,run,cls="")=>button(name,run,"srButton "+cls);
  const mark=id=>h("span","srMark "+id,glyph(id));
  const tag=(value,cls="")=>h("span","srTag "+cls,value);
  const note=value=>h("p","srNote",value);
  function close(){
    modal?.close(); modal?.remove(); modal=null;
  }
  signal.addEventListener("abort",close,{once:true});
  function open(title,subtitle){
    close();
    const dialog=h("dialog","srDialog");
    const exit=action("×",close,"srClose");
    exit.setAttribute("aria-label","关闭");
    const heading=h("h2","",title);
    heading.id="source-title";
    dialog.setAttribute("aria-labelledby",heading.id);
    dialog.append(box("srFlex",heading,exit),note(subtitle));
    dialog.addEventListener("close",()=>{
      dialog.remove();
      if(!signal.aborted&&!backupPage&&!modal?.open&&state?.collection?.scanning)render();
    },{once:true});
    host.append(dialog);
    modal=dialog;
    return dialog;
  }
  async function request(body){
    const response=await fetch("/api/v1/local/sources",{
      method:"POST",signal,headers:{"Content-Type":"application/json","X-AR-Action":"sources"},
      body:JSON.stringify(body)
    });
    if(response.status===405&&body.action==="list")return {managed:false};
    const data=await response.json();
    if(!response.ok||data.error)throw Object.assign(Error(data.error||"busy"),{line:data.line});
    return data;
  }
  function failure(target,error){
    if(signal.aborted)return;
    target.replaceChildren(errors[error.message]||"无法连接本机配置服务。");
    if(!errors[error.message]||["stale","busy","rollback","scan_timeout","scan_failed"].includes(error.message)){
      target.append(action("重新读取",()=>{close();load();},"srText"));
    }
  }
  // Keep the disclosure outside the refreshed table so a scan cannot discard a draft.
  const raw=h("details","srRaw");
  const summary=h("summary","",h("strong","","Raw 配置"),h("code","","agentreflect.toml"));
  const editor=h("textarea","srEditor");
  editor.setAttribute("aria-label","TOML 原文");
  editor.autocomplete="off";editor.spellcheck=false;editor.wrap="off";
  editor.setAttribute("autocapitalize","off");
  const message=h("span","srRawStatus");
  message.setAttribute("role","status");
  const reset=action("放弃修改",()=>{editor.value=baseline;message.textContent="";syncRaw();});
  const commit=action("保存配置",saveRaw,"srPrimary");
  let baseline="",revision=null,saving=false,reading=false,crlf=false;
  const dirty=()=>editor.value!==baseline;
  function syncRaw(){
    const changed=dirty();
    summary.dataset.dirty=changed?"yes":"no";
    reset.disabled=commit.disabled=!changed||saving||reading;
    editor.readOnly=saving||reading||!revision;
    for(const b of content.querySelectorAll("[data-needs-clean]")){
      b.disabled=changed||saving||b.dataset.needsClean==="empty";
      b.title=changed?"请先保存或放弃 Raw 配置修改":"";
    }
  }
  function rawError(error){
    message.textContent=(error.line?"第 "+error.line+" 行 · ":"")+(errors[error.message]||"无法读取或保存配置，请重试。");
    message.classList.add("srError");
    if(error.message==="stale"&&!dirty())message.append(action("重新读取",load,"srText"));
  }
  async function readRaw(){
    if(!raw.open||saving||reading||dirty()||revision===state.revision)return;
    reading=true;
    const target=state.revision;
    revision=null;
    baseline=editor.value="";
    message.classList.remove("srError");
    message.textContent="正在读取本机配置…";syncRaw();
    try{
      const result=await request({action:"read_raw",revision:target});
      if(signal.aborted||target!==state.revision)return;
      crlf=result.text.includes("\r\n");
      editor.value=result.text;
      baseline=editor.value;revision=result.revision;
      message.textContent="";
    }catch(error){if(!signal.aborted)rawError(error);}
    finally{
      reading=false;syncRaw();
      if(!signal.aborted&&target!==state.revision)readRaw();
    }
  }
  async function saveRaw(){
    if(!dirty()||saving||!revision)return;
    saving=true;syncRaw();
    message.classList.remove("srError");
    message.textContent="正在校验…";
    try{
      const text=crlf?editor.value.replaceAll("\n","\r\n"):editor.value;
      const updated=await request({action:"save_raw",revision,text});
      if(signal.aborted)return;
      state=updated;baseline=editor.value;revision=updated.revision;
      feedback.replaceChildren();
      render();
      message.textContent=state.rows.some(row=>row.pending)?"已保存，请应用配置。":"配置已保存。";
    }catch(error){if(!signal.aborted)rawError(error);}
    finally{saving=false;syncRaw();}
  }
  editor.oninput=()=>{message.replaceChildren();message.classList.remove("srError");syncRaw();};
  raw.ontoggle=()=>{
    if(raw.open)readRaw();
    else if(!dirty()&&!saving&&!reading){
      revision=null;
      baseline=editor.value="";
      syncRaw();
    }
  };
  raw.append(summary,note("可修改已有数据源的路径和 enabled 启用状态。保存后点击「应用配置」生效。"),
    editor,box("srFlex",message,box("srActions",reset,commit)));
  function showRaw(){
    close();raw.open=true;
    raw.scrollIntoView({block:"nearest"});
    summary.focus({preventScroll:true});
  }
  function fileLink(row){
    const source=row?.source;
    const id=source?.id??"";
    const supported=!source||hasInventory(source.adapter);
    if(source&&(!supported||!row.running)){
      const unavailable=action("原始文件",null,"srEdit");
      unavailable.disabled=true;
      unavailable.title=supported?"启用来源并应用配置后可查看":"该客户端暂未提供文件清单";
      unavailable.setAttribute("aria-label","原始文件 · "+unavailable.title);
      return unavailable;
    }
    const a=link(source?"原始文件":"全部原始文件",board("protection",{
      tab:"files",...(source?{agent:source.adapter}:{})
    }),"srButton srFiles"+(source?" srEdit":""));
    a.dataset.files=id;
    if(source)a.setAttribute("aria-label","原始文件 "+id);
    a.addEventListener("click",event=>{
      if(!event.metaKey&&!event.ctrlKey&&!event.shiftKey&&!event.altKey)
        catalogState.fileOrigin={id,top:window.scrollY};
    });
    return a;
  }
  async function load(){
    if(loading)return;
    loading=true;
    feedback.textContent="正在读取配置…";
    try{
      state=await request({action:"list"});
      if(signal.aborted)return;
      feedback.textContent="";
      if(backupPage){
        if(!state.directory_backups){
          host.classList.remove("sr");
          return legacy();
        }
        const data=await request({action:"backups"});
        if(!signal.aborted)renderBackups(data);
        return;
      }
      if(state.managed===false){
        content.replaceChildren(box("srFlex",h("h2","","数据源"),fileLink()),box("srBlank",
          h("h3","","当前实例未开启来源管理"),note("已有来源仍按启动设置读取。请用 ark 在独立实例中管理数据源，旧配置和历史记录会保留。"),
          h("code","","ark --profile 实例名 start 应用目录 --manage")));
      }else render();
      const origin=catalogState.fileOrigin;
      if(origin){
        delete catalogState.fileOrigin;
        requestAnimationFrame(()=>{
          if(signal.aborted)return;
          const target=Array.from(content.querySelectorAll("[data-files]")).find(a=>a.dataset.files===origin.id);
          target?.focus({preventScroll:true});
          window.scrollTo({top:origin.top,behavior:"instant"});
        });
      }
    }catch(error){failure(feedback,error);}
    finally{loading=false;}
  }
  function backupButton(row){
    if(!state.directory_backups)return null;
    const b=action("备份",()=>choose(row),"srEdit");
    b.setAttribute("aria-label","备份 "+row.source.id);
    b.disabled=!row.paths.some(p=>p.status==="present");
    if(b.disabled)b.title="没有可备份的路径";
    return b;
  }
  const pathText=value=>h("code","srPath",value.split(/(?<=\/)/).map(part=>[part,h("wbr")]));
  const client=(adapter,id)=>box("srClient",mark(adapter),box("",h("strong","",agentNames[adapter]),note(id)));
  function choose(row){
    const paths=(row?[row]:state.rows).flatMap(r=>r.paths.filter(p=>p.status==="present")
      .map(p=>({source:r.source,...p})));
    const dialog=open("备份数据源","仅复制所选路径到本机。目录可能包含账号凭据和缓存，请先退出正在写入的客户端。");
    const select=h("select");
    paths.forEach(({source,key},i)=>select.add(new Option(agentNames[source.adapter]+" · "+source.id+" · "+fields[key],i)));
    const original=pathText("");
    const hint=note("");
    function update(){
      const item=paths[select.selectedIndex];
      original.replaceChildren(...pathText(item.path).childNodes);
      hint.textContent=item.key==="CURSOR_STATE_DB"?"只复制数据库主文件。请先关闭 IDE，确保写入已完成。":
        "复制目录内的普通文件和子目录，跳过符号链接和特殊文件。";
    }
    select.onchange=update;
    update();
    dialog.append(box("srForm",h("label","srField","备份路径",select),original,hint,note("备份位置"),pathText(state.backup_root)));
    confirmJob(dialog,"确认备份",()=>{
      const {source,key}=paths[select.selectedIndex];
      select.disabled=true;
      return {action:"backup",source:source.id,key};
    });
  }
  function restore(item){
    const dialog=open("恢复到新目录","校验副本并写入独立目录。原始路径和当前采集配置保持不变。");
    dialog.append(box("srForm",client(item.adapter,item.source),note("备份位置"),pathText(item.location)));
    confirmJob(dialog,"确认恢复",()=>({action:"restore",id:item.id}));
  }
  function confirmJob(dialog,text,makeJob){
    const info=h("div","srError");
    info.setAttribute("role","status");
    const foot=box("srFoot",action("取消",close),action(text,async()=>{
      const job=makeJob();
      const saving=job.action==="backup";
      foot.replaceChildren(note(saving?"正在复制并校验，请稍候…":"正在校验并恢复，请稍候…"));
      try{
        const result=await request({...job,revision:state.revision});
        if(signal.aborted)return;
        close();
        if(backupPage)await load();
        feedback.replaceChildren(box("srNotice",h("strong","",saving?"已备份到":"已恢复到新位置"),
          pathText(result.location),saving&&!backupPage?link("查看备份记录",board("protection",{tab:"backup"})):null));
      }catch(error){
        if(signal.aborted)return;
        if(!dialog.open)return failure(feedback,error);
        info.textContent=errors[error.message]||"操作未完成，请刷新记录并检查路径和权限。";
        foot.replaceChildren(action("关闭并刷新",()=>{close();load();}));
      }
    },"srPrimary"));
    dialog.append(info,foot);
    dialog.showModal();
  }
  function renderBackups({items,damaged}){
    const add=action("＋ 备份数据源",()=>choose(),"srPrimary");
    const available=state.rows.some(r=>r.paths.some(p=>p.status==="present"));
    const sources=link("前往数据源",board("protection",{tab:"sources"}),"srButton srFiles");
    const head=box("srFlex",box("",h("h2","","备份与恢复"),note("实例 "+state.profile+"　·　"+items.length+" 条目录备份")),
      box("srActions",action("刷新记录",load,"srText"),available?add:sources));
    const table=h("table","srTable srBackups",h("thead","",h("tr","",["客户端 / 标识","原始路径","备份位置","备份时间","操作"].map(v=>h("th","",v)))));
    table.setAttribute("aria-label","数据源备份记录");
    const body=h("tbody");
    for(const item of items){
      const recover=action("恢复",()=>restore(item),"srEdit");
      recover.disabled=!item.available;
      const timestamp=new Date(item.created).toLocaleString("sv-SE",{timeZone:"Asia/Shanghai"});
      body.append(h("tr","",h("td","",client(item.adapter,item.source)),h("td","",pathText(item.original)),
        h("td","",pathText(item.location),item.available?note(item.files+" 个文件"+(item.skipped?" · 已跳过 "+item.skipped+" 项":"")):tag("副本缺失","warn")),
        h("td","",timestamp.slice(0,10),note(timestamp.slice(11))),h("td","",recover)));
    }
    table.append(body);
    content.replaceChildren(head,items.length?table:box("srBlank",h("h3","","还没有目录备份"),
      note(available?"选择一个已找到的路径，备份后可在这里查看原始路径和备份位置。":"先在数据源中注册一个可用路径。")),
      box("srFlex",note((damaged?damaged+" 条记录无法读取。":"")+"恢复会生成独立副本，保留原始文件。"),
        link("旧版会话快照",board("protection",{tab:"backup",legacy:"1"}),"findLink")));
  }
  let applying=false,refreshTimer;
  signal.addEventListener("abort",()=>clearTimeout(refreshTimer),{once:true});
  function collectionStatus(row){
    const result=row.collection;
    if(row.pending)return ["待应用","pending"];
    if(!row.running)return [row.task_enabled?"已停用":"任务停用",""];
    if(!state.collection)return ["已启用","ok"];
    if(state.collection.scanning||applying)return ["采集中","scanning"];
    if(state.collection.failed)return ["采集失败","warn"];
    if(!row.paths.some(p=>p.status==="present"))return ["路径缺失","warn"];
    if(row.paths.some(p=>p.status!=="present")||result?.state==="partial")return ["部分缺失","warn"];
    if(result?.state==="unavailable")return ["不可读取","warn"];
    if(!result||result.state==="missing"||!result.sessions)return ["暂无会话",""];
    return ["正常","ok"];
  }
  function reason(row){
    const dialog=open(agentNames[row.source.adapter]+" · 采集详情","请在配置中核对路径和读取权限。");
    for(const p of row.paths)dialog.append(box("srForm",h("strong","",(fields[p.key]||p.key)+" · "+status[p.status]),pathText(p.path)));
    if(state.collection?.failed)dialog.append(note("本轮采集未完成，无法确认会话数。请检查客户端文件和本机索引后重新应用。"));
    else if(["partial","unavailable"].includes(row.collection?.state))dialog.append(note("部分文件或索引无法完整读取，已采集会话仅包含可识别的记录。"));
    dialog.append(box("srFoot",action("关闭",close),action("查看 Raw 配置",showRaw,"srPrimary")));
    dialog.showModal();
  }
  async function apply(){
    if(applying||loading)return;
    clearTimeout(refreshTimer);
    const instance=state.collection.instance;
    applying=true;
    content.inert=true;
    feedback.textContent="正在校验已保存的配置…";
    try{
      const job=await request({action:"apply",revision:state.revision});
      feedback.textContent=job.reload?"正在应用配置并重新连接采集器…":"正在更新索引和会话统计…";
      const until=Date.now()+120000;
      while(!signal.aborted&&Date.now()<until){
        await new Promise(resolve=>setTimeout(resolve,500));
        if(signal.aborted)return;
        let current;
        try{current=await request({action:"list"});}
        catch(err){
          if(err.message==="busy"||err instanceof TypeError)continue;
          throw err;
        }
        const scan=current.collection;
        if(!scan||(job.reload&&scan.instance===instance))continue;
        if(job.reload&&scan.rollback)throw Error("rollback");
        if(current.running_config!==job.target||(!job.reload&&scan.instance!==instance))throw Error("stale");
        state=current;
        render();
        feedback.textContent="配置已生效，正在采集会话并更新索引…";
        if(scan.completed<job.generation)continue;
        if(scan.failed)throw Error("scan_failed");
        applying=false;
        render();
        const active=state.rows.filter(r=>r.running&&!r.pending);
        const warnings=active.filter(row=>collectionStatus(row)[1]==="warn").length;
        const total=active.reduce((n,row)=>n+(row.collection?.sessions||0),0);
        const summary=active.length?"本轮识别 "+total.toLocaleString("zh-CN")+" 条会话"+(warnings?"，"+warnings+" 个来源需检查":""):"当前没有启用的来源";
        feedback.replaceChildren(box("srFlex srComplete",h("strong","","配置已应用 · "+summary),
          link("查看总览",board("home"),"srButton srFiles")));
        return;
      }
      throw Error("scan_timeout");
    }catch(err){
      if(!signal.aborted){
        applying=false;render();failure(feedback,err);
      }
    }finally{
      applying=false;
      content.inert=false;
    }
  }
  function render(){
    clearTimeout(refreshTimer);
    if(state.collection?.scanning&&!applying){
      refreshTimer=setTimeout(async()=>{
        if(signal.aborted||applying||modal?.open)return;
        try{
          const latest=await request({action:"list"});
          if(!signal.aborted&&!applying&&!modal?.open&&latest.revision===state.revision){state=latest;render();}
        }catch(err){if(!signal.aborted)failure(feedback,err);}
      },1000);
    }
    const rows=state.rows;
    const pending=rows.filter(row=>row.pending).length;
    const applyButton=state.collection?action("应用配置",apply,"srPrimary"):null;
    if(applyButton)applyButton.disabled=!rows.length;
    const quick=quickRegistration({h,box,button},registerDetected);
    const register=action("手动注册",registerSource);
    for(const b of [quick.firstElementChild,register,applyButton])if(b)b.dataset.needsClean=b.disabled?"empty":"yes";
    const tools=box("srActions",fileLink(),rows.length?quick:null,register,rows.length?applyButton:null);
    const head=box("srFlex",box("",h("h2","","数据源"),note(
      "实例 "+state.profile+"　·　已注册 "+rows.length+" 个　·　当前启用 "+rows.filter(row=>row.running).length+" 个")),tools);
    const notice=pending?box("srNotice",h("strong","",pending+" 项更改"+(state.collection?"待应用":"待重启")),
      note((state.collection?"点击「应用配置」更新采集。":"退出并重新启动此实例后生效。")+
        (state.changes_state?"来源路径组合改变后将切换独立库。恢复原组合会沿用原库、授权和备份设置。":""))):null;
    const table=h("table","srTable",h("thead","",h("tr","",["客户端 / 标识","已保存的路径","采集状态","已采集会话","操作"].map(v=>h("th","",v)))));
    table.setAttribute("aria-label","已注册的数据源");
    const body=h("tbody");
    for(const row of rows){
      const s=row.source;
      const count=row.paths.filter(p=>p.status==="present").length;
      const pathStatus=row.paths.length>1?count+" / "+row.paths.length+" 已找到":status[row.paths[0].status];
      const [summary,tone]=collectionStatus(row);
      const sessions=row.collection?.sessions;
      const known=Number.isSafeInteger(sessions)&&!["missing","unavailable"].includes(row.collection.state);
      const identity=client(s.adapter,s.id);
      identity.dataset.source=s.id;
      identity.tabIndex=-1;
      const parts=s.path.split("/");
      const compact=s.path.length>36&&parts.length>4?"/…/"+parts.slice(-2).join("/"):s.path;
      const path=pathText(compact);
      path.setAttribute("aria-label",s.path);
      path.title=s.path;
      const next=!s.enabled?"停用":!row.task_enabled?"任务已停用":"启用";
      body.append(h("tr","",
        h("td","",identity),
        h("td","",path,note(pathStatus)),
        h("td","",tag(summary,tone),row.pending?note("将"+next):tone==="warn"?action("查看原因",()=>reason(row),"srReason"):null),
        h("td","srCount",known?sessions.toLocaleString("zh-CN"):"—"),
        h("td","",box("srRowActions",fileLink(row),backupButton(row)))));
    }
    table.append(body);
    const empty=box("srBlank",box("srMarks",Object.keys(agentNames).map(mark)),
      h("h3","","连接本机的 Agent"),note(state.collection?"自动注册默认目录中找到的客户端，立即应用配置并采集。":"注册默认目录中找到的客户端，重启此实例后采集。"),rows.length?null:quick);
    content.replaceChildren(head,...(notice?[notice]:[]),rows.length?table:empty,
      note("原始文件清单包含已索引的文件和归档记录，支持 Codex、DSH 和 Cursor。停用后保留原始记录。"));
    if(!raw.isConnected)host.append(raw);
    syncRaw();readRaw();
  }
  function showAgentPrompt(){
    if(!promptPanel){
      const text=h("textarea","srPromptText");
      text.readOnly=true;
      text.setAttribute("aria-label","Agent 安装与接入提示词");
      text.value=`当前页面 ${location.origin}/apollo.html?view=protection&tab=sources

请在本机安装或检查 Agent Reflect，让我能在总览看到已授权的本机用量。先确认系统、处理器架构和已有实例。已有可用实例就复用，保留原配置、历史和备份，不停其他服务。优先用我提供的本地副本或对应平台的已验证 ZIP。

需要下载时优先用有仓库权限的 GitHub CLI。用 gh api repos/ReefRuan/AgentReflect/releases 查目标版本、平台 ZIP 和 digest，再用 gh release download TAG -R ReefRuan/AgentReflect -p ZIP文件名 -D 新目录。替换占位符，草稿仅限我指定的版本。没有 gh 可从 https://github.com/ReefRuan/AgentReflect/releases 下载。无法获取就向我要包和可信摘要，不用第三方镜像。

源码版以同时包含 README.md、docs/GUIDE.md 和 source/ 的目录为产品根，提示词在 docs/prompts/。便携包的文档在 app/docs/。若源码位于 Git 仓库中，先用 git rev-parse --show-toplevel 核对仓库根。进入产品子目录仍会共用外层 Git 历史。只做本地安装与验证，不复制外层目录，不提交、不推送、不修改远程地址。

阅读产品 README 和安装指南（源码版 docs/INSTALL.md，便携包 app/docs/INSTALL.md）。核对 ZIP 的 SHA-256，一致后解压到新目录。在 Agent Reflect 目录直接运行 ./ark，保留前台进程。--help 只显示帮助，不能据此改写启动器。源码版按指南构建并启动。首次安装使用空闲端口，只监听本机，不注册系统服务。使用实际用户环境，不把演示 HOME 当成真实数据源。

将终端打印的完整地址粘贴进浏览器地址栏并回车，确认出现总览。遇到同源报错先从地址栏重新打开，不要重启或放宽同源校验。只要求安装启动时，确认页面可用即可，不新增来源、不展开会话。用户自行加载数据时保留当前实例和配置。

需要接入时先核对我授权读取的客户端范围。范围不明确时先问我，不自行读取个人历史。可用 ark source discover 核对默认位置。授权全部默认来源后，在「数据管理 → 数据源」点一次「一键注册数据源」，等待自动应用。只授权部分来源就逐个手动注册并应用。保留原有停用项和自定义路径。无需 MCP，不修改反射授权。

接入后核实采集会话数和总览，空白时检查实例、路径、权限、索引和日期筛选。不要把路径已找到当成采集成功。只做演示时，按独立示例验证两条会话合计 37 Token，不把示例接入个人实例。最后告诉我网址、版本、配置位置、各来源状态、停止和重启方法。不要上传数据或展示对话正文。`;
      const status=h("span","srNote");
      status.setAttribute("role","status");
      const copy=action("复制提示词",async()=>{
        try{
          await navigator.clipboard.writeText(text.value);
          status.textContent="已复制，可粘贴给 Agent";
        }catch{
          text.focus();text.select();
          status.textContent="已选中全文，请用 ⌘C 或 Ctrl+C 复制";
        }
      });
      promptPanel=h("details","srPrompt",h("summary","","让 Agent 帮我安装和配置"),text,box("srActions",copy,status));
      content.before(promptPanel);
    }
    promptPanel.open=true;
  }
  async function registerDetected(){
    if(loading||applying||dirty()||saving)return;
    clearTimeout(refreshTimer);
    loading=true;
    content.inert=true;
    raw.inert=true;
    showAgentPrompt();
    feedback.textContent="正在检查本机默认目录…";
    try{
      const update=await request({action:"register",revision:state.revision});
      if(signal.aborted)return;
      state=update;
      render();
      const count=update.added.length;
      const result=(count?"新增 "+count+" 个数据源。":"没有新增数据源。其他位置请用「手动注册」。")+
        (update.conflicts.length?"有 "+update.conflicts.length+" 个标识冲突，已跳过。":"");
      if(state.collection&&state.rows.length){
        loading=false;
        await apply();
        if(signal.aborted)return;
        feedback.prepend(note(result));
      }else feedback.textContent=result;
    }catch(error){if(!signal.aborted)failure(feedback,error);}
    finally{loading=false;content.inert=false;raw.inert=false;}
  }
  function registerSource(){
    const initial=blank("codex");
    const dialog=open("注册数据源","选择客户端并填写本机绝对路径。默认只登记，不启用采集。");
    const form=h("form","srForm");
    const select=h("select");
    for(const [key,name] of Object.entries(agentNames))select.append(new Option(name,key));
    select.value=initial.adapter;
    const input=(value,placeholder="")=>{
      const el=h("input");el.value=value||"";el.placeholder=placeholder;el.autocomplete="off";el.spellcheck=false;
      return el;
    };
    const field=(name,el)=>{
      el.setAttribute("aria-label",name);
      return h("label","srField",h("span","",name),el);
    };
    const id=input(initial.id);
    id.required=true;id.pattern="[a-z0-9_\\-]{1,48}";
    id.title="1 到 48 个小写字母、数字、短横线或下划线";
    const enabled=h("input");enabled.type="checkbox";enabled.checked=false;
    const paths=box("srPaths");
    let inputs;
    function setPaths(s){
      inputs={};
      paths.replaceChildren();
      for(const [key,label] of [["path","来源目录"],...(optional[s.adapter]||[])]){
        const el=input(s[key],key==="path"?"/绝对路径/客户端目录":"可选，留空不读取");
        el.required=key==="path";inputs[key]=el;
        paths.append(field(label,el));
      }
    }
    setPaths(initial);
    select.onchange=()=>{id.value=select.value;setPaths(blank(select.value));};
    const error=h("div","srError");error.setAttribute("role","alert");
    const save=action("确认注册",null,"srPrimary");
    save.type="submit";
    const cancel=action("取消",close);
    const hint=box("srHint");
    function explain(){
      hint.textContent=enabled.checked?"应用配置后读取此来源。更换路径组合可能切换到独立库。":"保留配置，暂不读取这个来源。";
    }
    enabled.onchange=explain;explain();
    form.append(box("srPair",field("客户端",select),field("来源标识",id)),paths);
    form.append(h("label","srEnable",enabled,state.collection?"应用配置后启用":"下次启动时启用"),hint,error,box("srFoot",cancel,save));
    dialog.append(form);dialog.showModal();
    select.focus();
    form.onsubmit=async e=>{
      e.preventDefault();
      if(save.disabled)return;
      const source={...blank(select.value),id:id.value,enabled:enabled.checked};
      for(const [key,el] of Object.entries(inputs)){
        const path=el.value;
        if(path&&(!path.startsWith("/")||path==="/"||path.split("/").includes(".."))){
          error.textContent="请填写完整的本机绝对路径，不能使用相对路径";el.focus();return;
        }
        source[key]=path||null;
      }
      error.textContent="";
      save.disabled=cancel.disabled=true;
      dialog.querySelector(".srClose").disabled=true;
      dialog.oncancel=event=>event.preventDefault();
      try{
        const updated=await request({action:"add",source,revision:state.revision});
        if(signal.aborted)return;
        state=updated;close();render();
        feedback.textContent="已注册 "+source.id;
        [...content.querySelectorAll("[data-source]")].find(el=>el.dataset.source===source.id)?.focus({preventScroll:true});
      }catch(e){
        failure(error,e);cancel.disabled=false;save.disabled=e.message==="stale";
        dialog.querySelector(".srClose").disabled=false;dialog.oncancel=null;
      }
    };
  }
  load().then(()=>{
    if(quickStart&&!signal.aborted&&state?.collection)registerDetected();
  });
}
