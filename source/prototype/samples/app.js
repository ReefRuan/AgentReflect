const icons = {
  filter:'M3 5h18l-7 8v5l-4 2v-7Z',
  profile:'M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM4 21a8 7 0 0 1 16 0',
  chart: 'M3 18V6m0 12h18M7 13l4-5 4 3 6-7',
  layers: 'm12 3 10 5-10 5L2 8 12 3Zm-10 9 10 5 10-5M2 16l10 5 10-5',
  reflect: 'M10.5 4.5c.8 5.5 2.5 7.2 8 8-5.5.8-7.2 2.5-8 8-.8-5.5-2.5-7.2-8-8 5.5-.8 7.2-2.5 8-8ZM19 2v6m-3-3h6',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Zm-2 5 6 6',
  pause: 'M8 5v14m8-14v14',
  play: 'M6 4v16l14-8Z',
  waveform: 'M2 12h5l3-8 4 16 3-8h5',
  tool: 'M21 6.5a6 6 0 0 1-7.3 7.6L7 20.8a2.7 2.7 0 0 1-3.8-3.9l6.7-6.7A6 6 0 0 1 17.5 3l-4.4 4.4 3.5 3.5Z',
  token: 'm12 2 9 5v10l-9 5-9-5V7l9-5Zm0 10v10m-9-15 9 5 9-5',
  folder: 'M2.5 7.5v-2a1.5 1.5 0 0 1 1.5-1.5h6l2.5 3H20a1.5 1.5 0 0 1 1.5 1.5V18a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2V7.5ZM3 10h18',
  bars: 'M5 19v-6m5 6V5m5 14V9m5 10V3',
  line: 'm2 16 6-7 5 5 9-10',
  next: 'm9 6 6 6-6 6',
  back: 'M21 12H3m7-7-7 7 7 7',
  arrow: 'M3 12h18m-7-7 7 7-7 7',
  close: 'M6 6l12 12m0-12L6 18',
  calendar: 'M4 5h16a1 1 0 0 1 1 1v14H3V6zM8 3v4m8-4v4m-13 3h18',
  up: 'M5 17 18 4M7 4h11v11',
  down: 'M5 5l13 13M7 18h11V7',
  codex: 'm5 6 6 6-6 6m8 0h7',
  deepseek: 'M2.5 9c3.8-.7 5.7 3.8 9.4 3.8 3.6 0 5.7-2.7 5.7-6.8 1.4.4 2.3 1.2 2.8 2.4l2.1-1.1c-.4 2.7-1.3 4-3.3 4.9C16.9 21.2 5 21.1 2.5 9Z',
  claude: 'M12 2v20M2 12h20M5 5l14 14M5 19 19 5M8 2.8l8 18.4M2.8 8l18.4 8M8 21.2l8-18.4M2.8 16l18.4-8',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0Zm-9-5v5l3 2',
  focus: 'M8 4H4v4m12-4h4v4M4 16v4h4m8 0h4v-4M7 12h10',
  sort: 'm6 9 6 6 6-6',
  reset: 'M3 10a9 9 0 1 1 2 8M3 4v6h6',
  book: 'M12 6C10 4 6 4 2 4v15c4 0 8 0 10 2 2-2 6-2 10-2V4c-4 0-8 0-10 2Zm0 0v15',
  check: 'm4 12 5 5L20 6'
};
const icon = (name, size = 16) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${icons[name]}"/></svg>`;
const agentIcon = i => `<span class="agent-icon" style="--agent:${agents[i].color}">${icon(agents[i].symbol, 17)}</span>`;
const dot = i => `<i class="dot" style="--agent:${agents[i].color}"></i>`;
const $ = selector => document.querySelector(selector);
const app = $('#app');
const finder = $('#finder');
const report = $('#report');
document.querySelectorAll('[data-icon]').forEach(node => node.replaceWith(
  document.createRange().createContextualFragment(icon(node.dataset.icon, 18))
));

const overview = {days: 1, agent: null, project: null, selection: null, metric: 0, bars: false};
const boards = new Map();
let state = overview;
let board = null;
let directory = null;
const boardLink = agent => '#agent/' + agent.symbol;
const directoryId = name => name.toLowerCase().replaceAll(' ', '-');
const directoryLink = name => boardLink(board) + '/project/' + directoryId(name);
function pageLink(page) {
  if (!board) return '#' + page;
  const root = directory ? directoryLink(directory) : boardLink(board);
  return root + (page === 'agent' ? '' : '/' + page);
}
let playing = true;
let view = 'overview';
let activeSession;
let segment;
let keyword;
let repaint;
let previousPage = '#overview';
let previousLabel = '开发概览';
let currentPage;
const positions = new Map();
const historyItems = [];
const metricValue = bin => bin[metrics[state.metric].key];
const metricTotal = bins => sum(bins, metricValue);
const proportion = (n, total) => total ? Math.round(n / total * 100) : 0;
const today = () => state.days === 1;
const position = bin => today() ? bin.t : bin.day - dayEnd + state.days - 1;
const byTime = (a, b) => b.day - a.day || b.last - a.last;
function rangeLabel(s = state) {
  if (s.selection) {
    const [lo, hi] = s.selection;
    if (s.days === 1) return '12/12 ' + clock(binStart(lo)) + ' – ' + clock(binStart(hi + 1));
    const first = dayEnd - s.days + 1;
    return dateShort(first + lo) + (lo === hi ? '' : ' – ' + dateShort(first + hi));
  }
  return s.days === 1 ? '12 月 12 日 · 周六' : dateShort(dayEnd - s.days + 1) + ' – 12/12';
}

function records(previous = false, project = state.project, agent = state.agent) {
  const lastDay = dayEnd - (previous ? state.days : 0);
  return allBins.filter(bin => bin.day <= lastDay && bin.day > lastDay - state.days &&
    (project == null || project === bin.project) &&
    (agent == null || agent === bin.agentId));
}
function inSelection(bin) {
  return !state.selection || (position(bin) >= state.selection[0] && position(bin) <= state.selection[1]);
}
function rowsFor(bins) {
  const grouped = new Map();
  for (const bin of bins) {
    if (!grouped.has(bin.session)) grouped.set(bin.session, []);
    grouped.get(bin.session).push(bin);
  }
  return Array.from(grouped, ([id, selected]) => {
    const s = sessions[id];
    return {...s, bins: selected, last: Math.min(s.last, binStart(selected.at(-1).t + 1) - 1)};
  }).sort(byTime);
}
function splitAgents(bins) {
  return agents.map((_, i) => metricTotal(bins.filter(bin => bin.agentId === i)));
}
function directories(bins) {
  const grouped = new Map();
  for (const bin of bins) {
    if (!grouped.has(bin.project)) grouped.set(bin.project, []);
    grouped.get(bin.project).push(bin);
  }
  return Array.from(grouped, ([name, rows]) => ({name, values: splitAgents(rows), total: metricTotal(rows)}))
    .sort((a, b) => b.total - a.total);
}
function seriesData(bins) {
  const length = today() ? 60 : state.days;
  const series = agents.map(() => Array(length).fill(0));
  bins.forEach(bin => { series[bin.agentId][position(bin)] += metricValue(bin); });
  const labels = series[0].map((_, i) => today() ? clock(binStart(i)) : dateShort(dayEnd - length + 1 + i));
  const longLabels = labels.map((label, i) => today() ? label + ' – ' + clock(binStart(i + 1)) : label);
  const peaks = state.bars ? series[0].map((_, i) => sum(series, values => values[i])) : series.flat();
  return {series, labels, longLabels, max: chartScale(Math.max(...peaks)), ...state};
}

