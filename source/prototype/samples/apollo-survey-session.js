// Project navigation is kept separate from the current excerpt and playback position.
function surveySession({source:s,query,ground,arrow}) {
  const $=id=>document.getElementById(id);
  const track=agents[s.agentId], persona=personas[s.agentId];
  const day=dayLabel(s.day), date=day.toISOString().slice(0,10);
  const events=sessionEvents(s);
  const lanes=['对话与思考','检索与读取','文件修改'];
  const row=e=>!e.tool ? 0 : e.tool==='Edit' ? 2 : 1;
  const duration=s.bins.length*15;
  const offset=e=>100*(e.time-s.start)/duration;
  const binOf=e=>Math.floor((e.time-s.start)/15);
  const label=e=>e.kind+(e.tool?' · '+e.tool:'');
  const start=clock(s.start), end=clock(s.last);
  const base=new URLSearchParams(query);
  for(const key of ['session','slice','entry','series','panel']) base.delete(key);
  base.set('board',track.symbol);
  base.set('project',s.project);
  base.set('date',date);
  const agentScope=new URLSearchParams(base);
  for(const key of ['date','project','period','measure','skill']) agentScope.delete(key);
  const overview=new URLSearchParams(agentScope);
  for(const key of ['board','point','by']) overview.delete(key);
  const rootURL='apollo-survey.html'+(overview.size?'?'+overview:'');
  const requested=query.get('series')??base.get('measure')??base.get('by')??base.get('metric');
  let metric=Math.max(0,metrics.findIndex(m=>m.key===requested));
  const initialBin=s.bins.findIndex(b=>clock(binStart(b.t))===(query.get('slice')??base.get('period')));
  let current=events.findIndex(e=>clock(e.time)===query.get('entry'));
  if(current<0) current=events.findIndex(e=>binOf(e)===initialBin);
  function peakBin() {
    const key=metrics[metric].key;
    const max=Math.max(...s.bins.map(b=>b[key]));
    return s.bins.findIndex(b=>b[key]===max);
  }
  if(current<0) current=events.findIndex(e=>binOf(e)===peakBin());
  if(current<0) current=0;
  if(!query.has('project')) base.set('period',clock(binStart(s.bins[binOf(events[current])].t)));
  let timer=null, showTools=query.get('panel')==='tools';
  const slug=s.project.toLowerCase().replaceAll(' ','-');
  const full=`dark.html#agent/${track.symbol}/project/${slug}/session/${s.id}`;
  document.body.classList.add('sessionMode');
  document.title=s.title+' · Apollo Survey';
  document.querySelector('.viewNav a').href=rootURL;
  const stamp=document.querySelector('header time');
  stamp.dateTime=date;
  stamp.innerHTML=`<em>样例</em> ${date.replaceAll('-','.')} <span>周${'日一二三四五六'[day.getUTCDay()]}</span>`;
  $('trail').hidden=false;
  $('trail').innerHTML=`<a href="${rootURL}">← 开发概览</a><i>/</i><a href="?${agentScope}">${track.name}</a>
    <i>/</i><a href="?${base}">${s.project}</a><i>/</i><span aria-current="page">会话</span>`;

  const surface=document.querySelector('.dashboard');
  surface.setAttribute('aria-label','会话看板');
  surface.innerHTML=`
    <div class="sheetTitle">
      <h2>${s.title}</h2>
      <time>${start}–${end}</time>
      <div class="sheetActions">
        <button id="peakJump"><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="6.6"/><path d="M10 0v6m0 8v6M0 10h6m8 0h6"/></svg>定位峰值</button>
        <button id="replay" aria-pressed="false" title="每 2.4 秒切换一条原文节选"><i></i><span>回放片段</span></button>
      </div>
    </div>
    <div class="plotSheet">
      <div id="binReading"></div>
      <div class="measures" role="group" aria-label="会话总量，选择分时指标">
        ${metrics.map((m,i)=>{const v=sum(s.bins,b=>b[m.key]);return `<button data-series="${i}" title="${number(v)} ${m.unit}">
          <span>${m.name}</span><b>${amount(v,i)}</b></button>`;}).join('')}
      </div>
      <div class="plotKey">
        <small>原文片段</small>${lanes.map((name,i)=>`<span>${name}<b>${events.filter(e=>row(e)===i).length}</b></span>`).join('')}
      </div>
      <div id="sessionPlot">
        <div id="binPlot" role="group" aria-label="每十五分钟汇总"></div>
        <div id="eventPlot" role="group" aria-label="按时间定位原文片段">
          <svg viewBox="0 0 100 108" preserveAspectRatio="none" aria-hidden="true">
            <path class="guides" d="M0 18H100 M0 54H100 M0 90H100"/>
            <polyline points="${events.map(e=>offset(e)+','+(18+36*row(e))).join(' ')}"/>
          </svg>
          ${events.map((e,i)=>`<button data-pick="${i}" data-lane="${row(e)}" style="left:${offset(e)}%;top:${36*row(e)}px"
            aria-label="${clock(e.time)} ${label(e)}" title="${clock(e.time)}　${label(e)}"><i></i></button>`).join('')}
        </div>
        <div id="hair" aria-hidden="true"><i></i><time></time></div>
      </div>
    </div>
    <div class="sessionBottom">
      <section class="excerptPanel">
        <div class="sessionHeading">
          <h3>原文片段</h3><span id="count"></span>
          <button id="earlier" aria-label="上一条片段">↑</button>
          <button id="later" aria-label="下一条片段">↓</button>
          <button id="expand" aria-expanded="false">展开全部</button>
        </div>
        <div id="dialogue">
          ${events.map((e,i)=>`<button data-pick="${i}">
            <time>${clock(e.time)}</time>
            <span><b>${label(e)}</b>${e.text}</span><small>L${e.line}</small>
          </button>`).join('')}
        </div>
      </section>
      <section class="sessionContext">
        <div class="sessionHeading">
          <button id="profileTab" aria-controls="profilePanel">会话上下文</button>
          <button id="toolTab" aria-controls="toolPanel">工具片段 · ${events.filter(e=>e.tool).length}</button>
        </div>
        <div id="profilePanel">
          <h4>已加载的 Skill <span>${sessionSkills(s).length}</span></h4>
          <div class="skills">${sessionSkills(s).map(name=>{
            const q=new URLSearchParams(base);
            q.set('skill',name);
            return `<a href="?${q}" title="在项目中筛选 ${name}">${name} ${arrow}</a>`;
          }).join('')}</div>
          <h4>人格 · ${persona.name}</h4>
          <p>${persona.style}</p>
          <details><summary>基础提示词</summary><p>${persona.prompt}</p></details>
          <details><summary>项目约定 · ${s.file}</summary><p>${projectRules[s.project]}</p></details>
        </div>
        <div id="toolPanel" hidden>
          ${['Search','Read','Edit'].map(tool=>{
            const calls=events.flatMap((e,i)=>e.tool===tool ? [i] : []);
            return `<div class="toolRow"><b>${tool}</b><span>${calls.length} 条</span>
            ${calls.map(i=>`<button data-pick="${i}" title="${events[i].text}">${clock(events[i].time)} ${arrow}</button>`).join('')}</div>`;
          }).join('')}
          <p>仅统计原文节选中带工具名称的记录。上方的工具调用总量覆盖整条会话。</p>
        </div>
      </section>
    </div>`;
  document.querySelector('footer nav').innerHTML=`<a href="?${base}">← 返回项目</a><a href="${full}">暗色阅读 ↗</a>`;

  function drawBins() {
    const {key,unit}=metrics[metric];
    const max=Math.max(s.bins[peakBin()][key],1);
    for(const b of surface.querySelectorAll('[data-series]')) b.setAttribute('aria-pressed',+b.dataset.series===metric);
    $('binPlot').innerHTML=s.bins.map((b,j)=>{
      const from=clock(binStart(b.t)),to=clock(binStart(b.t+1));
      const text=from+'–'+to+' · '+number(b[key])+' '+unit;
      return `<button data-bin="${j}" style="--bar:${b[key]*100/max}%" title="${text}" aria-label="${text}">
        <span><b>${amount(b[key],metric)}</b></span><time>${from}</time>
      </button>`;
    }).join('')+`<time>${clock(s.start+duration)}</time>`;
    $('binPlot').classList.toggle('crowded',s.bins.length>5);
    $('binPlot').classList.toggle('longNumbers',metric===2);
  }
  const pickers=surface.querySelectorAll('[data-pick]');
  function remember() {
    if(location.protocol==='file:') return;
    const q=new URLSearchParams(base);
    q.set('session',s.id);
    q.set('entry',clock(events[current].time));
    q.set('series',metrics[metric].key);
    if(showTools) q.set('panel','tools');
    history.replaceState(null,'','?'+q);
  }
  function showExcerpts() {
    const box=$('dialogue');
    const first=Math.max(0,Math.min(current-1,events.length-3));
    const all=box.classList.contains('all');
    [...box.children].forEach((item,i)=>item.hidden=!all && (i<first || i>=first+3));
  }
  function select(index) {
    current=Math.max(0,Math.min(index,events.length-1));
    const event=events[current], bin=binOf(event);
    for(const btn of pickers) btn.setAttribute('aria-pressed',+btn.dataset.pick===current);
    const {key,unit}=metrics[metric];
    const stamp=binStart(s.bins[bin].t), exact=number(s.bins[bin][key]);
    $('binReading').innerHTML=`<small>选中时段</small><time>${clock(stamp)}<span>–${clock(stamp+15)}</span></time><b>${exact}</b><small>${unit}</small>`;
    for(const btn of $('binPlot').querySelectorAll('button')) {
      const i=+btn.dataset.bin;
      btn.setAttribute('aria-pressed',i===bin);
      btn.querySelector('b').textContent=i===bin ? exact : amount(s.bins[i][key],metric);
    }
    $('hair').style.left=offset(event)+'%';
    $('hair').style.setProperty('--row',18+36*row(event)+'px');
    $('hair').querySelector('time').textContent=clock(event.time);
    $('count').textContent=(current+1)+' / '+events.length;
    $('peakJump').setAttribute('aria-pressed',bin===peakBin());
    $('earlier').disabled=current===0;
    $('later').disabled=current===events.length-1;
    showExcerpts();
    remember();
  }
  function showPanel(tools) {
    showTools=tools;
    $('toolPanel').hidden=!tools;
    $('profilePanel').hidden=tools;
    $('profileTab').setAttribute('aria-pressed',!tools);
    $('toolTab').setAttribute('aria-pressed',tools);
    remember();
  }
  function playback(playing) {
    clearInterval(timer);
    timer=null;
    if(playing) {
      if(current===events.length-1) select(0);
      timer=setInterval(()=>{
        select(current+1);
        if(current===events.length-1) playback(false);
      },2400);
    }
    $('replay').setAttribute('aria-pressed',playing);
    $('replay').querySelector('span').textContent=playing?'暂停回放':'回放片段';
  }
  surface.onclick=e=>{
    const b=e.target.closest('button');
    if(!b) return;
    if(b.id==='replay') return playback(!timer);
    if(b.id==='profileTab'||b.id==='toolTab') return showPanel(b.id==='toolTab');
    playback(false);
    if(b.id==='expand') {
      const all=$('dialogue').classList.toggle('all');
      b.textContent=all?'收起':'展开全部';
      b.setAttribute('aria-expanded',all);
      showExcerpts();
    } else if(b.id==='earlier'||b.id==='later') select(current+(b.id==='earlier'?-1:1));
    else if(b.id==='peakJump') select(events.findIndex(e=>binOf(e)===peakBin()));
    else if(b.hasAttribute('data-pick')) select(+b.dataset.pick);
    else if(b.hasAttribute('data-series')) {
      metric=+b.dataset.series;
      drawBins();
      select(current);
    } else if(b.hasAttribute('data-bin')) {
      const hit=events.findIndex(item=>binOf(item)===+b.dataset.bin);
      if(hit!==-1) select(hit);
    }
  };
  surface.onkeydown=e=>{
    if(e.altKey||e.metaKey||e.ctrlKey) return;
    if(e.key==='Escape') playback(false);
    if(!['ArrowLeft','ArrowRight'].includes(e.key)) return;
    e.preventDefault();
    playback(false);
    select(current+(e.key==='ArrowLeft'?-1:1));
    const group=e.target.closest('#eventPlot,#dialogue');
    group?.querySelector('[aria-pressed=true]')?.focus({preventScroll:true});
  };
  document.addEventListener('visibilitychange',()=>{if(document.hidden) playback(false);});
  window.addEventListener('pagehide',()=>playback(false));
  function engrave() {
    const plot=$('sessionPlot');
    ground(s.bins.map((b,i)=>i*plot.clientWidth/s.bins.length),[0,54],plot);
  }
  drawBins();
  showPanel(showTools);
  select(current);
  new ResizeObserver(engrave).observe(document.querySelector('main'));
  window.addEventListener('resize',engrave);
}
