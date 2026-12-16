// 一次反射固定当时的统计口径与采样值，切换首页范围或继续回放不影响历史。
let currentReport;

function rangeReflection() {
  return buildRangeReport(records().filter(inSelection), state);
}

function buildRangeReport(bins, scope) {
  const metric = metrics[scope.metric];
  const byDay = scope.days > 1;
  const [lo,hi] = scope.selection || [0, byDay ? scope.days-1 : 59];
  const slices = Array.from({length:hi-lo+1}, (_,i) => ({
    label: byDay ? dateShort(dayEnd - scope.days + 1 + lo + i) : clock(binStart(lo+i)),
    amounts: agents.map(() => 0), total:0, bins:[]
  }));
  const leaders = new Map();
  const sessionIds = new Set();
  for (const bin of bins) {
    const value = bin[metric.key];
    const index = byDay ? bin.day-dayEnd+scope.days-1 : bin.t;
    const slice = slices[index-lo];
    slice.total += value;
    slice.amounts[bin.agentId] += value;
    slice.bins.push({...bin});
    sessionIds.add(bin.session);
    const key = scope.project ? bin.session : bin.project;
    leaders.set(key, (leaders.get(key) || 0) + value);
  }
  const total = sum(slices,s => s.total);
  if (!total) return null;
  const top = Array.from(leaders).sort((a,b) => b[1]-a[1]).slice(0,3);
  const breakdown = top.map(([key,value]) => {
    const name = scope.project ? sessions[key].title : key;
    return {name, share:proportion(value,total)};
  });
  const peak = slices.reduce((best,s,i) => s.total > slices[best].total ? i : best, 0);
  const agent = agents[scope.agent];
  const name = scope.project || agent?.name || '全机';
  return {
    title:name + ' · ' + metric.name + '回顾',
    kind:scope.project ? '目录反射' : agent ? 'Agent 反射' : '全机反射',
    scope:[rangeLabel(scope),agent?.name,scope.project].filter(Boolean).join(' · '),
    agentId:scope.agent, project:scope.project, metric:scope.metric, count:sessionIds.size,
    slices, peak, selected:peak, byDay, total, breakdown
  };
}

function fragmentReflection(s = activeSession, interval = segment, term = null) {
  const events = sessionEvents(s).filter(e => e.time >= s.start + interval[0] && e.time <= s.start + interval[1] &&
    eventMatches(e,term));
  if (!events.length) return null;
  return {
    title:s.title, kind:'选区反射', agentId:s.agentId, project:s.project, session:s,
    scope:`${agents[s.agentId].name} · ${s.project} · ${dateShort(s.day)} ${clock(s.start+interval[0])} – ${clock(s.start+interval[1])}`,
    segment:[...interval], events, selected:events.length-1, criteria:term
  };
}

function sampleReports() {
  const todayBins = allBins.filter(b => b.day === dayEnd);
  const codex = todayBins.filter(b => b.agentId === 0);
  const project = sessions[0].project;
  const week = allBins.filter(b => b.day > dayEnd - 7 && b.agentId === 0);
  return [
    buildRangeReport(todayBins,overview),
    buildRangeReport(week,{...overview,days:7,metric:2,agent:0}),
    buildRangeReport(codex.filter(b => b.project === project),{...overview,metric:1,agent:0,project}),
    fragmentReflection(sessions[0],[7,45])
  ];
}

