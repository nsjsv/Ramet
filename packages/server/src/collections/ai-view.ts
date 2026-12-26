// ---------- agent 改视图：add_view / edit_view 的写法 → 要写进视图的字段；read_collection 里把现有设置写回人话 ----------
// 布局离不开的设置（看板的分列、日历和时间线的日期）同界面：没给就取第一个合适的属性，一个都没有就说要先加哪种。

import {
  CARD_SIZES,
  COVER_NONE,
  COVER_PAGE,
  findProp,
  isDateType,
  layoutGroups,
  newView,
  TITLE_PROP_ID,
  type CardSize,
  type CollectionLayout,
  type CollectionProp,
  type CollectionSchema,
  type CollectionView,
  type ViewJson,
} from '@ramet/shared/collection-model'
import { LAYOUT_NAMES, TYPE_NAMES } from './ai-names.js'
import { conditionsOf, conditionText, fail, propByName, sortsOf, sortText } from './ai-query.js'
import type { Lookups } from './ai-write.js'

type Op = Record<string, unknown>
type Settings = Omit<ViewJson, 'pos' | 'widths' | 'name'>

/** 新列表视图默认显示几个属性（同界面） */
const LIST_SHOWN = 3
const SIZE_NAMES: Record<CardSize, string> = { s: '小', m: '中', l: '大' }

const cleared = (raw: unknown): boolean => raw === null || raw === ''

function layoutOf(raw: unknown): CollectionLayout {
  const key = String(raw).trim()
  const found = (Object.keys(LAYOUT_NAMES) as CollectionLayout[]).find((l) => l === key || LAYOUT_NAMES[l] === key)
  return found ?? fail(`不认识视图布局「${key}」，可选：${Object.entries(LAYOUT_NAMES).map(([l, n]) => `${l}（${n}）`).join('、')}`)
}

const groups = (prop: CollectionProp): boolean => prop.type === 'status' || prop.type === 'select'
const dated = (layout: CollectionLayout): boolean => layout === 'calendar' || layout === 'timeline'

function groupOf(schema: CollectionSchema, layout: CollectionLayout, raw: unknown): string | null {
  if (cleared(raw)) return layout === 'board' ? fail('看板要有分列的属性，不能去掉') : null
  if (!layoutGroups(layout)) fail(`${LAYOUT_NAMES[layout]}不能分组`)
  const prop = propByName(schema, raw)
  return groups(prop) ? prop.id : fail(`只能按单选或状态分组，「${prop.name}」是${TYPE_NAMES[prop.type]}`)
}

function dateOf(schema: CollectionSchema, layout: CollectionLayout, raw: unknown): string {
  if (!dated(layout)) fail(`${LAYOUT_NAMES[layout]}不按日期排，date_by 只用在日历和时间线`)
  const prop = propByName(schema, raw)
  return isDateType(prop.type) ? prop.id : fail(`${LAYOUT_NAMES[layout]}要按日期类属性排，「${prop.name}」不是日期`)
}

function shownOf(schema: CollectionSchema, raw: unknown): string[] | null {
  if (cleared(raw)) return null
  if (!Array.isArray(raw)) fail('shown 要写成属性名的列表；null = 全部显示')
  return [...new Set((raw as unknown[]).map((name) => propByName(schema, name).id))].filter((id) => id !== TITLE_PROP_ID)
}

function coverOf(schema: CollectionSchema, raw: unknown): string {
  const key = cleared(raw) ? COVER_NONE : String(raw).trim()
  if (key === COVER_NONE || key === COVER_PAGE) return key
  const prop = propByName(schema, key)
  return prop.type === 'files' ? prop.id : fail(`封面用 page（页面封面）、none（不要）或一个文件属性的名字，「${prop.name}」是${TYPE_NAMES[prop.type]}`)
}

function sizeOf(raw: unknown): CardSize {
  const key = String(raw).trim()
  return CARD_SIZES.find((size) => size === key || SIZE_NAMES[size] === key) ?? fail('card_size 用 s、m、l')
}