function playState() {
  const running = playing && view === 'overview' && !state.selection && !report.open && !finder.open;
  const idle = view !== 'overview' || Boolean(state.selection);
  $('#play').innerHTML = idle ? `<i class="status"></i>样例数据` :
    `<i class="status ${running ? 'running' : ''}"></i>${running ? '演示回放' : '演示暂停'}${icon(running ? 'pause' : 'play', 14)}`;
  $('#play').setAttribute('aria-label', idle ? '样例数据' : (playing ? '暂停' : '继续') + '概览演示回放');
  $('#play').disabled = idle;
  return running;
}
function controls(title) {
  const chips = [
    !board && state.agent != null && ['agent', agents[state.agent].name],
    !directory && state.project && ['project', state.project],
    state.selection && ['selection', rangeLabel()]
  ].filter(Boolean);
  return `<div class="page-heading">
    <div class="heading-text">${board ? breadcrumb() : ''}<h1>${title}</h1>${chips.length ? chips.map(([key, name]) =>
      `<button class="chip" data-clear="${key}" aria-label="移除 ${name}">${name}${icon('close', 13)}</button>`).join('') :
      `<span class="date">${icon('calendar',15)}${rangeLabel()}</span>`}
      ${!board && state.agent != null ? enterAgent(state.agent,true) : ''}</div>
    <div class="actions">
      <div class="switch" aria-label="统计时段">${[1, 7, 30].map(days =>
        `<button data-days="${days}" aria-pressed="${days === state.days}">${days === 1 ? '今天' : '近 ' + days + ' 天'}</button>`).join('')}</div>
      <button class="primary" data-reflect>${icon('reflect', 17)}反射当前范围</button>
    </div></div>`;
}

function statValue(bins, prior, i) {
  const value = sum(bins, bin => bin[metrics[i].key]);
  const formatted = `<b>${amount(value, i)}</b>`;
  if (state.selection || !prior) return formatted;
  const diff = (value - prior) / prior * 100;
  const label = today() ? '昨日' : '前 ' + state.days + ' 天';
  return formatted + `<span class="delta ${diff >= 0 ? 'positive' : 'negative'}" title="对比${label}">${icon(diff >= 0 ? 'up' : 'down', 13)}${Math.abs(diff).toFixed(1)}%</span>`;
}
function metricButtons(selected, prior) {
  return metrics.map(({name}, i) =>
    `<button data-metric="${i}" aria-pressed="${state.metric === i}" class="stat">
      <span class="stat-name">${icon(['waveform','tool','token'][i])}${name}</span>
      <span class="stat-value">${statValue(selected, prior[i], i)}</span></button>`).join('');
}
function trend(data, selected, prior) {
  return `<section class="panel trend">
    <div class="metric-head">${metricButtons(selected, prior)}
      <div class="switch chart-type">${['line','bars'].map((key,i) =>
        `<button data-chart="${key}" aria-pressed="${Boolean(i) === state.bars}" aria-label="${i ? '堆叠柱状图' : '曲线图'}">${icon(key,17)}</button>`).join('')}</div>
    </div>
    <div class="legend-row"><div class="legend">${agents.map((agent, i) =>
      `<span class="legend-pair">
        <button data-agent="${i}" title="筛选 ${agent.name}" aria-pressed="${state.agent === i}" class="${state.agent != null && state.agent !== i ? 'dim' : ''}">${dot(i)}${agent.name}</button>
        <a data-enter="${i}" href="${boardLink(agent)}" title="进入 ${agent.name} 看板" aria-label="进入 ${agent.name} 看板">${icon('arrow',14)}</a>
      </span>`).join('')}</div>
      <span class="hint">${today() ? '每 15 分钟' : '每天'} <i></i> ${icon('focus',14)}拖选时段</span></div>
    <div class="plot"><canvas tabindex="0" aria-label="${metrics[data.metric].name}，${today() ? '每 15 分钟' : '每天'}。方向键浏览，回车选择，Esc 清除"></canvas>
      ${agents.map(agent => `<i class="signal" style="--agent:${agent.color}"></i>`).join('')}
      <div class="tooltip" hidden></div></div>
    <div class="activity-summary">${activitySummary(selected,data)}</div>
  </section>`;
}

function enterAgent(i, named = false) {
  return `<a class="drill" href="${boardLink(agents[i])}" data-enter="${i}" aria-label="进入 ${agents[i].name} 看板">进入${named ? ' ' + agents[i].name : ''} ${icon('arrow',14)}</a>`;
}

function agentPanel(selected, rows) {
  const counts = splitAgents(selected);
  const total = metricTotal(selected);
  return `<section class="panel distribution">
    <div class="section-head"><h2>Agent 分布</h2><span class="muted">全部 Agent · ${metrics[state.metric].name}</span></div>
    <div class="ring"><canvas aria-hidden="true"></canvas><div><strong>${rows.length}</strong><span>会话数</span></div></div>
    <div class="agent-list">${agents.map((agent, i) =>
      `<div class="agent-row" style="--agent:${agent.color}">
        <button class="agent-filter" data-agent="${i}" aria-pressed="${state.agent===i}" aria-label="筛选 ${agent.name}">
          ${agentIcon(i)}<span>${agent.name}</span><canvas aria-hidden="true"></canvas>
          <b>${amount(counts[i],state.metric)}</b><span class="share">${proportion(counts[i], total)}%</span>
          <em>${icon(state.agent===i?'close':'filter',13)}${state.agent===i?'取消':'筛选'}</em>
        </button>${enterAgent(i)}
      </div>`).join('')}</div>
  </section>`;
}