function signalChart(item) {
  const {metric, slices, peak, selected} = item;
  const maximum = slices[peak].total;
  const bars = slices.map((s,i) => {
    const label = s.label + ' · ' + amount(s.total,metric) + ' ' + metrics[metric].unit;
    return `<button data-slice="${i}" title="${label}" aria-label="${label}" aria-pressed="${selected===i}"
      tabindex="${selected===i ? 0 : -1}" ${s.total ? '' : 'disabled'}>
      <span>${s.amounts.map((n,j) => n ?
        `<i style="height:${n/maximum*100}%;background:${agents[j].color}"></i>` : '').join('')}</span>
    </button>`;
  }).join('');
  const ticks = slices.length <= 7 ? slices.length : 5;
  const labels = Array.from({length:ticks}, (_,i) => {
    const idx = Math.round(i*(slices.length-1)/Math.max(1,ticks-1));
    return `<span style="left:${(idx+.5)/slices.length*100}%">${slices[idx].label}</span>`;
  });
  const average = item.total/slices.length;
  const baseline = slices.length > 1 ? `<span class="baseline-key">${item.byDay ? '日均' : '每 15 分钟均值'} ${amount(average,metric)} ${metrics[metric].unit}</span>` : '';
  const legend = agents.map((agent,i) => slices.some(s => s.amounts[i]) ?
    `<span>${dot(i)}${agent.name}</span>` : '').join('');
  return `<div class="recap-chart">
    <div class="recap-key">${legend}<button class="text-action" data-peak>${icon('focus',14)}定位峰值</button></div>
    <div class="recap-bars" role="group" aria-label="${item.byDay ? '逐日' : '每 15 分钟'}${metrics[metric].name}，左右键切换">${bars}
      ${baseline ? `<i class="baseline" style="bottom:${average/maximum*100}%"></i>` : ''}</div>
    <div class="recap-ticks ${slices.length > 7 ? 'dense' : ''}">${labels.join('')}</div>
    <div class="recap-controls">${baseline}<div class="recap-step">
      <button data-step="-1" aria-label="上一个有记录的时段">${icon('next')}</button>
      <output></output>
      <button data-step="1" aria-label="下一个有记录的时段">${icon('next')}</button>
    </div></div></div>`;
}

// 多日视图先选择日期，再定位当天最高的 15 分钟。来源和原文都取自这 15 分钟。
function sliceDetail(item) {
  const slice = item.slices[item.selected];
  const metric = metrics[item.metric];
  const totals = Array(60).fill(0);
  for (const bin of slice.bins) totals[bin.t] += bin[metric.key];
  const peak = Math.max(...totals);
  const t = totals.indexOf(peak);
  const rows = rowsFor(slice.bins.filter(b => b.t === t && b[metric.key] > 0));
  const weight = row => row.bins[0][metric.key];
  rows.sort((a,b) => weight(b)-weight(a));
  const time = clock(binStart(t)) + ' – ' + clock(binStart(t+1));
  const day = item.byDay ? slice.label + ' · ' : '';
  const label = item.byDay ? '当日峰值' : item.selected === item.peak ? '活动峰值' : '选择时段';
  const heading = `<div class="slice-head"><h3>${label}<b>${day}${time}</b></h3>
    <strong>${amount(peak,item.metric)} <small>${metric.unit}</small></strong></div>`;
  const sources = rows.map(row => {
    const events = eventsForRow(row);
    const example = events.find(e => e.tool === 'Edit') || events.at(-1);
    const [start,end] = intervalFor(row);
    const fraction = proportion(weight(row),peak);
    return `<button class="trace" data-source="${row.id}" data-start="${start}" data-end="${end}" ${example ? `data-minute="${example.time-row.start}"` : ''} style="--tone:${agents[row.agentId].color}">
      ${agentIcon(row.agentId)}<span class="trace-text">
        <span class="trace-info">${agents[row.agentId].name} · ${row.project}<b>${amount(weight(row),item.metric)} ${metric.unit} · ${fraction}%</b></span>
        <strong>${row.title}</strong>
        <small>${example ? clock(example.time) + ' · ' + (example.tool || example.kind) + ' · ' + example.text : '打开该时段的会话'}</small>
      </span>${icon('next',16)}</button>`;
  }).join('');
  return heading + `<div class="traces">${sources}</div>`;
}

