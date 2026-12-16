const app = document.querySelector("#app");
const badge = document.querySelector("#scan-state");
const notice = document.querySelector("#notice");
const labels = {user: "用户", assistant: "Agent", tool_input: "工具调用", tool_output: "工具结果",
  reasoning: "可读推理摘要", compaction: "上下文压缩", milestone: "阶段事件",
  context: "上下文记录", usage: "用量"};
const fmt = new Intl.DateTimeFormat("zh-CN", {dateStyle: "medium", timeStyle: "short"});
const listTime = new Intl.DateTimeFormat("zh-CN", {year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23"});
const clock = new Intl.DateTimeFormat("zh-CN", {hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false});
let generation = 0;
let pageController;
let meta;
let lastStatus;
let toastTimer;
let currentRoute;
const viewPositions = new Map();
const directoryPreferences = new Map();
const chartPreferences = new Map();

function el(tag, attrs = {}, ...children) {
  const made = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null) continue;
    if (key === "class") made.className = value;
    else if (key.startsWith("on")) made.addEventListener(key.slice(2), value);
    else made.setAttribute(key, value);
  }
  for (const child of children.flat(Infinity)) {
    if (child != null) made.append(child);
  }
  return made;
}
const button = (title, onclick, classes = "button") => el("button", {type: "button", class: classes, onclick}, title);
const text = (tag, value, classes) => el(tag, {class: classes}, value);
const link = (title, href, classes) => el("a", {href, class: classes}, title);
const pill = (title, tone = "") => text("span", title, "pill " + tone);
const time = (value, format = fmt) => value ? format.format(new Date(value)) : "未知";
const recordTime = (value, prefix = "") => el("time",
  {datetime: value, title: time(value)}, prefix + time(value, listTime));
const prettyAgent = id => meta?.agents.find(item => item.id === id)?.name || id;
const newParams = values => new URLSearchParams(Object.entries(values).filter(([, value]) => value != null));
const to = (view, values = {}) => "#" + view + (Object.keys(values).length ? "?" + newParams(values) : "");
const scope = p => Object.fromEntries(["agent", "workspace", "day"].filter(key => p.has(key)).map(key => [key, p.get(key)]));
const apiPath = (path, query = {}) => "/api/" + path + (Object.keys(query).length ? "?" + newParams(query) : "");
const rowPath = (key, suffix = "") => "sessions/" + key + suffix;

async function api(path, query = {}, options = {}) {
  const response = await fetch(apiPath(path, query), options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "请求失败（" + response.status + "）");
  return data;
}

function flash(message) {
  notice.textContent = message;
  notice.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { notice.hidden = true; }, 2600);
}

function route() {
  const [view, query] = (location.hash.slice(1) || "observe").split("?", 2);
  return {view, p: new URLSearchParams(query)};
}

function heading(title, description, right) {
  return el("header", {class: "page-heading"}, el("div", {}, text("h1", title),
    description ? text("p", description, "muted") : null), right);
}
function blank(title, note, action) {
  return el("div", {class: "blank"}, text("strong", title), note ? text("p", note, "muted") : null, action);
}
function errorBlock(error) {
  return blank("暂时无法读取", error.message);
}

async function status(signal) {
  const data = await api("status", {}, {signal});
  if (signal?.aborted) return data;
  meta = data;
  document.dispatchEvent(new CustomEvent("dashboard-status", {detail: data}));
  badge.replaceChildren(el("i", {"aria-hidden": "true"}), document.createTextNode(
    data.scanning ? "扫描中" : data.observedAt ? "本机数据" : "等待扫描"));
  badge.classList.toggle("busy", data.scanning);
  badge.title = data.observedAt ? "最近扫描 " + time(data.observedAt) : "尚未完成首次扫描";
  const finished = data.observedAt && data.observedAt !== lastStatus;
  lastStatus = data.observedAt;
  if (finished && signal === undefined && ["observe", "sources"].includes(currentRoute?.view)
      && app.dataset.waiting === "yes") navigate();
  return data;
}

function workspaceName(path) {
  return path ? path.split(/[\\/]/).filter(Boolean).slice(-2).join("/") || path : "目录未提供";
}

function sessionLink(row, back = location.hash, evidence, mode) {
  return to("session", {id: row.key, back, line: evidence?.line,
    stamp: evidence?.stamp, mode, label: evidence?.label, kind: evidence?.kind});
}

const reflectionStates = {queued: "排队中", running: "进行中", completed: "已完成", failed: "失败"};
const reflectionKinds = {machine: "本机观测", board: "Agent 看板", sessions: "会话表", date: "单日",
  dates: "日期看板", processes: "系统进程", session: "会话", range: "时间选区"};
const reflectionBusy = run => run && ["queued", "running"].includes(run.state);
const reflectionStatus = run => pill(reflectionStates[run.state] || run.state,
  run.state === "failed" ? "amber" : run.state === "completed" ? "complete" : "pending");
const reflectionLink = run => to("reflection", {run: run.id});
const reflectionPost = (action, payload, signal) => api("reflections/" + action, {}, {
  method: "POST", signal, headers: {"X-Project-Dashboard": "local", "Content-Type": "application/json"},
  body: JSON.stringify(payload),
});
const boardTarget = (kind, state, title, section, changes = {}) =>
  ({kind, title, scope: {...state, ...changes}, href: boardLink(state, section, changes)});
const sessionTarget = (row, range) => ({
  kind: range ? "range" : "session", session: row.key,
  title: range ? row.title + " · 时间选区" : row.title,
  href: to("session", {id: row.key, rangeStart: range?.start, rangeEnd: range?.end}), ...range
});

function reflectionScope(target) {
  const state = target.selector || target.scope;
  if (!state) return "";
  const dirs = selectedDirectories(state);
  return [state.agent ? prettyAgent(state.agent) : null,
    dirs.length === 1 ? displayPath(dirs[0]) : dirs.length ? dirs.length + " 个目录" : null,
    state.startedDay || state.day || (state.from || state.until ? (state.from || "不限") + " — " + (state.until || "不限") : null),
    state.start ? time(state.start) + " — " + time(state.end) : null,
    state.record ? sortLabel(recordChoices, state.record) : null,
    state.content ? sortLabel(contentChoices, state.content) : null, state.model
  ].filter(Boolean).join(" · ");
}

let reflectionDialog;
function openReflection(target) {
  if (reflectionDialog?.open) reflectionDialog.close();
  const controller = new AbortController();
  const {signal} = controller;
  const content = el("div", {}, blank("正在读取反射记录"));
  const dialog = el("dialog", {class: "panel reflection-dialog", "aria-labelledby": "reflection-dialog-title"},
    el("div", {class: "section-head"}, el("h2", {id: "reflection-dialog-title"}, target.title),
      el("div", {class: "right"}, button("关闭", () => dialog.close()))), content);
  reflectionDialog = dialog;
  document.body.append(dialog);
  dialog.addEventListener("close", () => { controller.abort(); dialog.remove(); }, {once: true});
  dialog.showModal();
  dialog.addEventListener("click", event => {
    const targetLink = event.target.closest("a");
    if (targetLink && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) dialog.close();
  });

  async function render() {
    const data = await reflectionPost("lookup", {target}, signal);
    if (signal.aborted) return;
    const latest = data.runs[0];
    const saved = Boolean(data.target?.favorite);
    const favorite = button(saved ? "取消收藏" : "收藏对象", async () => {
      favorite.disabled = true;
      try { await reflectionPost("favorite", {target, enabled: !saved}, signal); await render(); }
      catch (error) { if (!signal.aborted) flash(error.message); }
      finally { favorite.disabled = false; }
    });
    const run = button(latest ? "重新反射" : "发起反射", async () => {
      run.disabled = true;
      try {
        const response = await reflectionPost("run", {target, repeat: Boolean(latest)}, signal);
        if (!signal.aborted) {
          await render();
          flash(response.reused ? "已找到本次反射，可查看进度" : "反射已提交，可继续浏览");
        }
      } catch (error) { if (!signal.aborted) flash(error.message); }
      finally { run.disabled = false; }
    }, "button primary");
    run.disabled = reflectionBusy(latest);
    content.replaceChildren(el("div", {class: "reflection-dialog-body"},
      el("div", {class: "inline wrap"}, pill(reflectionKinds[target.kind]), pill("从记录反射"),
        latest ? reflectionStatus(latest) : null),
      reflectionScope(target) ? text("p", reflectionScope(target), "muted path") : null,
      latest ? text("p", reflectionBusy(latest) ? "这次反射已提交，可在反射页查看进度。" :
        "此对象已有反射记录，可以直接查看或重新运行。", "muted") :
        text("p", "后台分析当前数据，结果保存在反射页。", "muted"),
      el("div", {class: "inline wrap"}, latest ? link("查看上次反射", reflectionLink(latest), "button") : null, run, favorite),
      data.runs.length ? el("ul", {class: "reflection-recent"}, data.runs.map(item => el("li", {},
        link(time(item.created), reflectionLink(item)), reflectionStatus(item)))) : null,
      data.target ? link("查看对象的反射记录", to("reflection", {target: data.target.key})) : null));
  }
  render().catch(error => { if (!signal.aborted) content.replaceChildren(errorBlock(error)); });
}

function reflectButton(target, label = "反射 / 收藏") {
  return button(label, () => openReflection(target), "button quiet");
}

function showReflectionResult(data) {
  if (data.kind === "session" || data.kind === "range") {
    const evidence = [data.firstRequest, data.latestAnswer, ...data.recent].filter(Boolean);
    return el("div", {class: "reflection-result"},
      data.range.start ? text("p", time(data.range.start) + " — " + time(data.range.end), "muted") : null,
      el("div", {class: "inline wrap"},
        Object.entries(data.counts).map(([kind, n]) => pill((labels[kind] || kind) + " " + count(n))),
        data.partial ? pill("部分覆盖", "amber") : null),
      data.tools.length ? text("p", "常用工具 " + data.tools.map(([name, n]) => name + " × " + count(n)).join("、")) : null,
      evidence.length ? el("ul", {class: "reflection-evidence"}, evidence.map(event => el("li", {},
        link((event.label || labels[event.kind]) + " · 原始行 " + event.line,
          sessionLink(data.session, location.hash, event, "focus")),
        text("p", event.text || "无文本预览", "event-text")))) : blank("当前范围没有可摘要的记录"));
  }
  if (data.kind === "processes") {
    return runtimePanel(data, data.agent);
  }
  const stats = data.statistics;
  return el("div", {class: "reflection-result"},
    el("div", {class: "inline wrap"}, pill(count(data.total) + " 条匹配来源"), pill(data.dates.length + " 个开始日期"),
      pill("完整读取 " + stats.read + " / " + data.total),
      data.skipped || data.sourceGaps.length || stats.read < data.total ? pill("部分覆盖", "amber") : null),
    el("div", {class: "inline wrap"},
      pill("工具调用 " + (stats.read ? count(stats.tools) : "未知")),
      pill("已记录 Token " + (stats.tokensKnown ? count(stats.tokens) : "未知")),
      pill("明确工具失败 " + (stats.read ? count(stats.failures) : "未知"))),
    data.rows.length ? el("ul", {class: "reflection-evidence"}, data.rows.map(row =>
      el("li", {}, link(row.title, sessionLink(row)), text("span", " · " + displayPath(row.cwd), "muted path")))) : null);
}

function reflectionPage(p, signal) {
  const runId = p.get("run");
  const targetKey = p.get("target");
  const body = el("div", {}, blank("正在读取反射"));
  const feedback = el("div", {class: "reflection-feedback", role: "status"});
  let displayed = false;
  let runStatus;
  const listLink = link("全部反射", to("reflection"), "button");
  const page = el("div", {class: "page reflection-page"}, heading("反射", "查看后台执行进度、结果和收藏。", runId || targetKey ? listLink : null), feedback, body);
  let cursor = null;
  let timer;
  let requesting = false;
  let historyDepth = 0;
  signal.addEventListener("abort", () => clearTimeout(timer), {once: true});

  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(load, 1400);
  };
  const repeatRun = (item, label) => button(label, async event => {
    const trigger = event.currentTarget;
    trigger.disabled = true;
    try {
      const {run} = await reflectionPost("run", {target: exportReflectionTarget(item.object), repeat: true}, signal);
      if (!signal.aborted) location.hash = reflectionLink(run);
    } catch (error) { if (!signal.aborted) flash(error.message); }
    finally { trigger.disabled = false; }
  });
  const bookmarkRun = item => button(item.favorite ? "取消收藏这次结果" : "收藏这次结果", async event => {
    const trigger = event.currentTarget;
    trigger.disabled = true;
    try {
      await reflectionPost("save-run", {run: item.id, enabled: !item.favorite}, signal);
      await loadRun();
    } catch (error) { if (!signal.aborted) flash(error.message); }
    finally { trigger.disabled = false; }
  });
  async function loadRun() {
    const item = await api("reflections/" + runId, {}, {signal});
    if (signal.aborted) return;
    if (runStatus === item.state && reflectionBusy(item)) {
      schedule();
      return;
    }
    runStatus = item.state;
    body.replaceChildren(capabilitySection(item.object.title,
      el("div", {class: "reflection-result reflection-run-meta"},
        el("div", {class: "inline wrap"}, pill(reflectionKinds[item.object.kind]), reflectionStatus(item),
          pill("从记录反射"), text("span", "发起于 " + time(item.created), "muted"),
          item.finished ? text("span", "结束于 " + time(item.finished), "muted") : null),
        reflectionScope(item.object) ? text("p", reflectionScope(item.object), "muted path") : null,
        el("div", {class: "inline wrap"}, link("打开观测来源", item.object.href, "button"),
          item.result ? bookmarkRun(item) : null,
          link("同一对象的全部记录", to("reflection", {target: item.target}), "button"),
          reflectionBusy(item) ? null : repeatRun(item, item.state === "failed" ? "重试" : "重新反射")),
        item.error ? text("p", item.error, "banner amber") : null),
      item.result ? showReflectionResult(item.result) :
        reflectionBusy(item) ? blank("正在等待后台结果", "可以离开此页，稍后从反射历史返回。") : null));
    if (reflectionBusy(item)) schedule();
  }
  function runRow(item, action = "打开记录") {
    return el("article", {class: "reflection-history-row"},
      el("div", {}, link(item.object.title, reflectionLink(item), "reflection-title"),
        text("p", [reflectionKinds[item.object.kind], reflectionScope(item.object), time(item.created)].filter(Boolean).join(" · "), "muted path")),
      reflectionStatus(item), link(action, reflectionLink(item), "button"));
  }

  async function loadList(offset) {
    const data = await api("reflections", {target: targetKey, offset}, {signal});
    if (signal.aborted) return;
    const items = data.runs.map(item => runRow(item));
    if (offset) {
      body.querySelector(".reflection-history").append(...items);
    } else {
      const history = capabilitySection("执行记录",
        el("div", {class: "reflection-history"}, items.length ? items : blank("还没有反射记录",
          "从观测范围或会话发起反射，这里会显示进度和结果。")),
        el("div", {class: "panel-actions"}, more));
      const bookmarks = targetKey ? null : el("aside", {class: "reflection-bookmarks", "aria-label": "收藏"},
        capabilitySection("收藏对象", data.favorites.length ? data.favorites.map(item =>
          el("article", {class: "bookmark-row"},
            link(item.title, item.href, "reflection-title"), text("small", reflectionKinds[item.kind], "muted"),
            el("div", {class: "inline wrap"}, link("记录", to("reflection", {target: item.key}), "button"),
              reflectButton(exportReflectionTarget(item), "管理收藏")))) : blank("还没有收藏对象")),
        capabilitySection("收藏结果", data.savedRuns.length ? data.savedRuns.map(item =>
          el("article", {class: "bookmark-row"}, link(item.object.title, reflectionLink(item), "reflection-title"),
            text("small", time(item.created), "muted"))) : blank("还没有收藏结果")));
      body.replaceChildren(targetKey && data.target ? capabilitySection("当前对象",
        capability(data.target.title, data.target.favorite ? "已收藏" : reflectionKinds[data.target.kind],
          reflectionScope(data.target) || "反射来源", reflectButton(exportReflectionTarget(data.target)))) : "",
        el("div", {class: bookmarks ? "reflection-columns" : ""}, history, bookmarks));
    }
    cursor = data.next;
    if (offset) historyDepth = offset;
    more.hidden = cursor == null;
    if (!historyDepth && data.runs.some(reflectionBusy)) schedule();
  }
  const more = button("加载更多", () => { if (cursor != null) load(cursor); });
  async function load(offset = 0) {
    if (requesting || signal.aborted) return;
    requesting = true;
    const focus = document.activeElement;
    const href = focus?.matches("a[href]") && body.contains(focus) ? focus.getAttribute("href") : null;
    more.disabled = true;
    try {
      if (runId) await loadRun(); else await loadList(offset);
      if (signal.aborted) return;
      displayed = true;
      feedback.replaceChildren();
      if (href && !focus.isConnected && document.activeElement === document.body) {
        Array.from(body.querySelectorAll("a[href]")).find(anchor => anchor.getAttribute("href") === href)
          ?.focus({preventScroll: true});
      }
    } catch (error) {
      if (!signal.aborted) {
        const retry = blank(displayed ? "反射记录未能刷新" : "暂时无法读取反射", error.message,
          button("重新加载", () => load(offset)));
        if (displayed) feedback.replaceChildren(retry);
        else body.replaceChildren(retry);
      }
    } finally {
      requesting = false;
      more.disabled = false;
    }
  }
  load();
  return page;
}