function projectPanel(selected) {
  const total = metricTotal(selected);
  const projects = directories(selected);
  return `<section class="panel projects">
    <div class="section-head"><h2>工作目录</h2>${state.project ? '<button data-clear="project" class="text-action">全部目录</button>' :
      `<span class="muted">${metrics[state.metric].name}占比</span>`}</div>
    <div class="rankings">${projects.map(project => `<button data-project="${project.name}" aria-pressed="${project.name===state.project}" title="${project.name===state.project?'取消筛选':'筛选'} ${project.name}">
      <span class="project-label">${icon(project.name===state.project?'check':'folder', 16)}${project.name}<b>${proportion(project.total, total)}%</b></span>
      <span class="rail">${project.values.map((v,i) => `<i style="width:${100*v/total}%;background:${agents[i].color}"></i>`).join('')}</span>
      </button>`).join('') || empty()}</div></section>`;
}
function empty() {
  return '<div class="empty">这个时段没有匹配的会话。<button data-clear="all">清除筛选</button></div>';
}
function sessionTable(rows, compact = false) {
  const column = state.metric;
  return `<section class="panel sessions">
    <div class="section-head"><h2>${compact ? '近期会话' : '会话记录'}<small>${rows.length}</small></h2>
    ${compact ? `<a class="text-action" href="${pageLink('sessions')}">查看全部 ${icon('arrow',15)}</a>` :
      `<button class="text-action" data-search>${icon('search',15)}范围内搜索</button>`}</div>
    <div class="columns captions"><span>会话 / 工作目录</span><span>${board ? (state.selection?'选区内时段':'会话时段') : 'Agent'}</span><span>${metrics[column].name}轨迹</span>
      <span>${metrics[column].name}</span><span>最近记录</span><span></span></div>
    <div class="session-rows">${rows.map(s => `<a class="columns session-row" data-session-row="${s.id}" href="${pageLink('session/' + s.id)}">
      <div class="session-title"><b>${s.title}</b><small>${s.project}${board ? `<span class="skill-count">${icon('layers',12)}${sessionSkills(s).length} 个 Skill</span>` : ''}</small></div>
      <span class="agent-name">${board ? clock(binStart(s.bins[0].t)) + ' – ' + clock(s.last) : dot(s.agentId) + agents[s.agentId].name}</span>
      <canvas data-spark="${s.id}" aria-hidden="true"></canvas>
      <span data-count="${s.id}">${amount(sum(s.bins, b => b[metrics[column].key]), column)}</span>
      <time>${s.day === dayEnd ? clock(s.last) : dateShort(s.day)}</time>${icon('next',14)}</a>`).join('') || empty()}</div>
  </section>`;
}

function sessionSparks(rows) {
  const byId = new Map(rows.map(s => [s.id, s]));
  document.querySelectorAll('[data-spark]').forEach(canvas => {
    const row = byId.get(+canvas.dataset.spark);
    const points = row.bins.map(metricValue);
    canvas.title = '每柱 15 分钟 · '+metrics[state.metric].name+' · '+points.map(v=>amount(v,state.metric)).join(' / ');
    spark(canvas, points, agents[row.agentId].color, true);
  });
}

function drawDashboard() {
  const bins = records();
  const selected = bins.filter(inSelection);
  const rows = rowsFor(selected);
  if (view === 'sessions') {
    app.innerHTML = controls('会话') + sessionTable(rows);
    $('[data-reflect]').disabled = !rows.length;
    repaint = () => sessionSparks(rows);
    repaint();
    return;
  }
  const before = records(true);
  const prior = metrics.map(metric => sum(before, bin => bin[metric.key]));
  if (directory) return drawDirectory(selected,rows,prior);
  if (board) return drawBoard(selected, rows, prior);
  const data = seriesData(bins);
  const preview = rows.slice(0, 5);
  const comparison = records(false,state.project,null).filter(inSelection);
  const comparedRows = rowsFor(comparison);
  const projectBase = records(false,null).filter(inSelection);
  app.innerHTML = controls('开发概览') + `<div class="dashboard home-grid">${trend(data, selected, prior)}${agentPanel(comparison, comparedRows)}
    ${sessionTable(preview, true)}${projectPanel(projectBase)}</div>`;
  $('.sessions h2 small').textContent = rows.length;
  $('[data-reflect]').disabled = !rows.length;
  const draw = bindPlot($('.plot'), data, selection => {
    state.selection = selection;
    refresh();
    if (lastInputWasKey) $('.plot canvas').focus({preventScroll:true});
  });
  const counter = $('.ring strong');
  const caption = $('.ring span');
  let hoveredAgent = null;
  function drawDistribution() {
    const focus = hoveredAgent ?? state.agent;
    const totals = splitAgents(comparison);
    ring($('.ring canvas'),totals,focus);
    counter.textContent = focus==null ? comparedRows.length : proportion(totals[focus],metricTotal(comparison))+'%';
    caption.textContent = focus==null ? '会话数' : agents[focus].name;
    counter.style.color = agents[focus]?.color || '';
  }
  const drawSecondary = () => {
    drawDistribution();
    const all = seriesData(comparison);
    document.querySelectorAll('.agent-row canvas').forEach((canvas, i) => {
      const values = all.series[i];
      const trail = state.selection ? values.slice(state.selection[0],state.selection[1]+1) : values.slice(-18);
      if (trail.length === 1) trail.push(trail[0]);
      spark(canvas, trail, agents[i].color);
    });
    sessionSparks(preview);
  };
  repaint = () => { draw(); drawSecondary(); };
  drawSecondary();
  function highlight(index) {
    data.highlight = state.agent == null ? index : null;
    hoveredAgent = index;
    drawDistribution();
    draw();
  }
  document.querySelectorAll('[data-agent], [data-enter]').forEach(button => {
    const index = Number(button.dataset.agent ?? button.dataset.enter);
    button.onpointerenter = e => { if (e.pointerType === 'mouse') highlight(index); };
    button.onpointerleave = () => highlight(null);
    button.onfocus = () => { if (lastInputWasKey) highlight(index); };
    button.onblur = () => highlight(null);
  });
  // 回放只推进最后一个时间桶。选中时间段和阅读详情时固定现场。
  return () => {
    const index = state.agent ?? Math.floor(Math.random() * agents.length);
    const current = sessions.find(s => s.agentId === index);
    if (state.project && current.project !== state.project) return;
    const bin = current.bins.at(-1);
    bin.events += 1;
    if (bin.events % 3 === 0) bin.calls++;
    bin.tokens += 282;
    Object.assign(data, seriesData(bins));
    $('.activity-summary').innerHTML = activitySummary(selected,data);
    document.querySelectorAll('.stat-value').forEach((node,i) => {
      node.innerHTML = statValue(selected,prior[i],i);
    });
    const totals = splitAgents(comparison);
    const total = metricTotal(comparison);
    document.querySelectorAll('.agent-row').forEach((row,i) => {
      row.querySelector('b').textContent = amount(totals[i], state.metric);
      row.querySelector('.share').textContent = proportion(totals[i], total) + '%';
    });
    for (const project of directories(projectBase)) {
      const row = document.querySelector('[data-project="' + project.name + '"]');
      row.querySelector('b').textContent = proportion(project.total, metricTotal(projectBase)) + '%';
      row.querySelectorAll('.rail i').forEach((bar, i) => { bar.style.width = project.values[i] / metricTotal(projectBase) * 100 + '%'; });
    }
    const units = state.metric;
    const cell = document.querySelector('[data-count="' + current.id + '"]');
    if (cell) cell.textContent = amount(sum(current.bins, b => b[metrics[units].key]), units);
    repaint();
    traceArrival($('.plot'),data,index);
  };
}