/** ops 里给了的设置；没给的不在结果里 */
async function given(schema: CollectionSchema, layout: CollectionLayout, op: Op, look: Lookups): Promise<Partial<Settings>> {
  return {
    ...(op.where !== undefined ? { filter: { all: await conditionsOf(schema, op.where, look) } } : {}),
    ...(op.sort !== undefined ? { sorts: sortsOf(schema, op.sort) } : {}),
    ...(op.group_by !== undefined ? { groupBy: groupOf(schema, layout, op.group_by) } : {}),
    ...(op.date_by !== undefined ? { dateBy: dateOf(schema, layout, op.date_by) } : {}),
    ...(op.shown !== undefined ? { shown: shownOf(schema, op.shown) } : {}),
    ...(op.cover !== undefined ? { cover: coverOf(schema, op.cover) } : {}),
    ...(op.card_size !== undefined ? { cardSize: sizeOf(op.card_size) } : {}),
  }
}

/** 布局离不开、又还没有的设置 */
function needed(schema: CollectionSchema, layout: CollectionLayout, now: Pick<Settings, 'groupBy' | 'dateBy'>): Partial<Settings> {
  if (layout === 'board' && now.groupBy === null) {
    return { groupBy: schema.props.find(groups)?.id ?? fail('看板要按单选或状态属性分列，合集里还没有，先加一个') }
  }
  if (dated(layout) && now.dateBy === null) {
    return { dateBy: schema.props.find((p) => isDateType(p.type))?.id ?? fail(`${LAYOUT_NAMES[layout]}要按日期类属性排，合集里还没有，先加一个`) }
  }
  return {}
}

export async function newViewOf(schema: CollectionSchema, op: Op, look: Lookups): Promise<Omit<ViewJson, 'name'>> {
  const layout = cleared(op.layout ?? null) ? 'table' : layoutOf(op.layout)
  const { name: _name, ...blank } = newView('', layout, 0)
  const base = layout === 'list' ? { ...blank, shown: schema.props.slice(0, LIST_SHOWN).map((p) => p.id) } : blank
  const json = { ...base, ...(await given(schema, layout, op, look)) }
  return { ...json, ...needed(schema, layout, json) }
}

/** 改一个视图：只给出要写的字段。换成不能分组的布局时去掉分组（留着的话换回表格会冒出来，同界面） */
export async function viewPatchOf(schema: CollectionSchema, view: CollectionView, op: Op, look: Lookups): Promise<Partial<Settings>> {
  const layout = op.layout === undefined ? view.layout : layoutOf(op.layout)
  const patch: Partial<Settings> = {
    ...(layout !== view.layout ? { layout } : {}),
    ...(!layoutGroups(layout) && view.groupBy !== null ? { groupBy: null } : {}),
    ...(await given(schema, layout, op, look)),
  }
  return { ...patch, ...needed(schema, layout, { groupBy: view.groupBy, dateBy: view.dateBy, ...patch }) }
}

/** 视图现在的设置（只说不是缺省的） */
export function viewSettings(schema: CollectionSchema, view: CollectionView): string[] {
  const name = (id: string): string => findProp(schema, id)?.name ?? id
  return [
    ...(view.groupBy ? [`按「${name(view.groupBy)}」${view.layout === 'board' ? '分列' : '分组'}`] : []),
    ...(dated(view.layout) && view.dateBy ? [`按「${name(view.dateBy)}」排日期`] : []),
    ...(view.filter.all.length > 0 ? [`筛选 ${view.filter.all.map((c) => conditionText(schema, c)).join(' 且 ')}`] : []),
    ...(view.sorts.length > 0 ? [`排序 ${view.sorts.map((s) => sortText(schema, s)).join('，')}`] : []),
    ...(view.shown ? [`只显示 ${view.shown.map(name).join('、') || '名称'}`] : []),
    ...(view.layout === 'gallery' ? [`封面 ${view.cover === COVER_PAGE || view.cover === COVER_NONE ? view.cover : name(view.cover)}，卡片${SIZE_NAMES[view.cardSize]}`] : []),
  ]
}