function exportReflectionTarget(target) {
  const {kind, title, href, selector} = target;
  return kind === "session" || kind === "range" ? {kind, title, href, ...selector} : {kind, title, href, scope: selector};
}

function runtimePanel(runtime, agent, action = null) {
  const installs = runtime.installations.filter(item => !agent || agent === item.agent);
  const received = runtime.state === "observed";
  const title = el("div", {class: "section-head"}, text("h2", "当前进程"),
    pill(received ? "当前快照 · " + runtime.instances.length + " 个进程" : "快照不可用", received ? "" : "amber"), action);
  const processes = runtime.instances.map(item =>
    el("div", {class: "process-detail"},
      text("strong", item.name),
      el("dl", {}, [
        ["PID", String(item.pid)], ["父进程 PID", item.parentPid == null ? "未知" : String(item.parentPid)],
        ["工作目录", displayPath(item.cwd)],
        ["存活时长", item.elapsedSeconds == null ? "未知" : Math.floor(item.elapsedSeconds / 60) + " 分 " + item.elapsedSeconds % 60 + " 秒"]
      ].map(([label, value]) => [text("dt", label), text("dd", value, "path number")]))));
  return el("section", {class: "panel board-section", id: "agent-runtime"}, title,
    processes.length ? el("div", {class: "process-details"}, processes) :
      blank(received ? "当前范围未识别到匹配的进程" : "当前没有可用的进程快照"),
    el("div", {class: "board-section-footer"},
      text("p", "观测于 " + time(runtime.observedAt) + " · 识别来源 " + (runtime.method || "未知") +
        (received ? " · 该 Agent 有 " + runtime.unknownDirectories + " 个进程的工作目录未知" : ""), "muted"),
      text("p", "进程快照仅应用工作目录条件。会话运行状态单独判断。", "muted"),
      ...installs.map(item => text("p", prettyAgent(item.agent) + " PATH 安装：" +
        (item.paths.join(" · ") || "未找到"), "muted path"))));
}

function activityChart({title, basis, series, href, partial, selectedDate, preferenceKey}) {
  const figure = el("section", {class: "activity-chart", "aria-label": title});
  const range = text("p", "", "chart-range");
  const amount = el("div", {class: "chart-amount"});
  const legend = el("div", {class: "chart-legend"});
  const inspector = el("div", {class: "chart-inspect"});
  const plot = el("div", {class: "chart-area"});
  const seriesTabs = el("div", {class: "chart-options", role: "group", "aria-label": "Agent 范围"});
  const dateTabs = el("div", {class: "chart-options", role: "group", "aria-label": "图表时间范围"});
  const preference = chartPreferences.get(preferenceKey);
  let active = preference?.active != null && series.some(item => item.id === preference.active) ? preference.active : null;
  let days = preference?.days || (matchMedia("(max-width: 620px)").matches ? 7 : 14);
  const palettes = ["lime", "sky", "rose", "yellow"];
  const samples = series.map((item, index) => ({...item, values: new Map(item.days), tone: item.id === "dsh" ? "sky" : palettes[index % palettes.length]}));
  const latest = samples.flatMap(item => item.days.map(([date]) => date)).sort().at(-1);
  const short = date => date.slice(5).replace("-", "/");
  const options = (names, select) => names.map(([value, name]) => {
    const control = button(name, () => {
      if (control.getAttribute("aria-pressed") === "true") return;
      select(value);
      chartPreferences.set(preferenceKey, {active, days});
      draw();
    }, "chart-option");
    return [value, control];
  });
  const seriesOptions = samples.length > 1 ? options([[null, "全部"], ...samples.map(item => [item.id, item.label])],
    value => { active = value; }) : [];
  const periodOptions = options([[7, "7 天"], [14, "14 天"], [30, "30 天"]], value => { days = value; });
  seriesTabs.append(...seriesOptions.map(([, node]) => node));
  dateTabs.append(...periodOptions.map(([, node]) => node));

  function draw() {
    const visible = active == null ? samples : samples.filter(item => item.id === active);
    for (const [value, node] of seriesOptions) node.setAttribute("aria-pressed", String(active === value));
    for (const [value, node] of periodOptions) node.setAttribute("aria-pressed", String(days === value));
    legend.replaceChildren(...visible.map(item => el("span", {class: "chart-key " + item.tone},
      el("i", {"aria-hidden": "true"}), item.label)));
    amount.replaceChildren();
    inspector.replaceChildren();
    if (!latest) {
      range.textContent = basis;
      plot.replaceChildren(blank("没有可绘制的日期", "当前范围没有带日期的会话来源。"));
      return;
    }
    const dayMillis = 86400000;
    const selectedTime = /^\d{4}-\d{2}-\d{2}$/.test(selectedDate) ? Date.parse(selectedDate) : NaN;
    const daysBack = (Date.parse(latest) - selectedTime) / dayMillis;
    const endDate = Number.isFinite(daysBack) && daysBack >= days ? selectedDate : latest;
    const dates = Array.from({length: days}, (_, index) => {
      const date = new Date(endDate + "T00:00:00Z");
      date.setUTCDate(date.getUTCDate() - (days - index - 1));
      return date.toISOString().slice(0, 10);
    });
    const entries = dates.map(date => {
      const points = visible.map(item => ({...item, value: item.values.get(date) || 0}));
      return {date, points, total: points.reduce((sum, item) => sum + item.value, 0)};
    });
    const total = entries.reduce((sum, item) => sum + item.total, 0);
    range.textContent = short(dates[0]) + " — " + short(endDate) + " · " + basis;
    amount.append(text("strong", count(total), "number"), text("span", "条会话来源"));
    const max = Math.max(1, ...entries.map(item => item.total));
    const base = 10 ** Math.floor(Math.log10(max / 4));
    const step = Math.max(1, Math.ceil(max / (4 * base)) * base);
    const ceiling = step * 4;
    const axis = el("div", {class: "chart-axis", "aria-hidden": "true"},
      [4, 3, 2, 1, 0].map(n => text("span", count(step * n), "number")));
    const grid = el("div", {class: "chart-grid"});
    grid.style.setProperty("--day-count", days);
    const scroll = el("div", {class: "chart-scroll"}, grid);
    const initial = entries.findIndex(item => item.date === selectedDate);
    let focusIndex = initial >= 0 ? initial : entries.findLastIndex(item => item.total);
    if (focusIndex < 0) focusIndex = entries.length - 1;
    const initialIndex = focusIndex;

    function inspect(index) {
      const item = entries[index];
      for (const [i, node] of Array.from(grid.children).entries()) node.classList.toggle("inspected", index === i);
      inspector.replaceChildren(text("strong", item.date, "number"),
        ...item.points.map(point => text("span", point.label + " " + count(point.value))),
        item.total ? link("打开日期 →", href(item.date, active), "chart-open") : text("span", "无已知记录", "chart-open"));
    }
    for (const [index, {date, total, points}] of entries.entries()) {
      const label = date + "，" + points.map(item => item.label + " " + count(item.value)).join("，");
      // Zero days remain inspectable so gaps and the chart scale are understandable.
      const target = total ? el("a", {href: href(date, active), "aria-label": label + "，查看当天会话"}) :
        button("", () => inspect(index), "chart-day");
      target.classList.add("chart-day");
      if (!total) target.setAttribute("aria-label", label + "，无已知记录");
      if (date === selectedDate) target.classList.add("selected");
      target.tabIndex = index === focusIndex ? 0 : -1;
      target.addEventListener("pointerenter", () => inspect(index));
      target.addEventListener("focus", () => {
        grid.children[focusIndex].tabIndex = -1;
        focusIndex = index;
        target.tabIndex = 0;
        inspect(index);
      });
      target.addEventListener("keydown", event => {
        const next = {ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: entries.length - 1}[event.key];
        if (next == null) return;
        event.preventDefault();
        grid.children[Math.max(0, Math.min(entries.length - 1, next))].focus();
      });
      const stack = el("span", {class: "chart-stack", "aria-hidden": "true"},
        points.filter(item => item.value).map(item => {
          const bar = el("span", {class: item.tone});
          bar.style.setProperty("--segment", item.value);
          return bar;
        }));
      stack.style.setProperty("--height", (total / ceiling * 100) + "%");
      stack.style.setProperty("--delay", Math.min(index * 12, 190) + "ms");
      const remaining = dates.length - index - 1;
      const showTick = days === 7 || index === 0 || remaining === 0 || (remaining > 2 && index % (days > 15 ? 7 : 4) === 0);
      target.append(el("span", {class: "chart-column", "aria-hidden": "true"}, stack),
        text("span", showTick ? short(date) : "", "chart-tick"));
      grid.append(target);
    }

    figure.onpointerleave = () => {
      if (!inspector.contains(document.activeElement)) inspect(grid.contains(document.activeElement) ? focusIndex : initialIndex);
    };
    plot.replaceChildren(axis, scroll);
    inspect(initialIndex);
    requestAnimationFrame(() => { scroll.scrollLeft = scroll.scrollWidth; });
  }

  figure.append(el("div", {class: "chart-header"},
    el("div", {}, text("h2", title), range), dateTabs),
    el("div", {class: "chart-controls"}, amount, seriesOptions.length ? seriesTabs : null),
    plot, el("div", {class: "chart-footer"}, legend, inspector));
  if (partial) figure.append(text("p", partial, "chart-coverage"));
  draw();
  return figure;
}

function machineActivity(data, signal) {
  const host = el("div", {class: "overview-activity"});
  async function load() {
    host.replaceChildren(el("section", {class: "activity-chart chart-placeholder", role: "status"},
      text("h2", "会话活动"), blank("正在读取活动日期")));
    if (!data.agents.length) {
      host.querySelector(".blank").replaceWith(blank("等待连接器提供活动记录"));
      return;
    }
    const results = await Promise.allSettled(data.agents.map(agent => api("overview", {agent: agent.id}, {signal})));
    if (signal.aborted) return;
    const series = data.agents.flatMap((agent, index) => results[index].status === "fulfilled" ? [{
      id: agent.id, label: agent.id === "dsh" ? "DSH" : agent.name, days: results[index].value.days,
    }] : []);
    if (!series.length) {
      host.querySelector(".blank").replaceWith(blank("无法读取会话活动", "可重试读取活动日期。",
        button("重试", load, "chart-option")));
      return;
    }
    const missing = data.agents.filter((_, index) => results[index].status === "rejected");
    const untimed = results.reduce((total, entry) => total + (entry.value?.unknownStart || 0), 0);
    const partial = [
      missing.length ? "暂未读取 " + missing.map(agent => agent.name).join("、") : null,
      results.some(item => item.value?.partial || item.value?.scanning) ? "部分覆盖" : null,
      untimed ? count(untimed) + " 条开始时间未知" : null,
    ].filter(Boolean).join(" · ");
    host.replaceChildren(activityChart({title: "会话活动", basis: "按开始时间 · UTC", series, partial, preferenceKey: "machine",
      href: (date, agent) => to("observe", {agent: agent || (missing.length ? series[0].id : null), startedDay: date, section: "sessions"})}));
  }
  load();
  return host;
}

