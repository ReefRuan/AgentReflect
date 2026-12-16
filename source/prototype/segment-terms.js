// Run once per selected conversation. A term contributes at most once per message.
// Preserve exact spellings for lookup. Never send terms or excerpts to a remote service.
const phrases=/Agent Reflect|Project Dashboard|Claude Code|DeepSeek[ -]Flash|[a-z][a-z0-9]*(?:[-_.][a-z0-9]+)*|数据血缘|分段词云|数据仓库|数据处理|数据平台|数据分析|数据采集|数据转换|数据管理|数据可视化|数据集|数据湖|看板设计|项目看板|对话列表|协作分析|协作结构|协作关系|能力复盘|开发团队|任务与交互|交互设计|前端设计|用户体验|上下文工程|上下文|时间轴|时间线|模型档位|关系图|接手摘要|词云|记忆抽取|主对话|子对话|工作区/gi;
const stop=new Set(`做的 不需要 或者 一轮 我对 要把 你的 说的 还是 需要 哪些 你要 我想 我要 我的 你的 我会 我在 你在 做好 上面 当然 这些 之前 东西 自己 这种 这个 这是 新的 更多 刚刚 不能 新增
目前 正式 至于 真的 之后 觉得 感觉 刚才 到了 也要 没有 这样 那么 这次 在做 先把 接下来 不过 怎么 已经 而是 应当 很多 存在
出现 所以 然后 确定 最近 后续 需要 大概 现在 今天 以后 关于 特别 别的 是的 单个 同一 看到 放在 强大 其实 直接 这样子 不同
可能 给我 你们 你是 两个 这边 这条 一点 之间 那些 更加 尤其 有点 主动 很好 有些 没错 其中 让你 给你 那就 我说 上次 我们
就是 一样 你看 完成 这里 第一 他们 方式 不用 这块 那种 the an or for to in into by on of and is this
that as it we do from with at all not are be no if var let const return else function null true false http
https html js css md png json 可以 时候 什么 那个 哪个 一下 因为 一个 一些 一种 一次 每个 所有 如何 如果 还有 比如
比较 还是 以及 其他 不是 能够 应该 想要 进行 使用 通过 对应 知道 看看 里面 继续 保留 相同 开始 相关 提供 确认 只有 不会
正在 正常 单独 当前 进入 下面 包括 一起 是否 进一步 同时 至少 只是 出来 根据 等等 部分 一段 一条 方便 完整 做到 处理 增加
支持 实际 实现 显示 设计好 作为 主要 选择 查看 打开 返回 问题 例如 修改 说明 具体 改成 推荐 建议 以上 不再 本次 改为 仍然
注意 一般 但是 不要 已有 而且 非常 暂时 情况 对于 重要 考虑 清楚 明确 最后 怎么样 确实`.split(/\s+/));
const segmenter=new Intl.Segmenter("zh-CN",{granularity:"word"});
function terms(text){
  const result=new Set();
  function add(word){
    const key=word.toLowerCase();
    if(word.length>=2&&word.length<=30&&!stop.has(key)&&/[a-z\p{Script=Han}]/iu.test(word))
      result.add(key);
  }
  function prose(str){
    for(const run of str.match(/[\p{Script=Han}]{2,}/gu)||[]){
      for(const part of segmenter.segment(run))if(part.isWordLike)add(part.segment);
    }
  }
  const clean=text.replace(/```[^]*?(?:```|$)|https?:\/\/\S+|<[^>\n]{1,150}>/g," ");
  let cursor=0;
  for(const match of clean.matchAll(phrases)){
    prose(clean.slice(cursor,match.index));
    add(match[0]);
    cursor=match.index+match[0].length;
  }
  prose(clean.slice(cursor));
  return [...result];
}
self.onmessage=({data})=>self.postMessage(data.map(terms));
