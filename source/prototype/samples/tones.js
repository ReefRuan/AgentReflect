// 配色研究页单独使用同一份样例。选时段与切换指标时保留当前方案。
const palettes = {
  paper: ['A　纸白橘','把橙色留给你正在看的时刻。三条数据线各有自己的颜色。','#FCFAF5','#202522','#62645E','#FF762E','#A23B0B','#3259A1','#08786D','#914D79'],
  frost: ['B　瓷白橙','橙色直接画 Codex，蓝色与青色标出另外两条线，深墨色指示时刻。','#FFFFFF','#142335','#526073','#172F47','#A63B0C','#C54708','#305FBE','#087B72'],
  pine: ['C　雾白松','用松绿和靛蓝区分类别，姜黄指示时刻。底色偏冷，适合长时间阅读。','#F4F8F5','#162F2B','#51655E','#EFAF2C','#795002','#006B5A','#5257A0','#A74B34']
};
const find = sel=>document.querySelector(sel);
const todayBins = allBins.filter(b=>b.day===dayEnd);
const totalFor = (bins,m)=>sum(bins,b=>b[metrics[m].key]);
const marks = ['●','◆','▲'];
const paletteKeys = ['paper','ink','muted','accent','link','line0','line1','line2'];
const currentPalette = Object.hasOwn(palettes,location.hash.slice(1)) ? location.hash.slice(1) : 'paper';
let metric = 0, slot, peak, series, totals, maximum, palette, pinned=false;
find('nav').innerHTML = Object.entries(palettes).map(([key,p])=>`<button data-color="${key}"><i style="--a:${key==='frost'?p[7]:p[5]};--b:${key==='frost'?p[5]:p[7]}"></i>${p[0]}</button>`).join('');
function applyPalette(key){
  palette=key;
  document.body.style.setProperty('--cursor',key==='frost'?'var(--accent)':'var(--link)');
  const [title,idea,...colors] = palettes[key];
  paletteKeys.forEach((name,i)=>document.body.style.setProperty('--'+name,colors[i]));
  document.querySelectorAll('[data-color]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.color===key)));
  find('#choice').textContent=title;
  find('#idea').textContent=idea;
  find('#swatches').innerHTML=colors.map(tone=>`<i style="--tone:${tone}" title="${tone}"></i>`).join('');
}
document.querySelectorAll('[data-color]').forEach(button=>button.onclick=()=>{
  const key=button.dataset.color;
  applyPalette(key);
  history.replaceState(null,'','#'+key);
});
applyPalette(currentPalette);
function contrast(a,b) {
  const luminance=hex=>hex.match(/[\da-f]{2}/gi)
    .map(n=>parseInt(n,16)/255)
    .map(n=>n<=.04045?n/12.92:((n+.055)/1.055)**2.4)
    .reduce((sum,n,i)=>sum+n*[.2126,.7152,.0722][i],0);
  const l=luminance(a), r=luminance(b);
  return ((Math.max(l,r)+.05)/(Math.min(l,r)+.05)).toFixed(2)+'∶1';
}
find('#palette').onclick=()=>{
  const [title,,...colors]=palettes[palette];
  const labels=['画布','正文','辅助文字','操作底色','文字链接',...agents.map(a=>a.name)];
  find('#palette-name').textContent=title;
  find('#copied').textContent='';
  find('#tones').innerHTML=colors.map((c,i)=>`<div class="tone"><i style="background:${c}"></i>${labels[i]}
    <button aria-label="复制${labels[i]} ${c}">${c}</button><small>${i?contrast(colors[0],c):'基准'}</small></div>`).join('');
  find('#contrast').textContent='操作底色搭配'+(palette==='frost'?'白字':'墨色字')+'，文字对比度 '+contrast(colors[3],colors[palette==='frost'?0:1])+'。';
  find('dialog').showModal();
};
find('#tones').onclick=async e=>{
  if(!e.target.matches('button')) return;
  const color=e.target.textContent;
  try {
    await navigator.clipboard.writeText(color);
    find('#copied').textContent='已复制 '+color;
  } catch {
    const range=document.createRange();
    range.selectNodeContents(e.target);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    find('#copied').textContent='已选中色值，可直接复制';
  }
};
find('#metrics').innerHTML=metrics.map(({name},m)=>`<button><span>${name}</span><b>${amount(totalFor(todayBins,m),m)}</b></button>`).join('');
const selectors=[...find('#metrics').children];
selectors.forEach((button,i)=>button.onclick=()=>{metric=i;render()});
const ratio = value=>(value/totals.reduce((a,b)=>a+b,0)*100).toFixed(1)+'%';
const symbol=i=>`<span class="symbol" style="--shade:var(--line${i})" aria-hidden="true">${marks[i]}</span>`;
function render(){
  selectors.forEach((button,i)=>button.setAttribute('aria-pressed',String(i===metric)));
  series=agents.map((_,i)=>Array(60).fill(0));
  for(const bin of todayBins) series[bin.agentId][bin.t]+=bin[metrics[metric].key];
  totals=series[0].map((_,i)=>sum(series,values=>values[i]));
  peak=totals.indexOf(Math.max(...totals));
  if (!pinned) slot=peak;
  const high=Math.max(...series.flat());
  const step=[10,5,5000][metric];
  maximum=Math.ceil(high/(4*step))*4*step;
  find('#metric-label').textContent=metrics[metric].name+'占比';
  find('#agents').innerHTML=agents.map((agent,i)=>{
    const values=series[i],value=sum(values,v=>v);
    return `<a class="agent" href="dark.html#agent/${agent.symbol}" style="--shade:var(--line${i})">
      <span class="line">${symbol(i)}${agent.name}<b>${amount(value,metric)}</b><em>${ratio(value)}</em></span>
      <svg viewBox="0 0 360 50" preserveAspectRatio="none" aria-hidden="true">${values.map((v,t)=>{
        const h=v/high*48;
        return `<rect data-at="${t}" x="${t*6}" y="${50-h}" width="4" height="${h}" fill="var(--shade)"/>`;
      }).join('')}</svg></a>`;
  }).join('');
  const groups=[...new Set(todayBins.map(b=>b.project))].map(name=>{
    const bins=todayBins.filter(b=>b.project===name);
    return {name,total:totalFor(bins,metric),parts:agents.map((_,i)=>totalFor(bins.filter(b=>b.agentId===i),metric))};
  }).sort((a,b)=>b.total-a.total);
  find('#projects').innerHTML=groups.map(({name,total,parts})=>`<div class="project">${name}<span class="track">
    ${parts.map((v,i)=>`<i style="width:${ratio(v)};background:var(--line${i})" title="${agents[i].name} · ${amount(v,metric)}"></i>`).join('')}
    </span><b>${ratio(total)}</b></div>`).join('');
  plot();
}
const chart=find('#plot');
let left=43, width, height;
const x=t=>left+t*width/59;
const y=v=>height-v/maximum*(height-24);
function plot(){
  width=chart.clientWidth-left-4;
  height=chart.clientHeight-2;
  const rules=Array.from({length:5},(_,i)=>{
    const v=i*maximum/4;
    return `<path stroke="var(--rule)" stroke-dasharray="${i?'3 3':'none'}" d="M${left} ${y(v)}h${width}"/>
      <text x="${left-8}" y="${y(v)+4}" text-anchor="end" fill="var(--muted)">${metric===2 && v?v/1000+'K':v}</text>`;
  }).join('');
  const lines=series.map((values,i)=>{
    const curve='M'+values.map((v,t)=>x(t)+' '+y(v)).join('L');
    return `<path d="${curve}L${x(59)} ${height} H${left}Z" fill="var(--line${i})" opacity=".055"/>
      <path d="${curve}" fill="none" stroke="var(--line${i})" stroke-width="2.25" stroke-linejoin="round" stroke-linecap="round"/>`;
  }).join('');
  chart.innerHTML=`<svg aria-hidden="true">${rules}${lines}<g id="cursor"></g></svg>`;
  find('#axis').innerHTML=[0,10,20,30,40,50,59].map(t=>`<span>${clock(binStart(t))}</span>`).join('');
  inspect(slot);
}
function inspect(t){
  slot=t;
  const time=clock(binStart(t)),end=clock(binStart(t+1));
  const timeLabel=time+' – '+end;
  chart.setAttribute('aria-valuenow',t);
  chart.setAttribute('aria-valuetext',timeLabel+' · '+metrics[metric].name+' '+number(totals[t]));
  const tag=Math.max(left,Math.min(x(t)-29,chart.clientWidth-60));
  find('#cursor').innerHTML=`<path d="M${x(t)} 20V${height}" stroke="var(--cursor)" stroke-width="2"/>
    <rect x="${tag}" y="-2" width="58" height="22" rx="2" fill="var(--accent)"/>
    <text x="${tag+29}" y="13" text-anchor="middle" fill="var(--paper)" class="pin" font-weight="600">${time}</text>
    ${series.map((values,i)=>{
      const a=x(t),b=y(values[t]);
      const point=[`<circle cx="${a}" cy="${b}" r="5"/>`,`<path d="M${a} ${b-6}l6 6 -6 6 -6 -6Z"/>`,`<path d="M${a} ${b-6}l6 11h-12Z"/>`][i];
      return `<g fill="var(--line${i})" stroke="var(--paper)" stroke-width="1.5">${point}</g>`;
    }).join('')}`;
  document.querySelectorAll('[data-at].current').forEach(rect=>rect.classList.remove('current'));
  document.querySelectorAll('[data-at="'+t+'"]').forEach(rect=>rect.classList.add('current'));
  find('#focus-time').textContent=(peak===t?'峰值　':'')+timeLabel;
  const list=todayBins.filter(b=>b.t===t).sort((a,b)=>a.agentId-b.agentId);
  find('#detail').innerHTML=`<strong>${amount(totals[t],metric)}</strong><small>${metrics[metric].name}</small>`+
    list.map(b=>`<a href="dark.html#session/${b.session}" title="${agents[b.agentId].name} · ${sessions[b.session].title}">
      ${symbol(b.agentId)}<span>${b.project}</span><b>${amount(b[metrics[metric].key],metric)}</b><i>↗</i></a>`).join('');
}
function seek(event){
  const v=(event.clientX-chart.getBoundingClientRect().left-left)/width;
  const t=Math.min(59,Math.max(0,Math.round(59*v)));
  if(t!==slot) inspect(t);
}
function pin(flag) {
  pinned=flag;
  find('#lock-note').textContent=flag?'已固定 · 再点解锁':'点图固定时刻';
}
chart.onpointermove=e=>{if(!pinned && (e.pointerType==='mouse'||e.buttons))seek(e)};
chart.onclick=e=>{
  const before=slot;
  seek(e);
  pin(!pinned || slot!==before);
};
chart.onkeydown=e=>{
  if (e.key==='Escape') {pin(false);return}
  if (e.key==='Enter') {pin(!pinned);return}
  const target={ArrowLeft:slot-1,ArrowRight:slot+1,Home:0,End:59}[e.key];
  if(typeof target==='number'){e.preventDefault();pin(true);inspect(Math.max(0,Math.min(59,target)))}
};
find('#reset').onclick=()=>{pin(false);inspect(peak)};
render();
new ResizeObserver(plot).observe(chart);
