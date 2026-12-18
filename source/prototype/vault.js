import {uiText} from "./locale.js";
import {dataButton,inputs} from "./board-data.js";
import {queryDataset} from "./dataset-client.js";
import {agentNames,historyClients} from "./client-names.js";

const sources={ide:uiText("IDE 对话库"),acp:uiText("ACP 会话目录"),cli:uiText("CLI 会话目录"),transcripts:uiText("转录文件"),sessions:uiText("会话日志"),archive:uiText("归档日志")};
const actions={capture:uiText("创建快照"),verify:uiText("校验"),export:uiText("恢复到新目录"),enable:uiText("启用自动备份"),pause:uiText("暂停自动备份")};
const date=t=>new Date(t).toLocaleString("sv-SE",{timeZone:"Asia/Shanghai"});
const size=n=>n<1048576?(n/1024).toFixed(1)+" KiB":(n/1048576).toFixed(1)+" MiB";
const folder="~/.local/share/projectdashboard/history-vault";

export function protection(host,{h,box,label,link,button,board,signal},agent){
  const title=box("line",h("h2","",uiText("备份与恢复")),button(uiText("刷新来源"),()=>load(),"findLink"));
  const nav=h("nav","vaultNav");
  nav.setAttribute("aria-label",uiText("选择数据来源"));
  const via=new URLSearchParams(location.search).get("via");
  for(const id of Object.keys(agentNames)){
    if(Object.hasOwn(historyClients,id))continue;
    const a=link(agentNames[id],board("protection",{agent:id,...(via?{via}:{})}),"vaultTab");
    if(id===agent)a.setAttribute("aria-current","page");
    nav.append(a);
  }
  const status=h("div","vaultStatus");
  status.setAttribute("role","status");
  const content=box("vaultContent");
  host.replaceChildren(title,nav,status,content);
  let timer,rev=0;
  signal?.addEventListener("abort",()=>{rev++;clearTimeout(timer);});
  async function load(){
    if(signal?.aborted)return;
    clearTimeout(timer);
    const request=++rev;
    try{
      const {data,frames,meta}=await queryDataset("protection",{agent,include:"protection_versions,protection_groups"},signal);
      if(request!==rev)return;
      title.querySelector(".panelData")?.remove();
      title.append(dataButton(()=>({title:uiText("数据保护 · ")+agentNames[agent],
        tables:inputs({frames,meta},["protection_groups","protection_versions"],{agent})}),host));
      const groups=Object.fromEntries(frames.protection_groups.rows.map(row=>[row.group,row]));
      const versions=frames.protection_versions.rows.map(row=>({...row,id:row.snapshot}));
      draw({...data,groups,versions});
      if(data.running)timer=setTimeout(load,1200);
    }catch{
      status.replaceChildren(box("warning",uiText("无法读取备份状态，请检查本机服务。"),button(uiText("重试"),load)));
    }
  }
  async function act(action,snapshot){
    clearTimeout(timer);rev++;
    for(const b of content.querySelectorAll("button"))b.disabled=true;
    status.textContent=uiText("正在提交…");
    try{
      const response=await fetch("/api/protection",{method:"POST",headers:{"Content-Type":"application/json","X-PD-Action":"vault"},
        body:JSON.stringify({agent,action,snapshot})});
      if(!response.ok&&response.status!==409)throw Error();
      await load();
    }catch{
      status.replaceChildren(box("warning",uiText("无法确认操作是否完成，请刷新查看任务状态。"),button(uiText("刷新"),load)));
    }
  }
  function table(name,head,rows){
    const el=h("table","vaultTable",h("thead","",h("tr","",head.map(text=>h("th","",text)))),h("tbody","",rows));
    el.setAttribute("aria-label",name);
    return el;
  }
  function draw({groups,versions,auto,running,last,error,broken}){
    const priority=g=>!g.online?0:g.absent||g.missing?1:g.changed?2:3;
    const entries=Object.entries(groups).sort((a,b)=>priority(a[1])-priority(b[1])||
      Object.keys(sources).indexOf(a[0])-Object.keys(sources).indexOf(b[0]));
    versions=[...versions].sort((a,b)=>b.created-a.created);
    const verified=versions.find(v=>v.verified);
    const offline=entries.filter(([,g])=>!g.online);
    const online=entries.filter(([,g])=>g.online);
    const sum=k=>entries.reduce((n,[,g])=>n+(g[k]||0),0);
    const latest=versions[0];
    const op=(key,id,cls="vaultButton")=>{
      const b=button(actions[key],()=>act(key,id),cls);
      b.disabled=!!running;return b;
    };
    const tools=box("utilities",op(auto?"pause":"enable"),op("capture",undefined,latest?"vaultButton":"primary"));
    status.replaceChildren();
    if(running)status.append(box("vaultBusy",agentNames[running.agent]+uiText(" · 正在")+actions[running.action]+"…"));
    else if(last){
      const result=last.error|| (last.unchanged?uiText("来源无变化，沿用最近快照"):last.export?uiText("已恢复至 ")+folder+"/exports/"+last.export+(agent==="cursor"?uiText(" · 打开 index.html 查看 ")+last.messages+uiText(" 条可读片段"):""):
        last.files?uiText("校验通过 · ")+last.files+uiText(" 个文件"):actions[last.action]+uiText("成功"));
      status.append(box(last.error?"warning":"vaultNote",date(last.finished)+"　"+result));
    }
    const controls=box("line vaultTools",box("",h("h3","",auto?uiText("自动备份已开启"):uiText("手动备份")),
      label(auto?uiText("本机服务运行期间，每 15 分钟检查一次变化，保留旧版本。"):uiText("点击「创建快照」可手动备份。"))),tools);
    const total=box("vaultFacts",...[
      [uiText("最近快照"),latest?date(latest.created).slice(5,16):uiText("暂无"),latest?size(latest.size)+uiText(" · 逻辑大小"):uiText("尚未备份")],
      [uiText("最近已校验版本"),verified?date(verified.created).slice(5,16):uiText("暂无"),verified?uiText("校验于 ")+date(verified.verified).slice(5,16):uiText("尚无校验通过记录")],
      [uiText("新增或变化"),online.length?sum("changed"):"—",latest?uiText("与最近快照比较"):uiText("等待首次归档")],
      [uiText("未找到来源"),entries.length?offline.length:uiText("未知"),online.length?uiText("在线来源缺少 ")+sum("absent")+uiText(" 个文件"):uiText("文件变化未知")]
    ].map(([name,n,desc])=>box("",label(name),h("strong","",n),label(desc))));
    if(error){content.replaceChildren(controls,box("warning",error));return;}
    const focus=target=>{target.tabIndex=-1;target.focus({preventScroll:true});target.scrollIntoView({block:"nearest"});};
    const needsReview=broken||offline.length||sum("absent")||sum("missing");
    const advice=!entries.length?uiText("来源暂不可读，文件变化未知"):offline.length?
      offline.map(([key])=>sources[key]).join("、")+uiText(" 未找到，暂时无法判断是否删除"):
      broken?uiText("存在损坏的快照清单"):sum("absent")||sum("missing")?uiText("在线来源存在缺失，请核对是否移动或归档"):
      !latest?uiText("尚未创建快照"):!latest.verified?uiText("最近快照尚未校验"):sum("changed")?uiText("有变化尚未归档"):uiText("最近快照已校验");
    const groupRows=entries.map(([key,g])=>h("tr","",h("th","",sources[key]),
      h("td",!g.online||g.absent||g.missing?"alertText":"",!g.online?uiText("未找到"):g.absent||g.missing?uiText("有缺失"):uiText("已读取")),
      h("td","",g.online?g.count:"—"),h("td","",g.online?g.files:"—"),h("td","",g.protected),h("td","",g.online?g.changed:"—"),
      h("td","",g.absent??"—"),h("td","",g.missing??"—")));
    const versionRows=versions.map(v=>h("tr","",h("th","",date(v.created)),h("td","",size(v.size)),
      h("td","",v.files),h("td","",v.changed),h("td",v.removed||v.missing?"alertText":"",v.removed+" / "+v.missing),
      h("td","",v.verified?date(v.verified):uiText("待校验")),h("td","",box("vaultActions",op("verify",v.id),op("export",v.id)))));
    const groupsTable=table(uiText("来源检查"),[uiText("来源"),uiText("状态"),uiText("来源标识"),uiText("当前文件"),uiText("上次归档"),uiText("新增或变化"),uiText("缺少文件"),uiText("缺少标识")],groupRows);
    const snapshots=versions.length?table(uiText("快照历史"),[uiText("创建时间"),uiText("大小"),uiText("文件"),uiText("变化"),uiText("缺少文件 / 标识"),uiText("最近校验"),uiText("操作")],versionRows):
      box("vaultBlank",uiText("还没有快照。创建后可校验或恢复到新目录。"));
    const history=box("snapshotChart");
    if(versions.length){
      const items=versions.slice(0,30).reverse();
      const peak=Math.max(1,...items.map(v=>v.size));
      const caption=h("output","snapshotReading");
      const show=v=>{caption.textContent=date(v.created)+" · "+size(v.size)+" · "+(v.verified?uiText("已校验"):uiText("待校验"));};
      const graph=box("snapshotBars");
      for(const v of items){
        const mark=h("i");mark.style.height=100*v.size/peak+"%";
        const bar=button(mark,()=>focus(versionRows[versions.indexOf(v)]),"snapshotBar");
        bar.dataset.verified=String(!!v.verified);
        bar.setAttribute("aria-label",uiText("定位 ")+date(v.created)+" · "+size(v.size)+" · "+(v.verified?uiText("已校验"):uiText("待校验")));
        bar.onmouseenter=bar.onfocus=()=>show(v);
        bar.onmouseleave=bar.onblur=()=>show(latest);
        graph.append(bar);
      }
      show(latest);
      history.append(box("line",h("strong","",uiText("快照大小")),caption),graph,
        box("line",label(uiText("最近 ")+items.length+uiText(" 个版本 · 从旧到新 · 单击定位记录")),label(uiText("深色已校验 · 斜纹待校验"))));
    }
    const focusVersion=()=>focus(versionRows[versions.indexOf(verified||latest)]||snapshots);
    const next=needsReview&&entries.length?button(uiText("复核差异"),()=>focus(groupsTable),"primary"):
      latest&&!latest.verified?op("verify",latest.id,"primary"):
      latest&&sum("changed")?op("capture",undefined,"primary"):
      latest?button(uiText("查看可用版本"),focusVersion,"primary"):null;
    const summary=box("line vaultDecision",box("",h("h3","",advice),
      label(uiText("校验用于检查备份是否完整。恢复时会创建独立副本，原文件保持不变。"))),
      box("utilities",verified&&next?.textContent!==uiText("查看可用版本")?button(uiText("定位已校验版本"),focusVersion):null,next));
    content.replaceChildren(...(latest?[total,summary]:[total,controls,summary]),
      ...[broken?box("warning",broken+uiText(" 份清单损坏，仍可恢复以下通过清单校验的版本。")):null,
      !entries.length?box("warning",uiText("来源暂不可读，可从下方快照恢复。")):null].filter(Boolean),
      box("line vaultHeading",h("h3","",uiText("来源检查")),link(uiText("查看历史统计"),board("home",{agent}))),
      groupsTable,
      label(uiText("IDE 按会话、ACP 和 CLI 按目录、转录按顶层目录分别计数。重命名、移动或归档也可能引起缺失，离线来源不推断删除。")),
      box("line vaultHeading",h("h3","",uiText("快照历史")),label(versions.length+uiText(" 个版本 · 北京时间 · 最近创建优先"))),
      ...(latest?[history]:[]),snapshots,...(latest?[controls]:[]),
      box("vaultFoot",h("strong","",uiText("本机私有目录")),h("code","",folder),
        h("p","",uiText("恢复会在 exports 下生成独立副本。归档含私人内容，未额外加密，不会上传。同盘备份无法防范整盘损坏。")),
        label(agent==="cursor"?uiText("IDE 归档仅保留对话相关数据。ACP 与 CLI 保留数据库，导出时另提取可识别的消息。"):uiText("保护本机原始会话日志，压缩文件保留原格式。"))));
  }
  load();
}