function profile(data, signal) {
  const summaries = [];
  const agents = data.agents.map(agent => {
    const details = el("details", {class: "agent-coverage"},
      text("summary", "进程与来源"), el("div", {class: "agent-coverage-body"}));
    const process = text("span", "读取中", "muted");
    const target = to("observe", {agent: agent.id});
    const rows = el("div", {class: "agent-activity-row"},
      el("div", {class: "agent-identity"},
        el("span", {class: "agent-monogram" + (agent.id === "dsh" ? " dsh" : ""), "aria-hidden": "true"},
          agent.id === "dsh" ? "DS" : agent.name.slice(0, 2).toUpperCase()),
        link(agent.name, target, "agent-entry"),
        link("打开看板 →", target, "agent-board-entry right")),
      el("div", {class: "agent-metrics"},
        el("div", {class: "agent-count"}, text("strong", count(agent.sessions), "number"),
          text("small", "会话来源", "muted")),
        el("div", {class: "agent-count"}, text("strong", count(agent.workspaces), "number"),
          text("small", "工作目录", "muted")),
        el("div", {class: "agent-count agent-process"}, process, text("small", "当前进程", "muted"))),
      el("div", {class: "agent-last"}, text("small", "最近记录", "muted"), recordTime(agent.latest)));
    const sources = data.coverage.filter(item => item.agent === agent.id);
    summaries.push(runtime => {
      const processes = runtime.instances.filter(item => item.agent === agent.id);
      process.textContent = runtime.state === "observed" ? count(processes.length) : "未知";
      if (details.contains(document.activeElement)) return;
      details.lastElementChild.replaceChildren(
        text("p", "进程快照 · " + time(runtime.observedAt), "muted"),
        ...processes.map(item => text("p", "PID " + item.pid + " · " + displayPath(item.cwd), "path")),
        ...sources.map(item => text("p", item.root + " · " + item.read + "/" + item.files, "muted path")),
        el("div", {class: "inline wrap"},
          link("在看板查看进程", to("observe", {agent: agent.id, section: "runtime"}), "button"),
          reflectButton(boardTarget("board", {agent: agent.id}, agent.name + " · 观测看板"))));
    });
    return el("article", {class: "agent-activity"}, rows, details);
  });
  const update = () => api("runtime", {}, {signal}).then(runtime => {
    if (!signal.aborted) summaries.forEach(render => render(runtime));
  }).catch(() => {
    if (!signal.aborted) summaries.forEach(render => render({instances: [], state: "unavailable"}));
  });
  update();
  const timer = setInterval(update, 8000);
  signal.addEventListener("abort", () => clearInterval(timer), {once: true});

  const recent = el("div", {class: "overview-recent"}, blank("正在读取最近会话"));
  api("sessions", {limit: 6}, {signal}).then(({rows}) => {
    recent.replaceChildren(...(rows.length ? rows.map(row =>
      el("a", {class: "recent-session", href: sessionLink(row, "#observe")},
        text("span", prettyAgent(row.agent), "agent-tag"),
        el("div", {}, el("strong", {title: row.title}, row.title), text("small", displayPath(row.cwd), "muted path")),
        recordTime(row.modifiedAt))) : [blank("暂时没有会话记录")]));
  }).catch(error => { if (!signal.aborted) recent.replaceChildren(errorBlock(error)); });
  const gaps = data.coverage.some(item => item.state !== "ready");
  return el("div", {class: "page overview-page"},
    heading("本机观测", null,
      el("div", {class: "inline wrap"}, link(gaps ? "查看部分覆盖" : "查看数据源", to("sources"), "button"),
        reflectButton(boardTarget("machine", {}, "本机观测")))),
    el("div", {class: "overview-layout"}, machineActivity(data, signal),
      el("section", {class: "panel overview-agents"},
        el("div", {class: "section-head"}, text("h2", "Agent"), text("span", count(agents.length) + " 个连接器", "muted right")),
        agents.length ? agents : blank("等待 Agent 连接器"))),
    el("section", {class: "panel overview-sessions"},
      el("div", {class: "section-head"}, text("h2", "最近会话"),
        text("small", "按最近记录", "muted"), link("搜索会话 →", to("search"), "right")),
      recent));
}

const boardKeys = ["agent", "workspace", "day", "dirs", "from", "until", "dateBy", "record", "relation",
  "includeUnknown", "runtimeDirs", "content", "model", "minTokens", "maxTokens", "sessionSort", "directorySort", "processSort",
  "startedDay", "sessionDirection"];
const recordChoices = [["", "全部来源"], ["source-current", "当前会话目录"], ["source-archive", "Agent 归档目录"], ["saved", "仅剩平台副本"]];
const relationChoices = [["", "全部关系"], ["parent", "有已知子会话"], ["child", "子会话"], ["unknown", "关系未知"]];
const contentChoices = [["", "不限"], ["tools", "有工具调用"], ["failures", "有明确失败记录"]];
const sessionSortChoices = [["recent", "最近记录"], ["started", "最近开始"], ["oldest", "最早记录"], ["title", "标题"],
  ["duration", "记录跨度"], ["tokens", "Token"]];
const directorySortChoices = [["recent", "最近记录"], ["name", "目录名"], ["count", "匹配会话数"]];
const processSortChoices = [["started", "最近启动"], ["duration", "存活时长"], ["pid", "PID"]];
const sortLabel = (choices, value) => choices.find(option => option[0] === value)?.[1] || choices[0][1];
const boardLink = (state, section, updates = {}) => to("observe", {...state, section: section || null, ...updates});
const displayPath = path => path || "目录未知";

function selectedDirectories(state) {
  if (!state.dirs) return state.workspace == null ? [] : [state.workspace];
  try {
    const parsed = JSON.parse(state.dirs);
    return Array.isArray(parsed) ? parsed.filter(item => typeof item === "string") : [];
  } catch { return []; }
}

function sessionRow(row, showMetrics, back) {
  return el("tr", {"data-session-key": row.key},
    el("th", {scope: "row"}, el("a", {href: sessionLink(row, back), class: "board-table-link", title: row.title}, row.title),
      el("small", {class: "muted table-directory path", title: displayPath(row.cwd)}, displayPath(row.cwd))),
    el("td", {class: "table-activity number"},
      recordTime(row.modifiedAt), el("small", {class: "muted"}, recordTime(row.startedAt, "始于 "))),
    text("td", row.availability === "archive" ? "平台副本" : row.scope === "archive" ? "Agent 归档" : "当前会话目录"),
    ...(showMetrics ?
      [text("td", count(row.metrics?.tokens), "number"),
       text("td", row.metrics?.duration == null ? "未知" : row.metrics.duration + " 秒", "number")] : []),
    el("td", {}, reflectButton(sessionTarget(row), "反射")));
}

function selectField(label, values, selected) {
  const select = el("select", {"aria-label": label}, values.map(([value, name]) => el("option", {value}, name)));
  select.value = selected || values[0][0];
  return {select, field: el("label", {class: "board-field"}, text("span", label), select)};
}

function filterCard(state, section, data, openDirectories) {
  const selected = selectedDirectories(state);
  const record = selectField("记录来源", recordChoices, state.record);
  const relation = selectField("会话关系", relationChoices, state.relation);
  const content = selectField("会话内容", contentChoices, state.content);
  const model = el("input", {type: "text", value: state.model, maxlength: 100, placeholder: "按模型名匹配"});
  const min = el("input", {type: "number", min: 0, step: 1, value: state.minTokens, "aria-label": "最小 Token"});
  const max = el("input", {type: "number", min: 0, step: 1, value: state.maxTokens, "aria-label": "最大 Token"});
  const form = el("form", {class: "board-filter-form", onsubmit: event => {
    event.preventDefault();
    if (min.value && max.value && Number(min.value) > Number(max.value)) return flash("最小 Token 不能大于最大 Token");
    const changes = {record: record.select.value || null, relation: relation.select.value || null, content: content.select.value || null,
      model: model.value.trim() || null, minTokens: min.value || null, maxTokens: max.value || null};
    const target = boardLink(state, section, changes);
    if (location.hash === target) filters.open = false; else location.hash = target;
  }}, el("fieldset", {}, text("legend", "记录来源与关系"),
    el("div", {class: "inline wrap"}, record.field, relation.field)),
  el("fieldset", {}, text("legend", "内容与用量"),
    el("div", {class: "inline wrap"}, content.field, el("label", {class: "board-field"}, "模型", model),
      el("label", {class: "board-field"}, "最小 Token", min), el("label", {class: "board-field"}, "最大 Token", max)),
    text("small", "按能读取的日志判断；会显示无法判断的来源数量。", "muted")),
  el("button", {type: "submit", class: "button primary"}, "应用筛选"));

  const sortSession = selectField("会话", sessionSortChoices, state.sessionSort);
  const sortDirectory = selectField("工作目录", directorySortChoices, state.directorySort);
  const sortDirection = selectField("会话方向", [["", "默认方向"], ["reverse", "反向"]], state.sessionDirection);
  const sortProcess = selectField("进程", processSortChoices, state.processSort);
  const order = el("form", {class: "board-filter-form", onsubmit: event => {
    event.preventDefault();
    const target = boardLink(state, section, {sessionSort: sortSession.select.value, directorySort: sortDirectory.select.value,
      processSort: sortProcess.select.value, sessionDirection: sortDirection.select.value || null});
    if (location.hash === target) sorting.open = false; else location.hash = target;
  }}, el("div", {class: "inline wrap"}, sortDirectory.field, sortSession.field, sortDirection.field, sortProcess.field),
  el("button", {type: "submit", class: "button primary"}, "应用排序"));

  const chips = [];
  function chip(label, changes) { chips.push(link(label + " ×", boardLink(state, section, changes), "board-chip")); }
  for (const path of selected) {
    chip("工作目录：" + displayPath(path), {workspace: null,
      dirs: selected.length > 1 ? JSON.stringify(selected.filter(item => item !== path)) : null,
      includeUnknown: selected.length > 1 ? state.includeUnknown : null});
  }
  if (state.day || state.from || state.until) chip((state.dateBy === "start" ? "开始 " : "记录 ") +
    (state.day || (state.from || "不限") + " — " + (state.until || "不限")), {day: null, from: null, until: null});
  if (state.startedDay) chip("开始日期：" + state.startedDay, {startedDay: null});
  if (state.record) chip(sortLabel(recordChoices, state.record), {record: null});
  if (state.relation) chip(sortLabel(relationChoices, state.relation), {relation: null});
  if (state.content) chip(sortLabel(contentChoices, state.content), {content: null});
  if (state.model) chip("模型：" + state.model, {model: null});
  if (state.minTokens || state.maxTokens) chip("Token：" + (state.minTokens || "不限") + " — " + (state.maxTokens || "不限"), {minTokens: null, maxTokens: null});
  if (state.runtimeDirs === "1") chip("有已匹配进程的目录", {runtimeDirs: null});
  if (state.includeUnknown === "1") chip("包含目录未知", {includeUnknown: null});
  const filters = el("details", {class: "filter-drawer"},
    text("summary", "筛选" + (chips.length ? " · " + chips.length : ""), "filter-trigger"), form);
  const sorting = el("details", {class: "filter-drawer"},
    text("summary", "排序 · " + sortLabel(sessionSortChoices, state.sessionSort), "filter-trigger"), order);
  const directoryShortcut = button(selected.length ? "工作目录 · 已选 " + selected.length + " 项" : "工作目录 · 全部", openDirectories);
  directoryShortcut.setAttribute("aria-controls", "agent-directories");
  filters.addEventListener("toggle", () => { if (filters.open) sorting.open = false; });
  sorting.addEventListener("toggle", () => { if (sorting.open) filters.open = false; });

  const sortState = {agent: state.agent, sessionSort: state.sessionSort, directorySort: state.directorySort, processSort: state.processSort, sessionDirection: state.sessionDirection};
  return el("section", {class: "panel board-filter"},
    el("div", {class: "filter-controls"}, filters, sorting),
    el("div", {class: "inline wrap filter-chips"}, directoryShortcut, chips,
      chips.length ? link("清除全部筛选", boardLink(sortState, section), "button quiet") : null),
    state.runtimeDirs === "1" && data.runtime.state !== "observed"
      ? text("p", "进程快照不可用，暂时无法匹配当前进程的目录。", "coverage muted") : null,
    data.skipped ? text("p", data.skipped + " 条来源尚未完整读取，部分筛选或排序结果可能不全。", "coverage muted") : null);
}

function sortDirectories(items, sort) {
  const compare = (a, b) => displayPath(a.path).localeCompare(displayPath(b.path));
  return [...items].sort((a, b) => sort === "name" ? compare(a, b) :
    sort === "count" ? b.count - a.count || compare(a, b) :
    (b.latest || "").localeCompare(a.latest || "") || compare(a, b));
}

function directorySidebar(state, directories, preferences, onChange) {
  const search = el("input", {type: "search", placeholder: "搜索目录名或路径", "aria-label": "搜索工作目录",
    value: preferences.search});
  const paths = el("div", {class: "directory-options"});
  const summary = text("span", "工作目录");
  const statusText = el("span", {class: "directory-status", role: "status"});
  const reset = button("全部目录", () => onChange({workspace: null, dirs: null, includeUnknown: null, runtimeDirs: null}));
  const unknown = el("input", {type: "checkbox", checked: state.includeUnknown === "1" ? "" : null});
  const running = el("input", {type: "checkbox", checked: state.runtimeDirs === "1" ? "" : null});
  unknown.addEventListener("change", () => onChange({includeUnknown: unknown.checked ? "1" : null}));
  running.addEventListener("change", () => onChange({runtimeDirs: running.checked ? "1" : null}));
  const controls = new Map();
  let rows = sortDirectories(directories, state.directorySort || "recent");
  let selected = new Set(selectedDirectories(state));
  const sidebar = el("details", {class: "panel directory-sidebar", id: "agent-directories",
    open: preferences.open ? "" : null},
    el("summary", {}, summary),
    el("div", {class: "directory-sidebar-body"},
      search, el("div", {class: "inline wrap"}, reset, statusText),
      paths,
      el("label", {class: "directory-extra"}, unknown, " 同时包含目录未知"),
      el("label", {class: "directory-extra"}, running, " 仅显示匹配当前进程的会话")));

  function sync() {
    summary.textContent = selected.size ? "工作目录 · " + selected.size : "工作目录";
    reset.disabled = !selected.size && !running.checked;
    unknown.disabled = !selected.size;
    statusText.textContent = selected.size ? "已选 " + selected.size + " 项" : "全部工作目录";
    for (const [path, check] of controls) check.checked = selected.has(path);
  }
  function draw() {
    controls.clear();
    const term = search.value.trim().toLowerCase();
    const listed = new Map(rows.map(item => [item.path, item]));
    for (const path of selected) if (!listed.has(path)) listed.set(path, {path});
    paths.replaceChildren(...Array.from(listed.values()).filter(item => displayPath(item.path).toLowerCase().includes(term)).map(item => {
      const check = el("input", {type: "checkbox", checked: selected.has(item.path) ? "" : null});
      controls.set(item.path, check);
      check.addEventListener("change", () => {
        if (check.checked && selected.size >= 80) {
          check.checked = false;
          flash("最多选择 80 个目录");
          return;
        }
        const next = new Set(selected);
        if (check.checked) next.add(item.path); else next.delete(item.path);
        onChange({workspace: null, dirs: next.size ? JSON.stringify([...next]) : null,
          ...(next.size ? {} : {includeUnknown: null})});
      });
      const label = el("label", {class: "directory-option", title: displayPath(item.path)},
        check, text("span", item.path ? workspaceName(item.path) : displayPath(item.path)),
        item.path ? text("small", item.path, "muted path") : null);
      return label;
    }));
    if (!controls.size) paths.append(text("p", "没有匹配的目录", "muted"));
    sync();
  }
  function update(active, directories) {
    selected = new Set(selectedDirectories(active));
    unknown.checked = active.includeUnknown === "1";
    running.checked = active.runtimeDirs === "1";
    if (directories) {
      const nextRows = sortDirectories(directories, active.directorySort || "recent");
      const pathsChanged = nextRows.length !== rows.length || nextRows.some((row, index) => row.path !== rows[index].path);
      rows = nextRows;
      if (pathsChanged && !paths.contains(document.activeElement)) {
        draw();
        paths.scrollTop = preferences.scroll;
        return;
      }
    }
    sync();
  }
  search.addEventListener("input", () => { preferences.search = search.value; draw(); });
  paths.addEventListener("scroll", () => { if (sidebar.open) preferences.scroll = paths.scrollTop; });
  sidebar.addEventListener("toggle", () => {
    preferences.open = sidebar.open;
    if (sidebar.open) paths.scrollTop = preferences.scroll;
  });
  draw();
  requestAnimationFrame(() => { paths.scrollTop = preferences.scroll; });
  return {element: sidebar, update, focus: () => { sidebar.open = true; search.focus(); }};
}

