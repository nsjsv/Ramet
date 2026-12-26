// ---------- agent 改合集的定义：edit_collection 的 ops，create_collection 的初始结构 ----------
// 整批先在一份副本上演练（planOps）：按名字找属性、预先定好新 id、公式按演练到这一步的定义换成存储形、关联的另一端判可写 / 同空间，
// 每一步都写进副本，下一步看到的就是写过之后的定义（后面的公式 / 汇总能引用前面刚加的属性）；有一步不行就整批不写。
// 演练得到一串定好 id 的写入，再一次写进真文档（applyPlan：一个事务、记给 agent）；关联的反向属性写在对方合集里，先于本合集写。
// 改类型、删属性、删选项都只动定义（各行的值还在行文档里，恢复合集页的版本就回来），同界面；删关联连另一端一起删，同关联的 REST。
// 视图设置的写法在 ai-view.ts。

import type { Pool } from 'pg'
import * as Y from 'yjs'
import {
  isReverseRelation,
  newShortId,
  newStatusOptions,
  parseCollection,
  posAt,
  rollupFns,
  STATUS_GROUPS,
  TITLE_NAME,
  TITLE_PROP,
  toStored,
  typeHasOptions,
  type CollectionProp,
  type CollectionSchema,
  type OptionJson,
  type PropType,
  type StatusGroup,
} from '@ramet/shared/collection-model'
import { COLOR_NAMES, isColorName, type ColorName } from '@ramet/shared/md-dialect'
import { setDocTitle, type DocWriter } from '../collab.js'
import { collectionGate } from '../routes/collections.js'
import { SET_TITLE } from '../routes/pages.js'
import { LAYOUT_NAMES, TYPE_NAMES } from './ai-names.js'
import { AiQueryError, fail, propByName, viewByName } from './ai-query.js'
import { newViewOf, viewPatchOf } from './ai-view.js'
import { listing, lookups, optionOf } from './ai-write.js'
import {
  addOptionsIn,
  addPropIn,
  addViewIn,
  clipName,
  deleteOptionIn,
  patchCfg,
  patchOptionIn,
  patchViewIn,
  propMap,
  propsMap,
  relationPlan,
  setPropTypeIn,
  takenIds,
  viewsMap,
} from './schema-write.js'
import { readSchema, type CollectionPage } from './store.js'

/** 一批最多多少步（一次建一张表够用；再多分几次） */
export const OPS_MAX = 50

type Step = (doc: Y.Doc) => void
export type Plan = { main: Step[]; others: Map<string, Step[]>; title?: string; changes: string[] }
type User = { id: string; role: string }
type Ctx = { pool: Pool; getLiveDoc: ((name: string) => Y.Doc | undefined) | undefined; user: User; collection: CollectionPage }
type Op = Record<string, unknown>

/** 演练到这一步的样子：schema() 是前面几步写过之后的定义，write 把一次写入记进计划并立刻写进副本 */
type Rehearsal = {
  ctx: Ctx
  plan: Plan
  schema(): CollectionSchema
  write(step: Step): void
  /** 写进对方合集（关联的另一端）；就是本合集时同 write */
  writeIn(collectionId: string, step: Step): void
}

const isRecord = (v: unknown): v is Op => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '')
const schemaOf = (doc: Y.Doc): CollectionSchema => parseCollection(doc.getMap<unknown>('collection').toJSON())

/** at（从 1 数的第几个）→ 排到其余各项之间的 pos */
function placeAt(others: ReadonlyArray<{ pos: number }>, raw: unknown): number {
  const at = Number(raw)
  if (!Number.isInteger(at) || at < 1) fail('at 是从 1 数的第几个')
  return posAt(others.map((o) => o.pos), at - 1)
}

// ---------- 属性 ----------

/** 类型按 id 或界面上的叫法认；按钮要配规则，agent 建不了 */
function typeOf(raw: unknown): PropType {
  const key = str(raw)
  const found = (Object.keys(TYPE_NAMES) as PropType[]).find((t) => t === key || TYPE_NAMES[t] === key)
  if (!found) fail(`不认识属性类型「${key}」，可选：${Object.entries(TYPE_NAMES).filter(([t]) => t !== 'button').map(([t, n]) => `${t}（${n}）`).join('、')}`)
  if (found === 'button') fail('按钮属性要配一条规则，在界面上建')
  return found
}

