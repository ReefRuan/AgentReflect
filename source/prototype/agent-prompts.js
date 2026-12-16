// Only copy the service origin. Never include browser queries, history or credentials.
function instance(){
  return "请接手已运行的 Agent Reflect（"+location.origin+"）。先核对端口和实例，勿重装或重启。\n"+
    "先读产品 README.md 和 docs/GUIDE.md（便携包用 app/docs/），常见问题见 CONFIGURATION.md。\n";
}

export function managePrompt(){
  return instance()+
    "按需检查数据源、采集状态与筛选。开发前核对源码版本，用合成数据验证。\n"+
    "添加看板先读 DASHBOARDS.md 和 prompts/DASHBOARD.md。先在对应页面的「＋」查找可选看板。缺少时按总览、项目或会话范围创建，交给我按需启用。\n"+
    "只用已授权数据，保留配置，不改共享权限。交付入口、验证结果与回退方法。";
}

export function boardPrompt(projectId,request){
  const scope=projectId?"项目（本机项目键 "+projectId+"）":"总览";
  return instance()+"请为"+scope+"制作或调整看板。读 DASHBOARDS.md 和 prompts/DASHBOARD.md。\n"+
    (request?"我的要求："+request+"\n":"未指定需求时，先问我想看什么、比较哪些对象。\n")+
    "1. 明确时间范围、统计单位和缺失值。只读检查同一实例的 /api/v1/datasets 与 /api/v1/boards，浏览器配置另行导出。\n"+
    (projectId
      ?"2. 限定当前项目并验证隔离。仅调整布局时保留原数据定义。新增项目页签需先核对源码扩展点，说明改动范围。不要用总览配置代替项目页签。\n"
      :"2. 复用数据集，先用表格核对数值。保留旧定义，另存 version 1 的 boards.json，包含 datasets 和 boards，from 指向数据集名称。\n")+
    "3. 用合成数据对账，区分未知与零。交付文件、导入位置、验证结果和回退方法。未经确认不覆盖配置、不改授权。";
}
