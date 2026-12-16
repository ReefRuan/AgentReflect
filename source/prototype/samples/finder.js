// 查询永远继承路由所属的 Agent 与目录。弹窗里的条件不回写看板。
function escapeText(value) {
  return String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
}

function optionsFor(choices) {
  return choices.map(([value,label])=>`<option value="${escapeText(value)}">${escapeText(label)}</option>`).join('');
}

function searchControl(key,label,choices) {
  return `<label>${label}<select name="${key}" aria-label="${label}">${optionsFor(choices)}</select></label>`;
}

function configFields(row) {
  const identity = personas[row.agentId];
  return [
    ['标题',row.title],['文件',row.file],['目录',row.project],['Agent',agents[row.agentId].name],
    ['Skill',sessionSkills(row).join(' · ')],['人格',identity.name+' · '+identity.style],
    ['基础提示词',identity.prompt],['目录约定',projectRules[row.project]]
  ];
}

function matchingEvidence(row,events,filters,terms) {
  const meta = configFields(row).filter(([field])=>!filters.field || filters.field===field);
  const textOnly = filters.field==='原文';
  const allowed = events.filter(e=>matchesAction(e,filters.action));
  if (filters.action && !allowed.length) return null;
  const includes = (text,term)=>text.toLowerCase().includes(term);
  const remaining = terms.filter(term=>!meta.some(([,text])=>includes(text,term)));
  const eligible = !filters.field || textOnly;
  if (remaining.length && !eligible) return null;
  const matches = allowed.filter(e=>remaining.every(t=>includes([e.kind,e.tool,e.text].join(' '),t)));
  if ((remaining.length || textOnly) && !matches.length) return null;
  const source = meta.find(([,text])=>terms.some(term=>includes(text,term))) || meta[0];
  const event = remaining.length || textOnly || filters.action ? matches[0] :
    (terms.length && !filters.field ? matches.find(e=>terms.every(t=>includes(e.text,t))) : null);
  const preview = event ? clock(event.time)+' · '+(event.tool||event.kind)+' · '+event.text :
    (source && (terms.length || filters.field) ? source.join(' · ') : row.file+' · '+sessionSkills(row).join(' / '));
  const tab = !event && ({'Skill':'skills','人格':'persona','基础提示词':'prompt','目录约定':'prompt'}[source?.[0]]
    || (!terms.length && !filters.field && filters.skill ? 'skills' : null));
  return {preview, event, tab};
}

// 同一时间窗口中的会话用量，左闭右开。先统计其他条件的命中，再切分用量。
const tokenBands = [
  [0,50000,'< 50K'], [50000,100000,'50–100K'],
  [100000,200000,'100–200K'], [200000,Infinity,'≥ 200K']
];

function matchesAction(event,action) {
  if (!action) return true;
  return action==='对话' ? !event.tool : (event.tool||event.kind)===action;
}
let lastSearchHit;
function resumeSearch() {
  finder.showModal();
  $('#matches').scrollTop = lastSearchHit.scroll;
  $('#matches [data-hit="'+lastSearchHit.index+'"]')?.focus({preventScroll:true});
  playState();
}

function searchSnippet(text,terms) {
  const lower = text.toLowerCase();
  const term = terms.find(word=>lower.includes(word));
  if (!term) return escapeText(text);
  const index = lower.indexOf(term);
  const start = Math.max(0,index-12);
  const end = index+term.length;
  return (start ? '…' : '') + escapeText(text.slice(start,index)) +
    '<mark>'+escapeText(text.slice(index,end))+'</mark>'+escapeText(text.slice(end));
}