/** 能用的属性名：不和别的属性（self = 正在改名的那个，除外）重名 */
function nameFree(schema: CollectionSchema, raw: unknown, self?: string): string {
  const clipped = clipName(str(raw))
  if (!clipped) fail('属性要有名字')
  if (clipped === TITLE_NAME || schema.props.some((p) => p.id !== self && p.name.trim() === clipped)) fail(`已经有叫「${clipped}」的属性了`)
  return clipped
}

function existing(schema: CollectionSchema, raw: unknown): CollectionProp {
  const prop = propByName(schema, raw)
  if (prop === TITLE_PROP) fail(`「${TITLE_NAME}」是每个合集都有的标题列，不能改名或删除`)
  return prop
}

/** 关联 / 汇总要读的另一个合集：本合集（自关联）读副本，别的合集要可写（关联要在对方那里加反向属性）且同空间 */
async function otherCollection(r: Rehearsal, raw: unknown, need: 'read' | 'write'): Promise<{ collection: CollectionPage; schema: CollectionSchema }> {
  const { ctx } = r
  const id = str(raw).replace(/^(collection|page):/, '')
  if (!id) fail('关联要给 target（对方合集的 collection:<id>）')
  if (id === ctx.collection.id) return { collection: ctx.collection, schema: r.schema() }
  const gate = await collectionGate(ctx.pool, ctx.user, id, need)
  if (!gate.ok) fail(gate.status === 403 ? `你在合集 ${id} 里只能看，不能在那边加反向关联` : `没有合集 ${id}`)
  if (gate.collection.space_id !== ctx.collection.space_id) fail(`合集 ${id} 不在这个空间里`)
  return { collection: gate.collection, schema: await readSchema(ctx.pool, id, ctx.getLiveDoc) }
}

/** 各类型的配置在 ops 里叫什么；给了别的类型的字段就报错，不悄悄丢掉 */
const CFG_KEYS: Partial<Record<PropType, string[]>> = { unique_id: ['prefix'], ai: ['prompt'], formula: ['formula'], rollup: ['relation', 'of', 'fn'], relation: ['single'] }
const ALL_CFG_KEYS = Object.values(CFG_KEYS).flat()

/** ops 里写的配置 → 存进 cfg 的样子（关联另有 relationPlan） */
async function cfgOf(r: Rehearsal, type: PropType, name: string, op: Op): Promise<Record<string, unknown> | undefined> {
  const schema = r.schema()
  if (type === 'unique_id') return { prefix: str(op.prefix) }
  if (type === 'ai') return { prompt: str(op.prompt) }
  if (type === 'formula') {
    const expr = str(op.formula)
    if (!expr) fail(`公式属性「${name}」要给 formula（如 [单价] * [数量]）`)
    const stored = toStored(expr, schema)
    return stored.ok ? { expr: stored.expr } : fail(`公式「${expr}」写错了：${stored.error.message}`)
  }
  if (type === 'rollup') {
    const relation = propByName(schema, op.relation)
    if (relation.type !== 'relation') fail(`汇总要沿一个关联属性（relation），「${str(op.relation)}」不是关联`)
    const target = propByName((await otherCollection(r, relation.cfg.target, 'read')).schema, op.of)
    const fns: readonly string[] = rollupFns(target.type)
    const fn = str(op.fn)
    if (!fns.includes(fn)) fail(`汇总「${target.name || TITLE_NAME}」能用的计算方式：${fns.join('、')}`)
    return { relation: relation.id, prop: target.id, fn }
  }
  return undefined
}

/** 公式按整份定义编译：引用对了但类型对不上（文字乘数字之类）写进去之后才看得出 */
function checkFormula(r: Rehearsal, id: string, op: Op): void {
  const prop = r.schema().props.find((p) => p.id === id)
  if (prop?.type === 'formula' && prop.output === null) fail(`公式「${str(op.formula)}」算不出来：${prop.formulaError?.message ?? '类型对不上'}`)
}

