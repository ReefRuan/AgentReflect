// White concept variant. Only the in-memory sample data is used here.
(() => {
  const $ = id => document.getElementById(id);
  const graph = $('graph'), scope = $('scope'), well = graph.closest('.well');
  const tracks = agents.map((agent, id) => ({
    ...agent, bins:allBins.filter(b => b.day===dayEnd && b.agentId===id).sort((a,b)=>a.t-b.t)
  }));
  const size = tracks[0].bins.length;
  const at = i => clock(binStart(i));
  const clamp = (v,lo,hi) => Math.max(lo, Math.min(hi, v));
  const metric = () => metrics[active];
  const arrow = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 13 13 3M4 3h9v9"/></svg>';
  let active = 0, filter = null, selected = 0, locked = false, peak, values, layout;
  const query = new URLSearchParams(location.search);
  if(query.has('session')) {
    const source = sessions.find(s=>String(s.id)===query.get('session') && s.day>=dayEnd-6);
    if(source) {
      surveySession({source,query,ground,arrow});
      return;
    }
    query.delete('session');
    const warning=document.createElement('p');
    warning.setAttribute('role','status');
    warning.textContent='本周样例中找不到这条会话，已返回上层看板。';
    $('trail').after(warning);
  }
  const board = surveyBoard({query,tracks,at,arrow,choose,reflect,refresh:()=>update(false)});
  const buttons = metrics.map(({name},i) => {
    const button = document.createElement('button');
    button.innerHTML = `<span>${name}</span><strong></strong>`;
    button.onclick = () => {
      if (active===i) return;
      active = i;
      update(!locked && !board?.project);
    };
    $('metrics').append(button);
    return button;
  });

  const rows = board ? [] : tracks.map((a,i) => {
    const row = document.createElement('article');
    const title = `进入 ${a.name} 看板`;
    row.innerHTML = `<div class="agent">
        <h2><button title="仅筛选 ${a.name}" aria-label="筛选 ${a.name}">${a.name}</button>
        <a aria-label="${title}" title="${title}">${arrow}</a></h2>
        <small></small>
      </div>
      <svg class="bars" aria-hidden="true" viewBox="0 0 ${size} 42" preserveAspectRatio="none"></svg>
      <button class="current" aria-haspopup="dialog"><output></output><small></small>
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m6 3 5 5-5 5"/></svg></button>`;
    row.querySelector('h2 button').onclick = () => setFilter(filter===i ? null : i);
    row.querySelector('.current').onclick = () => reflect(i);
    $('rows').append(row);
    return row;
  });

  function setFilter(id) {
    filter = id;
    update(false);
  }
  $('session').onclick = () => reflect(filter);
  function showSessions() {
    $('strip').hidden = $('session').hidden = filter===null;
    if(filter===null) return;
    const ids = new Set(tracks[filter].bins.map(b=>b.session));
    $('sessionCount').textContent = ids.size+' 条会话';
    $('spans').innerHTML = Array.from(ids,id=>{
      const s=sessions[id];
      const label=at(s.bins[0].t)+' '+s.project+' · '+s.title;
      return `<button style="flex:${s.bins.length} 1 0" title="${label}" aria-label="定位至 ${label}"
        data-start="${s.bins[0].t}" data-session="${id}"></button>`;
    }).join('');
  }
  $('spans').onclick = e => {
    const span = e.target.closest('button');
    if(span) choose(Number(span.dataset.start));
  };
  $('clear').onclick = () => {
    rows[filter].querySelector('button').focus({preventScroll:true});
    setFilter(null);
  };

  function update(jump) {
    const shown = filter===null ? tracks : [tracks[filter]];
    $('clear').hidden = !!board || filter===null;
    $('clear').textContent = filter===null ? '' : tracks[filter].name+'  ×';
    $('clear').setAttribute('aria-label','清除 Agent 筛选');
    buttons.forEach((button,i) => {
      button.setAttribute('aria-pressed', i===active);
      const key = metrics[i].key;
      const total = board?.project ? board.dayTotal(key) : sum(shown,a=>sum(a.bins,b=>b[key]));
      button.lastElementChild.textContent = amount(total,i);
      button.title = number(total)+' '+metrics[i].unit;
    });
    const {key} = metric();
    values = Array.from({length:size}, (_,t) => sum(shown,a=>a.bins[t][key]));
    peak = values.indexOf(Math.max(...values));
    if (jump) selected = peak;
    if(board) {
      board.render(active,selected);
      draw();
      return;
    }
    const max = Math.max(...shown.flatMap(a=>a.bins.map(b=>b[key])));
    const day = sum(tracks,a=>sum(a.bins,b=>b[key]));
    rows.forEach((row,i) => {
      const a = tracks[i];
      row.hidden = !shown.includes(a);
      row.querySelector('h2 button').setAttribute('aria-pressed',filter===i);
      row.querySelector('.agent small').textContent = `占全机 ${(100*sum(a.bins,b=>b[key])/day).toFixed(1)}%`;
      row.querySelector('.bars').innerHTML = a.bins.map((b,t) => {
        const ratio = b[key]/max;
        return `<rect x="${t+.22}" y="${42-42*ratio}" width=".56" height="${42*ratio}" fill="#303832" opacity="${.37+ratio*.58}"/>`;
      }).join('')+'<rect fill="var(--orange)" width=".74"/>';
    });
    showSessions();
    draw();
  }

  function ground(columns,levels,origin=graph) {
    const surface = $('ground');
    const {width:w,height:h} = surface.getBoundingClientRect();
    const box = origin.getBoundingClientRect(), margin = box.left;
    const mark = (x,y) => `M${x-4} ${y}h8m-4 -4v8M${x-14} ${y}h4m20 0h4`;
    const interval = levels[1]-levels[0];
    let ticks = '';
    if (margin>60) {
      const inset = document.querySelector('main').getBoundingClientRect().left/2;
      for(let y=(box.top+scrollY+levels[0])%interval; y<h-8; y+=interval) {
        if (y>9) ticks += mark(inset,y)+mark(w-inset,y);
      }
    }
    const rail = document.querySelector('footer').getBoundingClientRect().bottom + scrollY;
    for(const x of columns) {
      if(w>700) ticks += mark(x+margin,12);
      for(let y=rail+interval/2; y<h-8; y+=interval) ticks+=mark(x+margin,y);
    }
    const contour = Array.from({length:26},(_,i) =>
      `M-5 ${240-i*5}c100 -8 98 -135 222 -120S354 20 488 ${6-i*5}`).join('');
    surface.innerHTML = `<defs><path id="ridge" d="${contour}"/></defs>
      <g fill="none" stroke="#737b6f" stroke-width=".65" opacity=".25">
        <use href="#ridge" transform="translate(${w} 0) scale(-1 1)"/>
        <use href="#ridge" transform="translate(0 ${h}) scale(1 -1)" opacity=".74"/>
      </g><path d="${ticks}" fill="none" stroke="#555e54" stroke-width=".65" opacity=".34"/>`;
  }
  function draw() {
    if(board?.project) {
      const directory = $('directory');
      ground(Array.from({length:7},(_,i)=>directory.clientWidth*(i+.5)/7),[0,50],directory);
      return;
    }
    const w = graph.getBoundingClientRect().width;
    const h = graph.getBoundingClientRect().height;
    const bars = $('rows').querySelector(board ? '.lane' : 'article:not([hidden]) .bars').getBoundingClientRect();
    const start = bars.left - graph.getBoundingClientRect().left;
    const step = bars.width/size;
    const top = 50, base = h-34;
    const unit = active===2 ? 2500 : values[peak]>80 ? 5 : 1;
    const max = Math.ceil(values[peak]*1.07/(4*unit))*4*unit;
    // The overview and project lanes use the same column centers.
    const x = t => start+(t+.5)*step;
    const y = v => base-(base-top)*v/max;
    const end = start+bars.width;
    const compact = matchMedia('(max-width:700px)').matches;
    layout = {x,y,w,start,end,base,step,compact};
    const grid = Array.from({length:5}, (_,j) => {
      const v = j*max/4, yy = y(v);
      return `<path d="M${start} ${yy}H${end}" stroke="${j?'#caccc4':'#93968d'}" stroke-dasharray="${j?'2 4':'none'}" stroke-width=".85"/>
        <text class="scale" x="${start-11}" y="${yy+4}" text-anchor="end">${active===2 && j ? v/1000+'K':v}</text>`;
    }).join('');
    const spacing = step >= 8 ? 8 : step >= 5 ? 12 : 16;
    const ticks = values.map((_,t) => {
      const labeled = t%spacing===0;
      return `<path d="M${x(t)} ${base}v${t%4?4:8}" stroke="#999b93" stroke-width=".8"/>
        ${labeled?`<path d="M${x(t)} ${top}V${base}" stroke="#d3d4ce" stroke-dasharray="1 6"/>
        <text class="tick" data-t="${t}" x="${x(t)}" y="${base+24}" text-anchor="middle">${at(t)}</text>`:''}`;
    }).join('');
    const path = values.map((v,t) => {
      if (!t) return `M${x(t)} ${y(v)}`;
      const dx = .32*step;
      return `C${x(t-1)+dx} ${y(values[t-1])} ${x(t)-dx} ${y(v)} ${x(t)} ${y(v)}`;
    }).join('');
    const columns = [], levels = [3,2,1].map(i=>y(max*i/4));
    const samples = values.map((v,t) => {
      if(t%spacing) return '';
      columns.push(x(t));
      const label = amount(v,active);
      const radius = Math.ceil((label.length*3.7+3)/step);
      const around = values.slice(Math.max(0,t-radius),t+radius+1);
      const cy = y(v);
      const above = y(Math.max(...around))-11, below = y(Math.min(...around))+18;
      const ty = below<base-6 && below-cy+4<cy-above ? below : above;
      const show = t>0 && ty>43 && Math.abs(ty-cy)<36;
      const marks = levels.filter(yy=>Math.abs(yy-cy)>10 && (!show || Math.abs(yy-ty+4)>12))
        .map(yy=>`M-3.5 ${yy}h7M0 ${yy-3.5}v7`).join('');
      return `<g transform="translate(${x(t)} 0)">
          <path d="${marks}" stroke="#50564c" stroke-width=".85" opacity=".55"/>
          <g data-index="${t}">
            <circle cy="${cy}" r="3" stroke="#343630" stroke-width="1.4" fill="#fafaf7"/>
            ${show?`<text class="sample" y="${ty}" text-anchor="middle">${label}</text>`:''}
          </g></g>`;
    }).join('');
    // These lines are scaled impressions of the total, never additional series.
    const count = compact ? 13 : 24;
    const contours = Array.from({length:count-1},(_,i)=>{
      const f=(i+1)/count;
      return `<use href="#profile" transform="translate(0 ${base*(1-f)}) scale(1 ${f})"
        opacity="${.075+f*f*.41}"/>`;
    }).join('');
    graph.innerHTML = `<defs>
      <linearGradient id="fog" x2="0" y2="1"><stop stop-color="#8a9186" stop-opacity=".26"/><stop offset="1" stop-color="#a6aea1" stop-opacity=".015"/></linearGradient>
      <path id="profile" d="${path}" vector-effect="non-scaling-stroke"/>
    </defs>
    ${grid}${ticks}
    <path d="${path}V${base}H${x(0)}Z" fill="url(#fog)"/>
    <g fill="none" stroke="#424a42" stroke-width=".72" class="traces">${contours}</g>
    <use href="#profile" stroke="#252922" stroke-width="1.7" fill="none"/>
    ${samples}<g id="probe"></g>`;
    ground(columns, levels);
    $('cursor').style.top = base+'px';
    inspect(selected);
  }

  function inspect(t) {
    selected = clamp(t,0,size-1);
    const {x,y,w,start,end,base,step,compact} = layout;
    const {name,unit,key} = metric();
    const v = values[selected], cx = x(selected), cy = y(v);
    const range = at(selected)+'–'+at(selected+1);
    $('kind').textContent = selected===peak ? '全天峰值' : '选中时段';
    $('range').textContent = range;
    $('total').innerHTML = `${number(v)} <small>${unit}</small>`;
    $('cursor').style.left = cx+'px';
    const width = locked ? 84 : 62;
    const left = clamp(cx-width/2,5,w-width-5);
    $('clear').parentElement.classList.toggle('far',compact && left<114);
    // Even on the phone, leave the selected value unrounded.
    const tag = compact ? String(v) : number(v);
    const labelWidth = Math.max(40,compact ? tag.length*6.5+8 : tag.length*7.4+12);
    const labelLeft = compact ? Math.max(2,start-labelWidth-4) : end+12;
    const horizontal = compact ? labelLeft+labelWidth : labelLeft;
    $('probe').innerHTML = `<path d="M${cx} 34V${base}" stroke="#ed5613"/>
      <path d="M${cx} ${cy}H${horizontal}" stroke="#d14b13" stroke-dasharray="3 3"/>
      <g id="time-tag">
      <rect x="${left}" y="10" width="${width}" height="24" rx="3" fill="#ff7d38"/>
      ${locked ? `<g transform="translate(${left+10} 15)" fill="#251b12"><rect y="6" width="10" height="8" rx="1"/><path d="M2 6V4a3 3 0 0 1 6 0v2" stroke="#251b12" stroke-width="1.6" fill="none"/></g>` : ''}
      <text class="tag" x="${left+width/2+(locked?9:0)}" y="26" text-anchor="middle">${at(selected)}</text></g>
      <rect x="${labelLeft}" y="${cy-11}" width="${labelWidth}" height="22" rx="3" fill="#ff7d38"/>
      <text class="tag reading" x="${labelLeft+labelWidth/2}" y="${cy+4}" text-anchor="middle">${tag}</text>
      <g transform="translate(${cx} ${cy})">
        <circle r="7" fill="#fafaf6" stroke="#f35912" stroke-width="1.6"/>
        <path d="M-13 0h9m8 0h9M0 -13v9m0 8v9" stroke="#f35912" stroke-width="2"/>
        <circle r="2" fill="#dd4606"/>
      </g>`;
    for (const point of graph.querySelectorAll('[data-index]')) {
      point.style.visibility = Math.abs(+point.dataset.index-selected)*step < (active===2?29:19) ? 'hidden':'';
      const text = point.querySelector('text');
      if (text) {
        const inPath = compact ? +point.dataset.index < selected : +point.dataset.index > selected;
        text.style.display = inPath && Math.abs(+text.getAttribute('y')-4-cy)<11 ? 'none' : '';
      }
    }
    for (const node of graph.querySelectorAll('.scale')) {
      node.style.visibility = compact && Math.abs(+node.getAttribute('y')-4-cy)<19 ? 'hidden':'';
    }
    const intersectsTick = [...graph.querySelectorAll('.tick')].some(node =>
      Math.abs(+node.getAttribute('x')-cx)<21);
    for (const node of graph.querySelectorAll('.tick')) {
      node.classList.toggle('active', +node.dataset.t===selected);
    }
    $('cursor').style.clipPath = intersectsTick ?
      'polygon(0 0,100% 0,100% 10px,0 10px,0 28px,100% 28px,100% 100%,0 100%)' : '';
    rows.forEach((row,i) => {
      if(row.hidden) return;
      row.querySelector('a').href = boardLink(i);
      const bin = tracks[i].bins[selected];
      const bars = row.querySelector('.bars'), highlight = bars.lastElementChild;
      highlight.setAttribute('x',selected+.13);
      for(const attr of ['height','y']) highlight.setAttribute(attr,bars.children[selected].getAttribute(attr));
      row.querySelector('output').textContent = number(bin[key])+(unit==='次'?' 次':'');
      const project = row.querySelector('.current small');
      project.textContent = bin.project;
      const button = project.parentElement;
      button.title = sessions[bin.session].title;
      button.setAttribute('aria-label',tracks[i].name+' '+range+' '+bin.project+' 查看会话反射');
    });
    if(board) board.inspect(selected);
    else if(filter!==null) {
      const session = sessions[tracks[filter].bins[selected].session];
      for(const button of $('spans').children) {
        button.setAttribute('aria-pressed',Number(button.dataset.session)===session.id);
      }
      $('session').querySelector('time').textContent=at(session.bins[0].t)+'–'+at(session.bins.at(-1).t+1);
      $('session').querySelector('strong').textContent=session.title;
    }
    $('pin').setAttribute('aria-pressed',locked);
    $('pin').querySelector('span').textContent = locked ? '解锁时段' : '固定时段';
    $('pin').querySelector('path').setAttribute('d', 'M6.5 9V6a3.5 3.5 0 0 1 7 0'+(locked?'v3':'')+'M10 12v3');
    $('instructions').textContent = locked ? '点击换时段，Esc 解锁' : '移动查看，点击固定';
    $('prev').disabled = selected===0;
    $('next').disabled = selected===size-1;
    scope.setAttribute('aria-valuenow',selected);
    scope.setAttribute('aria-valuetext',range+' '+name+' '+number(v)+unit+(locked?' 已固定':''));
    if(location.protocol!=='file:' && !drag) {
      if(board) board.save(active,selected,locked);
      else saveView();
    }
  }

  function boardLink(i,project) {
    const q = new URLSearchParams();
    if(filter!==null) q.set('agent',tracks[filter].symbol);
    if(active) q.set('metric',metric().key);
    q.set('time',at(selected));
    q.set('board',tracks[i].symbol);
    if(project) q.set('project',project);
    return '?'+q;
  }

  function saveView() {
    const url = new URL(location.href);
    url.search = '';
    if(filter!==null) url.searchParams.set('agent',tracks[filter].symbol);
    if(active) url.searchParams.set('metric',metric().key);
    if(locked) url.searchParams.set('time',at(selected));
    if(url.href!==location.href) history.replaceState(null,'',url);
  }

  function reflect(i,slot=selected,source) {
    const track = tracks[i], s = source ?? sessions[track.bins[slot].session];
    const persona = personas[i], {key,unit,name} = metric();
    const slug = s.project.toLowerCase().replaceAll(' ','-');
    const link = `dark.html#agent/${track.symbol}/project/${slug}`;
    const max = Math.max(...s.bins.map(b=>b[key]));
    const histogram = s.bins.map(b=>`<button style="--height:${b[key]*100/max}%" title="${number(b[key])} ${unit}"
      aria-label="${at(b.t)} ${name} ${number(b[key])} ${unit}"><b></b><i></i><time>${at(b.t)}</time></button>`).join('');
    const projectURL = board ? board.projectLink(s.project) : boardLink(i,s.project);
    const projectAnchor = board?.project===s.project
      ? `<button data-return>返回项目目录 ←</button>`
      : `<a href="${projectURL}">项目目录 ${arrow}</a>`;
    $('detail').querySelector('.rail span').textContent = '会话反射　/　'+dateShort(s.day)+'　/　样例';
    $('record').innerHTML = `
      <div class="origin"><a href="${board ? board.home : boardLink(i)}" ${board && !board.project?'data-return':''}>${track.name}</a> / <a href="${projectURL}" ${board?.project===s.project?'data-return':''}>${s.project}</a></div>
      <h2 id="title">${s.title}</h2>
      <div class="period" aria-live="polite"></div>
      <div class="histogram">${histogram}</div>
      <a id="fullSession">进入会话看板 ${arrow}</a>
      <h3>开场请求</h3><p>${s.request}</p>
      <h3>已加载的 Skill</h3><div class="skills">${sessionSkills(s).map(skill=>`<code>${skill}</code>`).join('')}</div>
      <h3>人格 · ${persona.name}</h3><p>${persona.style}</p>
      <details><summary>基础提示词与项目约定</summary><p>${persona.prompt}</p><p>${projectRules[s.project]}</p></details>
      <details id="excerpt"><summary>原文片段 · ${s.file}</summary>
        <button id="surrounding" aria-pressed="false">展开前后文</button>
        ${sessionEvents(s).map(e=>`<p class="eventLine" data-minute="${e.time}"><time>${clock(e.time)}　${e.kind}</time>${e.text}</p>`).join('')}
      </details>
      <div class="links">${projectAnchor}<a href="${link}/session/${s.id}">完整阅读 · 暗色样板 ${arrow}</a></div>`;
    const bars=[...$('record').querySelectorAll('.histogram button')];
    const contextButton=$('surrounding');
    contextButton.onclick=()=>{
      const expanded=contextButton.getAttribute('aria-pressed')!=='true';
      contextButton.setAttribute('aria-pressed',expanded);
      contextButton.textContent=expanded?'只看选中时段':'展开前后文';
    };
    function read(b) {
      $('fullSession').href=surveySessionLink(projectURL,s,b.t);
      $('record').querySelector('.period').innerHTML=`<span>${name}　${at(b.t)}–${at(b.t+1)}</span><strong>${number(b[key])} ${unit}</strong>`;
      bars.forEach((bar,j)=>{
        const item=s.bins[j];
        bar.setAttribute('aria-pressed',item===b);
        bar.querySelector('b').textContent=item===b ? item[key] : amount(item[key],active);
      });
      let hits=0;
      for(const line of $('excerpt').querySelectorAll('[data-minute]')) {
        const minute=Number(line.dataset.minute);
        const hit=minute>=binStart(b.t) && minute<binStart(b.t+1);
        line.classList.toggle('hit',hit);
        if(hit) hits++;
      }
      $('excerpt').querySelector('summary').textContent=`原文片段 · ${at(b.t)}–${at(b.t+1)} · ${hits} 条`;
    }
    bars.forEach((bar,j)=>bar.onclick=()=>read(s.bins[j]));
    read(s.bins.find(b=>b.t===slot));
    $('detail').showModal();
    $('detail').scrollTop = 0;
  }
  $('close').onclick = () => $('detail').close();
  $('detail').onclick = e => {
    if(e.target.closest('[data-return]')) {
      e.preventDefault();
      $('detail').close();
    }
    if (e.target===$('detail') && e.clientX<$('detail').getBoundingClientRect().left) $('detail').close();
  };

  function choose(t, pin = true) {
    locked = pin;
    inspect(t);
  }
  function indexAt(e) {
    const {start,end,step} = layout;
    const px = e.clientX-graph.getBoundingClientRect().left;
    if (px < start || px > end) return null;
    return Math.min(size-1,Math.floor((px-start)/step));
  }
  let drag = null;
  well.onpointerdown = e => {
    if (e.target.closest('a,button:not([data-slot])')) return;
    const tag = !!e.target.closest('#time-tag');
    const t = tag ? selected : indexAt(e);
    if (t===null || !e.isPrimary || e.button!==0) return;
    drag = {id:e.pointerId,t,previous:selected,pinned:locked,moved:false,tag};
    well.setPointerCapture(e.pointerId);
    if (e.pointerType==='mouse') {
      e.preventDefault();
      scope.focus({preventScroll:true});
    }
  };
  well.onpointermove = e => {
    if (e.target.closest('a,button:not([data-slot]),#time-tag') && !drag) {
      well.style.cursor = 'pointer';
      return;
    }
    const t = indexAt(e);
    well.style.cursor = t===null ? '' : 'pointer';
    if (t===null) return;
    if (drag && drag.id===e.pointerId) {
      if (t!==drag.t) drag.moved = true;
      if (drag.moved && t!==selected) choose(t);
    } else if (!locked && e.pointerType==='mouse' && selected!==t) inspect(t);
  };
  well.onpointerup = e => {
    if (!drag || drag.id!==e.pointerId) return;
    const t = drag.tag && !drag.moved ? drag.t : indexAt(e);
    const fixed = drag.moved || !drag.pinned || drag.previous!==t;
    drag = null;
    choose(t??selected,t===null?locked:fixed);
  };
  well.onpointercancel = () => {
    if (drag) choose(drag.previous,drag.pinned);
    drag = null;
  };
  scope.onkeydown = e => {
    const targets = {ArrowLeft:selected-1,ArrowRight:selected+1,Home:0,End:size-1};
    if (Object.hasOwn(targets,e.key)) choose(targets[e.key]);
    else if (e.key==='Enter' || e.key===' ') choose(selected,!locked);
    else return;
    e.preventDefault();
  };
  document.addEventListener('keydown', e => {
    if (e.key==='Escape' && locked && !board?.project && !$('detail').open) choose(selected,false);
  });
  $('prev').onclick = () => choose(selected-1);
  $('next').onclick = () => choose(selected+1);
  $('pin').onclick = () => choose(selected,!locked);
  $('peak').onclick = () => choose(peak,false);
  // A pinned point is a reproducible view, while hover remains transient.
  const index = tracks.findIndex(a=>a.symbol===query.get('agent'));
  filter = board?.id ?? (index<0 ? null : index);
  active = Math.max(0,metrics.findIndex(m=>m.key===(board?.measure ?? query.get('metric'))));
  selected = tracks[0].bins.findIndex(b=>at(b.t)===(board?.point ?? query.get('time')));
  locked = selected>=0;
  update(!locked);
  new ResizeObserver(draw).observe(board?.project ? $('directory') : scope);
  window.addEventListener('resize',draw);
})();