function showSearch(skill = '') {
  lastSearchHit = null;
  app.querySelector('[data-resume-search]')?.remove();
  const local = view==='session' ? activeSession : null;
  const input = $('#finder input');
  const controls = $('.search-options');
  const order = $('#result-order');
  const results = $('#matches');
  const reflect = $('[data-reflect-search]');
  const scope = local ? [agents[local.agentId].name,local.project,local.title] :
    [board?.name || '全机',directory].filter(Boolean);
  const pairs = list=>[...new Set(list)].sort().map(name=>[name,name]);
  const periods = local ? [['current','当前选区'],['whole','完整会话']] :
    [['current','看板范围'],['1','今天'],['7','近 7 天'],['30','近 30 天']];
  const fields = ['原文','标题','文件','Skill','人格','基础提示词','目录约定'];
  const tools = ['对话','用户','回复','思考','Search','Read','Edit'];
  const candidates = sessions.filter(s=>(!board || agents[s.agentId]===board) && (!directory || s.project===directory));
  controls.innerHTML = `<div class="search-path">${icon('focus',15)}<span>${scope.join(' / ')}</span><output></output></div>
    <div class="facets">
    ${searchControl('period','时间',periods)}
    ${!local && !board ? searchControl('agent','Agent',[['','全部'],...agents.map((a,i)=>[i,a.name])]) : ''}
    ${!local && !directory ? searchControl('project','目录',[['','全部'],...pairs(candidates.map(s=>s.project))]) : ''}
    ${!local ? searchControl('skill','已加载 Skill',[['','全部'],...pairs(candidates.flatMap(sessionSkills))]) : ''}
    ${searchControl('action','片段',[['','全部'],...pairs(tools)])}
    ${!local ? searchControl('field','查找位置',[['','全部字段'],...pairs(fields)]) : ''}
    </div>
    ${local ? '' : `<details class="usage" ${matchMedia('(min-width:681px) and (min-height:670px)').matches?'open':''}>
      <summary>每条会话的 Token 用量 <output></output></summary>
      <div>${tokenBands.map(([low,high,label],i)=>`<button data-band="${i}" aria-pressed="false"
        title="${low} 起，${isFinite(high)?'小于 '+high:'无上限'} Token">${escapeText(label)}<b></b><i></i></button>`).join('')}</div>
    </details>`}`;
  const bands = [...controls.querySelectorAll('[data-band]')];
  let band = -1;
  bands.forEach((button,i)=>button.onclick=()=>{
    band = band===i ? -1 : i;
    render();
  });
  const selectors = Object.fromEntries([...controls.querySelectorAll('select')].map(node=>[node.name,node]));
  order.innerHTML = optionsFor(local ? [['time','按时间'],['reverse','从最新开始']] :
    [['time','最近记录'],['tokens','Token 最多'],['calls','调用最多'],['events','活动最多']]);
  input.placeholder = local ? '搜索原文或工具名称…' : '搜索会话、原文、Skill 或提示词…';
  let hits, interval, filters, queryScope, described, shown, terms, baseRows;
  const pageSize = 20;
  function reset(){
    input.value = '';
    band = -1;
    for (const node of Object.values(selectors)) node.selectedIndex = 0;
    if (selectors.agent) selectors.agent.value = state.agent ?? '';
    if (selectors.project) selectors.project.value = state.project ?? '';
    order.selectedIndex = 0;
    render();
    input.focus();
  }
  function render(){
    filters = Object.fromEntries(Object.entries(selectors).map(([k,node])=>[k,node.value]));
    terms = input.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const ids = filters.agent ? Number(filters.agent) : board ? state.agent : null;
    const project = directory || filters.project || null;
    const current = filters.period==='current';
    queryScope = {...state, agent:ids, project, days:current ? state.days : +filters.period, selection:current ? state.selection : null};
    if (local) {
      interval = current ? [...segment] : intervalFor(local);
      controls.querySelector('output').textContent = interval.map(t=>clock(local.start+t)).join(' – ');
      hits = sessionEvents(local).filter(e=>e.time>=local.start+interval[0] && e.time<=local.start+interval[1] &&
        matchesAction(e,filters.action) &&
        terms.every(t=>[e.kind,e.tool,e.text].join(' ').toLowerCase().includes(t)))
        .map(event=>({row:local,event,preview:event.text}));
      if (order.value==='reverse') hits.reverse();
    } else {
      controls.querySelector('output').textContent = rangeLabel(queryScope);
      const bins = allBins.filter(b=>b.day>dayEnd-queryScope.days && b.day<=dayEnd &&
        (ids==null || b.agentId===ids) && (!project || b.project===project) && (!current || inSelection(b)));
      hits = [];
      baseRows = rowsFor(bins);
      for (const row of baseRows) {
        if (filters.skill && !sessionSkills(row).includes(filters.skill)) continue;
        const evidence = matchingEvidence(row,eventsForRow(row),filters,terms);
        if (evidence) {
          const tokens = sum(row.bins,b=>b.tokens);
          const group = tokenBands.findIndex(([lo,hi])=>tokens>=lo && tokens<hi);
          hits.push({row,...evidence,group,score:order.value==='time'?0:sum(row.bins,b=>b[order.value])});
        }
      }
      const counts = bands.map((_,i)=>hits.filter(hit=>hit.group===i).length);
      const peak = Math.max(1,...counts);
      bands.forEach((button,i)=>{
        button.disabled = !counts[i] && band!==i;
        button.setAttribute('aria-pressed',String(band===i));
        button.querySelector('b').textContent = counts[i]+' 条';
        button.querySelector('i').style.width = counts[i]/peak*100+'%';
      });
      $('.usage output').textContent = band<0 ? '全部 · '+hits.length+' 条' : tokenBands[band][2]+' · 再点取消';
      if (band>=0) hits = hits.filter(hit=>hit.group===band);
      hits.sort((a,b)=>b.score-a.score || byTime(a.row,b.row));
    }
    described = [filters.skill && '已加载 '+filters.skill,filters.action,filters.field,input.value.trim(),
      band>=0 && '每条会话 '+tokenBands[band][2]+' Token'].filter(Boolean).join(' · ');
    const label = hits.length+(local?' 条片段':' 条会话');
    $('.result-heading span').textContent = '匹配 '+label;
    reflect.disabled = !hits.length;
    reflect.innerHTML = icon('reflect',15)+'反射这 '+label;
    results.replaceChildren();
    results.scrollTop=0;
    shown=0;
    more();
  }
  function more(){
    results.querySelector('[data-more]')?.remove();
    if (!hits.length) {
      results.innerHTML='<div class="empty">没有匹配内容。可以放宽时间范围或重置条件。</div>';
      return;
    }
    const start=shown;
    const list=hits.slice(start,start+pageSize);
    shown+=list.length;
    const html=list.map(({row,event,preview,score},i)=>{
      const title=local ? clock(event.time)+' · '+(event.tool||event.kind)+' · 原始行 '+event.line : row.title;
      const detail=local ? '' : agents[row.agentId].name+' · '+row.project+' · '+dateShort(row.day)+' '+clock(row.last);
      const unit=order.value==='tokens'?' Token':' 次';
      return `<button class="hit" data-hit="${start+i}">${agentIcon(row.agentId)}
        <span class="hit-text"><strong>${escapeText(title)}</strong><small>${escapeText(detail)}</small>
        <span>${searchSnippet(preview,terms)}</span></span>
        ${!local && order.value!=='time' ? `<b>${number(score)}${unit}</b>`:''}${icon('arrow',15)}</button>`;
    }).join('');
    results.insertAdjacentHTML('beforeend',html + (shown<hits.length?`<button data-more>继续显示 · 已显示 ${shown} / ${hits.length}</button>`:''));
  }
  results.onclick=e=>{
    const button=e.target.closest('button');
    if (!button) return;
    if (button.hasAttribute('data-more')) return more();
    const {row,event,tab}=hits[+button.dataset.hit];
    lastSearchHit = {href:pageLink('session/'+row.id), index:button.dataset.hit, scroll:results.scrollTop};
    finder.close();
    goSession(row.id,local ? interval : intervalFor(row),event?event.time-row.start:null,tab);
  };
  reflect.onclick=()=>{
    if (!hits.length) return;
    let item;
    if (local) {
      item=fragmentReflection(local,interval);
      item.events=hits.map(hit=>hit.event).sort((a,b)=>a.time-b.time);
      item.selected=0;
    } else {
      const bins=hits.flatMap(hit=>hit.row.bins);
      const metric=metrics.findIndex(m=>m.key===order.value);
      const chosen=metric<0 ? (band>=0 ? 2 : state.metric) : metric;
      item=buildRangeReport(bins,{...queryScope,metric:chosen}) || buildRangeReport(bins,{...queryScope,metric:0});
      item.baseline = {count:baseRows.length, total:sum(baseRows,row=>sum(row.bins,b=>b[metrics[item.metric].key]))};
      item.evidence=hits.map(({row,event,preview,tab})=>({id:row.id,interval:intervalFor(row),minute:event?event.time-row.start:null,preview,tab}));
    }
    item.kind=local?'片段检索反射':'会话检索反射';
    item.criteria=described || '范围内全部记录';
    const scroll = results.scrollTop;
    finder.close();
    openReport(item,true);
    const back = document.createElement('button');
    back.className = 'text-action';
    back.innerHTML = icon('back',14)+'返回搜索结果';
    back.onclick = ()=>{
      report.close();
      finder.showModal();
      results.scrollTop = scroll;
      reflect.focus({preventScroll:true});
      playState();
    };
    report.querySelector('.section-head h2').after(back);
  };
  $('[data-reset-search]').onclick=reset;
  controls.onchange=order.onchange=input.oninput=render;
  input.onkeydown=e=>{
    if (e.isComposing) return;
    if(e.key==='Enter') results.querySelector('[data-hit]')?.click();
    if(e.key==='ArrowDown') { e.preventDefault(); results.querySelector('button')?.focus(); }
  };
  results.onkeydown=e=>{
    if (!['ArrowUp','ArrowDown'].includes(e.key)) return;
    e.preventDefault();
    if(e.key==='ArrowUp') (e.target.previousElementSibling||input).focus();
    else e.target.nextElementSibling?.focus();
  };
  finder.showModal();
  reset();
  if (skill && selectors.skill) {
    selectors.skill.value = skill;
    render();
  }
  if (local && keyword) {
    if (tools.includes(keyword)) selectors.action.value = keyword;
    else input.value = keyword;
    render();
  }
  playState();
}