async function addRelation(r: Rehearsal, name: string, op: Op): Promise<void> {
  const other = await otherCollection(r, op.target, 'write')
  const rel = relationPlan({ collection: r.ctx.collection, schema: r.schema() }, other, {
    name,
    twoWay: op.two_way === true,
    ...(str(op.reverse_name) ? { reverseName: str(op.reverse_name) } : {}),
    single: op.single === true,
  })
  r.write((doc) => addPropIn(doc, rel.propId, rel.forward))
  const { reverseId } = rel
  if (reverseId) r.writeIn(other.collection.id, (doc) => addPropIn(doc, reverseId, rel.reverse))
  r.plan.changes.push(`加了关联「${name}」→ 合集「${other.collection.title || '无标题'}」${reverseId ? `（对方多了反向关联「${rel.reverse.name}」）` : ''}`)
}

async function addProp(r: Rehearsal, op: Op): Promise<void> {
  const schema = r.schema()
  const name = nameFree(schema, op.name)
  const type = typeOf(op.type)
  if (type === 'relation') return addRelation(r, name, op)
  const taken = takenIds(schema)
  const id = newShortId(taken)
  taken.add(id)
  const cfg = await cfgOf(r, type, name, op)
  const asked = typeHasOptions(type) ? optionsOf(type, op.options, taken) : undefined
  const options = type === 'status' && asked && Object.keys(asked).length === 0 ? newStatusOptions() : asked
  r.write((doc) => addPropIn(doc, id, { name, type, ...(cfg ? { cfg } : {}), ...(options ? { options } : {}) }))
  checkFormula(r, id, op)
  r.plan.changes.push(`加了${TYPE_NAMES[type]}属性「${name}」`)
}

/** 双向关联的另一端：连它一起删（同关联的 REST）；那边不可写 / 不在了就只动这边 */
async function dropPair(r: Rehearsal, prop: CollectionProp): Promise<void> {
  const pair = prop.type === 'relation' ? (isReverseRelation(prop) ? prop.cfg.mirror : prop.cfg.reverse) : undefined
  const target = prop.cfg.target
  if (!pair || !target) return
  if (target !== r.ctx.collection.id) {
    const gate = await collectionGate(r.ctx.pool, r.ctx.user, target, 'write')
    if (!gate.ok || gate.collection.space_id !== r.ctx.collection.space_id) return
  }
  r.writeIn(target, (doc) => propsMap(doc).delete(pair))
}

async function retype(r: Rehearsal, prop: CollectionProp, type: PropType, op: Op): Promise<void> {
  if (isReverseRelation(prop)) fail(`「${prop.name}」是反向关联，类型跟着对方合集里的关联走，不能单独改`)
  if (type === 'relation') fail('改成关联要先选对方合集：用 add_prop 新建一个关联属性')
  const cfg = await cfgOf(r, type, prop.name, op)
  await dropPair(r, prop)
  // 选项 id 在这里定好：一步要写两遍（演练、真文档），两遍得是同一批 id
  const statusOptions = newStatusOptions()
  r.write((doc) => {
    if (prop.type === 'relation') patchCfg(doc, prop.id, { reverse: null })
    if (cfg) patchCfg(doc, prop.id, cfg)
    setPropTypeIn(doc, prop.id, type, statusOptions)
  })
}

/** 现有的配置写成 ops 的样子：只改汇总的计算方式时，别的两项沿用 */
const cfgAsOp = (prop: CollectionProp): Op => (prop.type === 'rollup' ? { relation: prop.cfg.relation, of: prop.cfg.prop, fn: prop.cfg.fn } : {})