function fragmentBody(item) {
  const tools = item.events.filter(e => e.tool);
  const timeline = item.events.map((e,i) => `<button data-slice="${i}" aria-pressed="${i===item.selected}" tabindex="${i===item.selected ? 0 : -1}"
    style="--tone:${e.tool ? '#b4a5ca' : agents[item.agentId].color}"><span>${e.tool || e.kind}</span><small>${clock(e.time)}</small></button>`).join('');
  return `<div class="excerpt-sequence">
    <h3>${item.criteria ? '匹配的片段' : '选区中的操作'}</h3>
    <p>${item.events.length} 条原文片段中有 ${tools.length} 条工具记录，涉及 ${item.session.file}。</p>
    <div class="actions-flow">${timeline}</div></div>`;
}

function fragmentDetail(item) {
  const event = item.events[item.selected];
  return `<blockquote><small>${clock(event.time)} · ${event.kind} · 原始行 ${event.line}</small>${event.text}</blockquote>
    <button class="primary" data-source="${item.session.id}" data-start="${item.segment[0]}" data-end="${item.segment[1]}" data-minute="${event.time-item.session.start}">定位到会话原文 ${icon('arrow')}</button>`;
}

function matchedShares(item) {
  if (!item.baseline || item.baseline.count===item.count) return '';
  const {count,total} = item.baseline;
  const metric = metrics[item.metric];
  function row(label,n,base,format) {
    const percent = 100*n/base;
    return `<div><span>${label}</span><span class="rail"><i style="width:${percent}%"></i></span>
      <small>${format(n)} / ${format(base)}</small><b>${percent.toFixed(1)}%</b></div>`;
  }
  return `<section class="matched-shares"><h3>匹配会话占当前范围的比例</h3>
    ${row('会话数',item.count,count,number)}
    ${row(metric.name,item.total,total,n=>amount(n,item.metric))}
    <small>按相同时间、Agent 和目录比较，统计命中会话在此时段的全部${metric.name}。</small></section>`;
}

function reportBody(item) {
  if (item.contextRows) return contextBody(item);
  const metric = metrics[item.metric];
  const range = item.segment ? fragmentBody(item) : `<p class="recap-summary">${item.count} 条会话共${['记录','调用工具','消耗'][item.metric]} <strong>${amount(item.total,item.metric)} ${metric.unit}</strong>${item.metric === 0 ? '活动事件' : ''}，${item.breakdown[0].name} 占 ${item.breakdown[0].share}%。</p>${signalChart(item)}`;
  return `<div class="report-content">
    <div class="recap-meta">${icon('calendar',14)}${item.scope}</div><h2>${item.title}</h2>
    ${item.criteria ? `<div class="criteria">${icon('filter',14)}${escapeText(item.criteria)}</div>` : ''}
    ${item.evidence ? `<details class="evidence"><summary>匹配来源 · ${item.evidence.length} 条会话</summary>
      <div>${item.evidence.map((hit,index)=>`<button data-evidence="${index}">
        ${dateShort(sessions[hit.id].day)} · ${sessions[hit.id].title}
        <small>${escapeText(hit.preview)}</small></button>`).join('')}</div></details>
      ${matchedShares(item) || '<small class="scope-note">下图统计匹配会话在所选时段内的全部活动。</small>'}` : ''}
    ${range}<div class="slice-detail" aria-live="polite"></div>
    ${item.breakdown?.length > 1 ? `<section class="shares"><h3>${item.project ? '会话' : '目录'}占比 <small>整个范围</small></h3>
      ${item.breakdown.map(({name,share}) => `<div class="breakdown"><span>${name}</span><span class="rail"><i style="width:${share}%"></i></span>${share}%</div>`).join('')}</section>` : ''}
    </div>`;
}