function breadcrumb() {
  const parent = view === 'agent' ? '' : `<a href="${boardLink(board)}">${board.name}</a>${icon('next',14)}`;
  const project = directory && view !== 'directory' ? `<a href="${directoryLink(directory)}">${directory}</a>${icon('next',14)}` : '';
  return `<span class="crumb ${directory ? 'directory-path' : ''}" role="navigation" aria-label="看板路径"><a href="#overview">开发概览</a>${icon('next',14)}${parent}${project}${directory ? icon('folder',21) : agentIcon(state.agent)}</span>`;
}

// 目录共享刻度和时间范围，切换目录后仍能对照其他目录的活动。
function drawBoard(selected, rows, prior) {
  const bins = records(false, null);
  const data = seriesData(bins);
  const size = data.labels.length;
  const projects = directories(bins);
  const lanes = [{name:'全部目录', points:data.series[state.agent]}, ...projects.map(project => {
    const points = Array(size).fill(0);
    for (const bin of bins) {
      if (bin.project === project.name) points[position(bin)] += metricValue(bin);
    }
    return {name:project.name, points};
  })];
  const [lo, hi] = state.selection || [0,size - 1];
  const peak = Math.max(1,...lanes[0].points);
  const visibleTotal = lane => sum(lane.points.slice(lo,hi+1), value => value);
  const total = visibleTotal(lanes[0]);
  const preview = rows.slice(0,5);
  function laneRow(lane,index) {
    const active = index ? lane.name === state.project : !state.project;
    const count = visibleTotal(lane);
    const action = index ? `data-project="${lane.name}"` : 'data-clear="project"';
    return `<div class="lane ${index ? '' : 'overall'} ${active ? 'chosen' : ''}">
      <div class="lane-name"><button class="lane-label" ${action} aria-pressed="${active}" title="筛选${lane.name}">${icon(index ? 'folder' : 'layers',16)}<span>${lane.name}</span></button>
        ${index ? `<a class="drill" data-directory="${lane.name}" href="${directoryLink(lane.name)}" aria-label="进入目录 ${lane.name}">进入 ${icon('arrow',13)}</a>` : ''}</div>
      <div class="lane-plot" data-lane="${index}">
        ${index === 0 ? '<canvas aria-hidden="true"></canvas>' : lane.points.map(value =>
          `<i style="--strength:${value / peak}" class="${value ? 'filled' : ''}"></i>`).join('')}
      </div>
      <b>${amount(count,state.metric)}</b><span class="portion">${proportion(count,total)}%</span></div>`;
  }
  const ticks = today() ? [0,12,24,36,48,59] : [0,1,2,3,4,5].map(i => Math.round((size-1)*i/5));
  app.innerHTML = controls(board.name) + `<div class="scope-grid"><section class="panel workspace">
    <div class="metric-head">${metricButtons(selected,prior)}
      <span class="board-summary">${projects.length} 个目录 <i></i> ${rows.length} 条匹配会话</span>
    </div>
    <div class="lane-grid">
      <div class="lane lane-caption"><span>点击目录名筛选</span>
        <span>${icon('focus',14)}拖选时段 · ${today() ? '每 15 分钟' : '每天'}</span>
        <span>${metrics[state.metric].name}</span><span class="portion">占比</span></div>
      <div class="lanes">${lanes.map(laneRow).join('')}
        <div class="lane-overlay"><div class="band" hidden></div><div class="hairline" hidden><i></i></div><div class="tooltip" hidden></div></div>
      </div>
      <div class="lane lane-axis"><div>${ticks.map(i => `<span style="left:${100*(i+.5)/size}%">${data.labels[i]}</span>`).join('')}</div></div>
    </div>
  </section>${contextPanel(rows,'agent')}</div>${sessionTable(preview,rows.length > preview.length)}`;
  $('.sessions h2 small').textContent = rows.length;
  $('[data-reflect]').disabled = !rows.length;
  const overall = $('.overall canvas');
  const apex = lanes[0].points.indexOf(peak);
  let cursor = null;
  function drawSignal() {
    const {ctx,w,h} = surface(overall);
    const points = lanes[0].points.map((value,i) => [(i+.5)*w/size, h-3-(h-24)*value/peak]);
    const label = apex < 0 ? '' : data.labels[apex] + ' · ' + amount(peak,state.metric);
    drawActivityPath(ctx,w,h,points,board.color,cursor == null ? apex : -1,label);
    if (cursor != null) $('.hairline i').style.top = points[cursor][1] + 'px';
  }
  repaint = () => {
    drawSignal();
    sessionSparks(preview);
  };
  repaint();
  const band = $('.band');
  const line = $('.hairline');
  const tip = $('.lane-overlay .tooltip');
  const tracks = $('.lanes');
  function showBand(a,b) {
    band.hidden = false;
    band.style.left = 100*Math.min(a,b)/size + '%';
    band.style.width = 100*(Math.abs(b-a)+1)/size + '%';
  }
  if (state.selection) showBand(lo,hi);
  let start;
  const plots = [...tracks.querySelectorAll('.lane-plot')];
  function focusSlot(index) {
    if (cursor === index) return;
    for (const plot of plots.slice(1)) {
      if (cursor != null) plot.children[cursor].classList.remove('at-cursor');
      if (index != null) plot.children[index].classList.add('at-cursor');
      plot.parentElement.classList.toggle('contributor',index != null && lanes[+plot.dataset.lane].points[index] > 0);
    }
    cursor = index;
    drawSignal();
    line.hidden = tip.hidden = index == null;
    if (index != null) line.style.left = 100*(index+.5)/size + '%';
  }
  for (const plot of plots) {
    const lane = lanes[+plot.dataset.lane];
    const slot = event => {
      const rect = plot.getBoundingClientRect();
      return Math.max(0,Math.min(size-1,Math.floor(size*(event.clientX-rect.left)/rect.width)));
    };
    plot.onpointerdown = event => {
      if (event.button !== 0) return;
      start = slot(event);
      plot.setPointerCapture(event.pointerId);
      showBand(start,start);
    };
    plot.onpointermove = event => {
      const i = slot(event);
      if (start != null) showBand(start,i);
      focusSlot(i);
      tip.style.left = Math.max(0,Math.min(plot.clientWidth-tip.offsetWidth,plot.clientWidth*(i+.5)/size-tip.offsetWidth/2)) + 'px';
      const sources = +plot.dataset.lane ? [lane] : lanes.slice(1).filter(row=>row.points[i]).sort((a,b)=>b.points[i]-a.points[i]);
      tip.innerHTML = `<strong>${data.longLabels[i]}${+plot.dataset.lane ? '' : ' · ' + amount(lane.points[i],state.metric)}</strong>${sources.slice(0,3).map(row=>
        `<div>${row.name}<b>${amount(row.points[i],state.metric)}</b></div>`).join('')}`;
    };
    plot.onpointerleave = () => focusSlot(null);
    plot.onpointercancel = () => {
      start = null;
      focusSlot(null);
      band.hidden = true;
      if (state.selection) showBand(lo,hi);
    };
    plot.onpointerup = event => {
      if (start == null) return;
      const end = slot(event);
      const a = Math.min(start,end);
      const b = Math.max(start,end);
      const isDirectory = +plot.dataset.lane !== 0;
      const target = isDirectory ? lane.name : state.project;
      const same = a === lo && b === hi && target === state.project;
      state.project = target;
      state.selection = same ? null : [a,b];
      start = null;
      refresh();
    };
  }
}