function dateSidebar(state, data, preferences, onChange) {
  const from = el("input", {type: "date", "aria-label": "起始日期"});
  const until = el("input", {type: "date", "aria-label": "结束日期"});
  const basis = selectField("日期依据", [["modified", "最近记录时间"], ["start", "会话开始时间"]], state.dateBy);
  const summary = text("span", "全部日期", "sidebar-date-summary muted");
  const notice = el("p", {class: "sidebar-date-error", role: "status"});
  const dateList = el("ul", {class: "sidebar-date-list", "aria-label": "有会话的日期"});
  const listNote = text("p", "", "muted sidebar-date-list-note");
  const choices = new Map();
  const clear = button("全部日期", () => onChange({day: null, from: null, until: null, startedDay: null}));
  const presets = [1, 7, 30].map(days => button(days === 1 ? "今天" : "近 " + days + " 天", () => {
    const end = new Date();
    const start = new Date(end);
    start.setUTCDate(end.getUTCDate() - days + 1);
    from.value = start.toISOString().slice(0, 10);
    until.value = end.toISOString().slice(0, 10);
    apply();
  }, "button quiet"));
  const sidebar = el("details", {class: "panel date-sidebar",
    open: preferences.dateOpen === false ? null : ""},
    el("summary", {}, text("span", "日期筛选"), summary),
    el("div", {class: "directory-sidebar-body"},
      basis.field, el("div", {class: "inline wrap"}, clear, text("small", "UTC", "muted")),
      dateList, listNote,
      el("details", {class: "sidebar-date-custom", open: (state.from || state.until) && state.from !== state.until ? "" : null},
        text("summary", "日期范围"),
        el("div", {class: "inline wrap"}, presets),
        el("div", {class: "sidebar-date-range"},
          el("label", {class: "board-field"}, "起始日期", from),
          el("label", {class: "board-field"}, "结束日期", until)), notice)));
  function apply() {
    if (!from.validity.valid || !until.validity.valid) return;
    if (from.value && until.value && from.value > until.value) {
      notice.textContent = "起始日期不能晚于结束日期";
      return;
    }
    onChange({day: null, from: from.value || null, until: until.value || null,
      dateBy: basis.select.value === "start" ? "start" : null, startedDay: null});
  }
  function setDates(result) {
    const focusedDate = document.activeElement?.dataset.day;
    const rows = result.availableDates;
    for (const [day, choice] of choices) {
      if (!rows.some(([candidate]) => candidate === day)) {
        choice.parentElement.remove();
        choices.delete(day);
      }
    }
    let next = dateList.firstElementChild;
    for (const [day, n] of rows) {
      let choice = choices.get(day);
      if (!choice) {
        choice = button("", () => {
          onChange({day: null, from: day, until: day, startedDay: null,
            dateBy: basis.select.value === "start" ? "start" : null});
        }, "sidebar-date-option");
        choice.dataset.day = day;
        choice.append(text("span", day), text("span", "", "number muted"));
        choices.set(day, choice);
        el("li", {}, choice);
      }
      choice.lastChild.textContent = count(n);
      choice.setAttribute("aria-label", day + "，" + count(n) + " 条会话来源");
      if (choice.parentElement !== next) dateList.insertBefore(choice.parentElement, next);
      next = choice.parentElement.nextElementSibling;
    }
    if (focusedDate && choices.has(focusedDate)) choices.get(focusedDate).focus({preventScroll: true});
    listNote.textContent = result.availableDatesPartial ? "部分来源尚未读完，日期可能不全。" :
      rows.length ? "" : "当前目录和条件下没有可选日期。";
  }
  function update(active, result) {
    from.value = active.from || active.day || "";
    until.value = active.until || active.day || "";
    basis.select.value = active.dateBy === "start" ? "start" : "modified";
    const range = from.value || until.value ? (from.value || "不限") + " — " + (until.value || "不限") : "";
    summary.textContent = active.startedDay ? "开始于 " + active.startedDay : range || "全部日期";
    clear.disabled = !range && !active.startedDay;
    if (result) setDates(result);
    const single = from.value && from.value === until.value ? from.value : null;
    for (const [day, choice] of choices) {
      const selected = active.startedDay ? basis.select.value === "start" && active.startedDay === day : single === day;
      choice.setAttribute("aria-pressed", String(selected));
    }
    notice.textContent = "";
  }
  [from, until, basis.select].forEach(input => input.addEventListener("change", apply));
  sidebar.addEventListener("toggle", () => { preferences.dateOpen = sidebar.open; });
  update(state, data);
  return {element: sidebar, update};
}

function boardTable(columns, body, title) {
  return el("div", {class: "board-table-scroll", tabindex: "0", "aria-label": title},
    el("table", {class: "board-table"},
      el("thead", {}, el("tr", {}, columns.map(column => el("th", {scope: "col"}, column)))),
      body));
}

function sessionsBoard(state, data, signal, back) {
  let cursor = data.next;
  const showMetrics = ["tokens", "duration"].includes(state.sessionSort) ||
    Boolean(state.content || state.model || state.minTokens || state.maxTokens);
  const renderRow = row => sessionRow(row, showMetrics, back);
  const body = el("tbody", {}, data.rows.map(renderRow));
  const columns = ["会话 / 工作目录", "最近记录 / 开始", "记录来源"];
  if (showMetrics) columns.push("Token", "记录跨度");
  columns.push("操作");
  const feedback = el("span", {class: "muted number list-feedback", role: "status"},
    data.restoreIncomplete ? "已恢复部分会话，可继续加载。" : "已显示 " + count(data.rows.length) + " / " + count(data.total));
  const more = button("加载更多会话", async () => {
    if (cursor == null) return;
    const keyboard = more.matches(":focus-visible");
    more.disabled = true;
    feedback.textContent = "正在读取下一页…";
    try {
      const next = await api("agent-board", {...state, limit: 24, offset: cursor}, {signal});
      if (!signal.aborted) {
        const existing = new Set(Array.from(body.rows, row => row.dataset.sessionKey));
        const added = next.rows.filter(row => !existing.has(row.key));
        const first = body.rows.length;
        body.append(...added.map(renderRow));
        cursor = next.next;
        if (keyboard && document.activeElement === document.body) body.rows[first]?.querySelector("a")?.focus();
        more.hidden = cursor == null;
        feedback.textContent = "已显示 " + count(body.rows.length) + " / " + count(next.total);
      }
    } catch (error) {
      if (!signal.aborted) feedback.textContent = "加载失败，可重试。" + error.message;
    } finally { more.disabled = false; }
  });
  more.hidden = cursor == null;
  return el("details", {class: "panel board-section", open: "", id: "agent-sessions"},
    el("summary", {class: "board-table-heading"},
      text("strong", "会话记录"), text("small", count(data.total) + " 条来源", "muted")),
    el("div", {class: "reflection-board-actions"},
      reflectButton(boardTarget("sessions", state, (state.agent ? prettyAgent(state.agent) : "本机") + " · 会话表", "sessions"), "反射列表")),
    data.total ? boardTable(columns, body, "会话表") : blank("当前筛选没有会话来源"),
    el("div", {class: "panel-actions session-list-footer"}, feedback, more));
}

function datesBoard(state, data, signal, initiallySummarize) {
  let next = 0;
  const days = el("ul", {class: "date-board-days", "aria-label": "有会话开始的日期"});
  const weekdays = new Intl.DateTimeFormat("zh-CN", {weekday: "long", timeZone: "UTC"});
  const more = button("显示更多日期", appendDates);
  const peak = data.dates.reduce((top, [, n]) => Math.max(top, n), 1);
  function appendDates() {
    const batch = data.dates.slice(next, next + 12);
    days.append(...batch.map(([day, n]) => el("li", {},
      el("a", {class: "date-board-day", href: boardLink(state, "sessions", {startedDay: day}),
        "aria-label": day + "，" + count(n) + " 条会话来源，查看当天会话"},
        el("div", {class: "date-board-day-title"},
          el("time", {datetime: day, class: "number"}, day),
          text("small", weekdays.format(new Date(day + "T00:00:00Z")), "muted")),
        el("div", {class: "date-board-day-count"}, text("strong", count(n), "number"), text("span", " 条会话来源", "muted")),
        el("meter", {min: 0, max: peak, value: n, "aria-hidden": "true"})),
      reflectButton(boardTarget("date", state, (state.agent ? prettyAgent(state.agent) : "本机") + " · " + day,
        "sessions", {startedDay: day}), "反射"))));
    next += batch.length;
    more.hidden = next >= data.dates.length;
  }
  appendDates();
  const results = el("div", {});
  const summarize = button("汇总当前范围的工具与 Token", async () => {
    summarize.disabled = true;
    results.replaceChildren(text("p", "正在读取会话记录", "muted"));
    try {
      const {statistics: stats, total} = await api("agent-board", {...state, limit: 1, stats: "1"}, {signal});
      if (!signal.aborted) results.replaceChildren(text("p",
        "完整读取 " + stats.read + " / " + total + " 条来源 · 工具调用 " + (stats.read ? count(stats.tools) : "未知") +
        " · 已记录 Token " + (stats.tokensKnown ? count(stats.tokens) : "未知") +
        " · 明确工具失败 " + (stats.read ? count(stats.failures) : "未知"), "muted"));
    } catch (error) { if (!signal.aborted) results.replaceChildren(errorBlock(error)); }
    finally { summarize.disabled = false; }
  });
  if (initiallySummarize) summarize.click();
  return el("details", {class: "panel board-section", open: "", id: "agent-dates"},
    text("summary", "日期看板", "board-table-heading"),
    el("div", {class: "date-board-overview inline wrap"},
      text("strong", count(data.dates.length) + " 天有会话开始"),
      pill(count(data.total) + " 条会话来源"),
      data.unknownStart ? pill(count(data.unknownStart) + " 条开始时间未知") : null,
      text("small", "按开始日期 · UTC", "muted"),
      reflectButton(boardTarget("dates", state, (state.agent ? prettyAgent(state.agent) : "本机") + " · 日期看板", "dates"))),
    data.dates.length ? days : blank("当前范围没有可用的会话开始时间"),
    el("div", {class: "panel-actions"}, more),
    el("details", {class: "date-board-extra", open: initiallySummarize ? "" : null},
      text("summary", "范围统计"),
      el("div", {class: "board-section-footer"},
        el("div", {class: "inline wrap"}, summarize,
          state.startedDay ? link("查看全部匹配日期", boardLink(state, "dates", {startedDay: null}), "button quiet") : null),
        results)));

}

function processBoard(state, runtime) {
  const display = {...runtime, instances: [...runtime.instances]};
  display.instances.sort((a, b) => state.processSort === "pid" ? a.pid - b.pid :
    state.processSort === "duration" ? (b.elapsedSeconds ?? -1) - (a.elapsedSeconds ?? -1) :
      (a.elapsedSeconds ?? Infinity) - (b.elapsedSeconds ?? Infinity) || b.pid - a.pid);
  return runtimePanel(display, state.agent,
    reflectButton(boardTarget("processes", state, (state.agent ? prettyAgent(state.agent) : "本机") + " · 系统进程观测", "runtime")));
}

async function loadBoard(state, signal, previousCount = 24) {
  const limit = Math.min(100, Math.max(24, previousCount));
  const board = await api("agent-board", {...state, limit}, {signal});
  const keys = new Set(board.rows.map(row => row.key));
  while (board.next != null && board.next < previousCount) {
    try {
      const batch = await api("agent-board", {...state, limit: Math.min(100, previousCount - board.next),
        offset: board.next}, {signal});
      if (batch.next != null && batch.next <= board.next) break;
      for (const row of batch.rows) {
        if (keys.has(row.key)) continue;
        keys.add(row.key);
        board.rows.push(row);
      }
      board.next = batch.next;
    } catch (error) {
      if (signal.aborted) throw error;
      board.restoreIncomplete = true;
      break;
    }
  }
  return board;
}