function bindReport(container,item) {
  if (item.contextRows) return bindContext(container,item);
  const evidence = container.querySelector('.evidence');
  if (evidence) evidence.onclick = event => {
    const button = event.target.closest('[data-evidence]');
    if (!button) return;
    const hit = item.evidence[+button.dataset.evidence];
    if (report.open) report.close();
    goSession(hit.id,hit.interval,hit.minute,hit.tab);
  };
  const detail = container.querySelector('.slice-detail');
  const buttons = Array.from(container.querySelectorAll('[data-slice]:enabled'));
  const steps = container.querySelectorAll('[data-step]');
  const selectedIndex = () => buttons.findIndex(button => +button.dataset.slice === item.selected);
  steps.forEach(step => step.onclick = () => {
    const next = buttons[selectedIndex() + Number(step.dataset.step)];
    if (next) select(+next.dataset.slice);
  });
  function select(index,focus = false) {
    item.selected = index;
    for (const button of buttons) {
      const current = +button.dataset.slice === index;
      button.setAttribute('aria-pressed',String(current));
      button.tabIndex = current ? 0 : -1;
      if (focus && current) button.focus({preventScroll:true});
    }
    if (!item.segment) {
      const slice = item.slices[index];
      const cursor = selectedIndex();
      steps.forEach(step => step.disabled = !buttons[cursor + Number(step.dataset.step)]);
      const delta = Math.round((slice.total * item.slices.length / item.total - 1) * 100);
      const change = delta ? `比均值${delta > 0 ? '高' : '低'} ${Math.abs(delta)}%` : '与均值持平';
      const value = item.byDay ? ` ${amount(slice.total,item.metric)} ${metrics[item.metric].unit}` : '';
      container.querySelector('.recap-step output').textContent = slice.label + value + (item.slices.length > 1 ? ' · ' + change : '');
    } else {
      const flow = container.querySelector('.actions-flow');
      const active = buttons[index];
      flow.scrollLeft = active.offsetLeft - (flow.clientWidth - active.offsetWidth) / 2;
    }
    detail.innerHTML = item.segment ? fragmentDetail(item) : sliceDetail(item);
    if (!motion.matches && !lastInputWasKey) detail.animate([{opacity:.45,transform:'translateY(4px)'},{opacity:1,transform:'none'}],{duration:180,easing:easeOut});
  }
  buttons.forEach((button,i) => {
    button.onclick = () => select(+button.dataset.slice);
    button.onkeydown = event => {
      if (!['ArrowLeft','ArrowRight'].includes(event.key)) return;
      event.preventDefault();
      const next = buttons[i + (event.key === 'ArrowLeft' ? -1 : 1)];
      if (next) select(+next.dataset.slice,true);
    };
  });
  const locate = container.querySelector('[data-peak]');
  if (locate) locate.onclick = () => select(item.peak,true);
  detail.onclick = event => {
    const button = event.target.closest('[data-source]');
    if (!button) return;
    const {source,start,end,minute} = button.dataset;
    if (report.open) report.close();
    goSession(+source,[+start,+end],minute == null ? null : +minute);
  };
  select(item.selected);
}

function openReport(item, save = false) {
  report.innerHTML = `<div class="section-head"><h2>${icon('reflect',19)}${item.kind}</h2><button data-close aria-label="关闭">${icon('close',19)}</button></div>
    ${reportBody(item)}<div class="report-footer"></div>`;
  const footer = report.querySelector('.report-footer');
  function remember() {
    currentReport = item;
    historyItems.unshift(item);
    footer.innerHTML = `${icon('check',15)}已保存到本次演示<a class="text-action" href="${pageLink('reflections')}">查看反射记录 ${icon('arrow',15)}</a>`;
    if (view === 'reflections') {
      historyFilter = null;
      drawHistory();
      footer.querySelector('a').onclick = () => report.close();
    }
  }
  if (save) remember();
  else {
    footer.innerHTML = '<span>仅预览 · 刷新后清除</span><button class="primary">保存反射</button>';
    footer.querySelector('button').onclick = remember;
  }
  report.showModal();
  bindReport(report,item);
  report.scrollTop = 0;
  playState();
}