// 按当前指标的权重沿长边分组，矩形面积对应各会话占比。
function layoutTiles(tiles, x, y, width, height) {
  if (tiles.length === 1) {
    Object.assign(tiles[0].node.style, {left:x+'px', top:y+'px', width:width+'px', height:height+'px'});
    return;
  }
  const total = sum(tiles, tile => tile.weight);
  let weight = tiles[0].weight;
  let split = 1;
  while (split < tiles.length - 1 && weight + tiles[split].weight / 2 < total / 2) {
    weight += tiles[split++].weight;
  }
  const first = tiles.slice(0,split);
  const second = tiles.slice(split);
  if (width > height) {
    const cut = width * weight / total;
    layoutTiles(first,x,y,cut,height);
    layoutTiles(second,x+cut,y,width-cut,height);
  } else {
    const cut = height * weight / total;
    layoutTiles(first,x,y,width,cut);
    layoutTiles(second,x,y+cut,width,height-cut);
  }
}

function drawDirectory(selected,rows,prior) {
  const ranked = rows.map(row => ({row, weight:metricTotal(row.bins)}))
    .filter(tile => tile.weight > 0).sort((a,b) => b.weight - a.weight);
  const total = metricTotal(selected);
  const metric = metrics[state.metric];
  const preview = rows.slice(0,5);
  const shareOf = weight => (weight / total * 100).toFixed(1).replace(/\.0$/, '') + '%';
  app.innerHTML = controls(directory) + `<div class="dashboard project-view">
    <section class="panel composition">
      <div class="section-head"><h2>${ranked.length === 1 ? '会话走势' : '会话构成'}<small>${ranked.length} 条</small></h2>
        <span class="muted">${ranked.length === 1 ? '每 15 分钟' : '面积代表' + metric.name}</span></div>
      <div class="metric-head">${metricButtons(selected,prior)}</div>
      <div class="tiles">${ranked.map(({row,weight}) => {
        const value = amount(weight,state.metric);
        const share = shareOf(weight);
        const time = dateShort(row.day) + ' · ' + clock(binStart(row.bins[0].t));
        const label = `${time} ${row.title} · ${value} ${metric.unit} · ${share}`;
        return `<button class="tile" data-pick="${row.id}" title="${label}" aria-label="${label}" style="--level:${weight/ranked[0].weight}">
          <span><strong>${ranked.length === 1 ? value + ' ' + metric.unit : share}</strong>
            <canvas aria-hidden="true"></canvas><b>${row.title}</b><small>${time} · ${value} ${metric.unit}</small></span>
        </button>`;
      }).join('') || (rows.length ? '<div class="empty">选区内没有该指标的用量，切换上方指标查看。</div>' : empty())}</div>
    </section><aside class="panel preview"></aside></div>
    ${directoryStats(rows,selected)}${sessionTable(preview,rows.length > preview.length)}`;
  $('.sessions h2 small').textContent = rows.length;
  $('[data-reflect]').disabled = !total;
  const tiles = $('.tiles');
  function selectTile(tile) {
    const s = tile.row;
    state.picked = s.id;
    for (const item of ranked) item.node.setAttribute('aria-pressed',String(item === tile));
    for (const row of app.querySelectorAll('[data-session-row]')) {
      row.classList.toggle('previewing',Number(row.dataset.sessionRow)===s.id);
    }
    const events = eventsForRow(s);
    $('.preview').innerHTML = `<div class="section-head"><h2>会话预览</h2>${agentIcon(s.agentId)}</div>
      <h3>${s.title}</h3>
      <span class="muted">${dateShort(s.day)} · ${clock(binStart(s.bins[0].t))} – ${clock(s.last)}</span>
      <p class="preview-value">${amount(tile.weight,state.metric)} ${metric.unit} <small>${ranked.length === 1 ? '当前范围内仅此一条' : '占目录' + metric.name + '的 ' + shareOf(tile.weight)}</small></p>
      ${events.length ? [events[0],...(events.length > 1 ? [events.at(-1)] : [])].map(e =>
        `<div class="excerpt"><small>${e.kind} · ${clock(e.time)}</small><p>${e.text}</p></div>`).join('') : '<p class="muted">选区没有原文片段</p>'}
      <a class="open-session" href="${pageLink('session/' + s.id)}">进入会话 · ${sessionSkills(s).length} 个 Skill ${icon('arrow')}</a>`;
  }
  ranked.forEach((tile,i) => {
    tile.node = tiles.children[i];
    tile.node.onclick = () => selectTile(tile);
    const link = app.querySelector('[data-session-row="'+tile.row.id+'"]');
    if (link) {
      link.onpointerenter = link.onfocus = () => tile.node.classList.add('related');
      link.onpointerleave = link.onblur = () => tile.node.classList.remove('related');
    }
  });
  if (ranked.length) selectTile(ranked.find(t => t.row.id === state.picked) || ranked[0]);
  else $('.preview').hidden = true;
  repaint = () => {
    if (ranked.length) layoutTiles(ranked,0,0,tiles.clientWidth,tiles.clientHeight);
    const peak = Math.max(1,...selected.map(metricValue));
    for (const tile of ranked) {
      const canvas = tile.node.querySelector('canvas');
      if (!canvas.clientWidth) continue;
      const {ctx,w,h} = surface(canvas);
      const bins = tile.row.bins;
      const points = bins.map((bin,i) => [(i+0.5)*w/bins.length,h-4-(h-10)*metricValue(bin)/peak]);
      points.unshift([0,points[0][1]]);
      points.push([w,points.at(-1)[1]]);
      area(ctx,points,h,'#cedcff',true);
    }
    sessionSparks(preview);
  };
  repaint();
}

