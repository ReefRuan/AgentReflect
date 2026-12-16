function surveySessionLink(projectURL,session,slot) {
  const params=new URLSearchParams(projectURL);
  params.set('session',session.id);
  if(slot!==undefined) params.set('slice',clock(binStart(slot)));
  return '?'+params;
}

// The overview filter and the board route are separate so returning restores the original scope.
function surveyBoard({query,tracks,at,arrow,choose,reflect,refresh}) {
  const id = tracks.findIndex(a=>a.symbol===query.get('board'));
  if(id<0) return null;
  const $ = key=>document.getElementById(key);
  const track = tracks[id];
  const today = sessions.filter(s=>s.day===dayEnd && s.agentId===id);
  const names = [...new Set(today.map(s=>s.project))];
  const project = names.find(name=>name===query.get('project'));
  const dateKey = d=>dayLabel(d).toISOString().slice(0,10);
  const week = project ? Array.from({length:7},(_,i)=>{
    const day=dayEnd-6+i;
    return {day,items:sessions.filter(s=>s.day===day && s.agentId===id && s.project===project)};
  }) : [];
  let date = week.find(d=>dateKey(d.day)===query.get('date')) ?? week.at(-1);
  let list, ranked, focusSkill = query.get('skill') || '';
  function loadDay() {
    list = date?.items ?? today;
    const skills = new Map();
    for(const s of list) for(const name of sessionSkills(s)) skills.set(name,(skills.get(name)||0)+1);
    ranked = [...skills].sort((a,b)=>b[1]-a[1] || a[0].localeCompare(b[0]));
    if(!skills.has(focusSkill)) focusSkill='';
  }
  loadDay();
  const back = new URLSearchParams(query);
  const localKeys = ['project','measure','date','skill','period'];
  for(const key of ['board','point','by',...localKeys]) back.delete(key);
  const overview = 'apollo-survey.html'+(back.size?'?'+back:'');
  const home = new URLSearchParams(query);
  for(const key of localKeys) home.delete(key);
  const projectLink = name=>{
    const params = new URLSearchParams(home);
    params.set('project',name);
    if(project===name) return '?'+query;
    return '?'+params;
  };
  const value = (s,key)=>sum(s.bins,b=>b[key]);
  const span = s=>at(s.bins[0].t)+'–'+at(s.bins.at(-1).t+1);
  const dayTotal = key=>sum(list,s=>value(s,key));
  let current, metricIndex;

  document.body.classList.add('boardMode');
  document.title = [project,track.name,'Apollo Survey'].filter(Boolean).join(' · ');
  document.querySelector('.viewNav a').href = overview;
  $('trail').hidden = false;
  $('trail').innerHTML = `<a href="${overview}">← 开发概览</a><i>/</i>
    ${project?`<a href="?${home}">${track.name}</a><i>/</i>`:''}
    <strong aria-current="page">${project||track.name}</strong>
    <small>${project?'':names.length+' 个项目　'}${list.length} 条会话</small>
    <button aria-haspopup="dialog">${project?'项目':'Agent'} 反射 ${arrow}</button>`;
  $('trail').querySelector('button').onclick = showContext;
  if(project) {
    document.body.classList.add('directoryMode');
    $('directory').hidden = false;
    $('directory').onclick = e=>{
      const btn = e.target.closest('button');
      if(!btn) return;
      if(btn.hasAttribute('data-day')) {
        selectDay(Number(btn.dataset.day));
      } else if(btn.hasAttribute('data-skill')) {
        focusSkill = btn.dataset.skill===focusSkill ? '' : btn.dataset.skill;
        saveDirectory();
        renderSessions();
        const target = [...$('directory').querySelectorAll('.skillName')].find(b=>b.dataset.skill===btn.dataset.skill);
        (target || $('directory').querySelector('.conversation'))?.focus({preventScroll:true});
      } else if(btn.hasAttribute('data-open')) {
        const s = sessions[Number(btn.dataset.open)];
        if(btn.classList.contains('timeBlock')) {
          const bin=binAt(btn,e.clientX);
          selectDay(s.day,bin.t);
          $('sessionList').querySelector(`.timeBlock[data-open="${s.id}"]`)?.focus({preventScroll:true});
          reflect(id,bin.t,s);
        } else reflect(id,selectedAt(s) ? current : s.bins[0].t,s);
      }
    };
    function binAt(button,x) {
      const {bins}=sessions[Number(button.dataset.open)];
      const box=button.getBoundingClientRect();
      return bins[Math.floor((x-box.left)*bins.length/box.width)] ?? bins[0];
    }
    $('directory').onpointermove=e=>{
      const target=e.target.closest('.timeBlock');
      const readout=$('mapReading');
      if(!readout) return;
      if(!target) {
        readout.textContent=readout.dataset.idle;
        return;
      }
      const b=binAt(target,e.clientX);
      const {key,unit}=metrics[metricIndex];
      readout.textContent=`${dateShort(b.day)}　${at(b.t)}　${number(b[key])} ${unit}`;
    };
    $('directory').onpointerleave=()=>{
      const readout=$('mapReading');
      if(readout) readout.textContent=readout.dataset.idle;
    };
    $('directory').onkeydown = e=>{
      if(!e.target.closest('[data-day]')) return;
      const targets = {ArrowLeft:date.day-1,ArrowRight:date.day+1,Home:dayEnd-6,End:dayEnd};
      if(!Object.hasOwn(targets,e.key)) return;
      e.preventDefault();
      selectDay(targets[e.key]);
    };
    for(const event of ['pointerover','focusin','pointerleave','focusout']) {
      $('directory').addEventListener(event,e=>{
        const source = event==='focusout' || event==='pointerleave' ? null : e.target.closest('[data-open]');
        for(const cell of $('directory').querySelectorAll('[data-open]')) {
          cell.classList.toggle('paired',source?.dataset.open===cell.dataset.open);
        }
      });
    }
  } else {
    document.querySelector('.filter span').textContent = '项目时间轴';
    document.querySelector('.hint').textContent = '全天合计 / 占比';
    $('session').hidden = false;
    $('rows').onclick = e=>{
      const segment = e.target.closest('[data-slot]');
      // Pointer scrubbing is shared with the main plot. Keyboard activation picks the start.
      if(segment && e.detail===0) choose(Number(segment.dataset.slot));
    };
  }

  function save(i,t,pinned) {
    home.set('by',metrics[i].key);
    home.set('point',pinned ? at(t) : 'auto');
    if(location.search==='?'+home) return;
    history.replaceState(null,'','?'+home);
    for(const link of $('rows').querySelectorAll('[data-project]')) link.href = projectLink(link.dataset.project);
  }

  function render(i,t) {
    metricIndex = i;
    if(project) {
      const slot = track.bins.findIndex(b=>at(b.t)===query.get('period'));
      current = slot>=0 ? slot : date.day===dayEnd ? t : -1;
      saveDirectory();
      renderDirectory();
      return;
    }
    const key = metrics[i].key;
    const total = sum(track.bins,b=>b[key]);
    const peak = Math.max(...track.bins.map(b=>b[key]));
    const groups = names.map(name=>{
      const items=today.filter(s=>s.project===name);
      return {name,items,total:sum(items,s=>value(s,key))};
    }).sort((a,b)=>b.total-a.total);
    $('rows').innerHTML = groups.map(g=>{
      const share = 100*g.total/total;
      const cells = g.items.map(s=>{
        const first=s.bins[0].t;
        const label=span(s)+' · '+s.title;
        const glyph=s.bins.map(b=>`<i style="--tone:${.24+.74*b[key]/peak}"></i>`).join('');
        return `<button data-slot="${first}" data-id="${s.id}" title="${label}" aria-label="定位会话 ${label}"
          style="grid-column:${first+1}/span ${s.bins.length}">${glyph}</button>`;
      }).join('');
      return `<div class="projectLane">
        <a data-project="${g.name}" href="${projectLink(g.name)}">${g.name} ${arrow}</a>
        <div class="lane">${cells}</div>
        <div class="fraction"><b>${number(g.total)}</b><small>${share.toFixed(1)}%</small>
          <span style="--share:${share}%"></span></div>
      </div>`;
    }).join('');
  }

  function inspect(slot) {
    const s = sessions[track.bins[slot].session];
    for(const btn of $('rows').querySelectorAll('[data-id]')){
      btn.setAttribute('aria-pressed',s.id===Number(btn.dataset.id));
    }
    for(const row of $('rows').children) row.classList.toggle('live',row.firstElementChild.dataset.project===s.project);
    $('session').querySelector('time').textContent = span(s);
    $('session').querySelector('strong').textContent = s.project+'　/　'+s.title;
  }

  function skillBars() {
    return ranked.map(([name,n])=>`<div class="skillBar">
        <code>${name}</code><span style="--share:${100*n/list.length}%"></span><b>${n}</b>
      </div>`).join('');
  }
  function showContext() {
    const persona = personas[id];
    $('detail').querySelector('.rail span').textContent = (project?'项目':'Agent')+' 反射　/　样例';
    $('record').innerHTML = `<div class="origin">${track.name}　/　${dateShort(date?.day??dayEnd)}　/　${list.length} 条会话</div>
      <h2 id="title">${project || persona.name}</h2>
      <p>${persona.style}</p>
      <h3>基础提示词</h3><p>${persona.prompt}</p>
      ${project?`<h3>项目约定</h3><p>${projectRules[project]}</p>`:''}
      <h3>Skill 加载记录 · 按会话计数</h3>${skillBars()}`;
    $('detail').showModal();
    $('detail').scrollTop=0;
  }

  function saveDirectory() {
    query.set('measure',metrics[metricIndex].key);
    query.set('date',dateKey(date.day));
    if(focusSkill) query.set('skill',focusSkill);
    else query.delete('skill');
    if(location.protocol!=='file:') history.replaceState(null,'','?'+query);
  }

  function selectDay(day,slot) {
    const next=week.find(d=>d.day===day);
    if(!next || (next===date && slot===undefined)) return;
    if(slot===undefined) query.delete('period');
    else query.set('period',at(slot));
    date=next;
    loadDay();
    refresh();
    $('directory').querySelector('[data-day][aria-pressed=true]').focus({preventScroll:true});
  }

  function selectedAt(s) {
    return s.day===date.day && s.bins.some(b=>b.t===current);
  }

  function trend() {
    const {key,unit,name}=metrics[metricIndex];
    const totals=week.map(d=>sum(d.items,s=>value(s,key)));
    const max=Math.max(1,...totals);
    // Seven equal hit areas share their centers and baseline with the engraved SVG.
    const y=totals.map(n=>118-79*n/max);
    const path=y.map((top,i)=>(i?'L':'M')+(50+100*i)+' '+top).join('');
    const contours=Array.from({length:15},(_,i)=>{
      const f=(i+1)/16;
      return `<use href="#weekLine" transform="translate(0 ${118*(1-f)}) scale(1 ${f})" opacity="${.07+.37*f*f}"/>`;
    }).join('');
    const days=week.map(({day},i)=>{
      const label=`${dateShort(day)} · ${number(totals[i])} ${unit}`;
      return `<button data-day="${day}" aria-label="${label}" title="${label}" aria-pressed="${date.day===day}" style="--y:${y[i]}px">
        <b>${amount(totals[i],metricIndex)}</b><i></i><time datetime="${dateKey(day)}">${dateShort(day)}</time>
      </button>`;
    }).join('');
    return `<div class="caption"><h2>近七天 · ${name}</h2><span>点选日期</span></div>
      <div class="week" role="group" aria-label="切换项目日期">
        <svg viewBox="0 0 700 150" preserveAspectRatio="none" aria-hidden="true">
          <defs><path id="weekLine" d="${path}" vector-effect="non-scaling-stroke"/></defs>
          <path d="M50 39H650M50 78.5H650M50 118H650" stroke="#bbc0b8" stroke-dasharray="2 5"/>
          <path d="${path}V118H50Z" fill="#687265" opacity=".08"/>
          <g fill="none" stroke="#485248" stroke-width=".8">${contours}
            <use href="#weekLine" stroke="#262c27" stroke-width="1.6"/>
          </g>
        </svg>${days}
      </div>`;
  }

  function matrix() {
    const times=list.map(s=>`<button data-open="${s.id}" title="${s.title}" aria-label="查看 ${clock(s.start)} ${s.title}">
      ${clock(s.start)}</button>`).join('');
    const lines=ranked.map(([name,n])=>{
      const cells=list.map(s=>sessionSkills(s).includes(name)
        ? `<button class="mark" data-open="${s.id}" aria-label="${name} · ${clock(s.start)} ${s.title}" title="${s.title}"></button>`
        : '<span class="absent" aria-hidden="true"></span>').join('');
      return `<div class="matrixRow">
        <button class="skillName" data-skill="${name}" aria-pressed="${focusSkill===name}" aria-label="按 ${name} 筛选，${n} 条会话">
          <code>${name}</code><span>${n}</span>
        </button>${cells}
      </div>`;
    }).join('');
    return `<div class="caption"><h2>Skill 加载记录</h2><span>点名称筛选 · 点圆点查看会话</span></div>
      <div class="matrix" style="--columns:${list.length}">
        <div class="matrixRow times"><span>会话开始时间</span>${times}</div>${lines}
      </div>`;
  }

  function timeMap(key) {
    const days=week.map(({day,items})=>({day,items:items.filter(s=>!focusSkill||sessionSkills(s).includes(focusSkill))}));
    const max=Math.max(1,...week.flatMap(d=>d.items.flatMap(s=>s.bins.map(b=>b[key]))));
    const rows=days.map(({day,items})=>{
      const segments=items.map(s=>{
        const bars=s.bins.map(b=>`<i class="${day===date.day && b.t===current?'located':''}" style="--density:${.2+.8*b[key]/max}"></i>`).join('');
        return `<button class="timeBlock" style="grid-column:${s.bins[0].t+1}/span ${s.bins.length}" data-open="${s.id}"
          title="${dateShort(day)} · ${span(s)} · ${s.title}" aria-label="查看 ${dateShort(day)} ${span(s)} ${s.title}">${bars}</button>`;
      }).join('');
      return `<div class="activityRow ${day===date.day?'chosen':''}">
        <time>${dateShort(day)}</time><div>${segments}</div></div>`;
    }).join('');
    return `<div class="activityMap"><div class="mapTitle"><h2>${focusSkill?'匹配会话时段':'一周活动时段'}</h2>
      <span id="mapReading" data-idle="每格 15 分钟 · 点选查看">每格 15 分钟 · 点选查看</span></div>
      ${rows}<div class="hours">${[7,10,13,16,19,22].map(h=>`<time>${clock(60*h)}</time>`).join('')}</div></div>`;
  }

  function renderSessions() {
    const {name,key,unit}=metrics[metricIndex];
    const visible=list.filter(s=>!focusSkill || sessionSkills(s).includes(focusSkill));
    const max=Math.max(1,...list.flatMap(s=>s.bins.map(b=>b[key])));
    const cards=visible.map(s=>{
      const glyph=s.bins.map(b=>`<i class="${selectedAt(s)&&b.t===current?'originBin':''}" style="height:${100*b[key]/max}%"></i>`).join('');
      const target=surveySessionLink(projectLink(project),s,selectedAt(s)?current:undefined);
      return `<div class="conversationRow"><button class="conversation" data-open="${s.id}" aria-haspopup="dialog" title="快速预览">
        <span><strong>${s.title}</strong>
        <small><time>${span(s)}</time>　${sessionSkills(s).length} 个 Skill ${selectedAt(s)?'<em>选中时段</em>':''}</small></span>
        <span class="pulse" aria-hidden="true">${glyph}</span>
        <b title="${number(value(s,key))} ${unit}">${amount(value(s,key),metricIndex)}</b></button>
        <a class="sessionJump" href="${target}" title="进入会话看板" aria-label="进入会话看板 · ${s.title}">${arrow}</a></div>`;
    }).join('');
    $('sessionList').innerHTML=`<div class="caption"><h2>${dateShort(date.day)} 会话 · ${visible.length}${focusSkill?' / '+list.length:''}</h2>
      ${focusSkill?`<button data-skill="" aria-label="清除 Skill 筛选">${focusSkill} ×</button>`:`<span>${name}</span>`}</div>
      ${cards}
      ${focusSkill?`<p class="subset">匹配会话的${name} <b>${number(sum(visible,s=>value(s,key)))} ${unit}</b></p>`:''}
      ${timeMap(key)}`;
    for(const btn of $('directory').querySelectorAll('.skillName')) {
      btn.setAttribute('aria-pressed',btn.dataset.skill===focusSkill);
    }
  }

  function renderDirectory() {
    const {name,key,unit}=metrics[metricIndex];
    $('trail').querySelector('small').textContent=list.length+' 条会话';
    const header=document.querySelector('header time');
    header.dateTime=dateKey(date.day);
    header.innerHTML=`<em>样例</em> ${dateKey(date.day).replaceAll('-','.')} <span>周${'日一二三四五六'[dayLabel(date.day).getUTCDay()]}</span>`;
    const previous=sessions.filter(s=>s.agentId===id && s.project===project && s.day===date.day-1);
    const before=sum(previous,s=>value(s,key)), delta=dayTotal(key)-before;
    $('kind').textContent=name+' · 较 '+dateShort(date.day-1);
    $('total').innerHTML=before ? `${delta>0?'+':''}${(100*delta/before).toFixed(1)}% <small>${delta>0?'+':''}${number(delta)} ${unit}</small>` : '暂无对比';
    $('directory').innerHTML=`<section id="sessionList" aria-label="按会话查看"></section>
      <section class="trend" aria-label="项目趋势">${trend()}</section>
      <section class="skillsMap" aria-label="会话加载的 Skill">${matrix()}</section>`;
    renderSessions();
  }

  return {id,project,render,inspect,save,projectLink,dayTotal,get home(){return '?'+home;},
    point:query.get('point'), measure:query.get('measure')??query.get('by')};
}
