// 虚构的本机工作记录。演示独立运行，仅读取这份数据。
const agents = [
  {name: 'Codex', color: '#90b2ff', symbol: 'codex'},
  {name: 'DeepSeek', color: '#73c5b1', symbol: 'deepseek'},
  {name: 'Claude Code', color: '#e4a083', symbol: 'claude'}
];

const metrics = [
  {name: '活动事件', unit: '次', key: 'events'},
  {name: '工具调用', unit: '次', key: 'calls'},
  {name: 'Token 用量', unit: 'Token', key: 'tokens'}
];

const tasks = [
  ['Agent Reflect', '优化会话时间轴的拖选体验', 'Timeline.ts', '拖动选区时，事件列表会把时间轴顶出视口。保留读到的位置。', '把拖动预览与事件更新分开，松开手柄后再更新事件列表。', ['时间轴', '拖选', '事件', '手柄', '视口', '预览']],
  ['ColorStudio', '修复 Lightroom 导出时的色彩偏移', 'ExportProfile.lua', '检查 Display P3 照片导出到 sRGB 后的肤色偏移。', '在输出阶段读取照片的色彩配置，避免二次转换。', ['色彩', '导出', 'Lightroom', 'sRGB', '照片', '配置']],
  ['TaskRouter', '重构多 Agent 消息路由', 'router.ts', '让同一个工作区的后续消息回到之前的 Agent。', '路由表增加工作区标识，恢复上次会话的消息通道。', ['路由', '工作区', '消息', '通道', '会话', '标识']],
  ['Agent Reflect', '统一活动图与日期筛选的时间口径', 'dateRange.ts', '用本地日期查看跨过午夜的会话，确保图和列表展示同一批记录。', '范围选择器和会话列表都按本地自然日读取开始时间。', ['日期', '时区', '会话', '范围', '午夜', '筛选']],
  ['DesignAtlas', '整理前端设计参考与检索索引', 'indexer.py', '给设计资料补充类型标签，按主题查找相关的提示词。', '按排版、图表和动效整理索引，保留每条记录的来源链接。', ['设计', '索引', '动效', '排版', '图表', '标签']],
  ['ColorStudio', '调整批量调色预设的同步逻辑', 'PresetSync.lua', '选中多张照片时，只同步勾选的预设项目。', '以当前选区作为同步范围，保留每张照片独立的曝光补偿。', ['预设', '同步', '选区', '曝光', '照片', '补偿']],
  ['Agent Reflect', '设计跨会话的反射记录视图', 'ReflectionView.ts', '在反射记录里保留目录和来源，点击可以回到原来的会话。', '反射详情现在包含来源链接和当时选中的时间范围。', ['反射', '来源', '会话', '选区', '目录', '链接']],
  ['demo-shell', '整理本机开发环境启动脚本', 'launch.sh', '给常用的开发目录保留单独的启动参数。', '按项目读取启动配置，终端窗口显示对应的工作目录。', ['环境', '启动', '脚本', '参数', '终端', '配置']],
  ['Agent Reflect', '压缩工具调用的长输出', 'Evidence.ts', '先展示工具返回的关键行，需要时再展开完整原文。', '工具输出按段预览，展开后可以定位原始行号。', ['工具', '原文', '预览', '输出', '行号', '定位']],
  ['TaskRouter', '为会话接力补充上下文摘要', 'handoff.py', '让新开的会话能看到前一次工作的目标和结论。', '接力摘要增加最近的决策和待处理事项，并保留原文位置。', ['接力', '摘要', '目标', '结论', '原文', '决策']]
];

const activityProfiles = [
  [6,9,8,14,17,16,23,32,29,46,54,41,47,69,84,78,90,71,55,60,43,29,35,21,16,21,26,28,45,42,57,71,66,81,101,88,110,79,67,72,55,43,47,35,38,53,49,57,77,62,71,90,82,96,77,58,63,45,52,69],
  [3,6,5,8,9,15,12,20,24,19,27,32,43,34,42,38,48,40,32,22,26,31,23,31,38,42,57,51,69,61,52,38,44,34,29,38,49,45,58,52,38,27,20,23,32,28,34,41,37,29,24,34,39,54,48,59,44,35,27,34],
  [2,3,6,4,10,7,9,17,12,19,17,23,19,13,17,13,11,15,21,28,37,31,21,17,16,11,14,16,20,26,22,31,23,24,34,29,21,16,25,18,11,14,10,9,14,22,28,33,26,31,40,35,22,17,19,26,21,15,19,22]
];