let historyFilter;
function drawHistory() {
  const items = board ? historyItems.filter(entry => entry.agentId === state.agent && (!directory || entry.project === directory)) : historyItems;
  const heading = `<div class="page-heading"><div class="heading-text">${board ? breadcrumb() : ''}<h1>反射记录</h1></div>
    <a class="text-action" href="${board ? pageLink('agent') : '#overview'}">返回${directory || board?.name || '概览'} ${icon('arrow')}</a></div>`;
  if (!items.length) {
    app.innerHTML = heading + `<section class="panel empty">${directory || board.name} 暂无反射记录。<a href="${pageLink('agent')}">选择要反射的范围 →</a></section>`;
    return;
  }
  if (historyFilter?.path !== location.hash) historyFilter = {path:location.hash, kind:'', query:''};
  const kinds = [...new Set(items.map(entry=>entry.kind))];
  app.innerHTML = heading + `<div class="dashboard archive">
    <section class="panel history"><div class="section-head"><h2>本次演示<small role="status"></small></h2></div>
    <div class="history-filters">
      <input type="search" placeholder="搜索记录或条件" aria-label="搜索反射记录或条件">
      <select aria-label="反射类型">${optionsFor([['','全部类型'],...kinds.map(kind=>[kind,kind])])}</select>
    </div>
    <div class="history-list">${items.map((entry,i) =>
      `<button class="history-item" data-history="${i}">
      ${icon(entry.segment ? 'book' : 'chart',18)}
      <div><small>${entry.kind} · ${entry.scope}</small><h3>${entry.criteria ? escapeText(entry.criteria)+' · ' : ''}${entry.title}</h3></div>${icon('next',15)}</button>`).join('')}</div>
    </section><article class="panel"></article></div>`;
  const input = $('.history-filters input');
  const kind = $('.history-filters select');
  const list = $('.history-list');
  const detail = $('.archive article');
  const buttons = [...list.children];
  const texts = items.map(entry=>[
    entry.title, entry.kind, entry.scope, entry.criteria,
    entry.breakdown?.map(row=>row.name).join(' '),
    entry.evidence?.map(hit=>hit.preview).join(' '),
    entry.events?.map(e=>[e.tool,e.text].join(' ')).join(' '),
    entry.contextRows?.flatMap(row=>configFields(row).flat()).join(' ')
  ].join(' ').toLowerCase());
  function choose(item) {
    currentReport = item;
    buttons.forEach((btn,i)=>btn.setAttribute('aria-pressed',String(items[i]===item)));
    detail.innerHTML = item ? reportBody(item) :
      '<div class="empty">没有匹配的反射记录。<button class="text-action">清除筛选</button></div>';
    if (item) bindReport(detail,item);
    else detail.querySelector('button').onclick = () => {
      input.value = kind.value = '';
      filterHistory();
      input.focus();
    };
  }
  function filterHistory() {
    historyFilter.query = input.value;
    historyFilter.kind = kind.value;
    const words = input.value.toLowerCase().trim().split(/\s+/);
    const visible = items.filter((entry,i)=>{
      const match = (!kind.value || entry.kind===kind.value) && words.every(word=>texts[i].includes(word));
      buttons[i].hidden = !match;
      return match;
    });
    $('.history h2 small').textContent = visible.length+' / '+items.length+' 条';
    choose(visible.includes(currentReport) ? currentReport : visible[0]);
    const active = list.querySelector('[aria-pressed=true]');
    if (!active) return;
    if (list.scrollWidth > list.clientWidth) list.scrollLeft = active.offsetLeft;
    if (list.scrollHeight > list.clientHeight) list.scrollTop = active.offsetTop;
  }
  buttons.forEach((btn,i)=>btn.onclick=()=>choose(items[i]));
  input.value = historyFilter.query;
  kind.value = historyFilter.kind;
  input.oninput = kind.onchange = filterHistory;
  filterHistory();
}