function eventsForRow(row) {
  const [lo,hi] = intervalFor(row);
  return sessionEvents(sessions[row.id]).filter(e => e.time >= row.start+lo && e.time <= row.start+hi);
}

function intervalFor(s) {
  const full = sessions[s.id];
  return [binStart(s.bins[0].t) - full.start, s.last - full.start];
}

function drawSession() {
  const s = activeSession;
  const agent = agents[s.agentId];
  const duration = s.last - s.start;
  const length = Math.min(200, duration * 3);
  const heights = Array.from({length}, (_, i) => {
    const point = s.bins[Math.floor(i / length * s.bins.length)];
    const pulse = Math.abs(Math.sin(i * 7.8) * Math.cos(i * 0.45));
    return point.events * (0.12 + pulse * 0.7 + 0.18 * Math.cos(i * 0.22) ** 2);
  });
  const peak = Math.max(...heights);
  const events = sessionEvents(s);
  function markers(tool) {
    return events.filter(e => Boolean(e.tool) === tool).map(e => {
      const offset = e.time - s.start;
      const position = offset / duration * 100;
      const title = clock(e.time) + ' · ' + (e.tool || e.kind);
      return `<button data-time="${offset}" style="left:${position}%" class="${e.tool ? 'operation' : 'message'}"
        title="${title}" aria-label="查看${title}原文"><i></i><span>${e.tool || e.kind}</span><small>${e.kind}</small></button>`;
    }).join('');
  }
  app.innerHTML = `<div class="reader" style="--agent:${agent.color}">
    <div class="session-path">
      <div class="crumb" role="navigation" aria-label="会话路径">
        <a href="#overview">开发概览</a>${icon('next',14)}
        <a href="${boardLink(agent)}">${agent.name}</a>${icon('next',14)}
        <a href="${boardLink(agent)}/project/${directoryId(s.project)}">${s.project}</a>${icon('next',14)}
        <span aria-current="page">会话</span>
      </div>
      <div class="return-links">
        ${lastSearchHit?.href===location.hash ? `<button class="text-action" data-resume-search>${icon('search',15)}返回搜索结果</button>` : ''}
        <a class="back" href="${previousPage}">${icon('back',15)}返回 ${previousLabel}</a>
      </div>
    </div>
    <div class="session-head">
      <div><h1>${s.title}</h1><div class="session-meta">${dot(s.agentId)}${agent.name}
      <span>${icon('folder',15)}${s.project}</span>
      <span>${icon('clock',15)}${dateShort(s.day)} · ${clock(s.start)} – ${clock(s.last)}</span></div></div>
      <button class="primary" data-reflect>${icon('reflect',17)}反射选区</button>
    </div>
    <div class="scope-grid session-grid"><section class="panel timeline">
      <div class="section-head"><h2>会话时间轴</h2><output></output>
        <button class="text-action" data-reset>${icon('reset',14)}完整会话</button></div>
      <div class="score"><span>事件密度</span><div class="track" tabindex="0" aria-label="拖选片段，拖动中间平移，左右键平移，按住 Shift 调整结束时间">
        <div class="density">${heights.map(v => `<i style="height:${6+v/peak*92}%"></i>`).join('')}</div>
        <div class="window"><i data-edge="start"></i><i data-edge="end"></i></div>
      </div>
      <div class="moments">
        <span>对话</span><div class="event-line">${markers(false)}</div>
        <span>工具调用</span><div class="event-line">${markers(true)}</div>
      </div>
      <div class="ticks">${Array.from({length: 7}, (_,i) => `<span>${clock(s.start + Math.round(duration * i / 6))}</span>`).join('')}</div></div>
      <div class="event-summary"></div>
    </section>${contextPanel([s],'session')}</div>
    <div class="dashboard reading"><section class="panel transcript"></section><aside class="panel keywords"></aside></div>
    </div>`;
  const track = $('.track');
  let drag;
  const minute = event => {
    const box = track.getBoundingClientRect();
    return Math.round(Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)) * duration);
  };
  function update(low, high) {
    segment = [low, high];
    keyword = null;
    track.classList.toggle('cropped', high - low < duration);
    document.querySelectorAll('[data-time]').forEach(node => {
      node.classList.toggle('outside', +node.dataset.time < low || +node.dataset.time > high);
      node.classList.remove('active');
    });
    $('.window').style.left = low / duration * 100 + '%';
    $('.window').style.right = (duration - high) / duration * 100 + '%';
    $('.score').style.setProperty('--from',low / duration * 100 + '%');
    $('.score').style.setProperty('--to',high / duration * 100 + '%');
    $('.timeline output').textContent = clock(s.start + low) + ' – ' + clock(s.start + high) + ' · ' + (high - low) + ' 分钟';
  }
  track.onpointerdown = event => {
    if (event.button !== 0) return;
    const [low, high] = segment;
    let mode = event.target.dataset.edge;
    if (!mode) mode = high - low < duration && event.target.closest('.window') ? 'pan' : 'brush';
    drag = {low, high, start: minute(event), mode};
    track.setPointerCapture(event.pointerId);
  };
  track.onpointermove = event => {
    if (!drag) return;
    const {low, high, start, mode} = drag;
    const point = minute(event);
    if (mode === 'start') update(Math.min(point, high - 1), high);
    if (mode === 'end') update(low, Math.max(point, low + 1));
    if (mode === 'pan') {
      const shift = Math.max(-low, Math.min(duration - high, point - start));
      update(low + shift, high + shift);
    }
    if (mode === 'brush' && point !== start) update(Math.min(point,start), Math.max(point,start));
  };
  track.onlostpointercapture = () => {
    drag = null;
    drawTranscript();
  };
  $('.moments').onclick = event => {
    const node = event.target.closest('[data-time]');
    if (!node) return;
    const target = +node.dataset.time;
    if (target < segment[0] || target > segment[1]) update(0, duration);
    document.querySelectorAll('[data-time]').forEach(button => button.classList.toggle('active',button === node));
    keyword = null;
    drawTranscript();
    const row = document.querySelector('[data-minute="' + target + '"]');
    row.scrollIntoView({block:'center',behavior:motion.matches ? 'instant' : 'smooth'});
    row.classList.add('focused');
  };
  track.onkeydown = event => {
    if (!['ArrowRight','ArrowLeft'].includes(event.key)) return;
    event.preventDefault();
    const step = event.key === 'ArrowRight' ? 1 : -1;
    const [low, high] = segment;
    if (event.shiftKey) update(low, Math.min(duration, Math.max(low + 1, high + step)));
    else if (low + step >= 0 && high + step <= duration) update(low + step, high + step);
    drawTranscript();
  };
  $('[data-reset]').onclick = () => {
    update(0, duration);
    drawTranscript();
  };
  update(...segment);
  drawTranscript();
}
function selectedEvents() {
  const s = activeSession;
  return sessionEvents(s).filter(e => e.time >= s.start + segment[0] && e.time <= s.start + segment[1]);
}
function drawTranscript() {
  const s = activeSession;
  const events = selectedEvents();
  const visible = events.filter(e=>eventMatches(e,keyword));
  $('.event-summary').innerHTML = eventStats(events)+
    `<button class="text-action read-selection" data-jump="transcript" ${!visible.length?'disabled':''}>查看 ${visible.length} 条原文 ${icon('arrow',14)}</button>`;
  const count = term => events.filter(e=>eventMatches(e,term)).length;
  const words = [...s.keywords, s.file, s.project].filter(count).sort((a,b) => count(b) - count(a));
  const tools = ['Read', 'Edit', 'Search'].filter(count);
  $('.keywords').innerHTML = `<div class="section-head"><h2>选区词云</h2>${keyword ?
    `<button data-word="" class="text-action">清除筛选 ${icon('close',14)}</button>` : ''}</div>
    <div class="cloud">${words.map((word, i) =>
      `<button data-word="${word}" aria-pressed="${keyword === word}" style="font-size:${Math.min(29, 12 + count(word)*4)}px;color:${['var(--agent)','#e2ac90','#b4c4e5'][i%3]}" title="${count(word)} 条片段">${word}</button>`
    ).join('') || '选区内暂无关键词'}</div>
    <div class="section-head"><h2>工具片段</h2></div>
    ${tools.map(tool => `<button class="tool-row" data-word="${tool}" aria-pressed="${keyword === tool}">
      ${tool}<span class="rail"><i style="width:${count(tool)/sum(tools,count)*100}%;background:var(--agent)"></i></span>${count(tool)}</button>`).join('') || '<p class="muted">此选区没有工具片段</p>'}`;
  $('.transcript').innerHTML = `<div class="section-head"><h2>上下文原文<small>${visible.length} 条</small></h2>
    <button class="text-action" data-jump="timeline">时间轴 ${icon('arrow',14)}</button>
    <button class="text-action" data-read-reflect ${!visible.length?'disabled':''}>${icon('reflect',15)}反射 ${visible.length} 条</button>
    ${keyword ? `<button data-word="" class="chip" aria-label="取消筛选 ${keyword}">${keyword} ${icon('close',13)}</button>` : ''}</div>
    ${visible.map(e => `<div class="event" data-minute="${e.time - s.start}"><time>${clock(e.time)}</time><div>
      <div class="event-meta"><strong>${e.tool || (e.kind === '回复' ? agents[s.agentId].name : e.kind)}</strong><small>原始行 ${e.line}</small></div>
      <p>${keyword ? e.text.replaceAll(keyword, '<mark>' + keyword + '</mark>') : e.text}</p></div></div>`).join('') ||
      '<div class="empty">选区内没有原文片段，可以拖动手柄扩大范围。</div>'}`;
  const reflect = $('[data-reflect]');
  reflect.disabled = !visible.length;
  reflect.innerHTML = icon('reflect',17) + (keyword ? '反射匹配片段' : '反射选区') + ' · ' + visible.length;
  reflect.title = keyword ? '仅包含匹配「' + keyword + '」的原文' : '包含当前选区的全部原文';
}