async function editProp(r: Rehearsal, op: Op): Promise<void> {
  const prop = existing(r.schema(), op.prop)
  const type = op.type === undefined ? prop.type : typeOf(op.type)
  const did: string[] = []
  const keys = ALL_CFG_KEYS.filter((key) => op[key] !== undefined)
  const alien = keys.find((key) => !CFG_KEYS[type]?.includes(key))
  if (alien) fail(`「${prop.name}」是${TYPE_NAMES[type]}，没有 ${alien} 可改`)
  if (op.name !== undefined) {
    const name = nameFree(r.schema(), op.name, prop.id)
    r.write((doc) => propMap(doc, prop.id)?.set('name', name))
    did.push(`改名为「${name}」`)
  }
  if (type !== prop.type) {
    await retype(r, prop, type, op)
    did.push(`从${TYPE_NAMES[prop.type]}改成${TYPE_NAMES[type]}（读不出来的旧值显示为空，改回去还在）`)
  } else if (keys.length > 0) {
    if (isReverseRelation(prop)) fail(`「${prop.name}」是反向关联，到对方合集里改`)
    const cfg = type === 'relation' ? { single: op.single === true } : await cfgOf(r, type, prop.name, { ...cfgAsOp(prop), ...op })
    r.write((doc) => patchCfg(doc, prop.id, cfg ?? {}))
    did.push(`改了 ${keys.join('、')}`)
  }
  checkFormula(r, prop.id, op)
  if (op.at !== undefined) {
    const pos = placeAt(r.schema().props.filter((p) => p.id !== prop.id), op.at)
    r.write((doc) => propMap(doc, prop.id)?.set('pos', pos))
    did.push(`排到第 ${Number(op.at)} 个`)
  }
  if (did.length === 0) fail('edit_prop 至少要改一样：name、type、at，或这种属性的配置')
  r.plan.changes.push(`属性「${prop.name}」${did.join('，')}`)
}

async function deleteProp(r: Rehearsal, op: Op): Promise<void> {
  const prop = existing(r.schema(), op.prop)
  await dropPair(r, prop)
  r.write((doc) => propsMap(doc).delete(prop.id))
  r.plan.changes.push(`删了属性「${prop.name}」`)
}

// ---------- 选项 ----------

const groupOf = (raw: unknown): StatusGroup | undefined => STATUS_GROUPS.find((g) => g.id === str(raw) || g.name === str(raw))?.id
const statusGuess = (i: number, n: number): StatusGroup => (i === 0 ? 'todo' : i === n - 1 && n > 1 ? 'done' : 'doing')

/** 新选项：名字去重、颜色轮着取（灰色留给「未开始」）；状态的选项按名字认组，认不出的头一个算未开始、最后一个算已完成、其余进行中 */
function optionsOf(type: PropType, raw: unknown, taken: Set<string>, skip: Set<string> = new Set()): Record<string, OptionJson> {
  if (raw === undefined) return {}
  if (!Array.isArray(raw)) fail('options 要写成选项名的列表')
  const list = (raw as unknown[]).map((item): Op => (isRecord(item) ? item : { name: item })).filter((o) => str(o.name) && !skip.has(str(o.name)))
  const out: Record<string, OptionJson> = {}
  const seen = new Set<string>()
  list.forEach((item, i) => {
    const name = clipName(str(item.name))
    if (seen.has(name)) return
    seen.add(name)
    const id = newShortId(taken)
    taken.add(id)
    const option: OptionJson = { name, color: COLOR_NAMES[(i % (COLOR_NAMES.length - 1)) + 1]!, pos: i }
    if (type === 'status') {
      option.group = groupOf(item.group) ?? groupOf(name) ?? statusGuess(i, list.length)
      if (option.group === 'todo') option.color = 'gray'
    }
    if (item.color !== undefined) option.color = colorOf(item.color)
    out[id] = option
  })
  return out
}

function colorOf(raw: unknown): ColorName {
  const key = str(raw)
  return isColorName(key) ? key : fail(`没有颜色「${key}」，可选：${COLOR_NAMES.join('、')}`)
}

function withOptions(schema: CollectionSchema, raw: unknown): CollectionProp {
  const prop = existing(schema, raw)
  return typeHasOptions(prop.type) ? prop : fail(`「${prop.name}」是${TYPE_NAMES[prop.type]}，没有选项`)
}

function addOptions(r: Rehearsal, op: Op): void {
  const schema = r.schema()
  const prop = withOptions(schema, op.prop)
  const options = optionsOf(prop.type, op.options, takenIds(schema), new Set(prop.options.map((o) => o.name)))
  r.write((doc) => addOptionsIn(doc, prop.id, options))
  r.plan.changes.push(`属性「${prop.name}」加了选项 ${listing(Object.values(options).map((o) => o.name)) || '（都已经有了）'}`)
}

function optionNamed(prop: CollectionProp, raw: unknown): CollectionProp['options'][number] {
  const id = optionOf(prop, raw)
  return typeof id === 'string' ? prop.options.find((o) => o.id === id)! : fail(id.error)
}

