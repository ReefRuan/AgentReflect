import {uiText} from "./locale.js";
import {connectControls,managePrompt} from "./agent-prompts.js";
import {hasInventory} from "./management.js";
import {glyph} from "./agent-cards.js";
import {agentNames} from "./client-names.js";

// The running gateway keeps its original roots until the next launch.
const fields={CODEX_HOME:uiText("Codex 目录"),DSH_HOME:uiText("DSH 目录"),CURSOR_HOME:uiText("Cursor 目录"),
  CURSOR_STATE_DB:uiText("IDE 数据库"),AR_WORKBUDDY_HOME:uiText("WorkBuddy 目录"),AR_KIMI_HOME:uiText("Kimi Code 目录"),
  AR_KIMI_DESKTOP:uiText("桌面端目录"),AR_KIMI_LEGACY:uiText("旧版目录")};
const errors={
  restricted:uiText("仅可修改已有数据源的路径和启用状态。请保留来源标识、任务和实例设置。"),
  toml:uiText("请检查 TOML 语法和字段类型。"),
  too_large:uiText("配置文件不能超过 256 KiB。"),
  rollback:uiText("新配置启动失败，已回到上一次运行配置。请重新读取并检查路径。"),
  restart_required:uiText("当前实例需要从本机重新启动一次才能应用此配置。"),
  scan_failed:uiText("配置已加载，采集未完成。请检查来源与索引后再试。"),
  scan_timeout:uiText("采集尚未确认完成，请重新读取状态。"),
  database_busy:uiText("数据库仍有未合并的日志。请正常退出 IDE 后再试，保留日志文件。"),
  overlap:uiText("来源路径与本实例目录重叠，或路径是链接。请另选独立目录。"),
  changed:uiText("复制时文件发生变化。请关闭正在写入的客户端后重试。"),
  corrupt:uiText("文件校验失败，请检查备份是否完整。未覆盖原始文件。"),
  copy_failed:uiText("复制未完成。请检查文件权限、剩余空间和路径。"),
  backup_busy:uiText("正在执行另一项备份或恢复，请稍后刷新记录。"),
  stale:uiText("其他页面已更新配置，或实例已重启。请重新读取后再修改。"),
  identity:uiText("标识已被使用，请换一个标识。"),
  conflict:uiText("同一客户端只能启用一个来源。请先停用已有来源，或取消勾选启用。"),
  invalid:uiText("配置未通过校验。请检查路径、标识和配置文件权限。"),
  busy:uiText("配置暂时不可用，请稍后重新读取。"),origin:uiText("请从本机看板打开此页。")
};
const status={present:uiText("已找到"),missing:uiText("未找到"),wrong_type:uiText("类型不符"),unavailable:uiText("无法访问"),link:uiText("链接路径")};
const optional={cursor:[["cursor_db",uiText("IDE 数据库文件")]],kimi:[["kimi_desktop",uiText("桌面端目录")],["kimi_legacy",uiText("旧版目录")]]};
const blank=adapter=>({adapter,id:adapter,path:"",enabled:false,cursor_db:null,kimi_desktop:null,kimi_legacy:null});

export function quickRegistration({h,box,button},run){
  const find=button(uiText("一键注册数据源"),run,"srButton srQuick");
  const hint=uiText("只读采集，不修改已有文件");
  find.setAttribute("aria-description",hint);
  const tip=h("span","srQuickHint",hint);
  tip.setAttribute("aria-hidden","true");
  return box("srQuickWrap",find,tip);
}

