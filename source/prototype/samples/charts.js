const motion = matchMedia('(prefers-reduced-motion: reduce)');
const easeOut = 'cubic-bezier(0.23, 1, 0.32, 1)';

function surface(canvas) {
  const ratio = Math.min(3, window.devicePixelRatio || 1);
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  canvas.width = Math.round(w * ratio);
  canvas.height = Math.round(h * ratio);
  const ctx = canvas.getContext('2d');
  ctx.scale(ratio, ratio);
  return {ctx, w, h};
}

function pathThrough(points) {
  let path = 'M' + points[0].join(' ');
  for (let i = 1; i < points.length; i++) {
    const [x, y] = points[i - 1];
    const [u, v] = points[i];
    const [beforeX, beforeY] = points[Math.max(0, i - 2)];
    const [afterX, afterY] = points[Math.min(points.length - 1, i + 1)];
    path += ' C' + [x + (u - beforeX) / 6, y + (v - beforeY) / 6,
      u - (afterX - x) / 6, v - (afterY - y) / 6, u, v].join(' ');
  }
  return path;
}

function area(ctx, points, baseline, color, mini = false) {
  const path = new Path2D(pathThrough(points));
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = mini ? 1.25 : 1.75;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.shadowColor = color + (mini ? '20' : '55');
  ctx.shadowBlur = mini ? 0 : 3;
  ctx.stroke(path);
  ctx.restore();
  const gradient = ctx.createLinearGradient(0, Math.min(...points.map(point => point[1])), 0, baseline);
  gradient.addColorStop(0, color + '24');
  gradient.addColorStop(0.55, color + '0b');
  gradient.addColorStop(1, color + '02');
  path.lineTo(points.at(-1)[0], baseline);
  path.lineTo(points[0][0], baseline);
  path.closePath();
  ctx.fillStyle = gradient;
  ctx.fill(path);
}

