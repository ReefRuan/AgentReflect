(() => {
  const $ = id => document.getElementById(id);
  const graph = $('graph'), scope = $('scope'), well = graph.closest('.well');
  const bins = allBins.filter(b => b.day === dayEnd);
  const size = Math.max(...bins.map(b => b.t)) + 1;
  const at = i => clock(binStart(i));
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const mobile = matchMedia('(max-width:700px)');
  const tracks = agents.map((agent, id) => ({
    name:agent.name, bins:bins.filter(b => b.agentId === id).sort((a,b) => a.t-b.t)
  }));
  let active = 0, selected = 0, locked = false, peak, values, layout;
  const metric = () => metrics[active];
  $('metrics').innerHTML = metrics.map(({key,name}, i) =>
    `<button><span>${name}</span><strong>${amount(sum(bins,b=>b[key]),i)}</strong></button>`
  ).join('');
  const buttons = [...$('metrics').children];
  buttons.forEach((button,i) => button.onclick = () => {
    if (i !== active) setMetric(i);
  });
  scope.setAttribute('aria-valuemax', size - 1);

  function setMetric(i) {
    active = i;
    buttons.forEach((b,j) => b.setAttribute('aria-pressed', j === i));
    const {key} = metric();
    values = Array.from({length:size}, (_,t) => sum(tracks,a=>a.bins[t][key]));
    peak = values.indexOf(Math.max(...values));
    if (!locked) selected = peak;
    const max = Math.max(...bins.map(b=>b[key]));
    const total = sum(values,v=>v);
    $('rows').innerHTML = tracks.map(a => {
      const share = (100*sum(a.bins,b=>b[key])/total).toFixed(1);
      return `<article>
        <div class="agent"><h2>${a.name}</h2><small>全天 ${share}%</small></div>
        <svg class="bars" aria-hidden="true" viewBox="0 0 ${size} 42" preserveAspectRatio="none">
          ${a.bins.map((b,t) => {
            const ratio = b[key]/max;
            return `<rect x="${t+.19}" y="${42-42*ratio}" width=".62" height="${42*ratio}" fill="#42453f" opacity="${.38+ratio*.58}"/>`;
          }).join('')}
          <rect fill="var(--orange)" width=".74"/>
        </svg>
        <div class="current"><output></output><small></small></div>
      </article>`;
    }).join('');
    draw();
  }

  function draw() {
    if (document.body.classList.contains("teamMode")) return;
    const w = graph.getBoundingClientRect().width;
    const h = graph.getBoundingClientRect().height;
    const bars = $('rows').querySelector('.bars').getBoundingClientRect();
    const start = bars.left - graph.getBoundingClientRect().left;
    const step = bars.width/size;
    const top = 46, base = h-34;
    const unit = [10,5,10000][active];
    const max = Math.ceil(values[peak]*1.07/(4*unit))*4*unit;
    // All four series use the exact same column centers.
    const x = t => start+(t+.5)*step;
    const y = v => base-(base-top)*v/max;
    const end = start+bars.width;
    const compact = mobile.matches;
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
        ${labeled?`<path d="M${x(t)} ${top}V${base}" stroke="#d3d4ce" stroke-dasharray="1 5"/>
        <text class="tick" data-t="${t}" x="${x(t)}" y="${base+24}" text-anchor="middle">${at(t)}</text>`:''}`;
    }).join('');
    const path = values.map((v,t) => {
      if (!t) return `M${x(t)} ${y(v)}`;
      const dx = .32*step;
      return `C${x(t-1)+dx} ${y(values[t-1])} ${x(t)-dx} ${y(v)} ${x(t)} ${y(v)}`;
    }).join('');
    const samples = values.map((v,t) => {
      if (t%spacing || !t) return '';
      const radius = Math.ceil((active === 2 ? 22 : 14)/step);
      const above = y(Math.max(...values.slice(t-radius,t+radius+1)))-10;
      return `<g data-index="${t}"><circle cx="${x(t)}" cy="${y(v)}" r="3" stroke="#343630" stroke-width="1.5" fill="#fafaf7"/>
        ${above >= top-7 && y(v)-above<32 ? `<text class="sample" x="${x(t)}" y="${above}" text-anchor="middle">${amount(v,active)}</text>`:''}</g>`;
    }).join('');
    graph.innerHTML = `<defs>
        <linearGradient id="fog" x2="0" y2="1"><stop stop-color="#8a9186" stop-opacity=".29"/><stop offset="1" stop-color="#a6aea1" stop-opacity=".035"/></linearGradient>
        <clipPath id="area"><rect x="0" y="0" width="${w}" height="${base}"/></clipPath>
      </defs>
      ${grid}${ticks}
      <path d="${path}V${base}H${x(0)}Z" fill="url(#fog)"/>
      <g fill="none" stroke="#40463d" clip-path="url(#area)">
        <path d="${path}" transform="translate(0 5)" opacity=".36"/>
        <path d="${path}" transform="translate(0 10)" opacity=".19"/>
        <path d="${path}" transform="translate(0 15)" opacity=".1"/>
      </g>
      <path d="${path}" stroke="#252922" stroke-width="1.9" fill="none"/>
      ${samples}<g id="probe"></g>`;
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
    const tag = compact && active===2 && v>=100000 ? Math.round(v/1000)+'K' :
      compact && active===2 ? amount(v,active) : number(v);
    const labelWidth = Math.max(40,tag.length*7.4+(compact?7:12));
    const labelLeft = compact ? Math.max(2,start-labelWidth-4) : end+12;
    const horizontal = compact ? labelLeft+labelWidth : labelLeft;
    $('probe').innerHTML = `<path d="M${cx} 34V${base}" stroke="#ed5613"/>
      <path d="M${cx} ${cy}H${horizontal}" stroke="#d14b13" stroke-dasharray="3 3"/>
      <g id="time-tag">
      <rect x="${left}" y="10" width="${width}" height="24" rx="3" fill="#ff7d38"/>
      ${locked ? `<g transform="translate(${left+10} 15)" fill="#251b12"><rect y="6" width="10" height="8" rx="1"/><path d="M2 6V4a3 3 0 0 1 6 0v2" stroke="#251b12" stroke-width="1.6" fill="none"/></g>` : ''}
      <text class="tag" x="${left+width/2+(locked?9:0)}" y="26" text-anchor="middle">${at(selected)}</text></g>
      <rect x="${labelLeft}" y="${cy-11}" width="${labelWidth}" height="22" rx="3" fill="#ff7d38"/>
      <text class="tag" x="${labelLeft+labelWidth/2}" y="${cy+4}" text-anchor="middle">${tag}</text>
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
    [...$('rows').children].forEach((row,i) => {
      const bin = tracks[i].bins[selected];
      const bars = row.querySelector('.bars'), highlight = bars.lastElementChild;
      highlight.setAttribute('x',selected+.13);
      for(const attr of ['height','y']) highlight.setAttribute(attr,bars.children[selected].getAttribute(attr));
      row.querySelector('output').textContent = number(bin[key])+(unit==='次'?' 次':'');
      const project = row.querySelector('.current small');
      project.textContent = project.title = bin.project;
    });
    $('pin').setAttribute('aria-pressed',locked);
    $('pin').querySelector('span').textContent = locked ? '解锁时段' : '固定时段';
    $('pin').querySelector('path').setAttribute('d', 'M6.5 9V6a3.5 3.5 0 0 1 7 0'+(locked?'v3':'')+'M10 12v3');
    $('instructions').textContent = locked ? '点击换时段，Esc 解锁' : '移动查看，点击固定';
    $('prev').disabled = selected===0;
    $('next').disabled = selected===size-1;
    scope.setAttribute('aria-valuenow',selected);
    scope.setAttribute('aria-valuetext',range+' '+name+' '+number(v)+unit+(locked?' 已固定':''));
  }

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
    if (e.target.closest('#time-tag') && !drag) {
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
    if (t!==null) choose(t,drag.moved || !drag.pinned || drag.previous!==t);
    drag = null;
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
    if (e.key==='Escape' && locked) choose(selected,false);
  });
  $('prev').onclick = () => choose(selected-1);
  $('next').onclick = () => choose(selected+1);
  $('pin').onclick = () => choose(selected,!locked);
  $('peak').onclick = () => choose(peak,false);
  setMetric(0);
  new ResizeObserver(draw).observe(scope);
})();
