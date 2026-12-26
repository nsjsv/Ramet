/* ---------- AI 使用量与空间 AI 成员额度的接口与形状（服务端 routes/ai-usage.ts、routes/space-ai-quota.ts） ----------
 * 只有 token 与次数，不折算金额；「一天」按看的人的时区切，byDay 每天一行（没用就是 0）。
 * 额度按 owner 的时区每月 1 号清零；计入额度的是 input + output + cache write（cache read 不算）。 */

import { request } from '../api'

export type UsageSource = 'genet' | 'space_ai' | 'quick' | 'ai_gen' | 'ai_prop'

export type UsageSums = { calls: number; requests: number; input: number; output: number; cacheRead: number; cacheWrite: number }
export type UsageDay = { day: string } & UsageSums

type UsageReport = { days: number; timeZone: string; totals: UsageSums; byDay: UsageDay[] }

/** 我的连接花了多少（含我当 owner 的空间 AI 被成员叫的那部分） */
export type MyUsage = UsageReport & {
  bySource: Array<{ source: UsageSource } & UsageSums>
  byModel: Array<{ model: string } & UsageSums>
}

/** 这个空间的空间 AI 花了多少（只有 owner 拿得到），按叫它的成员分 */
export type SpaceAiUsage = UsageReport & { byMember: Array<{ userId: string | null; name: string } & UsageSums> }

export const USAGE_DAYS = 30

export const usageApi = {
  mine: (days = USAGE_DAYS) => request<MyUsage>(`/api/me/ai-usage?days=${days}`),
  space: (spaceId: string, days = USAGE_DAYS) => request<SpaceAiUsage>(`/api/spaces/${encodeURIComponent(spaceId)}/ai/usage?days=${days}`),
}

/** 我在这个空间叫空间 AI 的额度：limit = null 是不限（owner、没设额度） */
export type QuotaBudget = { limit: null } | { limit: number; used: number; resetsAt: string }
/** 单独设：none = 用缺省；null = 单独设成不限 */
export type QuotaOverride = 'none' | number | null
export type MemberQuota = { userId: string; name: string; role: string; override: QuotaOverride; limit: number | null; used: number }
/** owner 看的额度表：缺省 + 除 owner 外的成员（本月用得多的在前） */
export type QuotaView = { memberQuota: number | null; timeZone: string; resetsAt: string; members: MemberQuota[] }

const quotaPath = (spaceId: string): string => `/api/spaces/${encodeURIComponent(spaceId)}/ai`

export const quotaApi = {
  mine: (spaceId: string) => request<QuotaBudget>(`${quotaPath(spaceId)}/quota`),
  list: (spaceId: string) => request<QuotaView>(`${quotaPath(spaceId)}/quotas`),
  setDefault: (spaceId: string, memberQuota: number | null) =>
    request<QuotaView>(`${quotaPath(spaceId)}/quotas`, { method: 'PUT', body: JSON.stringify({ memberQuota }) }),
  setMember: (spaceId: string, userId: string, quota: number | null) =>
    request<QuotaView>(`${quotaPath(spaceId)}/quotas/${encodeURIComponent(userId)}`, { method: 'PUT', body: JSON.stringify({ quota }) }),
  clearMember: (spaceId: string, userId: string) => request<QuotaView>(`${quotaPath(spaceId)}/quotas/${encodeURIComponent(userId)}`, { method: 'DELETE' }),
}