async function observe(p, signal, previousCount) {
  const metadata = await status(signal);
  let state = Object.fromEntries(boardKeys.filter(key => p.has(key)).map(key => [key, p.get(key)]));
  const section = p.get("section");
  const sectionLink = section === "sessions" ? section : null;
  app.dataset.waiting = metadata.scanning && !metadata.observedAt ? "yes" : "no";
  if (!Object.keys(state).length && !section) return profile(metadata, signal);

  let result = await loadBoard(state, signal, previousCount);
  let displayedState = state;
  const title = state.agent ? prettyAgent(state.agent) : "全部 Agent";
  const preferenceKey = state.agent || "";
  const preferences = directoryPreferences.get(preferenceKey) || {open: !matchMedia("(max-width: 760px)").matches, search: "", scroll: 0, dateOpen: !matchMedia("(max-width: 760px)").matches};
  if (section === "directories") preferences.open = true;
  directoryPreferences.set(preferenceKey, preferences);
  const sidebar = directorySidebar(state, result.directories, preferences, applySidebarFilters);
  const datesSidebar = dateSidebar(state, result, preferences, applySidebarFilters);
  const reflectScope = button("反射当前范围", () =>
    openReflection(boardTarget("board", state, title + " · 观测看板")), "button");
  const summary = el("p", {class: "muted board-scope-summary"});
  const searchBoard = link("搜索会话", to("search"), "button quiet");
  const shortcuts = el("nav", {class: "board-shortcuts", "aria-label": "看板区块"},
    [["会话", "agent-sessions"], ["日期看板", "agent-dates"], ["当前进程", "agent-runtime"]].map(([label, id]) =>
      button(label, () => {
        const section = document.getElementById(id);
        if (section instanceof HTMLDetailsElement) section.open = true;
        section?.scrollIntoView({block: "start"});
      }, "button quiet")));
  const filter = el("div", {});
  const loading = el("p", {class: "board-live-status muted", role: "status"});
  const tables = el("div", {});
  const processes = el("div", {});
  const content = el("div", {class: "agent-board-content"}, filter, loading, tables, processes);
  let request;
  let renderedBoard;
  let refreshTimer;
  let refreshing = false;

  function draw(refresh = false) {
    const dirs = selectedDirectories(state);
    searchBoard.href = to("search", {agent: state.agent, workspace: dirs.length === 1 && state.includeUnknown !== "1" ? dirs[0] : null});
    summary.textContent = [dirs.length === 1 ? workspaceName(dirs[0]) : dirs.length ? dirs.length + " 个工作目录" :
      state.runtimeDirs === "1" ? "匹配当前进程的目录" : "全部工作目录",
      state.startedDay || state.day || (state.from === state.until ? state.from : [state.from || "不限", state.until || "不限"].join(" 至 ")) || "全部日期",
      count(result.total) + " 条会话来源"].join(" · ");
    const sessionsOpen = !refresh || tables.querySelector("#agent-sessions")?.open;
    const datesOpen = refresh ? tables.querySelector("#agent-dates")?.open : ["dates", "statistics"].includes(section);
    renderedBoard?.abort();
    renderedBoard = new AbortController();
    const sessions = sessionsBoard(state, result, renderedBoard.signal, location.hash || "#observe");
    const dates = datesBoard(state, result, renderedBoard.signal, !refresh && section === "statistics");
    const dateBasis = state.dateBy === "start" ? "按开始时间" : "按最近记录";
    const chart = activityChart({title: "会话分布", basis: dateBasis + " · UTC",
      series: [{id: state.agent, label: title, days: result.availableDates}],
      preferenceKey: "board:" + preferenceKey,
      selectedDate: state.startedDay || state.day || (state.from === state.until ? state.from : null),
      partial: result.availableDatesPartial || metadata.coverage.some(source =>
        (!state.agent || source.agent === state.agent) && source.state !== "ready") ? "部分覆盖 · 活动基于当前可读记录" : null,
      href: date => boardLink(state, "sessions", {day: null, startedDay: null, from: date, until: date})});
    sessions.open = sessionsOpen;
    dates.open = datesOpen;
    filter.replaceChildren(filterCard(state, sectionLink, result, sidebar.focus));
    tables.replaceChildren(chart, sessions, dates);
    processes.replaceChildren(processBoard(state, result.runtime));
  }

  async function refreshBoard() {
    request = new AbortController();
    const active = request;
    const tableScroll = tables.querySelector(".board-table-scroll")?.scrollTop || 0;
    try {
      const data = await api("agent-board", {...state, limit: 24}, {signal: active.signal});
      if (signal.aborted || active.signal.aborted) return;
      result = data;
      displayedState = state;
      sidebar.update(state, data.directories);
      datesSidebar.update(state, data);
      draw(true);
      const scroll = tables.querySelector(".board-table-scroll");
      if (scroll) scroll.scrollTop = tableScroll;
      loading.replaceChildren();
    } catch (error) {
      if (!signal.aborted && !active.signal.aborted) {
        loading.replaceChildren(document.createTextNode("筛选未能更新，下面仍显示上次的结果。" + error.message + " "),
          button("重试", scheduleRefresh), button("恢复上次筛选", restoreFilters));
      }
    } finally {
      if (request === active && !active.signal.aborted) {
        refreshing = false;
        filter.inert = false;
        tables.inert = false;
        processes.inert = false;
        tables.removeAttribute("aria-busy");
        reflectScope.disabled = Boolean(loading.textContent);
      }
    }
  }

  function updateFilterUrl() {
    const hash = boardLink(state, sectionLink);
    history.replaceState(history.state, "", hash);
    currentRoute = {...route(), hash};
  }

  function applySidebarFilters(changes) {
    state = {...state, ...changes};
    if (Object.hasOwn(changes, "from")) datesSidebar.update(state);
    updateFilterUrl();
    sidebar.update(state);
    scheduleRefresh();
  }

  function restoreFilters() {
    state = displayedState;
    updateFilterUrl();
    sidebar.update(state, result.directories);
    datesSidebar.update(state, result);
    loading.replaceChildren();
    reflectScope.disabled = false;
  }

  function scheduleRefresh() {
    request?.abort();
    clearTimeout(refreshTimer);
    loading.textContent = "正在更新筛选结果…";
    refreshing = true;
    reflectScope.disabled = true;
    filter.inert = true;
    tables.inert = true;
    processes.inert = true;
    tables.setAttribute("aria-busy", "true");
    refreshTimer = setTimeout(refreshBoard, 45);
  }

  draw();
  const poll = setInterval(() => {
    if (refreshing || displayedState !== state || processes.contains(document.activeElement)) return;
    const scopeAtRequest = state;
    api("agent-board", {...state, limit: 1, runtimeOnly: "1"}, {signal}).then(update => {
      if (!signal.aborted && !refreshing && state === scopeAtRequest && !processes.contains(document.activeElement)) {
        processes.replaceChildren(processBoard(state, update.runtime));
      }
    }).catch(() => {});
  }, 8000);
  signal.addEventListener("abort", () => {
    clearInterval(poll);
    clearTimeout(refreshTimer);
    request?.abort();
    renderedBoard?.abort();
  }, {once: true});
  return el("div", {class: "page agent-page"},
    el("nav", {class: "inline wrap board-crumb", "aria-label": "当前路径"}, link("本机观测", to("observe")),
      text("span", "/"), text("span", title)),
    el("header", {class: "page-heading"}, el("div", {}, text("h1", title), summary), el("div", {class: "inline wrap"}, searchBoard, reflectScope)),
    shortcuts,
    el("div", {class: "agent-board-layout"},
      el("aside", {class: "agent-board-sidebar", "aria-label": "工作目录和日期筛选"}, sidebar.element, datesSidebar.element), content));
}

function markedSnippet(content, term) {
  const node = el("p", {class: "snippet"});
  const matches = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");
  let end = 0;
  for (const match of content.matchAll(matches)) {
    node.append(content.slice(end, match.index), text("mark", match[0]));
    end = match.index + match[0].length;
  }
  node.append(content.slice(end));
  return node;
}

function search(p, signal, restore) {
  const term = p.get("q") || "";
  const field = el("input", {type: "search", name: "q", value: term, maxlength: "512",
    placeholder: "输入会话内容或工具名称", "aria-label": "搜索词", required: ""});
  const filters = scope(p);
  const selector = el("select", {"aria-label": "限定 Agent"},
    el("option", {value: ""}, "全部 Agent"), (meta?.agents || []).map(agent =>
      el("option", {value: agent.id, selected: filters.agent === agent.id ? "" : null}, agent.name)));
  const routeHash = location.hash;
  const form = el("form", {class: "search-form", role: "search", onsubmit: event => {
    event.preventDefault();
    if (!field.value.trim()) return field.focus();
    const route = to("search", {agent: selector.value || null, q: field.value.trim(),
      ...(selector.value === (filters.agent || "") ? {workspace: filters.workspace, day: filters.day} : {})});
    if (route === routeHash) load();
    else location.hash = route;
  }}, field, selector, el("button", {type: "submit", class: "button primary"}, "搜索"));
  const scopeBar = filters.workspace || filters.day ? el("div", {class: "search-scope inline wrap"},
    filters.workspace ? el("a", {class: "board-chip", title: filters.workspace,
      href: to("search", {...filters, q: term, workspace: null}), "aria-label": "移除目录限制"},
      workspaceName(filters.workspace) + " ×") : null,
    filters.day ? el("a", {class: "board-chip", href: to("search", {...filters, q: term, day: null}),
      "aria-label": "移除日期限制"}, filters.day + " ×") : null) : null;
  const results = el("section", {class: "search-results", "aria-label": "搜索结果"});
  const feedback = el("p", {class: "search-feedback", role: "status"});
  const page = el("div", {class: "page search-page"}, heading("搜索会话", "查找历史消息和工具事件。"),
    el("section", {class: "panel search-panel"}, form, scopeBar, feedback, results));
  let searched = false;
  let request = 0;
  async function load() {
    const id = ++request;
    results.setAttribute("aria-busy", "true");
    feedback.textContent = "正在搜索本机记录…";
    results.replaceChildren();
    try {
      const data = await api("search", {...filters, q: term}, {signal});
      if (signal.aborted || id !== request) return;
      const c = data.coverage;
      const rows = data.hits.map(({session, event}) => el("a",
        {class: "hit", href: sessionLink(session, routeHash, event, "focus")},
        el("div", {class: "hit-top"}, pill(prettyAgent(session.agent)), pill(labels[event.kind] || event.kind, event.kind),
          el("strong", {title: session.title}, session.title)),
        markedSnippet(event.text || event.label || "无文本预览", term),
        el("div", {class: "hit-footer"},
          text("small", [session.cwd, "原始行 " + event.line, time(event.time)].filter(Boolean).join(" · "), "muted path"),
          text("span", "查看原文 →", "hit-action"))));
      const notes = [
        "完整读取 " + count(c.read) + " / " + count(c.total) + " 个来源",
        c.indexedExcluded ? "索引排除 " + count(c.indexedExcluded) + " 个" : null,
        c.unavailable ? count(c.unavailable) + " 个不可读" : null,
        c.sourceGaps ? "部分目录不可用" : null,
        c.scanning ? "来源目录仍在更新" : null,
        rows.length === 60 && !c.complete ? "已到单次命中上限，当前来源也可能只读了一部分" : null,
      ];
      feedback.textContent = (rows.length === 60 && !c.complete ? "显示前 60 条命中" : count(rows.length) + " 条命中") +
        (c.complete ? " · 已扫完当前范围" : " · 部分覆盖");
      results.replaceChildren(el("details", {class: "search-coverage"},
        text("summary", "来源覆盖"), text("p", notes.filter(Boolean).join(" · "), "muted"),
        !c.complete ? link("查看数据源", to("sources"), "button quiet") : null),
        ...(rows.length ? rows : [blank(c.complete ? "没有匹配的记录" : "已读取范围内没有匹配",
          "可换一个搜索词，或调整 Agent 和目录范围。")]));
      if (!searched) restore(page);
      searched = true;
    } catch (error) {
      if (!signal.aborted && id === request) {
        feedback.textContent = "搜索未完成";
        results.replaceChildren(blank("暂时无法搜索", error.message, button("重试", load)));
      }
    } finally {
      if (id === request) results.removeAttribute("aria-busy");
    }
  }
  if (term) load();
  else {
    results.append(blank("搜索已记录的对话与工具事件"));
    requestAnimationFrame(() => { if (page.isConnected) field.focus(); });
  }
  return page;
}

function capability(title, state, description, action) {
  return el("div", {class: "capability-row"},
    el("div", {}, text("strong", title), text("p", description, "muted")),
    pill(state, state === "可用" ? "" : "amber"), action);
}

function capabilitySection(title, ...entries) {
  return el("section", {class: "panel capability-panel"},
    el("div", {class: "section-head"}, text("h2", title)), entries);
}

const count = value => value == null ? "未知" : new Intl.NumberFormat("zh-CN").format(value);

function downloadable(data, filename) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], {type: "application/json"}));
  const item = el("a", {href: url, download: filename});
  document.body.append(item);
  item.click();
  item.remove();
  setTimeout(() => URL.revokeObjectURL(url), 500);
}

function activitySamples(filters, signal) {
  const content = el("div", {}, blank("读取近期真实会话"));
  const section = capabilitySection("用量、活动与主题", content);
  api("analysis-sample", filters, {signal}).then(data => {
    const statuses = el("div", {class: "capability-body inline wrap"},
      pill("已读 " + data.read + " / " + data.total + " 个来源"),
      data.partial ? pill("有界样本", "amber") : null,
      data.unreadable ? pill(data.unreadable + " 个不可读", "amber") : null,
      button("导出分析 JSON", () => downloadable(data, "project-dashboard-analysis.json")));
    const groups = data.topics.map(([word, members]) => el("details", {class: "capability-body"},
      text("summary", word + " · " + members.length + " 个会话"),
      el("ul", {}, members.map(item => el("li", {}, link(item.title, sessionLink(item)))))));
    const rows = data.reports.map(({session, report}) => {
      const used = report.usage?.total;
      const failures = report.explicitOutcomes.failed || 0;
      const known = failures + (report.explicitOutcomes.ok || 0);
      const details = [
        prettyAgent(session.agent), "Token " + count(used), "记录跨度 " + (report.observedSpan == null ? "未知" : report.observedSpan + " 秒"),
        "明确标记的工具失败 " + (known ? failures + "/" + known : "未知"),
        report.repeated.length ? "重复调用 " + report.repeated.map(([name, n]) => name + " × " + n).join("、") : null,
        Object.keys(report.models).length ? "模型 " + Object.keys(report.models).join("、") : "模型未知",
      ].filter(Boolean);
      return capability(session.title, report.partial ? "部分覆盖" : "可用", details.join(" · "),
        link("查看记录", sessionLink(session), "button"));
    });
    content.replaceChildren(statuses, ...rows, el("div", {class: "section-head"}, text("h2", "相似主题")),
      ...groups, groups.length ? text("p", "按会话标题的共享词项分组。", "coverage muted") : blank("样本里暂无重复的标题词项"));
  }).catch(error => { if (!signal.aborted) content.replaceChildren(errorBlock(error)); });
  return section;
}