function editOption(r: Rehearsal, op: Op): void {
  const prop = withOptions(r.schema(), op.prop)
  const option = optionNamed(prop, op.option)
  const others = prop.options.filter((o) => o.id !== option.id)
  const patch: Partial<OptionJson> = {}
  if (op.name !== undefined) {
    patch.name = clipName(str(op.name)) || fail('选项要有名字')
    if (others.some((o) => o.name.trim() === patch.name)) fail(`「${prop.name}」已经有选项「${patch.name}」了`)
  }
  if (op.color !== undefined) patch.color = colorOf(op.color)
  if (op.group !== undefined) {
    if (prop.type !== 'status') fail(`只有状态的选项分组，「${prop.name}」是${TYPE_NAMES[prop.type]}`)
    patch.group = groupOf(op.group) ?? fail(`没有状态组「${str(op.group)}」，可选：${STATUS_GROUPS.map((g) => g.name).join('、')}`)
  }
  // 状态的选项先按组排，第几个是组里的第几个
  if (op.at !== undefined) patch.pos = placeAt(others.filter((o) => o.group === (patch.group ?? option.group)), op.at)
  if (Object.keys(patch).length === 0) fail('edit_option 至少要改一样：name、color、group、at')
  r.write((doc) => patchOptionIn(doc, prop.id, option.id, patch))
  r.plan.changes.push(`属性「${prop.name}」的选项「${option.name}」${patch.name !== undefined ? `改名为「${patch.name}」` : '改了设置'}`)
}

function deleteOption(r: Rehearsal, op: Op): void {
  const prop = withOptions(r.schema(), op.prop)
  const option = optionNamed(prop, op.option)
  r.write((doc) => deleteOptionIn(doc, prop.id, option.id))
  r.plan.changes.push(`属性「${prop.name}」删了选项「${option.name}」（选着它的行这一格变空）`)
}

// ---------- 视图 ----------

async function addView(r: Rehearsal, op: Op): Promise<void> {
  const schema = r.schema()
  const json = await newViewOf(schema, op, lookups(r.ctx.pool, r.ctx.collection))
  const name = clipName(str(op.name)) || LAYOUT_NAMES[json.layout]
  const id = newShortId(takenIds(schema))
  r.write((doc) => addViewIn(doc, id, { ...json, name }))
  r.plan.changes.push(`加了${LAYOUT_NAMES[json.layout]}视图「${name}」`)
}

async function editView(r: Rehearsal, op: Op): Promise<void> {
  const schema = r.schema()
  const view = viewByName(schema, op.view)
  const name = op.name === undefined ? undefined : clipName(str(op.name)) || fail('视图要有名字')
  const patch = {
    ...(await viewPatchOf(schema, view, op, lookups(r.ctx.pool, r.ctx.collection))),
    ...(name !== undefined ? { name } : {}),
    ...(op.at !== undefined ? { pos: placeAt(schema.views.filter((v) => v.id !== view.id), op.at) } : {}),
  }
  if (Object.keys(patch).length === 0) fail('edit_view 至少要改一样：name、layout、group_by、date_by、where、sort、shown、cover、card_size、at')
  r.write((doc) => patchViewIn(doc, view.id, patch))
  r.plan.changes.push(`视图「${view.name}」${name !== undefined ? `改名为「${name}」` : '改了设置'}`)
}

function deleteView(r: Rehearsal, op: Op): void {
  const schema = r.schema()
  const view = viewByName(schema, op.view)
  if (schema.views.length === 1) fail(`「${view.name}」是最后一个视图，至少要留一个`)
  r.write((doc) => viewsMap(doc).delete(view.id))
  r.plan.changes.push(`删了视图「${view.name}」`)
}

function renameCollection(r: Rehearsal, op: Op): void {
  const title = clipName(str(op.title)) || fail('rename 要给 title')
  r.plan.title = title
  r.plan.changes.push(`合集改名为「${title}」`)
}

// ---------- 整批 ----------

const OPS: Record<string, (r: Rehearsal, op: Op) => void | Promise<void>> = {
  add_prop: addProp,
  edit_prop: editProp,
  delete_prop: deleteProp,
  add_options: addOptions,
  edit_option: editOption,
  delete_option: deleteOption,
  add_view: addView,
  edit_view: editView,
  delete_view: deleteView,
  rename: renameCollection,
}
/** 各人机器上的 connector 带着自己那一版 MCP 工具说明，旧版还这么写 */
const OLD_NAMES: Record<string, string> = { rename_prop: 'edit_prop' }