let stepReplay;
let initialSegment;
let initialMinute;
let lastInputWasKey = false;
let initialContext;
function goSession(id, interval, minute = null, tab = null) {
  initialContext = tab;
  initialSegment = interval;
  initialMinute = minute;
  const target = pageLink('session/' + id);
  if (location.hash === target) navigate();
  else location.hash = target;
}
function refresh() {
  const focusKey = document.activeElement?.closest('button:focus-visible');
  const restore = focusKey && Object.entries(focusKey.dataset)[0];
  repaint = stepReplay = null;
  app.classList.toggle('in-board',Boolean(board));
  app.style.setProperty('--board',board?.color || 'var(--accent)');
  if (view === 'session') drawSession();
  else if (view === 'reflections') drawHistory();
  else stepReplay = drawDashboard();
  if (restore) {
    const [key, value] = restore;
    const replacement = Array.from(app.querySelectorAll('button')).find(button => button.dataset[key] === value &&
      button.classList.contains('agent-filter') === focusKey.classList.contains('agent-filter'));
    replacement?.focus({preventScroll:true});
  }
  document.querySelectorAll('nav a').forEach(a => {
    const page = board && a.dataset.page === 'overview' ? 'agent' : a.dataset.page;
    a.href = pageLink(page);
    const active = view === 'session' ? 'sessions' : view === 'directory' ? 'agent' : view;
    if (page === active) a.setAttribute('aria-current','page');
    else a.removeAttribute('aria-current');
  });
  $('#search span').textContent = view === 'session' ? '搜索会话内' : board ? '搜索 ' + board.name : '搜索会话';
  $('#search').setAttribute('aria-label',$('#search span').textContent);
  playState();
}
function navigate() {
  for (const dialog of [report,finder]) if (dialog.open) dialog.close();
  const path = location.hash.slice(1).split('/');
  const priorBoard = board;
  const priorDirectory = directory;
  const priorPage = currentPage;
  const priorTitle = $('h1')?.textContent;
  if (currentPage) positions.set(currentPage, {y:scrollY, link:document.activeElement?.closest('a')?.getAttribute('href')});
  board = path[0] === 'agent' ? agents.find(agent => agent.symbol === path[1]) : null;
  if (board) {
    if (!boards.has(board)) boards.set(board, {...overview,agent:agents.indexOf(board)});
    state = boards.get(board);
  } else state = overview;
  directory = board && path[2] === 'project' ? tasks.find(([name]) => directoryId(name) === path[3])?.[0] : null;
  if (directory) {
    const link = directoryLink(directory);
    if (!boards.has(link)) boards.set(link,{...state,project:directory});
    state = boards.get(link);
  }
  const rootView = directory ? 'directory' : board ? 'agent' : 'overview';
  const [target, key] = path.slice(directory ? 4 : board ? 2 : 0);
  const session = sessions[Number(key)];
  if (target === 'session' && session && (!board || session.agentId === state.agent) && (!directory || session.project === directory)) {
    if (view !== 'session') {
      const sameScope = priorPage && priorBoard === board && priorDirectory === directory;
      previousPage = sameScope ? priorPage : board ? pageLink('agent') : '#overview';
      previousLabel = sameScope ? priorTitle : directory || board?.name || '开发概览';
    }
    view = 'session';
    activeSession = session;
    const scoped = state.selection && rowsFor(activeSession.bins.filter(inSelection))[0];
    segment = initialSegment || intervalFor(scoped || activeSession);
    initialSegment = null;
  } else view = ['sessions','reflections'].includes(target) ? target : rootView;
  currentPage = location.hash || '#overview';
  const position = positions.get(currentPage);
  refresh();
  document.title = $('h1').textContent + ' · Agent Reflect';
  window.scrollTo(0, view === 'session' ? 0 : position?.y || 0);
  if (view === 'session' && initialMinute != null) {
    app.querySelector('[data-time="' + initialMinute + '"]')?.click();
    initialMinute = null;
  }
  if (view === 'session' && initialContext) {
    inspectContext(initialContext);
    initialContext = null;
  }
  if (position?.link) Array.from(app.querySelectorAll('a')).find(a => a.getAttribute('href') === position.link)?.focus({preventScroll:true});
  if (!motion.matches && !lastInputWasKey) {
    app.animate([{opacity:0.45,transform:'translateY(7px)'},{opacity:1,transform:'translateY(0)'}], {duration:250,easing:easeOut});
  }
}

