// 独立样板的虚构配置。只描述可见的加载记录，不读取本机的指令或配置。
const personas = [
  {name:'结对开发者', style:'直接、具体，给出可操作的修改建议。', prompt:'你与开发者共享一个工作区。先阅读相关模块，说明你理解的目标。完成修改后给出改动位置、用户可见的影响和仍然存在的限制。'},
  {name:'代码审阅者', style:'先指出风险，再用具体例子解释影响。', prompt:'从实际使用场景入手审阅代码。列出可能改变行为的边界情况，区分已确认的现象和仍需验证的推测。'},
  {name:'架构协作者', style:'梳理依赖，解释取舍，保留决策依据。', prompt:'先梳理模块之间的数据流和约束。提出可分步落地的方案，标明影响范围与接口变化，保留替代方案及取舍。'}
];
const projectRules = {
  'Agent Reflect':'图表与列表共用筛选范围。保留来源和时间，让每一次分析都能回到原文。',
  ColorStudio:'尊重照片的独立调整。检查色彩空间与导出配置。',
  TaskRouter:'保持工作区隔离，交接时给出可追溯的来源。',
  DesignAtlas:'资料按主题分类，索引须保留出处与采集日期。',
  'demo-shell':'保留已有启动参数，区分终端配置和桌面配置。'
};
const defaultSkills = ['repo-scan','code-review','codebase-design'];
const fileSkills = {
  'Timeline.ts':['frontend-design','animate'], 'ReflectionView.ts':['frontend-design','design-review'],
  'dateRange.ts':['diagnosing-bugs'], 'ExportProfile.lua':['diagnosing-bugs','code-review'],
  'router.ts':['codebase-design'], 'indexer.py':['knowledge-ops'], 'PresetSync.lua':['code-review'],
  'launch.sh':['repo-scan'], 'Evidence.ts':['code-review'], 'handoff.py':['context-and-decisions']
};
function sessionSkills(s) {
  return [...new Set([defaultSkills[s.agentId], ...fileSkills[s.file]])];
}

function activitySummary(bins,data) {
  if (!bins.length) return '当前时段无活动';
  const amounts = data.labels.map(() => 0);
  for (const b of bins) amounts[position(b)] += metricValue(b);
  const peak = Math.max(...amounts);
  const slot = amounts.indexOf(peak);
  return `<span>${icon('folder',15)}${new Set(bins.map(b=>b.project)).size} 个目录</span>
    ${peak ? `<button data-peak-slot="${slot}">${icon('focus',15)}峰值 ${data.labels[slot]} · ${amount(peak,state.metric)} ${metrics[state.metric].unit} ${icon('next',14)}</button>` : ''}`;
}

const eventTypes = [['对话','#90b2ff','对话'],['检索','#c0a9df','Search'],['读取','#73c5b1','Read'],['修改','#e4a083','Edit']];
function eventMatches(event,term) {
  if (!term) return true;
  if (term==='对话') return !event.tool;
  if (eventTypes.some(([, ,key])=>key===term)) return event.tool===term;
  return event.text.includes(term);
}
function eventStats(events) {
  const types = eventTypes;
  const counts = types.map(([,,key]) => events.filter(e=>eventMatches(e,key)).length);
  return `<div class="event-key"><strong>选区 · ${events.length} 条片段</strong>${types.map(([name,color],i)=>
    `<button data-word="${types[i][2]}" aria-pressed="${keyword===types[i][2]}" ${!counts[i]?'disabled':''}
      title="筛选${name}片段" style="--agent:${color}"><i class="dot"></i>${name} ${counts[i]}</button>`).join('')}</div>
    <div class="rail">${counts.map((n,i)=>n?`<i style="background:${types[i][1]};flex:${n}"></i>`:'').join('')}</div>`;
}

function skillGroups(rows) {
  const skills = new Map();
  for (const row of rows) {
    for (const name of sessionSkills(row)) {
      if (!skills.has(name)) skills.set(name,[]);
      skills.get(name).push(row);
    }
  }
  return [...skills].sort((a,b) => b[1].length-a[1].length);
}

const contextTabs = {skills:'已加载 Skills', persona:'人格设定', prompt:'基础提示词'};
function contextLink(tab, value) {
  return `<button class="context-link" data-inspect="${tab}">${icon(tab==='persona'?'profile':'book',16)}
    <span>${contextTabs[tab]}</span><b>${value}</b>${icon('next',15)}</button>`;
}

function contextPanel(rows,level) {
  const session = level === 'session';
  const id = session ? rows[0].agentId : state.agent;
  const groups = skillGroups(rows);
  const content = session ? `<div class="skill-tags">${groups.map(([name])=>`<span>${name}</span>`).join('')}</div>` :
    groups.slice(0,5).map(([name,list]) => `<span class="skill-meter"><span>${name}</span>
      <span class="rail"><i style="width:${list.length/rows.length*100}%"></i></span><b>${list.length} 条</b></span>`).join('');
  return `<aside class="panel context-panel">
    <div class="section-head"><h2>${icon('reflect',18)}${session?'会话反射':'Agent 反射'}</h2>
      <small>${session?'完整会话':rows.length+' 条会话'} · 样例</small></div>
    <button class="skill-link" data-inspect="skills" ${rows.length > 1 && rows.length <= 20 ? `style="--unit:${100/rows.length}%"` : ''}>
      <span class="skill-title">${icon('layers')}${session?'已加载 Skills':'Skill 覆盖会话数'}<b>${groups.length} 种</b>${icon('next',15)}</span>
      ${content || '<small>当前没有匹配的会话</small>'}
    </button>
    ${contextLink('persona',personas[id].name)}
    ${contextLink('prompt',session?'含首条消息':'查看原文')}
  </aside>`;
}

