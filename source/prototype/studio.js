import {uiCount,uiText} from "./locale.js";
import {bindDatasets,recipeInput} from "./board-datasets.js";
import {analyticalView} from "./analysis-views.js";
import {inspection,example,readConfig,saveConfig,validate} from "./recipes.js";
import {lineageView} from "./lineage.js";
import {agentBoards} from "./dataset-client.js";

export async function boardStudio(host,ui,q){
  const {h,box,link,button,label}=ui;
  const error=box("recipeError");
  error.setAttribute("role","status");
  let saved;
  try{saved=readConfig();}catch(e){host.replaceChildren(label(uiText("配置无法读取 · ")+e.message));return;}
  const format=x=>JSON.stringify(x,null,2);
  const editor=h("textarea");editor.spellcheck=false;editor.setAttribute("aria-label",uiText("看板 JSON 配置"));
  editor.value=format(saved);
  const details=h("details","rxEdit",h("summary","",uiText("编辑配置 · 导入与导出")));
  const boardList=box("rxList"),display=box("rxResult");
  const status=label("");
  function markSource(key,index=0){
    const url=new URL(location.href);
    if(key==="agent")url.searchParams.set("origin","agent");
    else url.searchParams.delete("origin");
    url.searchParams.set("board",index);
    history.replaceState(history.state,"",url);
    local.setAttribute("aria-pressed",String(key==="local"));
    external.setAttribute("aria-pressed",String(key==="agent"));
  }
  let loadId=0;
  const external=button(uiText("Agent 配置"),async()=>{
    const token=++loadId;
    try{
      const config=await agentBoards();
      if(token!==loadId)return;
      if(!config)throw Error(uiText("尚未连接配置文件。启动 Apollo 时指定 --boards 文件路径，或展开下方编辑器导入 JSON。"));
      validate(config);
      editor.value=format(config);
      error.textContent=uiText("正在查看 Agent 配置。保存会替换浏览器中的配置，Agent 文件保持不变。");
      const i=selected(config);
      markSource("agent",i);render(config,i);
    }catch(e){if(token===loadId)error.textContent=e.message;}
  });
  const local=button(uiText("浏览器配置"),()=>{
    loadId++;markSource("local");editor.value=format(saved);error.textContent="";render(saved,0);
  });
  const upload=h("input");upload.type="file";upload.accept=".json,application/json";upload.hidden=true;
  const controls=box("dmTools",button(uiText("导入 JSON"),()=>upload.click()),button(uiText("导出配置"),download),
    button(uiText("运行预览"),()=>apply(false)),button(uiText("保存到浏览器"),()=>apply(true),"rxPlay"));
  upload.onchange=async()=>{
    try{
      const file=upload.files[0];if(!file)return;
      if(file.size>65536)throw Error(uiText("配置文件不能超过 64 KiB。"));
      const input=validate(JSON.parse(await file.text()));
      editor.value=format(input);error.textContent=uiText("已导入草稿。点击「运行预览」查看效果。");
    }catch(e){error.textContent=e.message;}
    upload.value="";
  };
  function download(){
    try{
      const data=validate(JSON.parse(editor.value));
      const a=h("a");a.href=URL.createObjectURL(new Blob([format(data)],{type:"application/json"}));
      a.download="project-dashboard.json";a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
    }catch(e){error.textContent=e.message;}
  }
  function apply(save){
    try{
      const draft=validate(JSON.parse(editor.value));
      const index=selected(draft);
      if(save){saveConfig(draft);saved=draft;markSource("local",index);}
      error.textContent=save?uiText("已保存至本浏览器"):uiText("仅预览，尚未保存");
      render(draft,index);
    }catch(e){error.textContent=e.message;}
  }
  function addExample(){
    try{
      const draft=external.getAttribute("aria-pressed")==="true"?structuredClone(saved):validate(JSON.parse(editor.value));
      const n=draft.boards.length;
      draft.datasets.push(...example.datasets);draft.boards.push(...example.boards);
      editor.value=format(validate(draft));markSource("local",n);
      render(draft,n);details.open=true;
      error.textContent=uiText("已添加到草稿。确认后点击「保存到浏览器」。");
    }catch(e){error.textContent=e.message;}
  }
  const help=uiText("看板按 boards 数组的顺序显示，可共用派生数据集。保存会替换当前浏览器的整份配置，查询结果不会保存。");
  details.append(h("p","dmNote",help),editor,upload,controls);
  host.replaceChildren(box("line",h("h2","",uiText("派生集与看板")),status),
    box("dmTools",local,external,button(uiText("刷新数据"),()=>render(current,selected(current),true)),button(uiText("＋ 连续新增天数"),addExample),link(uiText("从数据集创建"),"datasets.html?dataset=daily_activity")),error,
    box("rxStudio",boardList,display),details);
  const css=h("link");css.rel="stylesheet";css.href="lineage.css";host.prepend(css);
  let ctrl,current=saved,run,viewId=0;
  ui.signal?.addEventListener("abort",()=>{loadId++;ctrl?.abort();});
  function render(config,i,refresh=false){
    if(!run||config!==current||refresh){
      ctrl?.abort();ctrl=new AbortController();
      run=inspection(config,ctrl.signal);current=config;
    }
    viewId++;
    status.textContent=[uiCount(config.datasets.length," 个数据集","dataset"),
      uiCount(config.transformations?.length||0," 次转换","transform"),uiCount(config.boards.length," 张看板","dashboard")].join("　/　");
    boardList.replaceChildren(...config.boards.map((b,j)=>{
      const tab=button([h("strong","",b.title),h("small","",b.from)],()=>{
        const url=new URL(location.href);url.searchParams.set("board",j);history.replaceState(history.state,"",url);
        render(config,j);
      },"rxTab");
      bindDatasets(tab,()=>recipeInput(b,run.root(b.from)));
      tab.setAttribute("aria-pressed",String(j===i));return tab;
    }));
    bindDatasets(display,null);
    if(!config.boards.length){
      display.replaceChildren(h("h3","",uiText("还没有自定义看板")),label(uiText("可以从数据集保存查询，或加入连续新增天数，用本机历史计算。")));
      return;
    }
    const b=config.boards[i],d=run.root(b.from);
    bindDatasets(display,()=>recipeInput(b,d));
    show(b,d,ctrl.signal,viewId);
  }
  async function show(b,d,signal,token){
    const output=box("rxSheet",label(uiText("正在读取完整结果…")));
    const scope=new URLSearchParams({dataset:d.dataset});
    for(const field of ["project","session","archived","agent","task"])if(d.params?.[field])scope.set(field,d.params[field]);
    const chain=[];
    let key=b.from;
    while(key!==d.name){
      const step=current.transformations.find(t=>t.name===key);
      chain.unshift(step.method+" · v"+step.version);
      key=step.from;
    }
    const showStep=(name,value)=>box("",h("small","",name),h("strong","",value));
    const pipeline=box("avPipeline",showStep(uiText("数据集"),d.name),showStep(uiText("转换"),[d.method,...chain].join(" → ")),showStep(uiText("呈现"),b.view));
    display.replaceChildren(box("line",h("h3","",b.title),link(d.dataset,"datasets.html?"+scope)),pipeline,output);
    try{
      const result=await run.show(b);
      if(signal.aborted||token!==viewId)return;
      const {rows,fields,meta}=result;
      const trace=h("details","",h("summary","",uiText("本次计算血缘与覆盖范围")),lineageView(meta),h("pre","",format(result.coverage)));
      const view=box("rxSheetBody");
      const hint=d.method==="materialized"?uiText("外部计算快照 · ")+d.generated+" · "+result.coverage.state+uiText(" · 算法由提供者声明"):d.method==="streak"?uiText("按北京日期去重，只计算有新会话的已知日期，缺日期单独列出。"):uiText("同一数据集共享本次读取，点击刷新数据可重新计算。");
      output.replaceChildren(h("p","dmNote",rows.length+uiText(" 行 · ")+hint),view,trace);
      if(!rows.length&&b.view==="table"){view.textContent=uiText("当前范围没有可展示的数据。");return;}
      function draw(mode){
        if(mode!=="table"&&mode!=="bars"){
          const href=(id,skill)=>{
            if(!id)return null;
            const args=new URLSearchParams({view:"team",session:id,section:skill?"skills":"context"});
            for(const field of ["project","archived"])if(d.params?.[field])args.set(field,d.params[field]);
            if(skill)args.set("skill",skill);
            return "apollo.html?"+args;
          };
          view.replaceChildren(button(uiText("查看计算表"),()=>draw("table")),analyticalView(result,{href}));
          trace.hidden=true;
          return;
        }
        trace.hidden=false;
        const bar=mode==="bars";
        view.replaceChildren(box("line",label(bar?b.label+" / "+b.value:uiText("全部字段")),bar?button(uiText("查看明细"),()=>draw("table")):b.view!=="table"?button(uiText("返回图表"),()=>draw(b.view)):null));
        const area=box("rxArea");view.append(area);
        if(bar){
          if(!fields.some(f=>f.name===b.label)||!fields.some(f=>f.name===b.value&&["integer","number"].includes(f.type)))throw Error(uiText("检查分类字段和数值字段。"));
          const values=rows.map(r=>r[b.value]).filter(Number.isFinite);
          if(values.some(x=>x<0)){draw("table");view.prepend(label(uiText("有负数，当前以表格显示。")));return;}
          const max=Math.max(0,...values);
          for(const row of rows.slice(0,100)){
            const n=row[b.value],ink=h("i");
            ink.style.width=(max&&n!=null?n/max*100:0)+"%";
            area.append(box("rxBar",h("span","",row[b.label]??uiText("未知")),box("",ink),h("b","",n?.toLocaleString("zh-CN")??"—")));
          }
          if(rows.length>100)area.append(label(uiText("图表仅显示前 100 行，比例尺使用全部结果。")));
        }else{
          const body=h("tbody");
          area.append(h("table","dmTable",h("thead","",h("tr","",fields.map(f=>h("th","",f.name)))),body));
          if(result.proof)area.querySelector("thead tr").append(h("th","",uiText("追溯")));
          const evidence=h("details","",h("summary","",uiText("所选行的输入证据")));
          const source=h("pre");
          evidence.append(source);
          if(result.proof)view.insertBefore(evidence,area);
          let n=0;
          const more=button(uiText("再显示 100 行"),append);
          function append(){
            for(const row of rows.slice(n,n+100)){
              const tr=h("tr","",fields.map(f=>h("td","",String(row[f.name]??"—"))));
              if(result.proof)tr.append(h("td","",button(uiText("查输入"),()=>{
                source.textContent=format(result.proof(row));
                evidence.open=true;evidence.scrollIntoView({block:"nearest"});
              })));
              body.append(tr);
            }
            n+=100;more.hidden=n>=rows.length;
          }
          area.append(more);append();
        }
      }
      draw(b.view);
      const controls=rankControls(b,fields);
      if(controls)output.insertBefore(controls,view);
    }catch(e){if(!signal.aborted)output.replaceChildren(box("warning",e.message));}
  }
  function rankControls(b,fields){
    const options=fields.filter(f=>["integer","number"].includes(f.type));
    if(!options.length||external.getAttribute("aria-pressed")==="true")return null;
    const field=h("select","",options.map(f=>new Option(f.name,f.name)));
    field.setAttribute("aria-label",uiText("排名依据"));
    const add=button(uiText("新增排名看板"),()=>{
      try{
        const draft=validate(JSON.parse(editor.value));
        if(JSON.stringify(draft)!==JSON.stringify(current))throw Error(uiText("编辑器有改动，请先运行预览。"));
        const steps=draft.transformations??=[];
        const names=new Set([...draft.datasets,...steps].map(t=>t.name));
        let n=1;
        while(names.has("ranking_"+n))n++;
        const name="ranking_"+n;
        steps.push({name,method:"rank",version:1,from:b.from,field:field.value});
        const index=draft.boards.length;
        draft.boards.push({title:(b.title.slice(0,52)+" · "+field.value.slice(0,36)+uiText(" 排名")),from:name,view:"table"});
        editor.value=format(validate(draft));
        markSource("local",index);render(draft,index);
        error.textContent=uiText("已复用 ")+b.from+uiText(" 生成排名草稿。保存配置后可在此浏览器再次打开。");
      }catch(e){error.textContent=e.message;}
    });
    return box("dmTools",label(uiText("按字段降序")),field,add,button(uiText("保存到浏览器"),()=>apply(true),"rxPlay"));
  }
  function selected(config){
    const i=Number(new URL(location.href).searchParams.get("board"));
    return Number.isInteger(i)&&i>=0&&i<config.boards.length?i:0;
  }
  if(q.get("origin")==="agent"){external.click();return;}
  const index=selected(saved);
  markSource("local",index);render(saved,index);
}