function updateScope(button) {
  const d = button.dataset;
  if ('days' in d) {
    state.days = +d.days;
    state.selection = null;
  } else if ('agent' in d) state.agent = state.agent === +d.agent ? null : +d.agent;
  else if ('project' in d) state.project = state.project === d.project ? null : d.project;
  else if ('metric' in d) state.metric = +d.metric;
  else if ('chart' in d) state.bars = d.chart === 'bars';
  else if (d.clear === 'all') {
    state.project = directory;
    state.selection = null;
    if (!board) state.agent = null;
  }
  else if ('clear' in d) state[d.clear] = null;
  else return;
  const previous = $('.plot canvas');
  const oldTiles = new Map();
  if (view === 'directory' && !motion.matches && !lastInputWasKey) {
    app.querySelectorAll('.tile').forEach(tile => oldTiles.set(tile.dataset.pick, tile.getBoundingClientRect()));
  }
  const old = previous?.cloneNode();
  if (old) old.getContext('2d').drawImage(previous, 0, 0);
  refresh();
  if (oldTiles.size) {
    app.querySelectorAll('.tile').forEach(tile => {
      const from = oldTiles.get(tile.dataset.pick);
      if (!from) return;
      const to = tile.getBoundingClientRect();
      tile.animate([
        {transform:`translate(${from.x-to.x}px, ${from.y-to.y}px) scale(${from.width/to.width},${from.height/to.height})`},
        {transform:'none'}
      ],{duration:250,easing:easeOut});
    });
  }
  if (!old || motion.matches || lastInputWasKey) return;
  old.className = 'outgoing';
  old.removeAttribute('tabindex');
  old.setAttribute('aria-hidden','true');
  $('.plot').append(old);
  const animation = old.animate([{opacity:0.95},{opacity:0}], {duration:250, easing:easeOut});
  animation.onfinish = () => old.remove();
  $('.plot canvas').animate([{opacity:0.15},{opacity:1}], {duration:250,easing:easeOut});
}

document.addEventListener('click', event => {
  const projectLink = event.target.closest('[data-directory]');
  if (projectLink && !event.metaKey && !event.ctrlKey) {
    const project = projectLink.dataset.directory;
    boards.set(directoryLink(project), {...state, project, picked:null});
    positions.delete(directoryLink(project));
  }
  const entry = event.target.closest('[data-enter]');
  if (entry && !event.metaKey && !event.ctrlKey) {
    const index = +entry.dataset.enter;
    const agent = agents[index];
    boards.set(agent,{...overview,agent:index});
    positions.delete(boardLink(agent));
  }
  const button = event.target.closest('button');
  if (!button) return;
  const d = button.dataset;
  if ('close' in d) return button.closest('dialog').close();
  if ('inspect' in d) return inspectContext(d.inspect);
  if ('searchSkill' in d) {
    report.close();
    return showSearch(d.searchSkill);
  }
  if ('peakSlot' in d) {
    state.selection = [+d.peakSlot,+d.peakSlot];
    return refresh();
  }
  if ('jump' in d) {
    const target = app.querySelector('.'+d.jump);
    target.querySelector('button').focus({preventScroll:true});
    target.scrollIntoView({block:'start',behavior:motion.matches?'instant':'smooth'});
    return;
  }
  if ('reflect' in d || 'readReflect' in d) {
    const entry = view === 'session' ? fragmentReflection(activeSession, segment, keyword) : rangeReflection();
    if (entry) {
      openReport(entry, true);
    }
    return;
  }
  if ('resumeSearch' in d) return resumeSearch();
  if ('word' in d) {
    const parent = button.closest('.event-key,.cloud,.keywords');
    keyword = keyword === d.word ? null : d.word;
    drawTranscript();
    if (lastInputWasKey) {
      const selector = parent?.matches('.event-key') ? '.event-key' : '.keywords';
      const next = [...app.querySelectorAll(selector+' [data-word]')].find(el=>el.dataset.word===d.word);
      (next || $('[data-reflect]')).focus({preventScroll:true});
    }
    return;
  }
  if ('search' in d || button.id === 'search') return showSearch();
  if (button.id === 'play') {
    playing = !playing;
    playState();
    return;
  }
  if (app.contains(button)) updateScope(button);
});
for (const dialog of [report, finder]) {
  dialog.onclose = playState;
  dialog.onclick = event => {
    if (event.target !== dialog) return;
    const rect = dialog.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
  };
}
window.addEventListener('keydown', event => {
  lastInputWasKey = true;
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    if (!report.open && !finder.open) showSearch();
  }
});
window.addEventListener('pointerdown', () => { lastInputWasKey = false; });
window.addEventListener('hashchange', navigate);
window.addEventListener('resize', () => repaint?.());
// Canvas 轴标签在本地字库就绪后按最终字宽重排。
document.fonts.ready.then(() => repaint?.());
setInterval(() => {
  if (stepReplay && playing && !state.selection && !report.open && !finder.open && !document.hidden) stepReplay();
}, 3200);
history.scrollRestoration = 'manual';
historyItems.push(...sampleReports());
navigate();
