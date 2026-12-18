import {uiText} from "./locale.js";
import {agentNames} from "./client-names.js";
import {boardContext,datasetLink} from "./board-datasets.js";
import {listDatasets,queryDataset} from "./dataset-client.js";
import {sourceDescription} from "./source-mode.js";
import {boardStudio} from "./studio.js";

const names={codex:"Codex",dsh:"DSH",cursor:"Cursor"};
export const hasInventory=agent=>Object.hasOwn(names,agent);
const date=t=>t?new Date(t).toLocaleString("sv-SE",{timeZone:"Asia/Shanghai"}):"—";
const size=b=>b==null?"—":b>=1048576?(b/1048576).toFixed(1)+" MiB":(b/1024).toFixed(1)+" KiB";
const number=n=>n==null?"—":n.toLocaleString("zh-CN");

export async function management(host,ui,tab,q){
  const {h,box,link,board,button,label}=ui;
  host.classList.add("dm");
  if(tab==="boards")return boardStudio(host,ui,q);
  function table(columns,rows){
    const t=h("table","dmTable",h("thead","",h("tr","",columns.map(name=>h("th","",name)))),
      h("tbody","",rows.map(row=>h("tr","",row.map(value=>h("td","",value??"—"))))));
    return rows.length?t:box("dmEmpty",uiText("当前筛选条件下没有记录。"));
  }
  const generation=Symbol();
  host.generation=generation;
  host.replaceChildren(label(uiText("正在读取本机清单…")));
  try{
    const files=tab==="files";
    const client=files&&hasInventory(q.get("agent"))?q.get("agent"):null;
    const back=()=>link(uiText("← 返回数据源"),board("protection",{tab:"sources"}),"findLink");
    if(files&&q.has("agent")&&!client){
      host.replaceChildren(back(),box("dmEmpty",uiText("该客户端暂未提供原始文件清单。")));
      return;
    }
    const summary=!files&&!q.has("dataset");
    const historyRead=summary?queryDataset("analytics",{include:"client_totals"},ui.signal).catch(()=>null):null;
    const [{data},catalog]=await Promise.all([
      queryDataset("inventory",client?{agent:client}:{},ui.signal),
      files?null:listDatasets(ui.signal)
    ]);
    if(ui.signal.aborted||host.generation!==generation)return;
    const index=new Map(catalog?.datasets.map(d=>[d.name,d]));
    const context=!files&&boardContext(q);
    const selected=new Set(files?[]:q.getAll("dataset"));
    const scoped=selected.size>0;
    const tools=box("dmTools"),results=box("dmResults");
    const filter=h("input");filter.type="search";filter.placeholder=files?uiText("搜索文件引用或类型"):uiText("搜索表名或来源");
    filter.setAttribute("aria-label",filter.placeholder);
    const select=h("select");
    select.setAttribute("aria-label",files?uiText("客户端"):uiText("表类型"));
    const options=files?names:{external:uiText("外部表"),internal:uiText("内部表与视图")};
    for(const [v,name] of Object.entries({"":uiText("全部"),...options}))select.add(new Option(name,v));
    if(client)select.value=client;
    if(files)filter.maxLength=80;
    const count=label("");
    tools.append(h("h3","",files?uiText("文件索引"):uiText("表与视图")),select,filter,count);
    const title=box("line",h(summary?"h3":"h2","",files?uiText("原始文件"):uiText("采集与存储")));
    if(!summary)title.append(button(uiText("刷新清单"),()=>management(host,ui,tab,q),"findLink"));
    if(files)title.append(back());
    host.replaceChildren(title);
    if(context)title.append(context.back);
    if(scoped){
      title.firstChild.textContent=uiText("看板数据集");
      tools.firstChild.textContent=uiText("关联数据");
      tools.append(link(uiText("显示全部"),board("protection",{tab:"catalog",...(context?{fromBoard:q.get("fromBoard")}:{})})));
      host.append(box("dmNote",q.has("fromBoard")&&!context?
        uiText("看板的查询范围已失效。目录保留数据集名称，打开后请重新选择范围。"):
        uiText("打开数据集时会重新查询。页面内筛选和派生转换保留在原看板。")));
    }else if(!files){
      title.classList.add("dmStorageTitle");
      const updated=label("");
      title.append(updated);
      const strip=h("dl","dmStorage");
      strip.setAttribute("aria-label",uiText("各客户端已知数据量"));
      function storage(history){
        const totals=history?.status===200?history.frames.client_totals?.rows:null;
        const refreshed=totals?history.data.updated:data.historyUpdatedAt;
        updated.textContent=refreshed?uiText("最近刷新 ")+date(refreshed)+uiText(" · 北京时间"):"";
        const amounts=new Map((totals??data.sources).map(s=>[s.agent,s]));
        strip.replaceChildren();
        for(const [id,name] of Object.entries(agentNames)){
          const source=amounts.get(id);
          const bytes=source?.bytes;
          const known=Number.isFinite(bytes)&&["ready","partial","正常","部分"].includes(source.state);
          const value=!known?"—":bytes>=1073741824?(bytes/1073741824).toFixed(2)+" GiB":size(bytes);
          const amount=h("dd","",value);
          if(known&&["partial","部分"].includes(source.state))amount.title=uiText("仅统计已读取的部分");
          strip.append(box("",h("dt","",name),amount));
        }
      }
      storage(null);
      historyRead?.then(history=>{
        if(!ui.signal.aborted&&host.generation===generation&&history?.status===200)storage(history);
      });
      host.append(strip);
    }else host.append(box("dmNote",uiText("每个来源每页最多 ")+data.fileLimit+uiText(" 份。搜索覆盖全部索引。共享数据库显示整个文件的大小。已归档的文件仍需单独校验备份。")));
    host.append(tools,results);
    if(files){
      const pages=box("dmTools");
      host.append(pages);
      let active,delay,firstOrder;
      ui.signal.addEventListener("abort",()=>{clearTimeout(delay);active?.abort();});
      async function load(offset,initial){
        active?.abort();active=new AbortController();
        const {signal}=active;
        const agent=select.value,search=filter.value.trim();
        const params={offset,...(agent?{agent}:{}),...(search?{search}:{})};
        count.textContent=uiText("正在检索…");pages.replaceChildren();
        try{
          const snapshot=initial?data:(await queryDataset("inventory",params,signal)).data;
          if(signal.aborted||generation!==host.generation)return;
          const groups=Object.entries(snapshot.truncation.bySource).filter(([key])=>!agent||key===agent);
          const order=JSON.stringify(groups.map(([key,info])=>[key,info.order_digest]));
          if(!offset)firstOrder=order;
          if(offset&&order!==firstOrder){
            count.textContent=uiText("文件索引已更新");
            results.replaceChildren(box("warning",uiText("翻页时索引已更新，请从第一页重新查看。"),button(uiText("从头查看"),()=>load(0))));
            return;
          }
          count.textContent=groups.map(([key,info])=>names[key]+" "+(info.matched??info.returned)+uiText(" 份")).join("　");
          results.replaceChildren(table([uiText("客户端"),uiText("文件引用"),uiText("类型"),uiText("物理大小"),uiText("修改时间 · 北京时间"),uiText("归档标识")],
            snapshot.files.map(f=>[names[f.agent],h("code","",f.ref),f.kind,size(f.bytes)+(f.shared?uiText(" · 共享"):""),date(f.modified),f.archived==null?"—":f.archived?uiText("是"):uiText("否")])));
          results.scrollTop=0;
          const limit=snapshot.fileLimit;
          const prev=button(uiText("上一页"),()=>load(offset-limit)),next=button(uiText("下一页"),()=>load(offset+limit));
          prev.disabled=!offset;
          next.disabled=!groups.some(([,info])=>info.next_offset!=null);
          pages.append(prev,label(uiText("第 ")+(offset/limit+1)+uiText(" 页 · 本页 ")+snapshot.files.length+uiText(" 份")),next);
        }catch(err){
          if(signal.aborted)return;
          count.textContent="";results.replaceChildren(box("warning",err.message,button(uiText("重试"),()=>load(offset))));
        }
      }
      filter.oninput=()=>{active?.abort();clearTimeout(delay);delay=setTimeout(()=>load(0),200);};
      select.onchange=()=>{clearTimeout(delay);load(0);};
      return load(0,true);
    }
    const tables=data.tables.slice();
    for(const d of index.values())if((d.kind!=="document"||selected.has(d.name))&&!tables.some(t=>t.name===d.name)){
      tables.push({name:d.name,kind:"internal",source:d.source,state:d.enabled?uiText("按需计算"):uiText("未连接")});
    }
    if(scoped){
      const missing=[...selected].filter(name=>!tables.some(t=>t.name===name));
      if(missing.length)tools.after(box("warning",uiText("目录中找不到 ")+missing.join("、")+uiText("。请返回原看板检查配置。")));
      const order=[...selected];
      tables.sort((a,b)=>order.indexOf(a.name)-order.indexOf(b.name));
    }
    function actions(d){
      if(!d?.enabled)return "—";
      if(d.kind==="document")return label(uiText("仅提供来源说明"));
      const queries=scoped?context?.rows.filter(row=>row.get("dataset")===d.name):[];
      const links=queries?.length?queries:[new URLSearchParams({dataset:d.name})];
      return box("dmActions",links.map((params,i)=>{
        const row=new URLSearchParams(params);
        if(context)row.set("fromBoard",q.get("fromBoard"));
        return box("line",links.length>1?label(links.length===2?(i?"B":"A"):String(i+1)):null,link(uiText("查看数据"),datasetLink(row)),link(uiText("查看血缘"),datasetLink(row,true)));
      }));
    }
    function render(){
      const match=s=>s.toLowerCase().includes(filter.value.trim().toLowerCase());
      const rows=tables.filter(t=>(!scoped||selected.has(t.name))&&(!select.value||t.kind===select.value)&&match(t.name+" "+t.source+" "+(index.get(t.name)?.title||"")));
      count.textContent=rows.length+uiText(" 项");
      results.replaceChildren(table([uiText("名称"),uiText("类型"),uiText("来源"),uiText("读取状态"),uiText("已知行数"),uiText("查看")],
        rows.map(t=>{
          const d=index.get(t.name);
          const kind=d?.kind==="document"?uiText("来源文档"):t.kind==="external"?uiText("外部表"):d?.kind==="custom"?uiText("命名派生集"):d?.kind==="frame"?uiText("内置视图"):d?.kind==="rollup"?uiText("聚合视图"):uiText("内部表");
          return [box("dmName",h("code","",t.name),d?label(d.title):null),kind,t.source,uiText(t.state),number(t.rows),
            actions(d)];
        })));
      if(scoped)for(const t of rows){
        if(index.get(t.name)?.kind!=="document")continue;
        const section=box("dmDocument",h("strong","",index.get(t.name).title));
        results.append(section);sourceDescription(t.name,section);
      }
    }
    // Keep local browsing state through a data or lineage visit, never persist search text.
    const state=ui.catalogState;
    const key=JSON.stringify([q.get("fromBoard"),...selected]);
    if(state.key===key){
      filter.value=state.query;
      select.value=state.kind;
    }
    filter.oninput=select.onchange=render;
    render();
    if(state.key===key){
      results.scrollTop=state.top;
      if(state.scroll)window.scrollTo({top:state.scroll,behavior:"instant"});
      state.key=null;
    }
    host.addEventListener("click",event=>{
      if(event.target.closest(".dmActions a"))Object.assign(state,{
        key,query:filter.value,kind:select.value,top:results.scrollTop,scroll:scrollY
      });
    },{capture:true,signal:ui.signal});
  }catch(e){host.replaceChildren(box("warning",e.message,button(uiText("重新读取"),()=>management(host,ui,tab,q))));}
}
