// AI 使用量的界面文案（并进 COPY.usage）

export const USAGE_COPY = {
  tab: 'AI 使用量',
  tabDesc: '你的模型连接最近 30 天花了多少 token',
  scope:
    '只算花你模型连接（API key）的调用：Genet 对话、⌘J 快捷 AI、AI 块与 AI 属性，以及你当所有者的空间里成员叫空间 AI 的部分。机器上的 agent 和 ⌘J 本地通道用的是你自己的订阅，不在这里。',
  empty: '最近 30 天还没有用过',
  loading: '正在读取…',
  failed: '读取失败，请稍后再试',
  trend: '每天的 token',
  tiles: { calls: '调用', input: '输入', output: '输出', cache: '缓存命中' },
  bySource: '按来源',
  byModel: '按模型',
  byMember: '按成员',
  cols: { name: '名称', calls: '次数', tokens: 'token' },
  /** 柱子的悬停提示与读屏文字 */
  dayTip: (day: string, calls: number, tokens: string) => (calls > 0 ? `${day} · ${calls} 次 · ${tokens} token` : `${day} · 没有用`),
  chartLabel: (days: number) => `最近 ${days} 天每天的 token 用量`,
  space: {
    title: '空间 AI 用量（最近 30 天）',
    desc: '成员叫空间 AI 花的是你的模型连接。只有你能看到这里。',
  },
  quota: {
    title: '成员额度',
    desc: '成员叫空间 AI 每月最多能花多少 token（输入 + 输出 + 缓存写入，缓存命中不算）。你自己用不限；按你的时区每月 1 号清零。',
    defaultLabel: '每位成员每月',
    defaultDesc: '没有单独设的成员都用这个',
    modesLabel: '额度',
    modes: { none: '用缺省', unlimited: '不限', limited: '设额度' },
    unit: '万 token',
    unlimited: '不限',
    cols: { name: '成员', used: '本月已用', limit: '额度' },
    own: '单独设',
    usedUp: '已用完',
    edit: '调整',
    editMember: (name: string) => `调整 ${name} 的额度`,
    save: '保存',
    cancel: '取消',
    invalid: '额度要是大于 0 的数（单位：万 token）',
    saveFailed: '保存失败，请稍后再试',
    noMembers: '还没有别的成员',
    /** 成员在空间 AI 页看到的自己的额度 */
    mine: (used: string, limit: string) => `本月已用 ${used} / ${limit} token`,
    mineUsedUp: (limit: string) => `本月 ${limit} token 已用完`,
    mineTip: (day: string) => `空间 AI 的额度由空间所有者设置，${day}恢复`,
  },
}