const brokenFormulas = (schema: CollectionSchema): Map<string, string> =>
  new Map(schema.props.filter((p) => p.type === 'formula' && p.output === null).map((p) => [p.id, `「${p.name}」（${p.formulaError?.message ?? '类型对不上'}）`]))

/** 演练一批 ops（scratch 会被改掉，调用方给一份副本）。不行抛 AiQueryError */
export async function planOps(ctx: Ctx, scratch: Y.Doc, ops: unknown): Promise<Plan> {
  if (!Array.isArray(ops) || ops.length === 0) fail('ops 要是一个非空列表')
  if ((ops as unknown[]).length > OPS_MAX) fail(`一次最多 ${OPS_MAX} 步，分几次改`)
  const plan: Plan = { main: [], others: new Map(), changes: [] }
  const write = (step: Step): void => {
    scratch.transact(() => step(scratch))
    plan.main.push(step)
  }
  const r: Rehearsal = {
    ctx,
    plan,
    schema: () => schemaOf(scratch),
    write,
    writeIn: (id, step) => (id === ctx.collection.id ? write(step) : void plan.others.set(id, [...(plan.others.get(id) ?? []), step])),
  }
  const before = brokenFormulas(r.schema())
  for (const [i, raw] of (ops as unknown[]).entries()) {
    try {
      const op = isRecord(raw) ? raw : fail('每一步要写成 { op, ... }')
      const kind = str(op.op)
      const run = Object.hasOwn(OPS, OLD_NAMES[kind] ?? kind) ? OPS[OLD_NAMES[kind] ?? kind]! : fail(`不认识的操作「${kind}」，可选：${Object.keys(OPS).join('、')}`)
      await run(r, op)
    } catch (err) {
      if (err instanceof AiQueryError) throw new AiQueryError(`第 ${i + 1} 步：${err.message}`)
      throw err
    }
  }
  // 删了、改了别的公式引用着的属性不拦（界面上也不拦），但要让 agent 知道
  const broken = [...brokenFormulas(r.schema())].filter(([id]) => !before.has(id)).map(([, text]) => text)
  if (broken.length > 0) plan.changes.push(`注意：公式 ${broken.join('、')} 现在算不出来了`)
  return plan
}

/** 演练过的写入落到真文档：对方合集的反向属性先写，再写本合集（一个事务）；记给 agent */
export async function applyPlan(deps: { pool: Pool; write: DocWriter }, user: User, collectionId: string, plan: Plan, skipMain = false): Promise<void> {
  const run = (steps: Step[], title?: string) => (doc: Y.Doc, origin: unknown) =>
    doc.transact(() => {
      for (const step of steps) step(doc)
      if (title !== undefined) setDocTitle(doc, title)
    }, origin)
  for (const [id, steps] of plan.others) await deps.write(`page:${id}`, user, run(steps), 'agent')
  if (!skipMain && (plan.main.length > 0 || plan.title !== undefined)) await deps.write(`page:${collectionId}`, user, run(plan.main, plan.title), 'agent')
  if (plan.title !== undefined) await deps.pool.query(SET_TITLE, [plan.title, collectionId])
}

/** create_collection 的初始结构：在新合集的文档上演练（它就是要写下去的那份），ops 里自己定义了「状态」就先去掉自带的那个 */
export async function planNewCollection(ctx: Ctx, doc: Y.Doc, ops: unknown): Promise<Plan> {
  if (ops === undefined || (Array.isArray(ops) && ops.length === 0)) return { main: [], others: new Map(), changes: [] }
  const names = new Set(Array.isArray(ops) ? ops.filter((op) => isRecord(op) && op.op === 'add_prop').map((op) => str((op as Record<string, unknown>).name)) : [])
  doc.transact(() => {
    for (const prop of schemaOf(doc).props) if (names.has(prop.name)) propsMap(doc).delete(prop.id)
  })
  return planOps(ctx, doc, ops)
}

/** 一份文档的副本（演练用，不碰活文档） */
export function scratchOf(doc: Y.Doc): Y.Doc {
  const copy = new Y.Doc()
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc))
  return copy
}