function directoryStats(rows,bins) {
  if (!rows.length) return '';
  const tokens = sum(bins,b=>b.tokens);
  const groups = skillGroups(rows);
  const files = new Set(rows.map(row=>row.file));
  const task = groups.find(([name])=>name!==defaultSkills[state.agent]);
  return `<section class="panel directory-stats">
    <div><small>涉及文件</small><strong>${files.size} 个</strong></div>
    <div><small>会话平均用量</small><strong>${amount(tokens/rows.length,2)} Token</strong></div>
    <button data-inspect="skills"><small>${icon('layers',14)}任务加载最多的 Skill</small>
      ${task ? `<strong>${task[0]} <span>${task[1].length} / ${rows.length} 条</span></strong>
      <span class="rail"><i style="width:${task[1].length/rows.length*100}%"></i></span>` : '<strong>仅加载默认 Skill</strong>'}</button>
    <button class="inspect-all" data-inspect="prompt">${icon('reflect')}目录反射 ${icon('arrow')}</button>
  </section>`;
}

function inspectContext(tab) {
  const s = view === 'session' ? activeSession : null;
  const agentId = s ? s.agentId : state.agent;
  const project = s ? s.project : state.project;
  const rows = s ? [s] : rowsFor(records().filter(inSelection));
  const agent = agents[agentId].name;
  const item = {
    agentId, project, tab, contextRows:rows, session:s,
    title:s?.title || (project || agent) + ' · 上下文',
    scope:[agent,project,s ? dateShort(s.day)+' '+clock(s.start) : rangeLabel()].filter(Boolean).join(' · '),
    kind:s ? '会话上下文' : project ? '目录上下文' : 'Agent 上下文'
  };
  openReport(item);
}

function contextBody(item) {
  return `<div class="report-content context-body">
    <div class="recap-meta">${icon('layers',15)}${item.scope}</div>
    <h2>${item.title}</h2>
    <div class="switch context-tabs">${Object.entries(contextTabs).map(([tab,label]) =>
      `<button data-context-tab="${tab}" aria-pressed="${tab===item.tab}">${label}</button>`).join('')}</div>
    <div class="context-detail"></div>
    <small class="sample-note">演示样例 · 配置与加载记录均为虚构</small>
    </div>`;
}

function contextDetail(item) {
  const {contextRows:rows,session:s,agentId,project,tab} = item;
  const persona = personas[agentId];
  if (tab === 'persona') {
    return `<h3>${agents[agentId].name} · ${s?'会话启动时':'默认配置'}</h3>
      <blockquote><small>角色</small>${persona.name}</blockquote>
      <blockquote><small>协作方式</small>${persona.style}</blockquote>
      <p>${s?'本次会话沿用 Agent 的默认人格。':'这里展示 Agent 的默认设定。每次会话的启动配置可在会话内查看。'}</p>`;
  }
  if (tab === 'prompt') {
    return `<blockquote><small>${agents[agentId].name} · 基础提示词</small>${persona.prompt}</blockquote>
      ${project ? `<blockquote><small>${project} · 目录约定</small>${projectRules[project]}</blockquote>` : '<p>进入具体目录可查看它附加的约定。</p>'}
      ${s ? `<blockquote><small>${clock(s.start)} · 用户首条消息</small>${s.request}</blockquote>
      <button class="primary" data-origin="${s.id}">定位首条消息 ${icon('arrow')}</button>` : ''}`;
  }
  const groups = skillGroups(rows);
  if (!groups.length) return '<p>当前范围没有加载记录。</p>';
  if (s) return `<h3>启动时加载 · ${groups.length} 种</h3>${groups.map(([name],i)=>
    `<blockquote><small>${clock(s.start)} · ${i===0?'Agent 默认加载':'任务加载'}</small>${name}</blockquote>`).join('')}`;
  return `<p>统计所选范围内 ${rows.length} 条会话的启动记录。同一 Skill 每条会话只计一次。</p>
    ${groups.map(([name,list])=>`<details class="skill-detail">
      <summary>${name}${name===defaultSkills[agentId]?' · 默认':''}<b>${list.length} 条 · ${proportion(list.length,rows.length)}%</b>${icon('next',15)}
      <span class="rail"><i style="width:${list.length/rows.length*100}%"></i></span></summary>
      ${view==='reflections' ? '' : `<button class="text-action" data-search-skill="${name}">${icon('search',14)}在这 ${list.length} 条会话中搜索 ${icon('arrow',14)}</button>`}
      ${list.map(row=>`<button data-origin="${row.id}"><span>${dateShort(row.day)} · ${clock(row.start)} · ${row.project}</span>
        ${row.title} ${icon('arrow',15)}</button>`).join('')}
    </details>`).join('')}`;
}

function bindContext(container,item) {
  const detail = container.querySelector('.context-detail');
  const tabs = container.querySelectorAll('[data-context-tab]');
  for (const button of tabs) button.onclick = () => {
    item.tab = button.dataset.contextTab;
    for (const tab of tabs) tab.setAttribute('aria-pressed',String(tab===button));
    detail.innerHTML = contextDetail(item);
  };
  detail.innerHTML = contextDetail(item);
  detail.onclick = event => {
    const button = event.target.closest('[data-origin]');
    if (!button) return;
    const s = sessions[+button.dataset.origin];
    if (report.open) report.close();
    goSession(s.id,intervalFor(s),item.session ? 0 : null);
  };
}