const dayEnd = 59;
const dayLabel = day => new Date(Date.UTC(2026, 11, 12 - dayEnd + day));
const dateShort = day => {
  const date = dayLabel(day);
  return (date.getUTCMonth() + 1) + '/' + date.getUTCDate();
};
const clock = minutes => [Math.floor(minutes / 60), minutes % 60]
  .map(n => String(n).padStart(2, '0')).join(':');
const binStart = index => 420 + index * 15;
const sum = (items, value) => items.reduce((total, item) => total + value(item), 0);
const number = n => Math.round(n).toLocaleString('en-US');
function amount(n, metric) {
  if (metric !== 2 || n < 1000) return number(n);
  return n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : (n / 1e3).toFixed(1) + 'K';
}

// 每条会话有一组 15 分钟的采样，概览和目录排行共用同一个统计范围。
function sampleSessions() {
  const entries = [];
  for (let day = dayEnd; day >= 0; day--) {
    agents.forEach((agent, agentId) => {
      const profile = activityProfiles[agentId];
      const strength = day === dayEnd ? 1 :
        0.75 + Math.sin(day * 1.8 + agentId) * 0.26 + Math.cos(day * 0.74) * 0.19;
      let end = 60;
      let order = 0;
      while (end > 0) {
        const id = entries.length;
        const start = Math.max(0, end - 4 - (id * 7 + agentId) % 5);
        const taskIndex = (dayEnd - day + order * 3 + agentId) % tasks.length;
        const [project, title, file, request, result, keywords] = tasks[taskIndex];
        const bins = [];
        for (let t = start; t < end; t++) {
          const events = Math.max(1, Math.round(profile[t] * strength));
          const calls = Math.round(events * (0.29 + 0.13 * Math.sin(id + t * 0.7)));
          const tokens = events * (343 + (153 * t + id * 53) % 625);
          bins.push({day, t, agentId, project, events, calls, tokens, session: id});
        }
        const last = binStart(end) - 1 - (order * 3 + agentId * 6) % 14;
        entries.push({id, day, agentId, title, project, request, result, keywords, file, bins, last, start: binStart(start)});
        end = start;
        order++;
      }
    });
  }
  return entries;
}
const sessions = sampleSessions();
const allBins = sessions.flatMap(session => session.bins);

function sessionEvents(session) {
  const {request, result, file, project, keywords, start, last} = session;
  const steps = [
    ['用户', request],
    ['检索', '搜索 ' + project + ' 中与「' + keywords[0] + '」相关的实现。', 'Search'],
    ['读取', '打开 ' + file + '，定位' + keywords[1] + '与' + keywords[2] + '的处理逻辑。', 'Read'],
    ['思考', '先沿着' + keywords[2] + '的变化回看' + keywords[0] + '，再检查' + keywords[3] + '的边界。'],
    ['修改', '调整 ' + file + ' 中的' + keywords[0] + '逻辑，保留已有的' + keywords[4] + '。', 'Edit'],
    ['检索', '在项目中查找其余引用，核对' + keywords[1] + '与' + keywords[5] + '。', 'Search'],
    ['读取', '回读 ' + file + ' 的变化，确认' + keywords[3] + '和' + keywords[4] + '的处理顺序。', 'Read'],
    ['修改', '按当前' + keywords[0] + '的范围更新' + keywords[5] + '。', 'Edit'],
    ['回复', result]
  ];
  return steps.map(([kind, text, tool], i) => {
    const time = Math.round(start + (last - start) * i / (steps.length - 1));
    return {kind, text, tool, time, line: 8 + 5 * i};
  });
}