async function analysisPage(p, signal) {
  const metadata = await status(signal);
  const filters = scope(p);
  const selector = el("select", {"aria-label": "分析范围"},
    el("option", {value: ""}, "全部 Agent"),
    metadata.agents.map(agent => el("option", {value: agent.id}, agent.name)));
  selector.value = filters.agent || "";
  selector.addEventListener("change", () => { location.hash = to("analysis", {agent: selector.value || null}); });
  const result = await api("overview", filters, {signal});
  const flags = el("div", {class: "inline wrap"},
    pill(result.total + " 个会话来源"), pill(result.archivedOnly + " 个仅有本机副本"),
    pill(result.unknownStart + " 个开始时间未知"),
    result.partial ? pill("部分覆盖", "amber") : null,
    result.scanning ? pill("目录更新中") : null);
  function scopeEntry(href, title, total, detail, maximum) {
    const bar = maximum ? el("span", {class: "scope-meter", "aria-hidden": "true"}, el("i")) : null;
    if (bar) bar.style.setProperty("--ratio", (total / maximum * 100) + "%");
    return el("a", {class: "analysis-scope-entry", href}, el("div", {},
      text("strong", title), detail ? el("small", {class: "muted path", title: detail}, detail) : null, bar),
      text("span", count(total), "number"), el("span", {"aria-hidden": "true"}, "→"));
  }
  const dateRows = result.days.map(([date, total]) => scopeEntry(
    to("observe", {...filters, day: null, startedDay: date, section: "sessions"}), date, total));
  const peakWorkspace = Math.max(1, ...result.workspaces.map(row => row.count));
  const workspaceRows = result.workspaces.map(row => scopeEntry(
    to("observe", {agent: row.agent, workspace: row.workspace, section: "sessions"}), workspaceName(row.workspace),
    row.count, prettyAgent(row.agent) + " · " + (row.workspace || "目录未提供"), peakWorkspace));
  function summarySection(title, rows, empty, note) {
    return capabilitySection(title, note ? text("small", note, "analysis-unit muted") : null,
      rows.length ? rows.slice(0, 5) : blank(empty),
      rows.length > 5 ? el("details", {class: "analysis-more"},
        text("summary", "其余 " + count(rows.length - 5) + " 项"), rows.slice(5)) : null);
  }
  const activeScope = [filters.workspace, filters.day].filter(Boolean);
  return el("div", {class: "page analysis-page"}, heading("本地分析", "查看会话活动，再下钻到原始记录和时间选区。", selector),
    activeScope.length ? el("div", {class: "inline wrap analysis-scope"},
      text("span", activeScope.join(" · "), "muted path"),
      link("清除筛选", to("analysis", {agent: filters.agent}), "button")) : null, flags,
    activityChart({title: "会话活动", basis: "按开始时间 · UTC",
      series: [{id: filters.agent, label: filters.agent ? prettyAgent(filters.agent) : "全部 Agent", days: result.days}],
      preferenceKey: "analysis:" + (filters.agent || ""),
      selectedDate: filters.day, partial: result.partial || result.scanning ? "部分覆盖 · 仅统计可读来源" : null,
      href: date => to("observe", {...filters, day: null, startedDay: date, section: "sessions"})}),
    el("div", {class: "analysis-columns"},
      activitySamples(filters, signal),
      el("aside", {"aria-label": "按日期或目录浏览"},
        summarySection("活动日期", dateRows, "暂无可统计的开始时间", "会话来源数 · 按开始时间（UTC）"),
        summarySection("常用工作目录", workspaceRows, "暂无目录记录", "会话来源数"))),
    capabilitySection("分析口径",
      capability("分段词云与工具事件", "可用", "在会话选区内可按词或工具定位原文。", link("打开会话搜索", to("search", filters), "button")),
      capability("用量与失败率", "部分接通", "用量取每个来源最后一个可读快照；失败率只统计明确标记状态的工具结果。"),
      capability("成本", "按会话估算", "在会话用量面板可自行填写价格。")));
}

function integrationDraft(metadata) {
  const transport = el("select", {"aria-label": "接入方式"}, el("option", {value: "cli"}, "CLI"),
    el("option", {value: "mcp"}, "MCP · 待接入"), el("option", {value: "otel"}, "OTel · 待接入"));
  const target = el("input", {type: "text", placeholder: "例如：负责评审的 Agent", "aria-label": "接收方"});
  const agent = el("select", {"aria-label": "允许的来源"}, el("option", {value: ""}, "全部 Agent"),
    metadata.agents.map(item => el("option", {value: item.id}, item.name)));
  const workspace = el("input", {type: "text", placeholder: "绝对工作目录（可选）", "aria-label": "工作目录"});
  const scopes = [["search", "搜索会话"], ["read", "读取证据"], ["handoff", "读取接力材料"]].map(([value, name]) =>
    ({value, input: el("input", {type: "checkbox", checked: ""}), name}));
  const scopeFields = scopes.map(item => el("label", {}, item.input, " ", item.name));
  const preview = text("pre", "", "integration-preview");
  const render = () => {
    const body = {format: "project-dashboard-integration-draft", status: "draft", transport: transport.value,
      recipient: target.value.trim() || null, agent: agent.value || null, workspace: workspace.value.trim() || null,
      tools: scopes.filter(item => item.input.checked).map(item => item.value)};
    preview.textContent = JSON.stringify(body, null, 2);
    return body;
  };
  const fields = el("div", {class: "capability-body", oninput: render, onchange: render},
    el("div", {class: "inline wrap"}, el("label", {}, "接入方式 ", transport), el("label", {}, "接收方 ", target),
      el("label", {}, "来源 ", agent), el("label", {}, "工作目录 ", workspace)),
    el("div", {class: "inline wrap"}, scopeFields), preview,
    text("p", "这是接入草稿。来源与能力范围需要服务端授权后才生效。", "muted"),
    button("导出配置草稿", () => downloadable(render(), "project-dashboard-integration-draft.json")));
  render();
  return capabilitySection("配置接入方案", fields);
}

async function integrationsPage(signal) {
  const metadata = await status(signal);
  const command = "python3 -B read.py --port " + location.port + " search '聊天记录备份'";
  return el("div", {class: "page"}, heading("Agent 接入", "从其他本机 Agent 读取 Agent Reflect 中的记录。"),
    capabilitySection("给 Agent 提供信息",
      capability("只读 CLI", "可用", "在仓库根目录执行。支持搜索、原文引用和接力材料。", button("复制搜索命令", () => clipboard(command))),
      capability("MCP 查询", "待接入", "查询范围与可用工具可先填写在下面的接入草稿。"),
      capability("访问范围", "本机账户", "当前接口供本机调用。按 Agent、目录和会话划分的授权待接入。")),
    integrationDraft(metadata),
    capabilitySection("扩展与分发",
      capability("监控与反射插件", "部分接通", "现有日志连接器、进程观测和分析分别提供能力。插件安装、启停和外部接入待接入。", link("查看数据源", to("sources"), "button")),
      capability("OpenTelemetry 导入与导出", "待接入", "需要把外部事件映射到平台对象和来源证据。", link("导出本地分析", to("analysis"), "button")),
      capability("桌面应用", "待打包", "当前通过本机 Web 使用，桌面安装、托盘和系统通知待接入。")));
}

function libraryPanel(signal) {
  const jobs = el("div", {class: "inline wrap"});
  const cards = el("div", {});
  const directory = text("p", "", "coverage muted path");
  const post = (path, body) => api(path, {}, {
    method: "POST", signal, headers: {"X-Project-Dashboard": "local", "Content-Type": "application/json"},
    body: body ? JSON.stringify(body) : undefined,
  });
  const rebuild = button("更新归档与索引", async () => {
    try { await post("library/rebuild"); await update(); }
    catch (error) { if (!signal.aborted) flash(error.message); }
  });
  function fill(profile) {
    const preservation = el("select", {},
      el("option", {value: "reference"}, "来源引用"), el("option", {value: "archive"}, "保留本机规范化副本"));
    const retrieval = el("select", {},
      el("option", {value: "scan"}, "按需扫描"), el("option", {value: "index"}, "本机索引加速"));
    preservation.append(el("option", {value: "snapshot", disabled: ""}, "原貌快照 · 待接入"));
    retrieval.append(el("option", {value: "semantic", disabled: ""}, "语义检索 · 待接入"));
    preservation.value = profile.preservation;
    retrieval.value = profile.retrieval;
    const summary = text("p", "", "muted");
    const row = el("div", {class: "source-row policy-row"},
      el("div", {}, text("strong", prettyAgent(profile.agent) + (profile.scope === "archive" ? " · 源归档目录" : " · 会话目录")), summary),
      el("div", {class: "inline wrap"}, el("label", {}, "保留方式 ", preservation),
        el("label", {}, "检索方式 ", retrieval)));
    row.summary = summary;
    const save = button("应用", async () => {
      if (row.policy.preservation === "archive" && preservation.value === "reference"
          && !confirm("切换后会移除本平台保存的这个来源副本。确定切换？")) return;
      save.disabled = true;
      try {
        const data = await post("library/policy", {agent: profile.agent, scope: profile.scope,
          preservation: preservation.value, retrieval: retrieval.value});
        draw(data);
        flash("策略已保存");
      } catch (error) { if (!signal.aborted) flash(error.message); }
      finally { save.disabled = false; }
    });
    row.append(save);
    return row;
  }
  const rows = new Map();
  function draw(data) {
    const job = data.job;
    jobs.replaceChildren(pill(job.running ? "处理中 " + job.done + " / " + job.total : "后台任务空闲"),
      rebuild);
    if (job.failed) jobs.append(pill(job.failed + " 个来源未完整处理", "amber"));
    if (job.error) jobs.append(pill(job.error, "amber"));
    directory.textContent = "本机数据目录 · " + data.directory;
    for (const profile of data.profiles) {
      const id = profile.agent + "/" + profile.scope;
      if (!rows.has(id)) {
        rows.set(id, fill(profile));
        cards.append(rows.get(id));
      }
      const row = rows.get(id);
      row.policy = profile;
      row.summary.textContent = "已保存 " + profile.archived + " · 来源离线副本 " + profile.offline +
        " · 当前索引 " + profile.indexed + " / " + profile.files +
        (profile.partialArchives ? " · " + profile.partialArchives + " 份为部分归档" : "");
    }
    rebuild.disabled = job.running;
  }
  const update = () => api("library", {}, {signal}).then(draw).catch(error => {
    if (!signal.aborted) jobs.replaceChildren(text("span", error.message, "muted"), rebuild);
  });
  update();
  const poll = setInterval(update, 3500);
  signal.addEventListener("abort", () => clearInterval(poll), {once: true});
  return el("section", {class: "panel policy"}, el("div", {class: "section-head"},
    text("h2", "按来源设置"), jobs), directory, cards,
    text("p", "选择本机副本会保留解析后的消息和工具载荷。索引保留派生过滤数据，命中仍需回读证据。", "muted"));
}

async function sourcePage(signal) {
  const data = await status(signal);
  const scanTime = text("span", "", "muted right");
  const sources = el("div", {});
  const scanFeedback = el("p", {class: "source-feedback muted", role: "status"});
  let requesting = false;
  let scanAtRequest;
  const update = button("重新扫描", async () => {
    requesting = true;
    scanAtRequest = meta?.observedAt;
    update.disabled = true;
    scanFeedback.textContent = "正在请求扫描…";
    try {
      await api("scan", {}, {method: "POST", signal, headers: {"X-Project-Dashboard": "local"}});
      scanFeedback.textContent = "扫描请求已提交。";
      await status(signal);
    } catch (error) {
      scanAtRequest = undefined;
      if (!signal.aborted) scanFeedback.textContent = "无法请求扫描。" + error.message;
    } finally {
      requesting = false;
      update.disabled = Boolean(meta?.scanning);
    }
  });
  function render(current) {
    update.disabled = requesting || current.scanning;
    update.textContent = current.scanning ? "正在扫描" : "重新扫描";
    scanTime.textContent = current.observedAt ? "最近扫描 " + time(current.observedAt) : "等待首次扫描";
    if (scanAtRequest !== undefined && !current.scanning && scanAtRequest !== current.observedAt) {
      scanAtRequest = undefined;
      scanFeedback.textContent = "来源目录已更新。";
    }
    const coverageStates = {ready: "已读取目录", partial: "部分覆盖", missing: "目录缺失"};
    const rows = current.coverage.map(source => el("div", {class: "source-row"},
      el("div", {}, text("strong", prettyAgent(source.agent) + (source.scope === "archive" ? " · 归档" : " · 会话")),
        text("p", source.root, "muted path")),
      el("div", {class: "source-ratio"},
        text("span", count(source.read) + " / " + count(source.files) + " 个文件", "number"),
        source.files ? el("meter", {min: 0, max: source.files, value: source.read,
          "aria-label": "已读取文件比例"}) : null),
      pill(coverageStates[source.state] || "覆盖未知", source.state === "ready" ? "complete" : "amber")));
    sources.replaceChildren(...(rows.length ? rows : [blank(current.scanning ? "正在扫描来源目录" : "暂无可显示的来源目录")]));
  }
  document.addEventListener("dashboard-status", event => render(event.detail), {signal});
  render(data);
  return el("div", {class: "page sources-page"}, heading("数据源", "查看连接器覆盖并管理归档和索引。", update),
    scanFeedback,
    el("section", {class: "panel"}, el("div", {class: "section-head"}, text("h2", "连接器覆盖"), scanTime), sources),
    libraryPanel(signal),
    capabilitySection("服务与接入能力",
      capability("本机查询 API", "可用", "网页、CLI 和本地分析通过同一服务查询记录。"),
      capability("Codex / DSH 日志", "可用", "发现会话、读取事件、记录目录覆盖。",
        button("导出来源覆盖", () => downloadable({observedAt: meta?.observedAt, coverage: meta?.coverage || []}, "project-dashboard-coverage.json"))),
      capability("系统进程观测", "部分接通", "本机进程与会话的绑定，以及等待或结束信号待接入。", link("打开观测", to("observe"), "button")),
      capability("Kimi 与其他 Agent", "待接入", "新增连接器后可从本机观测进入。"),
      capability("Hooks、OTel 与运行协议", "待接入", "预留事件推送、运行时能力和主动反射入口。")));
}

function clipboard(content) {
  return navigator.clipboard.writeText(content).then(() => flash("已复制"), error => flash(error.message));
}

function eventItem(event) {
  return el("div", {}, el("div", {class: "event-label"}, pill(labels[event.kind] || event.kind, event.kind),
    event.label ? text("strong", event.label) : null, event.outcome === "failed" ? pill("来源标记失败", "amber") : null,
    text("span", time(event.time, clock), "number muted")),
    text("div", event.text || (event.kind === "reasoning" ? "来源没有可读摘要" : "无文本预览"), "event-text"));
}

