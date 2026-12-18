import {uiText} from "./locale.js";
// A binary split keeps each tile's area proportional to its count.
// Group the long tail explicitly so the ten largest days remain individually accessible.
export function dateMap({box,h,button,label},points,tokens,format,locate){
  const ranked=points.filter(p=>p.value>0).sort((a,b)=>b.value-a.value||b.day.localeCompare(a.day));
  if(!ranked.length)return box("coverageNote",uiText("所选时段没有正值记录。"));
  const sum=rows=>rows.reduce((n,p)=>n+p.value,0);
  const total=sum(ranked),share=n=>(n/total*100).toFixed(1)+"%";
  const unit=tokens?" Token":uiText(" 条");
  const tiles=ranked.slice(0,10);
  if(ranked.length>10)tiles.push({value:sum(ranked.slice(10))});
  const frame=box("areaFrame"),list=box("areaList"),reading=h("output","areaReading");
  const title=p=>p.day?p.day.slice(5).replace("-","."):uiText("其余 ")+(ranked.length-10)+uiText(" 天");
  const elements=new Map();
  function preview(p){
    for(const [point,els] of elements)for(const el of els)el.classList.toggle("isReading",point===p);
    reading.textContent=(p.day||title(p))+"   ·   "+p.value.toLocaleString("zh-CN")+unit+"   ·   "+share(p.value);
  }
  function mark(el,p){
    if(!elements.has(p))elements.set(p,[]);
    elements.get(p).push(el);
    el.onmouseenter=el.onfocus=()=>preview(p);
    return el;
  }
  function open(p){locate(p.day,tokens?"tokens":"sessions");}
  for(const [i,p] of tiles.entries()){
    const meter=h("i");meter.style.width=100*p.value/tiles[0].value+"%";
    const row=button([h("small","",String(i+1).padStart(2,"0")),h("time","",title(p)),box("areaMeter",meter),h("b","",format(p.value))],()=>open(p),"areaRank");
    if(p.day)list.append(mark(row,p));
    const tile=p.day?button([],()=>open(p),"areaTile"):box("areaTile remainder");
    tile.style.setProperty("--weight",Math.max(14,100-i*10)+"%");
    tile.append(h("time","",title(p)),h("strong","",share(p.value)));
    tile.title=(p.day||title(p))+" · "+format(p.value)+unit;
    tile.setAttribute("aria-label",tile.title);
    frame.append(mark(tile,p));
  }
  function split(rows,x,y,w,height){
    if(rows.length===1){
      const tile=elements.get(rows[0]).at(-1);
      Object.assign(tile.style,{left:x+"%",top:y+"%",width:w+"%",height:height+"%"});
      return;
    }
    const amount=sum(rows);
    let count=1,part=rows[0].value;
    while(count<rows.length-1&&Math.abs(part+rows[count].value-amount/2)<Math.abs(part-amount/2))part+=rows[count++].value;
    const r=part/amount,a=rows.slice(0,count),b=rows.slice(count);
    if(w*2>height){
      split(a,x,y,w*r,height);split(b,x+w*r,y,w*(1-r),height);
    }else{
      split(a,x,y,w,height*r);split(b,x,y+height*r,w,height*(1-r));
    }
  }
  split([...tiles].sort((a,b)=>b.value-a.value),0,0,100,100);
  const n=Math.min(3,ranked.length);
  const panel=box("areaPanel",box("line areaIntro",h("strong","", uiText("最高的 ")+n+uiText(" 天占 ")+share(sum(ranked.slice(0,n)))),reading),
    box("areaBody",frame,box("areaRanks",box("line",h("strong","",uiText("日期排行")),label(tokens?uiText("累计 Token"):uiText("新增会话"))),list)),
    box("line",label(uiText("面积代表占比 · 点击日期在日历中核对")),label(uiText("区间已知总量 ")+format(total)+unit)));
  panel.dataset.metric=tokens?"tokens":"sessions";
  preview(ranked[0]);
  return panel;
}