// 总览在各目录时间带的同一横轴上标记最高采样，标记文本随图宽收起。
function drawActivityPath(ctx,w,h,points,color,apex,label) {
  if (!w || !h) return;
  ctx.fillStyle = '#ffffff0d';
  for (let i=1;i<4;i++) ctx.fillRect(0,Math.round(h*i/4),w,1);
  area(ctx,points,h,color);
  if (apex < 0) return;
  const [x,y] = points[apex];
  ctx.fillStyle = color + '70';
  ctx.fillRect(Math.floor(x),y,1,h-y);
  ctx.beginPath();
  ctx.arc(x,y,3.5,0,Math.PI*2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = '#17191f';
  ctx.stroke();
  if (w<210) return;
  ctx.font = '12px Plex, sans-serif';
  ctx.fillStyle = '#cbd0dd';
  ctx.textAlign = 'center';
  const pad = ctx.measureText(label).width/2;
  ctx.fillText(label,Math.min(w-pad,Math.max(pad,x)),y-9);
}

function spark(canvas, values, color, bars = false) {
  const {ctx, w, h} = surface(canvas);
  const peak = Math.max(...values, 1);
  if (bars) {
    const spacing = w / Math.max(8,values.length);
    values.forEach((value, i) => {
      const height = value ? 2 + (h - 3) * value / peak : 0;
      ctx.fillStyle = color;
      ctx.globalAlpha = 0.28 + value / peak * 0.68;
      ctx.beginPath();
      ctx.roundRect(spacing * i, h - height, Math.max(1, spacing - 2), height, .5);
      ctx.fill();
    });
  } else {
    const points = values.map((v, i) => [i * w / (values.length - 1), h - 3 - v / peak * (h - 6)]);
    area(ctx, points, h, color, true);
  }
}

function ring(canvas, totals, focus) {
  const {ctx, w, h} = surface(canvas);
  const total = sum(totals, value => value);
  const radius = Math.min(w, h) * 0.5;
  if (radius < 24) return;
  ctx.translate(w / 2, h / 2);
  const turn = Math.PI * 2;
  const thickness = Math.min(10,radius * .107);
  const mid = radius - thickness / 2 - 7;
  // 每条弧的长度编码实际占比，内侧刻度只辅助估读。
  ctx.save();
  for (let i=0;i<100;i++) {
    ctx.strokeStyle = i%10 ? '#ffffff29' : '#ffffff85';
    ctx.beginPath();
    ctx.moveTo(0,-mid+thickness/2+5);
    ctx.lineTo(0,-mid+thickness/2+(i%10 ? 8 : 12));
    ctx.stroke();
    ctx.rotate(turn/100);
  }
  ctx.restore();
  let angle = -Math.PI / 2;
  const gap = totals.filter(Boolean).length > 1 ? 0.033 : 0;
  totals.forEach((count, i) => {
    if (!count) return;
    const length = count / total * turn;
    const pad = Math.min(gap, length * .18) / 2;
    ctx.beginPath();
    ctx.arc(0, 0, mid, angle + pad, angle + length - pad);
    ctx.strokeStyle = agents[i].color;
    ctx.globalAlpha = focus==null || i===focus ? 1 : 0.36;
    ctx.lineWidth = thickness;
    ctx.stroke();
    angle += length;
  });
}

function chartScale(high) {
  const scale = Math.max(1, 10 ** Math.floor(Math.log10(Math.max(high, 1) / 4)));
  return Math.max(4, Math.ceil(high / (4 * scale)) * scale * 4);
}

function plotGeometry(canvas) {
  const left = canvas.clientWidth < 500 ? 32 : 42;
  const width = canvas.clientWidth - left - 14;
  return {left, width, bottom: canvas.clientHeight - 29};
}

function renderPlot(canvas, data, focus = null) {
  const {ctx, w} = surface(canvas);
  const {series, labels, max, bars, metric, selection} = data;
  const {left, width, bottom} = plotGeometry(canvas);
  const length = labels.length;
  const dx = width / (bars ? length : length - 1);
  const x = i => left + (bars ? i + 0.5 : i) * dx;
  const y = value => bottom - (bottom - 12) * value / max;
  ctx.font = '12px Plex, sans-serif';
  ctx.fillStyle = '#9ea4af';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'right';
  ctx.lineWidth = 1;
  for (let n = 0; n <= 4; n++) {
    const value = max / 4 * n;
    const level = Math.round(y(value)) + 0.5;
    ctx.fillText(amount(value, metric).replace('.0K', 'K'), left - 10, level);
    ctx.setLineDash(n ? [2, 4] : []);
    ctx.strokeStyle = '#30333b';
    ctx.beginPath();
    ctx.moveTo(left, level);
    ctx.lineTo(left + width, level);
    ctx.stroke();
  }
  ctx.setLineDash([]);
  const ticks = Math.min(length - 1, w < 470 ? 3 : 6);
  for (let i = 0; i <= ticks; i++) {
    const index = data.days === 1 ? Math.min(length - 1, i * length / ticks) : Math.round(i * (length - 1) / ticks);
    const xx = x(index);
    ctx.textAlign = 'center';
    ctx.fillText(labels[index], Math.min(w - 18, xx), bottom + 20);
    ctx.fillStyle = '#23262e';
    ctx.fillRect(Math.round(xx) + 0.5, 12, 0.7, bottom - 12);
    ctx.fillStyle = '#9ea4af';
  }
  if (selection) {
    const lo = Math.max(left, x(selection[0]) - dx / 2);
    const hi = Math.min(left + width, x(selection[1]) + dx / 2);
    ctx.fillStyle = '#90b2ff16';
    ctx.fillRect(lo, 10, hi - lo, bottom - 10);
    ctx.strokeStyle = '#90b2ff71';
    ctx.strokeRect(lo, 10, hi - lo, bottom - 10);
  }
  if (bars) {
    const barWidth = Math.min(dx * 0.66, 32);
    for (let i = 0; i < length; i++) {
      let total = 0;
      series.forEach((values, agent) => {
        const from = y(total);
        total += values[i];
        const to = y(total);
        ctx.globalAlpha = data.highlight != null && data.highlight !== agent ? 0.2 : 1;
        ctx.fillStyle = agents[agent].color;
        ctx.fillRect(x(i) - barWidth / 2, to, barWidth, Math.max(0, from - to - 1));
      });
    }
  } else {
    series.forEach((values, agent) => {
      if (!values.some(Boolean)) return;
      ctx.globalAlpha = data.highlight != null && data.highlight !== agent ? 0.2 : 1;
      const points = values.map((value, i) => [x(i), y(value)]);
      area(ctx, points, bottom, agents[agent].color);
    });
  }
  ctx.globalAlpha = 1;
  if (focus != null) {
    ctx.strokeStyle = '#bdcbd982';
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(x(focus), 10);
    ctx.lineTo(x(focus), bottom);
    ctx.stroke();
  }
  canvas.parentNode.querySelectorAll('.signal').forEach((dot, agent) => {
    const values = series[agent];
    const i = focus ?? length - 1;
    dot.hidden = !values[i] || bars || (data.highlight != null && data.highlight !== agent);
    dot.style.left = x(i) + 'px';
    dot.style.top = y(values[i]) + 'px';
  });
}

function bindPlot(root, data, onSelect) {
  const canvas = root.querySelector('canvas');
  const tooltip = root.querySelector('.tooltip');
  const end = data.labels.length - 1;
  let start;
  let focus = null;
  const cursorIndex = event => {
    const {left, width} = plotGeometry(canvas);
    const t = (event.clientX - canvas.getBoundingClientRect().left - left) / width;
    return Math.max(0, Math.min(end, data.bars ? Math.floor(t * (end + 1)) : Math.round(t * end)));
  };
  function draw() {
    const selection = start == null ? data.selection : [Math.min(start, focus), Math.max(start, focus)];
    renderPlot(canvas, {...data, selection}, focus);
    root.classList.toggle('inspecting', focus != null);
    tooltip.hidden = focus == null;
    if (focus == null) return;
    const {left, width} = plotGeometry(canvas);
    const center = left + width * focus / end;
    const leftEdge = center > canvas.clientWidth / 2 ? center - 174 : center + 14;
    tooltip.style.left = Math.max(0, Math.min(leftEdge, canvas.clientWidth - 160)) + 'px';
    tooltip.innerHTML = '<strong>' + data.longLabels[focus] + '</strong>' +
      data.series.map((values, i) => values[focus] ?
        '<div><i style="background:' + agents[i].color + '"></i>' + agents[i].name +
        '<b>' + amount(values[focus], data.metric) + '</b></div>' : '').join('');
  }
  canvas.onpointerdown = event => {
    if (event.button !== 0) return;
    canvas.setPointerCapture(event.pointerId);
    focus = start = cursorIndex(event);
    draw();
  };
  canvas.onpointermove = event => {
    if (start == null && event.pointerType === 'touch') return;
    const next = cursorIndex(event);
    if (next !== focus) {
      focus = next;
      draw();
    }
  };
  canvas.onpointerup = event => {
    if (start == null) return;
    const next = cursorIndex(event);
    const selected = [Math.min(start, next), Math.max(start, next)];
    start = undefined;
    onSelect(data.selection?.[0] === selected[0] && data.selection[1] === selected[1] ? null : selected);
  };
  canvas.onpointercancel = () => {
    start = undefined;
    focus = null;
    draw();
  };
  canvas.onpointerleave = canvas.onblur = () => {
    if (start != null) return;
    focus = null;
    draw();
  };
  canvas.onkeydown = event => {
    if (event.key === 'Enter') return onSelect([focus ?? end, focus ?? end]);
    if (event.key === 'Escape') return onSelect(null);
    if (!['ArrowRight', 'ArrowLeft'].includes(event.key)) return;
    event.preventDefault();
    focus = Math.max(0, Math.min(end, (focus ?? end) + (event.key === 'ArrowRight' ? 1 : -1)));
    draw();
  };
  draw();
  return draw;
}

// 每次回放更新，只点亮新增采样对应的那条轨迹。
function traceArrival(root, data, index) {
  if (motion.matches || data.bars || root.classList.contains('inspecting')) return;
  const values = data.series[index];
  const {left, width, bottom} = plotGeometry(root.querySelector('canvas'));
  const points = values.map((v, i) => [left + width * i / (values.length - 1), bottom - v * (bottom - 12) / data.max]);
  const spark = document.createElement('span');
  spark.className = 'glint';
  spark.style.color = agents[index].color;
  const portion = Math.max(1, Math.round(values.length / 8));
  spark.style.offsetPath = `path("${pathThrough(points.slice(-portion - 1))}")`;
  root.append(spark);
  spark.animate([
    {offsetDistance:'0%', opacity:0}, {offsetDistance:'18%', opacity:1, offset:.18},
    {offsetDistance:'84%', opacity:1, offset:.84}, {offsetDistance:'100%', opacity:0}
  ], 850).onfinish = () => spark.remove();
}
