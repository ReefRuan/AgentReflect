const el=selector=>document.querySelector(selector);
function engrave(columns,rows, surface){
  const ground=el('#ground'), plate=el('#engraving');
  const W=ground.clientWidth,H=ground.clientHeight;
  // The dark theme hides this layer. Wait for a measurable surface before computing stops.
  if(!W||!H)return;
  const panel=plate.getBoundingClientRect(), plotBox=surface.getBoundingClientRect();
  const snap=v=>Math.floor(v)+.5;
  const X=columns.map(c=>c+plotBox.left);
  const dx=columns[1]-columns[0],dy=rows[1]-rows[0];
  const wide=W>800;
  // Apollo uses the top row pitch on both axes, independent of board height.
  const apollo=document.documentElement.dataset.skin==='apollo';
  const square=wide && apollo;
  const pitch=square?dx:dy;
  // 以十字为中心向外留白，标记之间没有贯通的线段。
  function mark(x,y,axes){
    const cx=snap(x),cy=snap(y);
    const arms=`M${cx-3.5} ${cy}h7M${cx} ${cy-3.5}v7`;
    const dotted=document.body.dataset.spacing==='dots';
    let guides='';
    for(const sign of [-1,1]){
      if(axes.includes('x')) guides+=`M${cx+sign*9} ${cy}h${sign*(dotted?dx/2-13:6)}`;
      if(axes.includes('y') && pitch>42) guides+=`M${cx} ${cy+sign*9}v${sign*(dotted?pitch/2-13:square?6:4)}`;
    }
    return `<path class="cross" d="${arms}"/><path class="guides" d="${guides}"/>`;
  }
  const firstSideY=(plotBox.top+scrollY+(square?0:rows[0]))%pitch;
  const footer=el('footer').getBoundingClientRect();
  const fadeStart=footer.top+scrollY,fadeEnd=footer.bottom+scrollY;
  // 窄边只保留一行对齐的记号，避免视口刚好切掉半个十字。
  const margin=panel.left, inset=panel.top+scrollY;
  let outside='';
  if(inset>=28) outside+=X.map(x=>mark(x,inset/2,'x')).join('');
  if(margin>=28){
    const count=square?Math.max(1,Math.round(margin/dx)):Math.ceil(margin/dx);
    for(let i=0;i<count;i++){
      const offset=square?margin/2+(i-(count-1)/2)*dx:margin*(i+.5)/count;
      for(let y=firstSideY;y<H-12;y+=pitch){
        if(y<12) continue;
        outside+=mark(offset,y,'y')+mark(W-offset,y,'y');
      }
    }
  }
  for(let y=fadeEnd+pitch/2;y<H-12;y+=pitch){
    outside+=X.map(x=>mark(x,y,'xy')).join('');
  }
  // 等距细线只从两个对角探出，给面板边缘留出一层浅影。
  const contours=Array.from({length:30},(_,i)=>{
    const d=i*5;
    // Extend along the final tangent so the viewport clips both mirrored edges.
    return `M-5 ${220-d}C90 ${210-d} 78 ${113-d} 207 ${125-d}S359 ${24-d} 506 ${5-d}l147 -19`;
  }).join('');
  ground.innerHTML=`<defs>
    <linearGradient id="cross-silver" gradientUnits="userSpaceOnUse" x2="23" y2="13" spreadMethod="repeat">
      <stop stop-color="#87929c"/>
      <stop offset=".26" stop-color="#b9c2cb"/>
      <stop offset=".39" stop-color="#788692"/>
      <stop offset=".49" stop-color="#fff"/>
      <stop offset=".55" stop-color="#f8fdff"/>
      <stop offset=".68" stop-color="#939eaa"/>
      <stop offset=".86" stop-color="#bdc6cd"/>
      <stop offset="1" stop-color="#87929c"/>
    </linearGradient>
    <linearGradient id="reading-band" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="0" y2="${H}">
      <stop offset="${(fadeStart-18)/H}" stop-color="white"/>
      <stop offset="${fadeStart/H}" stop-color="#222"/>
      <stop offset="${fadeEnd/H}" stop-color="#222"/>
      <stop offset="${Math.min(1,(fadeEnd+22)/H)}" stop-color="white"/>
    </linearGradient>
    <mask id="quiet"><rect width="100%" height="100%" fill="url(#reading-band)"/></mask>
    <path id="contours" d="${contours}"/>
  </defs>
  <g mask="url(#quiet)">
  <g stroke="#777e6e" stroke-width=".65" fill="none" opacity=".27">
    <use href="#contours" transform="translate(${W} 0) scale(-1 1)"/>
    <use href="#contours" transform="translate(0 ${H}) scale(1 -1)" opacity="${wide?1:.64}"/>
  </g>
  <g class="registration">${outside}</g></g>`;
  reflectScroll();
  // Apollo keeps the registration marks on the exposed backplate only.
  if(apollo){
    plate.replaceChildren();
    return;
  }
  const rail=[el('header').getBoundingClientRect().bottom-1,plotBox.bottom];
  const jointMarks=rail.map(y=>X.map(x=>mark(x-panel.left,y-panel.top,'x')).join('')).join('');
  const edge=wide?22:10;
  let sides='', graduations='';
  if(W>650){
    for(const [x,dir] of [[edge,1],[panel.width-edge,-1]]){
      rows.forEach(r=>{sides+=mark(x,plotBox.top-panel.top+r,'')});
      for(let step=-20;step<=20;step++){
        if(step%10===0)continue;
        const y=plotBox.top-panel.top+rows[1]+step*dy/10;
        graduations+=`M${snap(x)} ${snap(y)}h${dir*(step%5===0?6:2.5)}`;
      }
    }
  }
  plate.innerHTML=`<path d="${graduations}" stroke="#9a9c91" stroke-width=".75" opacity=".55"/>
    <g class="registration">${jointMarks}${sides}</g>`;
}
// Only the reflection moves, leaving the registration marks in place.
const reducedMotion=matchMedia('(prefers-reduced-motion: reduce)');
let reflectionFrame;
function reflectScroll(){
  reflectionFrame=null;
  const silver=el('#cross-silver');
  if(!silver)return;
  const shift=reducedMotion.matches?0:scrollY/8;
  silver.setAttribute('gradientTransform',`translate(${shift} ${shift*13/23})`);
}
function scheduleReflection(){
  reflectionFrame??=requestAnimationFrame(reflectScroll);
}
window.addEventListener('scroll',()=>{
  if(!reducedMotion.matches && document.documentElement.dataset.skin==='apollo')
    scheduleReflection();
},{passive:true});
reducedMotion.addEventListener('change',scheduleReflection);
new MutationObserver(drawField).observe(document.documentElement,{attributeFilter:['data-skin']});

function drawField(){
    const surface=document.querySelector('#teamView').shadowRoot?.querySelector('#chart') || document.querySelector('#teamView');
    const {width:w,height:h}=surface.getBoundingClientRect();
    if(w>0 && h>0) engrave(Array.from({length:7},(_,i)=>w*(i+1)/8),[h/4,h/2,h*3/4],surface);
}
function setSpacing(){
  const requested=location.hash.slice(1);
  document.body.dataset.spacing=['bare','dots','ticks'].includes(requested)?requested:'ticks';
}
setSpacing();
window.addEventListener('hashchange',()=>{setSpacing();drawField()});
const layoutObserver=new ResizeObserver(drawField);
layoutObserver.observe(el('main'));
layoutObserver.observe(document.body);