async function renderEvidence(pane, row, event, signal, returnToEvent) {
  const skeleton = el("div", {role: "status"}, blank("正在从来源读取", row.file + " · " + event.line));
  pane.replaceChildren(skeleton);
  const req = {line: event.line, stamp: event.stamp};
  try {
    const first = await api(rowPath(row.key, "/evidence"), req, {signal});
    if (!pane.contains(skeleton)) return;
    const content = el("pre", {tabindex: "0", "aria-label": "证据原文"}, first.text || "来源未提供文本");
    const anchor = location.origin + "/" + sessionLink(row, "#observe", first, "focus");
    const copy = button("复制证据链接", () => clipboard(anchor));
    const draft = button("复制接力材料", () => clipboard([
      "# 会话接力", "", "来源：" + prettyAgent(row.agent), "会话：" + row.title, "工作目录：" + (row.cwd || "未提供"),
      "时间：" + time(first.time), "证据：" + anchor, "", "## 证据摘录", "", first.text.slice(0, 1800)
    ].join("\n")));
    let next = first.next;
    const progress = el("small", {class: "muted number", role: "status"},
      first.next == null ? count(first.total) + " 字符" : "已读取 " + count(first.next) + " / " + count(first.total) + " 字符");
    const more = button("继续读取", async () => {
      more.disabled = true;
      try {
        const part = await api(rowPath(row.key, "/evidence"), {...req, offset: next}, {signal});
        if (!pane.contains(content)) return;
        content.append(part.text);
        next = part.next;
        more.hidden = next == null;
        progress.textContent = "已读取 " + count(next ?? part.total) + " / " + count(part.total) + " 字符";
      } catch (error) {
        if (error.name !== "AbortError" && pane.contains(content)) progress.textContent = "继续读取失败，可重试。" + error.message;
      } finally { more.disabled = false; }
    });
    more.hidden = next == null;
    pane.replaceChildren(el("div", {class: "section-head"}, text("h2", "事件证据"), pill(labels[first.kind] || first.kind), returnToEvent ?
        button("回到事件", returnToEvent, "button quiet evidence-return right") : null),
      el("div", {class: "evidence-body"}, text("strong", first.label || labels[first.kind]),
        text("div", row.file + " · 原始行 " + first.line, "muted path"),
        text("small", time(first.time) + " · 直接记录", "muted"),
        el("div", {class: "inline evidence-actions"}, copy, draft, progress),
        content, el("div", {class: "inline"}, more)));
  } catch (error) {
    if (error.name !== "AbortError" && pane.contains(skeleton)) {
      skeleton.replaceWith(blank("证据暂时无法读取", error.message,
        el("div", {class: "inline wrap"}, button("重试", () => renderEvidence(pane, row, event, signal, returnToEvent)),
          returnToEvent ? button("回到事件", returnToEvent) : null)));
    }
  }
}

function handoffPanel(row, signal) {
  const result = el("div", {class: "cloud-result", hidden: ""});
  let revision = 0;
  const open = async (range = {}) => {
    const request = ++revision;
    result.hidden = false;
    result.replaceChildren(blank("正在整理接力材料"));
    try {
      const data = await api(rowPath(row.key, "/handoff"), range, {signal});
      if (request !== revision) return;
      const evidence = [data.firstRequest, data.latestAnswer, ...data.recent].filter(Boolean);
      const lines = ["# 会话接力", "", "Agent：" + prettyAgent(row.agent), "会话：" + row.title,
        "目录：" + (row.cwd || "未提供"), "范围：" + (range.start ? time(range.start) + " — " + time(range.end) : "整条会话"),
        "覆盖：" + (data.partial ? "部分可读记录" : "当前来源的可读记录"), "",
        "## 事件统计", ...Object.entries(data.counts).map(([kind, count]) => "- " + (labels[kind] || kind) + "：" + count)];
      if (data.tools.length) lines.push("- 常用工具：" + data.tools.map(([name, n]) => name + " × " + n).join("、"));
      lines.push("", "## 证据", "");
      for (const event of evidence) {
        const url = location.origin + "/" + sessionLink(row, "#observe", event, "focus");
        lines.push("- " + (event.label || labels[event.kind]) + " · 原始行 " + event.line + " · " + url + "\n\n" + event.text + "\n");
      }
      const draft = el("textarea", {rows: 9, class: "handoff-draft", "aria-label": "可编辑的接力材料"});
      draft.value = lines.join("\n");
      result.replaceChildren(el("div", {class: "inline wrap"},
        text("strong", "接力材料"), data.partial ? pill("部分覆盖", "amber") : null,
        button("复制材料", () => clipboard(draft.value)), button("收起", () => { result.hidden = true; })),
        draft, text("small", "内容来自当前可读记录，发送前可补充目标和待办。", "muted"));
    } catch (error) {
      if (!signal.aborted && request === revision) result.replaceChildren(errorBlock(error));
    }
  };
  return {open, result};
}

function costEstimator(usage) {
  const fields = [
    ["新输入", usage.input == null || usage.cached == null ? null : usage.input - usage.cached],
    ["缓存读取", usage.cached], ["输出", usage.output]
  ];
  const controls = fields.map(([label, tokens]) => {
    const input = el("input", {type: "number", min: 0, step: "any", "aria-label": label + "每百万 Token 价格"});
    return {input, tokens, field: el("label", {}, label + " ", input)};
  });
  const total = text("p", "填写同一币种的每百万 Token 价格。", "muted");
  const update = () => {
    const values = controls.map(({input, tokens}) =>
      tokens == null || tokens < 0 || (tokens > 0 && (!input.value || !input.validity.valid))
        ? null : tokens * Number(input.value || "0") / 1000000);
    total.textContent = values.some(value => value == null || !Number.isFinite(value))
      ? "仍缺价格或来源计数。"
      : "按输入价格估算 " + values.reduce((sum, value) => sum + value, 0).toLocaleString("zh-CN", {maximumFractionDigits: 6});
  };
  controls.forEach(({input}) => input.addEventListener("input", update));
  return el("details", {class: "capability-body"},
    text("summary", "估算成本"), el("div", {class: "inline wrap"}, controls.map(item => item.field)), total,
    text("small", "根据最后一个可读用量快照估算。价格由你提供，模型切换和其他计费项目需另行考虑。", "muted"));
}

function sessionCapabilities(row, signal, handoff, filterEvents) {
  const context = el("div", {}, blank("加载可见的上下文与用量"));
  const draft = el("textarea", {rows: 4, class: "handoff-draft", "aria-label": "反射提示词草稿"});
  const preset = el("select", {"aria-label": "反射模板"},
    el("option", {value: "请说明本轮任务的目标、进展、阻塞和下一步，引用相关记录。"}, "进展与阻塞"),
    el("option", {value: "请总结已经确认的决定、依据和尚待确认的事项，引用相关记录。"}, "总结决定"),
    el("option", {value: "请写一份接力说明，列出工作目录、当前产物、剩余任务与证据。"}, "任务接力"));
  draft.value = preset.value;
  preset.addEventListener("change", () => { draft.value = preset.value; });
  const draftData = () => ({agent: row.agent, session: row.nativeId, source: row.key, workspace: row.cwd,
    prompt: draft.value, template: preset.selectedOptions[0].textContent, state: "draft"});
  const reflection = el("details", {class: "panel capability-panel"},
    text("summary", "反射操作", "capability-summary"),
    capability("后台反射", "可用", "从当前会话记录生成结果，反射页保留每次运行。", reflectButton(sessionTarget(row))),
    capability("从现有记录整理", "可用", "根据本地记录生成带出处的接力材料。", button("整理会话接力", () => handoff.open())),
    capability("向源 Agent 询问", "草稿可用", "目标为当前会话。发送需要连接器定位活动会话并取得授权。"),
    el("div", {class: "capability-body"}, preset, draft,
      el("div", {class: "inline wrap"},
        button("复制提示词草稿", () => clipboard(draft.value)),
        button("导出请求草稿", () => downloadable(draftData(), "reflection-request-draft.json")),
        el("button", {type: "button", disabled: ""}, "发送给源 Agent"))));
  const inspector = el("details", {class: "panel capability-panel"},
    text("summary", "上下文、模型与用量", "capability-summary"), context,
    capability("Skills、当前窗口与分类 Token", "待接入", "来源中独立的 Skills 清单及上下文窗口快照尚未接入。"));
  const evidence = (name, event) => link(name, sessionLink(row, location.hash, event, "focus"), "button");
  let loaded = false;
  inspector.addEventListener("toggle", async () => {
    if (loaded || !inspector.open) return;
    loaded = true;
    try {
      const report = await api(rowPath(row.key, "/report"), {}, {signal});
      const models = Object.entries(report.models);
      const entries = el("div", {class: "capability-body inline wrap"},
        pill("来源记录"), report.partial ? pill("部分覆盖", "amber") : null,
        button("查看上下文与压缩事件", () => filterEvents({kinds: "context,compaction"})));
      context.replaceChildren(entries,
        capability("累计用量快照", report.usage ? "可用" : "未知",
          report.usage ? ["输入 " + count(report.usage.input), "缓存 " + count(report.usage.cached),
            "输出 " + count(report.usage.output), "总量 " + count(report.usage.total)].join(" · ") : "未在读取范围内找到用量记录。",
          report.usage ? evidence("打开用量证据", report.usage.evidence) : null),
        ...models.map(([name, event]) => capability("模型 · " + name, "可用", "由会话记录提供", evidence("查看记录", event))),
        ...(report.usage ? [costEstimator(report.usage)] : []),
        ...report.context.map(event => capability(event.label || labels[event.kind], "可用", "原始行 " + event.line, evidence("查看证据", event))),
        ...report.failures.map(event => capability(event.label || labels[event.kind], "来源标记失败", time(event.time), evidence("查看失败证据", event))),
        capability("工具调用", report.tools.length ? "可用" : "暂无记录",
          report.tools.map(([tool, total]) => tool + " × " + total).join("、"),
          button("查看工具记录", () => filterEvents({kinds: "tool_input,tool_output"}))));
    } catch (error) {
      loaded = false;
      if (!signal.aborted) context.replaceChildren(errorBlock(error));
    }
  });
  return el("div", {class: "session-capabilities"}, inspector, reflection);
}

function timeline(row, signal, filterEvents, openHandoff, initialRange) {
  const panel = el("section", {class: "panel timeline-panel"},
    el("div", {class: "section-head"}, text("h2", "分段分析"), text("small", "按事件发生时间", "muted")),
    blank("正在读取时间分布"));
  const placeholder = panel.lastChild;
  api(rowPath(row.key, "/analysis"), {}, {signal}).then(data => {
    if (!data.first || !data.last) {
      placeholder.replaceWith(blank("来源没有可用的事件时间"));
      return;
    }
    const first = Date.parse(data.first);
    const last = Date.parse(data.last);
    const span = last - first;
    const low = el("input", {type: "range", min: 0, max: 1000, step: 1, value: 0, "aria-label": "选区开始"});
    const high = el("input", {type: "range", min: 0, max: 1000, step: 1, value: 1000, "aria-label": "选区结束"});
    const move = el("input", {type: "range", min: 0, max: 0, step: 1, value: 0, "aria-label": "整体平移选区"});
    const plot = el("canvas", {class: "histogram", "aria-label": "会话事件时间分布"});
    const range = text("div", "", "inline number");
    const cloud = el("div", {class: "cloud-result"}, blank("选择片段后查看本地词频"));
    const reset = button("查看全部事件", () => filterEvents({}), "button quiet");
    let selectionRequest = 0;
    let pending;
    const bound = stamp => span && Number.isFinite(Date.parse(stamp))
      ? Math.min(1000, Math.max(0, Math.round((Date.parse(stamp) - first) / span * 1000))) : null;
    let a = bound(initialRange?.start) ?? 0;
    let b = Math.max(a, bound(initialRange?.end) ?? 1000);
    const at = n => new Date(first + span * n / 1000).toISOString();
    low.value = a;
    high.value = b;
    move.max = 1000 - (b - a);
    move.value = a;
    move.disabled = !span || b - a === 1000;

    function paint() {
      const ctx = plot.getContext("2d");
      const width = plot.clientWidth;
      if (!width) return;
      const height = 90;
      const dpr = window.devicePixelRatio || 1;
      plot.width = width * dpr;
      plot.height = height * dpr;
      ctx.scale(dpr, dpr);
      ctx.fillStyle = "#182237";
      ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = "#304751";
      ctx.fillRect(a * width / 1000, 0, (b - a) * width / 1000, height);
      const max = Math.max(1, ...data.bins);
      const step = width / data.bins.length;
      data.bins.forEach((n, index) => {
        if (!n) return;
        const h = Math.max(1, n / max * (height - 12));
        ctx.fillStyle = index / data.bins.length >= a / 1000 && index / data.bins.length < b / 1000 ? "#c9ed8e" : "#91a0bb";
        ctx.fillRect(index * step, height - h, Math.max(1, step - 2), h);
      });
      ctx.strokeStyle = "#d8f8a1";
      ctx.lineWidth = 2;
      for (const point of [a, b]) {
        const x = Math.max(1, Math.min(width - 1, point * width / 1000));
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
        ctx.stroke();
      }
      range.textContent = time(at(a)) + " — " + time(at(b));
    }

    async function analyze() {
      const id = ++selectionRequest;
      const selected = {start: at(a), end: at(b)};
      cloud.replaceChildren(blank("正在统计选区"));
      try {
        const slice = await api(rowPath(row.key, "/analysis"), selected, {signal});
        if (id !== selectionRequest) return;
        const total = el("div", {class: "inline wrap"}, pill(slice.read + " 个事件"),
          slice.undated ? pill(slice.undated + " 个无时间戳") : null,
          slice.partial ? pill("部分覆盖", "amber") : null,
          button("查看选区事件", () => filterEvents(selected), "button quiet"),
          button("整理选区接力", () => openHandoff(selected), "button quiet"),
          reflectButton(sessionTarget(row, selected), "反射选区"), reset);
        const top = slice.words[0]?.[1] || 1;
        const words = el("div", {class: "cloud"}, slice.words.map(([word, count]) => {
          const level = Math.min(4, Math.max(1, Math.ceil(4 * Math.sqrt(count / top))));
          const item = button(word, () => filterEvents({...selected, word}), "word word-" + level);
          item.title = word + " · " + count + " 次，点击查阅匹配事件";
          return item;
        }));
        const actionWords = el("div", {class: "inline wrap"}, text("strong", "选区工具"),
          slice.actions.map(([name, n]) => button(name + " " + n,
            () => filterEvents({...selected, word: name, kinds: "tool_input"}), "button quiet")));
        cloud.replaceChildren(total, slice.words.length ? words : blank("这段没有可统计的消息文字"),
          text("small", "词云统计用户与 Agent 消息，中文按连续双字片段计数。", "muted"), actionWords);
      } catch (error) {
        if (error.name !== "AbortError" && id === selectionRequest) cloud.replaceChildren(errorBlock(error));
      }
    }

    function update(nextA, nextB) {
      a = nextA;
      b = nextB;
      low.value = a;
      high.value = b;
      move.max = 1000 - (b - a);
      move.value = a;
      move.disabled = !span || b - a === 1000;
      paint();
      selectionRequest++;
      clearTimeout(pending);
      pending = setTimeout(analyze, 330);
    }

    low.addEventListener("input", () => update(Math.min(Number(low.value), b), b));
    high.addEventListener("input", () => update(a, Math.max(Number(high.value), a)));
    move.addEventListener("input", () => update(Number(move.value), Number(move.value) + (b - a)));
    let drag;
    plot.addEventListener("pointerdown", event => {
      if (!span) return;
      const point = event.offsetX / plot.clientWidth * 1000;
      const tolerance = 11000 / plot.clientWidth;
      const edge = Math.abs(point - a) <= tolerance ? "start" : Math.abs(point - b) <= tolerance ? "end" : null;
      if (!edge && (point < a || point > b)) return;
      drag = {point, a, b, edge};
      plot.setPointerCapture(event.pointerId);
    });
    plot.addEventListener("pointermove", event => {
      if (!drag) return;
      const point = Math.max(0, Math.min(1000, Math.round(event.offsetX / plot.clientWidth * 1000)));
      if (drag.edge === "start") return update(Math.min(point, b), b);
      if (drag.edge === "end") return update(a, Math.max(point, a));
      const start = Math.max(0, Math.min(1000 - (drag.b - drag.a), drag.a + Math.round(point - drag.point)));
      update(start, start + (drag.b - drag.a));
    });
    plot.addEventListener("lostpointercapture", () => { drag = undefined; });
    low.disabled = high.disabled = !span;
    const analyzeCurrent = button("统计当前选区", analyze, "button");
    placeholder.replaceWith(el("div", {class: "timeline-body"},
      el("div", {class: "timeline-caption"}, text("span", "事件数 / 时间段", "muted"), range), plot,
      el("div", {class: "range-controls"}, el("label", {}, "开始", low), el("label", {}, "结束", high),
        el("label", {}, "平移", move), analyzeCurrent),
      data.partial ? pill("时间分布仅覆盖已读记录", "amber") : null, cloud));
    const observer = new ResizeObserver(paint);
    observer.observe(plot);
    signal.addEventListener("abort", () => { observer.disconnect(); clearTimeout(pending); }, {once: true});
    paint();
  }).catch(error => { if (error.name !== "AbortError") placeholder.replaceWith(errorBlock(error)); });
  return panel;
}