export function sourceRegistry(host,{h,box,button,signal,link,board,catalogState,quickStart=false},legacy=null){
  host.classList.add("sr");
  const backupPage=!!legacy;
  let state,modal,loading=false;
  const feedback=h("div","srFeedback");
  feedback.setAttribute("role","status");
  const content=box("srBody");
  host.append(feedback,content);
  const connect=backupPage?null:connectControls({h,box,button},{
    rowClass:"srFlex srNote",actionsClass:"srActions",buttonClass:"srButton",textClass:"srPromptText"
  });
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
    exit.setAttribute("aria-label",uiText("关闭"));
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
    if(!response.ok||data.error)throw Object.assign(Error(uiText(data.error)||"busy"),{line:data.line});
    return data;
  }
  function failure(target,error){
    if(signal.aborted)return;
    target.replaceChildren(errors[error.message]||uiText("无法连接本机配置服务。"));
    if(!errors[error.message]||["stale","busy","rollback","scan_timeout","scan_failed"].includes(error.message)){
      target.append(action(uiText("重新读取"),()=>{close();load();},"srText"));
    }
  }
  // Keep the disclosure outside the refreshed table so a scan cannot discard a draft.
  const raw=h("details","srRaw");
  const promptPanel=backupPage?null:createAgentPrompt();
  const summary=h("summary","",h("strong","",uiText("Raw 配置")),h("code","","agentreflect.toml"));
  const editor=h("textarea","srEditor");
  editor.setAttribute("aria-label",uiText("TOML 原文"));
  editor.autocomplete="off";editor.spellcheck=false;editor.wrap="off";
  editor.setAttribute("autocapitalize","off");
  const message=h("span","srRawStatus");
  message.setAttribute("role","status");
  const reset=action(uiText("放弃修改"),()=>{editor.value=baseline;message.textContent="";syncRaw();});
  const commit=action(uiText("保存配置"),saveRaw,"srPrimary");
  let baseline="",revision=null,saving=false,reading=false,crlf=false;
  const dirty=()=>editor.value!==baseline;
  function syncRaw(){
    const changed=dirty();
    summary.dataset.dirty=changed?"yes":"no";
    reset.disabled=commit.disabled=!changed||saving||reading;
    editor.readOnly=saving||reading||!revision;
    for(const b of content.querySelectorAll("[data-needs-clean]")){
      b.disabled=changed||saving||b.dataset.needsClean==="empty";
      b.title=changed?uiText("请先保存或放弃 Raw 配置修改"):"";
    }
  }
  function rawError(error){
    message.textContent=(error.line?uiText("第 ")+error.line+uiText(" 行 · "):"")+(errors[error.message]||uiText("无法读取或保存配置，请重试。"));
    message.classList.add("srError");
    if(error.message==="stale"&&!dirty())message.append(action(uiText("重新读取"),load,"srText"));
  }
  async function readRaw(){
    if(!raw.open||saving||reading||dirty()||revision===state.revision)return;
    reading=true;
    const target=state.revision;
    revision=null;
    baseline=editor.value="";
    message.classList.remove("srError");
    message.textContent=uiText("正在读取本机配置…");syncRaw();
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
    message.textContent=uiText("正在校验…");
    try{
      const text=crlf?editor.value.replaceAll("\n","\r\n"):editor.value;
      const updated=await request({action:"save_raw",revision,text});
      if(signal.aborted)return;
      state=updated;baseline=editor.value;revision=updated.revision;
      feedback.replaceChildren();
      render();
      message.textContent=state.rows.some(row=>row.pending)?uiText("已保存，请应用配置。"):uiText("配置已保存。");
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
  raw.append(summary,note(uiText("可修改已有数据源的路径和 enabled 启用状态。保存后点击「应用配置」生效。")),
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
      const unavailable=action(uiText("原始文件"),null,"srEdit");
      unavailable.disabled=true;
      unavailable.title=supported?uiText("启用来源并应用配置后可查看"):uiText("该客户端暂未提供文件清单");
      unavailable.setAttribute("aria-label",uiText("原始文件 · ")+unavailable.title);
      return unavailable;
    }
    const a=link(source?uiText("原始文件"):uiText("全部原始文件"),board("protection",{
      tab:"files",...(source?{agent:source.adapter}:{})
    }),"srButton srFiles"+(source?" srEdit":""));
    a.dataset.files=id;
    if(source)a.setAttribute("aria-label",uiText("原始文件 ")+id);
    a.addEventListener("click",event=>{
      if(!event.metaKey&&!event.ctrlKey&&!event.shiftKey&&!event.altKey)
        catalogState.fileOrigin={id,top:window.scrollY};
    });
    return a;
  }
  async function load(){
    if(loading)return;
    loading=true;
    feedback.textContent=uiText("正在读取配置…");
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
        content.replaceChildren(box("srFlex",h("h2","",uiText("数据源")),fileLink()),connect,box("srBlank",
          h("h3","",uiText("当前实例未开启来源管理")),note(uiText("已有来源仍按启动设置读取。请用 ark 在独立实例中管理数据源，旧配置和历史记录会保留。")),
          h("code","",uiText("ark --profile 实例名 start 应用目录 --manage"))));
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
    const b=action(uiText("备份"),()=>choose(row),"srEdit");
    b.setAttribute("aria-label",uiText("备份 ")+row.source.id);
    b.disabled=!row.paths.some(p=>p.status==="present");
    if(b.disabled)b.title=uiText("没有可备份的路径");
    return b;
  }
  const pathText=value=>h("code","srPath",value.split(/(?<=[\\/])/).map(part=>[part,h("wbr")]));
  const client=(adapter,id)=>box("srClient",mark(adapter),box("",h("strong","",agentNames[adapter]),note(id)));
  function choose(row){
    const paths=(row?[row]:state.rows).flatMap(r=>r.paths.filter(p=>p.status==="present")
      .map(p=>({source:r.source,...p})));
    const dialog=open(uiText("备份数据源"),uiText("仅复制所选路径到本机。目录可能包含账号凭据和缓存，请先退出正在写入的客户端。"));
    const select=h("select");
    paths.forEach(({source,key},i)=>select.add(new Option(agentNames[source.adapter]+" · "+source.id+" · "+fields[key],i)));
    const original=pathText("");
    const hint=note("");
    function update(){
      const item=paths[select.selectedIndex];
      original.replaceChildren(...pathText(item.path).childNodes);
      hint.textContent=item.key==="CURSOR_STATE_DB"?uiText("只复制数据库主文件。请先关闭 IDE，确保写入已完成。"):
        uiText("复制目录内的普通文件和子目录，跳过符号链接和特殊文件。");
    }
    select.onchange=update;
    update();
    dialog.append(box("srForm",h("label","srField",uiText("备份路径"),select),original,hint,note(uiText("备份位置")),pathText(state.backup_root)));
    confirmJob(dialog,uiText("确认备份"),()=>{
      const {source,key}=paths[select.selectedIndex];
      select.disabled=true;
      return {action:"backup",source:source.id,key};
    });
  }
  function restore(item){
    const dialog=open(uiText("恢复到新目录"),uiText("校验副本并写入独立目录。原始路径和当前采集配置保持不变。"));
    dialog.append(box("srForm",client(item.adapter,item.source),note(uiText("备份位置")),pathText(item.location)));
    confirmJob(dialog,uiText("确认恢复"),()=>({action:"restore",id:item.id}));
  }
  function confirmJob(dialog,text,makeJob){
    const info=h("div","srError");
    info.setAttribute("role","status");
    const foot=box("srFoot",action(uiText("取消"),close),action(text,async()=>{
      const job=makeJob();
      const saving=job.action==="backup";
      foot.replaceChildren(note(saving?uiText("正在复制并校验，请稍候…"):uiText("正在校验并恢复，请稍候…")));
      try{
        const result=await request({...job,revision:state.revision});
        if(signal.aborted)return;
        close();
        if(backupPage)await load();
        feedback.replaceChildren(box("srNotice",h("strong","",saving?uiText("已备份到"):uiText("已恢复到新位置")),
          pathText(result.location),saving&&!backupPage?link(uiText("查看备份记录"),board("protection",{tab:"backup"})):null));
      }catch(error){
        if(signal.aborted)return;
        if(!dialog.open)return failure(feedback,error);
        info.textContent=errors[error.message]||uiText("操作未完成，请刷新记录并检查路径和权限。");
        foot.replaceChildren(action(uiText("关闭并刷新"),()=>{close();load();}));
      }
    },"srPrimary"));
    dialog.append(info,foot);
    dialog.showModal();
  }
  function renderBackups({items,damaged}){
    const add=action(uiText("＋ 备份数据源"),()=>choose(),"srPrimary");
    const available=state.rows.some(r=>r.paths.some(p=>p.status==="present"));
    const sources=link(uiText("前往数据源"),board("protection",{tab:"sources"}),"srButton srFiles");
    const head=box("srFlex",box("",h("h2","",uiText("备份与恢复")),note(uiText("实例 ")+state.profile+"　·　"+items.length+uiText(" 条目录备份"))),
      box("srActions",action(uiText("刷新记录"),load,"srText"),available?add:sources));
    const table=h("table","srTable srBackups",h("thead","",h("tr","",[uiText("客户端 / 标识"),uiText("原始路径"),uiText("备份位置"),uiText("备份时间"),uiText("操作")].map(v=>h("th","",v)))));
    table.setAttribute("aria-label",uiText("数据源备份记录"));
    const body=h("tbody");
    for(const item of items){
      const recover=action(uiText("恢复"),()=>restore(item),"srEdit");
      recover.disabled=!item.available;
      const timestamp=new Date(item.created).toLocaleString("sv-SE",{timeZone:"Asia/Shanghai"});
      body.append(h("tr","",h("td","",client(item.adapter,item.source)),h("td","",pathText(item.original)),
        h("td","",pathText(item.location),item.available?note(item.files+uiText(" 个文件")+(item.skipped?uiText(" · 已跳过 ")+item.skipped+uiText(" 项"):"")):tag(uiText("副本缺失"),"warn")),
        h("td","",timestamp.slice(0,10),note(timestamp.slice(11))),h("td","",recover)));
    }
    table.append(body);
    content.replaceChildren(head,items.length?table:box("srBlank",h("h3","",uiText("还没有目录备份")),
      note(available?uiText("选择一个已找到的路径，备份后可在这里查看原始路径和备份位置。"):uiText("先在数据源中注册一个可用路径。"))),
      box("srFlex",note((damaged?damaged+uiText(" 条记录无法读取。"):"")+uiText("恢复会生成独立副本，保留原始文件。")),
        link(uiText("旧版会话快照"),board("protection",{tab:"backup",legacy:"1"}),"findLink")));
  }
  let applying=false,refreshTimer;
  signal.addEventListener("abort",()=>clearTimeout(refreshTimer),{once:true});
  function collectionStatus(row){
    const result=row.collection;
    if(row.pending)return [uiText("待应用"),"pending"];
    if(!row.running)return [row.task_enabled?uiText("已停用"):uiText("任务停用"),""];
    if(!state.collection)return [uiText("已启用"),"ok"];
    if(state.collection.scanning||applying)return [uiText("采集中"),"scanning"];
    if(state.collection.failed)return [uiText("采集失败"),"warn"];
    if(!row.paths.some(p=>p.status==="present"))return [uiText("路径缺失"),"warn"];
    if(row.paths.some(p=>p.status!=="present")||result?.state==="partial")return [uiText("部分缺失"),"warn"];
    if(result?.state==="unavailable")return [uiText("不可读取"),"warn"];
    if(!result||result.state==="missing"||!result.sessions)return [uiText("暂无会话"),""];
    return [uiText("正常"),"ok"];
  }
  function reason(row){
    const dialog=open(agentNames[row.source.adapter]+uiText(" · 采集详情"),uiText("请在配置中核对路径和读取权限。"));
    for(const p of row.paths)dialog.append(box("srForm",h("strong","",(fields[p.key]||p.key)+" · "+status[p.status]),pathText(p.path)));
    if(state.collection?.failed)dialog.append(note(uiText("本轮采集未完成，无法确认会话数。请检查客户端文件和本机索引后重新应用。")));
    else if(["partial","unavailable"].includes(row.collection?.state))dialog.append(note(uiText("部分文件或索引无法完整读取，已采集会话仅包含可识别的记录。")));
    dialog.append(box("srFoot",action(uiText("关闭"),close),action(uiText("查看 Raw 配置"),showRaw,"srPrimary")));
    dialog.showModal();
  }
  async function apply(){
    if(applying||loading)return;
    clearTimeout(refreshTimer);
    const instance=state.collection.instance;
    applying=true;
    content.inert=true;
    feedback.textContent=uiText("正在校验已保存的配置…");
    try{
      const job=await request({action:"apply",revision:state.revision});
      feedback.textContent=job.reload?uiText("正在应用配置并重新连接采集器…"):uiText("正在更新索引和会话统计…");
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
        feedback.textContent=uiText("配置已生效，正在采集会话并更新索引…");
        if(scan.completed<job.generation)continue;
        if(scan.failed)throw Error("scan_failed");
        applying=false;
        render();
        const active=state.rows.filter(r=>r.running&&!r.pending);
        const warnings=active.filter(row=>collectionStatus(row)[1]==="warn").length;
        const total=active.reduce((n,row)=>n+(row.collection?.sessions||0),0);
        const summary=active.length?uiText("本轮识别 ")+total.toLocaleString("zh-CN")+uiText(" 条会话")+(warnings?"，"+warnings+uiText(" 个来源需检查"):""):uiText("当前没有启用的来源");
        feedback.replaceChildren(box("srFlex srComplete",h("strong","",uiText("配置已应用 · ")+summary),
          link(uiText("查看总览"),board("home"),"srButton srFiles")));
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
    const applyButton=state.collection?action(uiText("应用配置"),apply,"srPrimary"):null;
    if(applyButton)applyButton.disabled=!rows.length;
    const quick=quickRegistration({h,box,button},registerDetected);
    const register=action(uiText("手动注册"),registerSource);
    for(const b of [quick.firstElementChild,register,applyButton])if(b)b.dataset.needsClean=b.disabled?"empty":"yes";
    const tools=box("srActions",fileLink(),rows.length?quick:null,register,rows.length?applyButton:null);
    const head=box("srFlex",box("",h("h2","",uiText("数据源")),note(
      uiText("实例 ")+state.profile+uiText("　·　已注册 ")+rows.length+uiText(" 个　·　当前启用 ")+rows.filter(row=>row.running).length+uiText(" 个"))),tools);
    const notice=pending?box("srNotice",h("strong","",pending+uiText(" 项更改")+(state.collection?uiText("待应用"):uiText("待重启"))),
      note((state.collection?uiText("点击「应用配置」更新采集。"):uiText("退出并重新启动此实例后生效。"))+
        (state.changes_state?uiText("来源路径组合改变后将切换独立库。恢复原组合会沿用原库、授权和备份设置。"):""))):null;
    const table=h("table","srTable",h("thead","",h("tr","",[uiText("客户端 / 标识"),uiText("已保存的路径"),uiText("采集状态"),uiText("已采集会话"),uiText("操作")].map(v=>h("th","",v)))));
    table.setAttribute("aria-label",uiText("已注册的数据源"));
    const body=h("tbody");
    for(const row of rows){
      const s=row.source;
      const count=row.paths.filter(p=>p.status==="present").length;
      const pathStatus=row.paths.length>1?count+" / "+row.paths.length+uiText(" 已找到"):status[row.paths[0].status];
      const [summary,tone]=collectionStatus(row);
      const sessions=row.collection?.sessions;
      const known=Number.isSafeInteger(sessions)&&!["missing","unavailable"].includes(row.collection.state);
      const identity=client(s.adapter,s.id);
      identity.dataset.source=s.id;
      identity.tabIndex=-1;
      const parts=s.path.split(/[\\/]/);
      const compact=s.path.length>36&&parts.length>4?"/…/"+parts.slice(-2).join("/"):s.path;
      const path=pathText(compact);
      path.setAttribute("aria-label",s.path);
      path.title=s.path;
      const next=!s.enabled?uiText("停用"):!row.task_enabled?uiText("任务已停用"):uiText("启用");
      body.append(h("tr","",
        h("td","",identity),
        h("td","",path,note(pathStatus)),
        h("td","",tag(summary,tone),row.pending?note(uiText("将")+next):tone==="warn"?action(uiText("查看原因"),()=>reason(row),"srReason"):null),
        h("td","srCount",known?sessions.toLocaleString("zh-CN"):"—"),
        h("td","",box("srRowActions",fileLink(row),backupButton(row)))));
    }
    table.append(body);
    const empty=box("srBlank",box("srMarks",Object.keys(agentNames).map(mark)),
      h("h3","",uiText("连接本机的 Agent")),note(state.collection?uiText("自动注册默认目录中找到的客户端，立即应用配置并采集。"):uiText("注册默认目录中找到的客户端，重启此实例后采集。")),rows.length?null:quick);
    content.replaceChildren(head,connect,...(notice?[notice]:[]),rows.length?table:empty,
      note(uiText("原始文件清单包含已索引的文件和归档记录，支持 Codex、DSH 和 Cursor。停用后保留原始记录。")));
    if(!raw.isConnected)host.append(raw,promptPanel);
    syncRaw();readRaw();
  }
  function createAgentPrompt(){
    const text=h("textarea","srPromptText");
    text.readOnly=true;
    text.setAttribute("aria-label",uiText("Agent 接手与管理提示词"));
    text.value=managePrompt();
    const status=h("span","srNote");
    status.setAttribute("role","status");
    const copy=action(uiText("复制提示词"),async()=>{
      try{
        await navigator.clipboard.writeText(text.value);
        status.textContent=uiText("已复制，可粘贴给 Agent");
      }catch{
        text.focus();text.select();
        status.textContent=uiText("已选中全文，请用 ⌘C 或 Ctrl+C 复制");
      }
    });
    return h("details","srPrompt",h("summary","",h("strong","",uiText("让 Agent 管理实例和添加看板"))),text,box("srActions",copy,status));
  }
  async function registerDetected(){
    if(loading||applying||dirty()||saving)return;
    clearTimeout(refreshTimer);
    loading=true;
    content.inert=true;
    raw.inert=true;
    promptPanel.open=true;
    feedback.classList.add("srWaiting");
    feedback.textContent=uiText("正在检查本机默认目录…");
    try{
      const update=await request({action:"register",revision:state.revision});
      if(signal.aborted)return;
      state=update;
      render();
      const count=update.added.length;
      const result=(count?uiText("新增 ")+count+uiText(" 个数据源。"):uiText("没有新增数据源。其他位置请用「手动注册」。"))+
        (update.conflicts.length?uiText("有 ")+update.conflicts.length+uiText(" 个标识冲突，已跳过。"):"");
      if(state.collection&&state.rows.length){
        loading=false;
        await apply();
        if(signal.aborted)return;
        feedback.prepend(note(result));
      }else feedback.textContent=result;
    }catch(error){if(!signal.aborted)failure(feedback,error);}
    finally{
      feedback.classList.remove("srWaiting");
      loading=false;content.inert=false;raw.inert=false;
    }
  }
  function registerSource(){
    const windows=/^[A-Za-z]:[\\/]/.test(state.backup_root||"");
    const initial=blank("codex");
    const dialog=open(uiText("注册数据源"),uiText("选择客户端并填写本机绝对路径。默认只登记，不启用采集。"));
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
    id.title=uiText("1 到 48 个小写字母、数字、短横线或下划线");
    const enabled=h("input");enabled.type="checkbox";enabled.checked=false;
    const paths=box("srPaths");
    let inputs;
    function setPaths(s){
      inputs={};
      paths.replaceChildren();
      for(const [key,label] of [["path",uiText("来源目录")],...(optional[s.adapter]||[])]){
        const el=input(s[key],key==="path"?(windows?uiText("D:\\目录\\客户端目录"):uiText("/绝对路径/客户端目录")):uiText("可选，留空不读取"));
        el.required=key==="path";inputs[key]=el;
        paths.append(field(label,el));
      }
    }
    setPaths(initial);
    select.onchange=()=>{id.value=select.value;setPaths(blank(select.value));};
    const error=h("div","srError");error.setAttribute("role","alert");
    const save=action(uiText("确认注册"),null,"srPrimary");
    save.type="submit";
    const cancel=action(uiText("取消"),close);
    const hint=box("srHint");
    function explain(){
      hint.textContent=enabled.checked?uiText("应用配置后读取此来源。更换路径组合可能切换到独立库。"):uiText("保留配置，暂不读取这个来源。");
    }
    enabled.onchange=explain;explain();
    form.append(box("srPair",field(uiText("客户端"),select),field(uiText("来源标识"),id)),paths);
    form.append(h("label","srEnable",enabled,state.collection?uiText("应用配置后启用"):uiText("下次启动时启用")),hint,error,box("srFoot",cancel,save));
    dialog.append(form);dialog.showModal();
    select.focus();
    form.onsubmit=async e=>{
      e.preventDefault();
      if(save.disabled)return;
      const source={...blank(select.value),id:id.value,enabled:enabled.checked};
      for(const [key,el] of Object.entries(inputs)){
        const path=el.value;
        const absolute=windows?/^[A-Za-z]:[\\/][^\\/]/.test(path):path.startsWith("/")&&path!=="/";
        const parts=windows?path.split(/[\\/]/):path.split("/");
        if(path&&(!absolute||parts.includes(".."))){
          error.textContent=uiText("请填写完整的本机绝对路径，不能使用相对路径");el.focus();return;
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
        feedback.textContent=uiText("已注册 ")+source.id;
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
