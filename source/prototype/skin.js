// Set the scheme before the first paint. Shadow roots inherit the palette.
(() => {
  const key = "pd.skin";
  const root = document.documentElement;
  function apply(value) {
    root.dataset.skin = value === "dark" ? "dark" : "apollo";
    const view = document.getElementById("teamView");
    if (view) view.dataset.skin = root.dataset.skin;
    for (const choice of document.querySelectorAll("#skin [data-theme]")) {
      choice.setAttribute("aria-pressed", String(choice.dataset.theme === root.dataset.skin));
    }
  }
  function restore() {
    try { apply(localStorage.getItem(key)); }
    catch { apply(root.dataset.skin); }
  }
  restore();
  addEventListener("DOMContentLoaded", () => {
    const picker = document.getElementById("skin");
    apply(root.dataset.skin);
    picker.addEventListener("click", event => {
      const choice = event.target.closest("button[data-theme]");
      if (!choice) return;
      apply(choice.dataset.theme);
      try { localStorage.setItem(key, root.dataset.skin); }
      catch { picker.title = root.lang==="en"?"Storage unavailable. This theme applies to this page only.":"本机存储不可用，仅本页生效"; }
    });
  });
  addEventListener("storage", event => {
    if (event.key === key || event.key === null) restore();
  });
  addEventListener("pageshow", event => { if (event.persisted) restore(); });
})();

// Only the two horizontal hairlines catch the light. There is no fill over the controls.
(() => {
  const motion=matchMedia("(prefers-reduced-motion: no-preference)");
  const rim=document.createElement("span");
  rim.setAttribute("aria-hidden","true");
  rim.style.cssText="position:absolute;pointer-events:none;inset:-1px;overflow:hidden;border-radius:inherit;corner-shape:inherit";
  const light=document.createElement("span");
  light.className="silverLight";
  light.style.cssText=`position:absolute;pointer-events:none;inset:0 auto 0 0;width:clamp(170px,50%,420px);
    background:var(--silver-glint) top/100% 1px no-repeat,var(--silver-glint) bottom/100% 1px no-repeat;
    opacity:0;transition:transform 260ms cubic-bezier(.16,.8,.28,1),opacity 170ms ease`;
  rim.append(light);
  let frame,area,x,y;
  light.addEventListener("transitionend",event=>{
    if(!area&&event.propertyName==="opacity")rim.remove();
  });
  function stop(){
    cancelAnimationFrame(frame);
    frame=null;
    if(!area)return;
    area.removeEventListener("pointermove",move);
    area.removeEventListener("pointerleave",stop);
    area=null;
    if(!motion.matches||!rim.isConnected||document.documentElement.dataset.skin!=="apollo")rim.remove();
    light.style.opacity="0";
  }
  function paint(){
    frame=null;
    if(!area?.isConnected)return stop();
    const r=area.getBoundingClientRect();
    const tilt=Math.max(-1,Math.min(1,2*(y-r.top)/r.height-1));
    light.style.transform="translate3d(calc("+(x-r.left)+"px - 50%),0,0) skewX("+(tilt*16)+"deg)";
    light.style.opacity="1";
  }
  function move(e){
    x=e.clientX;y=e.clientY;
    frame??=requestAnimationFrame(paint);
  }
  document.addEventListener("pointerover",event=>{
    if(!motion.matches||document.documentElement.dataset.skin!=="apollo"||event.pointerType==="touch")return;
    const target=event.composedPath().find(el=>el.hasAttribute?.("data-metal"));
    if(!target||target===area)return;
    stop();
    area=target;
    area.append(rim);
    area.addEventListener("pointermove",move,{passive:true});
    area.addEventListener("pointerleave",stop);
    move(event);
  },{passive:true});
  motion.addEventListener("change",stop);
  window.addEventListener("blur",stop);
  window.addEventListener("pd:leavingBoard",stop);
  window.addEventListener("popstate",stop);
  new MutationObserver(stop).observe(document.documentElement,{attributes:true,attributeFilter:["data-skin"]});
})();
