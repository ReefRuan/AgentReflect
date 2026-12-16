const ordered=rows=>rows.filter(r=>Number.isFinite(r.time)).sort((a,b)=>a.time-b.time);
export function example() {
  const specs=[
    ["lead","统筹 Apollo 改版","Codex",["project-flow","handoff"]],
    ["ux","检查导航路径","DSH",["design-review","accessibility"]],
    ["ui","调整看板间距","Codex",["design-review","frontend-design"]],
    ["test","独立复验","DSH",["browser-qa","accessibility"]],
    ["desk","整理交付材料","Codex",["handoff"]]
  ];
  const time=min=>Date.UTC(2026,11,10,2,min);
  const events=[];
  const nodes=specs.map(([id,name,model,list],i)=>{
    const skills=list.map((skill,j)=>{
      const t=time(1+i*9+j*2);
      events.push({id,time:t,kind:"读取",title:skill,skill});
      return {name:skill,reads:1,time:t};
    });
    return {id,name,model,review:{status:"observed",skills,tools:[{name:i%2?"MCP · browser":"shell",count:i+2}]}};
  });
  const edges=[
    ["lead","ux","委派","总控发起导航走查",0],
    ["lead","ui","委派","总控分派视觉修改",5],
    ["ux","ui","交接","设计交接单中列出两个断点",16],
    ["ui","test","评审","实现者发出复验请求",25],
    ["test","ui","返工","窄屏标题遮挡，退回修改",30],
    ["test","desk","交接","独立复验通过后转交",36],
    ["desk","lead","交接","交付材料回到总控",44]
  ].map(([a,b,type,proof,min])=>{
    events.push({id:a,time:time(min),kind:type,title:proof,to:b});
    return {a,b,type,proof};
  });
  const changes=[
    {id:"ui",time:time(22),kind:"Git",title:"压缩顶部留白",file:"apollo/layout.css",sha:"e431af7",proof:"执行记录返回同一提交号",diff:"+14  −27"},
    {id:"ui",time:time(33),kind:"Git",title:"修正窄屏截断",file:"apollo/layout.css",sha:"b72a414",proof:"会话提到此提交，作者未确认",diff:"+9  −3"},
    {time:time(42),kind:"工作树",title:"未跟踪",file:"apollo/notes.md",proof:"只有工作树记录，未关联对话"}
  ];
  return {nodes,edges,events:ordered([...events,...changes.filter(c=>c.id)]),changes};
}