function relationsPanel(current, relations, back) {
  const groups = [{id: "parents", title: "来源声明的上游"}, {id: "children", title: "关联子会话"},
    {id: "sameSession", title: "相同会话编号的其他文件"}];
  const sections = groups.map(group => {
    const found = relations[group.id] || [];
    return el("section", {class: "relation"},
      text("strong", group.title + " · " + found.length),
      found.length ? found.map(row => link(row.title, sessionLink(row, back))) :
        text("p", "当前目录未发现匹配记录", "muted"));
  });
  return el("details", {class: "panel capability-panel"},
    text("summary", "会话关系与工作目录", "capability-summary"),
    el("div", {class: "capability-body"},
      el("div", {class: "inline wrap"}, pill("当前会话"), text("span", current.nativeId || "原生编号未知", "path"),
        current.cwd ? link("打开工作目录会话", to("observe", {agent: current.agent, workspace: current.cwd, section: "sessions"}), "button") : null),
      el("div", {class: "relations relationship-grid"}, sections),
      text("small", "会话关系来自原生编号及父会话字段。目录相同的会话可在观测页一起浏览。", "muted")));
}

async function sessionPage(p, signal) {
  const key = p.get("id");
  const {session: row, relations} = await api(rowPath(key || ""), {}, {signal});
  const back = p.get("back");
  const line = Number(p.get("line")) || null;
  const focused = p.get("mode") === "focus" && line;
  const pane = el("aside", {class: "panel inspector", "aria-label": "事件证据"}, blank("事件证据", "点击任意消息或工具事件查看原文。"));
  const items = el("div", {class: "events"});
  const flowStatus = el("div", {class: "feed-status", "aria-live": "polite"});
  const readingStart = el("div", {class: "reading-start"});
  let after = focused ? Math.max(0, line - 32) : 0;
  let selected = line;
  let eventFilter = {};
  let run = 0;
  let opened = false;
  const more = button("继续阅读", () => load(false));
  const start = button("从头阅读", () => {
    eventFilter = {};
    start.hidden = true;
    updateEventGroups();
    resetEventList();
  }, "button quiet");
  start.hidden = !focused;

  function pick(event, node, reveal = false) {
    selected = event.line;
    items.querySelectorAll(".event").forEach(item => {
      item.classList.toggle("selected", item === node);
      item.setAttribute("aria-pressed", String(item === node));
    });
    opened = true;
    renderEvidence(pane, row, event, signal, () => {
      node.focus({preventScroll: true});
      node.scrollIntoView({block: "center"});
    });
    if (reveal && matchMedia("(max-width: 900px)").matches) {
      pane.scrollIntoView({block: "start"});
    }
  }

  async function load(replace) {
    const id = ++run;
    more.disabled = true;
    if (replace) {
      items.setAttribute("aria-busy", "true");
      items.replaceChildren(blank("正在读取事件"));
    }
    try {
      const batch = await api(rowPath(key, "/events"), {after, ...eventFilter}, {signal});
      if (id !== run) return;
      if (replace) items.replaceChildren();
      for (const event of batch.items) {
        const node = button(eventItem(event), () => pick(event, node, true), "event" + (selected === event.line ? " selected" : ""));
        node.setAttribute("aria-pressed", String(selected === event.line));
        items.append(node);
        if (selected === event.line && !opened) {
          if (p.get("stamp")) event.stamp = p.get("stamp");
          pick(event, node);
          if (!matchMedia("(max-width: 900px)").matches) requestAnimationFrame(() => {
            if (node.getBoundingClientRect().top > window.innerHeight - 80) readingStart.scrollIntoView({block: "start"});
          });
        }
      }
      if (focused && !opened && line && !Object.keys(eventFilter).length) {
        opened = true;
        renderEvidence(pane, row, {line, stamp: p.get("stamp")}, signal);
      }
      if (replace && !batch.items.length) items.append(blank("该范围暂无可显示的事件"));
      after = batch.next;
      more.hidden = after == null;
      const statusPills = [];
      if (eventFilter.word) statusPills.push(pill("词频匹配 · " + eventFilter.word));
      else if (eventFilter.start) statusPills.push(pill("仅选区事件"));
      if (eventFilter.kinds) statusPills.push(pill("已筛选事件种类"));
      if (batch.partial) statusPills.push(pill("部分覆盖", "amber"));
      flowStatus.replaceChildren(...statusPills);
    } catch (error) {
      if (id === run && error.name !== "AbortError") {
        if (replace) items.replaceChildren(blank("暂时无法读取事件", error.message, button("重试", () => load(true))));
        else flash(error.message);
      }
    } finally {
      if (id === run) {
        items.removeAttribute("aria-busy");
        more.disabled = false;
      }
    }
  }

  function resetEventList() {
    after = 0;
    selected = null;
    opened = true;
    flowStatus.replaceChildren();
    pane.replaceChildren(blank("事件证据", "选择当前列表中的事件查看原文。"));
    load(true);
  }

  function filterEvents(filter) {
    eventFilter = filter;
    start.hidden = !Object.keys(filter).length;
    updateEventGroups();
    resetEventList();
    readingStart.scrollIntoView({block: "start"});
  }

  const handoff = handoffPanel(row, signal);
  const backRoute = back?.startsWith("#") ? back : to("observe", {agent: row.agent});
  const backLabel = backRoute.startsWith("#search") ? "搜索结果" : backRoute.startsWith("#reflection") ? "反射记录" :
    backRoute.startsWith("#analysis") ? "本地分析" : backRoute.startsWith("#session") ? "上一条会话" : "观测";
  const eventGroups = [
    ["", "全部"], ["user,assistant", "对话"], ["tool_input,tool_output", "工具"], ["context,compaction", "上下文"],
  ].map(([kind, label]) => [kind, button(label, () => {
    if (!eventFilter.word && (eventFilter.kinds || "") === kind) return;
    const {start, end} = eventFilter;
    filterEvents({...(start ? {start, end} : {}), ...(kind ? {kinds: kind} : {})});
  }, "event-group")]);
  function updateEventGroups() {
    for (const [kind, control] of eventGroups) {
      control.setAttribute("aria-pressed", String(!eventFilter.word && (eventFilter.kinds || "") === kind));
    }
  }
  updateEventGroups();
  const sectionHead = el("div", {class: "section-head"}, text("h2", "事件记录"), flowStatus,
    el("div", {class: "right"}, start));
  readingStart.append(el("div", {class: "split reading"}, el("section", {class: "panel"},
    sectionHead, el("div", {class: "event-groups", role: "group", "aria-label": "按事件种类筛选"},
      eventGroups.map(([, control]) => control)), items, el("div", {class: "panel-actions"}, more)), pane));
  const segment = el("details", {class: "panel segment-tools",
    open: !focused || p.has("rangeStart") || p.has("rangeEnd") ? "" : null},
    text("summary", "时间选区与词云", "board-table-heading"));
  let timelineLoaded = false;
  function openTimeline() {
    if (!segment.open || timelineLoaded) return;
    timelineLoaded = true;
    segment.append(timeline(row, signal, filterEvents, handoff.open, {start: p.get("rangeStart"), end: p.get("rangeEnd")}));
  }
  segment.addEventListener("toggle", openTimeline);
  openTimeline();
  const page = el("div", {class: "page session-page"}, link("← " + backLabel, backRoute, "back"),
    heading(row.title, row.cwd || "目录未提供", el("div", {class: "inline wrap"},
      link("同目录分析", to("analysis", {agent: row.agent, workspace: row.cwd || ""}), "button"),
      button("整理接力", () => handoff.open()),
      reflectButton(sessionTarget(row)))),
    el("div", {class: "inline wrap session-meta"}, pill(prettyAgent(row.agent)),
      pill(row.availability === "archive" ? "本机归档副本" : row.scope === "archive" ? "源归档目录" : "本机来源"),
      pill("运行状态未知"), text("span", "记录开始 " + time(row.startedAt), "muted")),
    relationsPanel(row, relations, location.hash), handoff.result, segment, readingStart,
    sessionCapabilities(row, signal, handoff, filterEvents));
  load(true);
  return page;
}

async function navigate() {
  if (reflectionDialog?.open) reflectionDialog.close();
  const hash = location.hash || "#observe";
  const previous = currentRoute;
  if (previous) {
    const table = app.querySelector(".board-table-scroll");
    const activeLink = document.activeElement?.closest("a[href^='#session']");
    viewPositions.set(previous.hash, {
      pageY: window.scrollY, tableY: table?.scrollTop, tableX: table?.scrollLeft,
      rowCount: table?.querySelector("tbody")?.rows.length,
      href: app.contains(activeLink) ? activeLink.getAttribute("href") : previous.returnTo,
    });
    if (viewPositions.size > 100) viewPositions.delete(viewPositions.keys().next().value);
  }
  const position = viewPositions.get(hash);
  const returned = previous?.view === "session" && previous.p.get("back") === hash;
  function restore(page) {
    const table = page.querySelector(".board-table-scroll");
    if (table && position) {
      table.scrollTop = position.tableY || 0;
      table.scrollLeft = position.tableX || 0;
    }
    if (position) window.scrollTo(0, position.pageY);
    if (returned && position?.href) {
      const anchor = Array.from(page.querySelectorAll("a[href^='#session']")).find(
        node => node.getAttribute("href") === position.href);
      if (anchor && anchor.offsetParent) {
        anchor.scrollIntoView({block: "nearest", inline: "nearest"});
        anchor.focus({preventScroll: true});
      }
    }
  }
  const epoch = ++generation;
  pageController?.abort();
  pageController = new AbortController();
  const {signal} = pageController;
  const active = route();
  const label = {observe: "本机观测", session: "会话阅读", search: "搜索", reflection: "反射",
    analysis: "本地分析", sources: "数据源", integrations: "Agent 接入"};
  document.querySelector("#route-label").textContent = label[active.view] || label.observe;
  document.title = (label[active.view] || label.observe) + " · Agent Reflect";
  currentRoute = {...active, hash};
  app.dataset.waiting = "no";
  document.querySelectorAll("[data-route]").forEach(item => {
    const on = item.dataset.route === (active.view === "session" ? "observe" : active.view);
    if (on) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  });
  app.replaceChildren(blank("正在打开"));
  try {
    let page;
    switch (active.view) {
      case "sources": page = await sourcePage(signal); break;
      case "analysis": page = await analysisPage(active.p, signal); break;
      case "integrations": page = await integrationsPage(signal); break;
      case "reflection": page = reflectionPage(active.p, signal); break;
      case "search":
        if (!meta) await status(signal);
        page = await search(active.p, signal, restore);
        break;
      case "session": page = await sessionPage(active.p, signal); break;
      default: page = await observe(active.p, signal, position?.rowCount);
    }
    if (epoch === generation) {
      app.replaceChildren(page);
      const section = active.view === "observe" ? active.p.get("section") : null;
      const jumpTarget = {sessions: "agent-sessions", dates: "agent-dates", statistics: "agent-dates", runtime: "agent-runtime"}[section];
      if (position) restore(page);
      else if (jumpTarget) document.getElementById(jumpTarget)?.scrollIntoView();
      else window.scrollTo(0, 0);
    }
  } catch (error) {
    if (epoch === generation && error.name !== "AbortError") app.replaceChildren(errorBlock(error));
  }
}

function openSearch() {
  if (route().view === "search") app.querySelector("input[type=search]")?.focus();
  else location.hash = to("search");
}
document.querySelector(".skip-link").addEventListener("click", event => {
  event.preventDefault();
  app.focus({preventScroll: true});
  window.scrollTo(0, 0);
});
document.querySelector("#quick-search").addEventListener("click", openSearch);
document.addEventListener("keydown", event => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    openSearch();
  }
});
app.addEventListener("click", event => {
  if (!currentRoute || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
  const anchor = event.target.closest("a[href^='#session']");
  if (anchor) currentRoute.returnTo = anchor.getAttribute("href");
});
window.addEventListener("hashchange", () => navigate());
setInterval(() => status().catch(() => { badge.textContent = "本机服务失联"; }), 6000);
navigate();
