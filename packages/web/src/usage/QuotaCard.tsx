/* ---------- 空间 AI 的成员额度：owner 在空间设置里管（SpaceAiQuotaCard），成员在空间 AI 页看自己的（SpaceAiQuotaChip） ----------
 * 额度按「万 token」填；缺省没设 = 不限。成员可以单独设（多 / 少 / 不限），也能回到缺省。口径与校验在服务端（space-ai-quota.ts），
 * 这里只显示。数据打开时取一次；成员那边回到窗口时重取一次（一轮跑完、owner 调了额度都能跟上），不轮询。 */

import { useEffect, useState } from 'react'
import { ApiError } from '../api'
import { COPY } from '../copy'
import { Card, Row, Segmented } from '../ui/form-kit'
import { NumberInput } from '../ui/NumberInput'
import { quotaApi, type MemberQuota, type QuotaBudget, type QuotaOverride, type QuotaView } from './usage-api'
import { formatTokens, quotaFromWan, quotaPercent, quotaUsedUp, resetDay, wanOf } from './usage-model'

const Q = COPY.usage.quota

type Mode = 'none' | 'unlimited' | 'limited'

const modeOf = (o: QuotaOverride): Mode => (o === 'none' ? 'none' : o === null ? 'unlimited' : 'limited')
const limitText = (limit: number | null): string => (limit === null ? Q.unlimited : `${formatTokens(limit)} token`)

/** 改一个额度：缺省只有「不限 / 设额度」，成员多一个「用缺省」 */
function QuotaEditor({
  initial,
  allowDefault,
  onSave,
  onCancel,
}: {
  initial: QuotaOverride
  allowDefault: boolean
  onSave: (value: QuotaOverride) => Promise<void>
  onCancel: () => void
}) {
  const [mode, setMode] = useState<Mode>(modeOf(initial))
  const [wan, setWan] = useState<number | null>(typeof initial === 'number' ? wanOf(initial) : null)
  const [busy, setBusy] = useState(false)
  const [invalid, setInvalid] = useState(false)
  const modes: Mode[] = allowDefault ? ['none', 'unlimited', 'limited'] : ['unlimited', 'limited']

  async function save() {
    if (busy) return
    let value: QuotaOverride = mode === 'none' ? 'none' : null
    if (mode === 'limited') {
      const tokens = quotaFromWan(wan)
      if (tokens === null) return setInvalid(true)
      value = tokens
    }
    setBusy(true)
    try {
      await onSave(value)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="quota-editor">
      <Segmented
        label={Q.modesLabel}
        value={mode}
        options={modes.map((m) => ({ value: m, label: Q.modes[m] }))}
        onChange={(m) => {
          setMode(m)
          setInvalid(false)
        }}
      />
      {mode === 'limited' && (
        <span className="quota-amount">
          <NumberInput
            className="admin-field quota-input"
            value={wan}
            min={0.01}
            step={10}
            nullable
            autoFocus
            aria-label={Q.unit}
            onChange={(v) => {
              setWan(v)
              setInvalid(false)
            }}
          />
          <span className="rule-muted">{Q.unit}</span>
        </span>
      )}
      <span className="quota-actions">
        {invalid && <span className="set-form-msg is-error">{Q.invalid}</span>}
        <button className="admin-btn" type="button" onClick={onCancel}>
          {Q.cancel}
        </button>
        <button className="admin-btn primary" type="button" disabled={busy} onClick={() => void save()}>
          {Q.save}
        </button>
      </span>
    </div>
  )
}

function MemberRow({ m, editing, onEdit }: { m: MemberQuota; editing: boolean; onEdit: () => void }) {
  return (
    <tr className={editing ? 'is-editing' : undefined}>
      <td>{m.name}</td>
      <td>{formatTokens(m.used)}</td>
      <td>
        {limitText(m.limit)}
        {m.override !== 'none' && <span className="quota-tag">{Q.own}</span>}
        {quotaUsedUp(m) && <span className="quota-tag is-out">{Q.usedUp}</span>}
      </td>
      <td>
        <button className="admin-btn quota-edit" type="button" aria-label={Q.editMember(m.name)} onClick={onEdit}>
          {Q.edit}
        </button>
      </td>
    </tr>
  )
}

/** 空间设置「空间 AI」卡下面，只给 owner：缺省额度 + 每个成员本月已用 / 额度，可单独调 */
export function SpaceAiQuotaCard({ spaceId }: { spaceId: string }) {
  const [view, setView] = useState<QuotaView | Error | null>(null)
  /** 正在改哪一个：'default' = 缺省，否则成员 id */
  const [editing, setEditing] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    setView(null)
    quotaApi.list(spaceId).then(
      (v) => alive && setView(v),
      (err: unknown) => alive && setView(err instanceof Error ? err : new Error(String(err))),
    )
    return () => {
      alive = false
    }
  }, [spaceId])

  async function apply(next: Promise<QuotaView>): Promise<void> {
    try {
      setView(await next)
      setEditing(null)
      setError(null)
    } catch (err) {
      console.error(err)
      setError(err instanceof ApiError && err.status < 500 ? err.message : Q.saveFailed)
    }
  }

  if (view === null || view instanceof Error) {
    return (
      <Card title={Q.title}>
        <div className="set-empty">{view ? COPY.usage.failed : COPY.usage.loading}</div>
      </Card>
    )
  }

  const edit = (key: string): void => {
    setEditing(key)
    setError(null)
  }

  return (
    <Card title={Q.title}>
      <div className="set-pad set-desc">{Q.desc}</div>
      <Row label={Q.defaultLabel} desc={Q.defaultDesc}>
        {editing === 'default' ? (
          <QuotaEditor
            initial={view.memberQuota}
            allowDefault={false}
            onSave={(v) => apply(quotaApi.setDefault(spaceId, v === 'none' ? null : v))}
            onCancel={() => setEditing(null)}
          />
        ) : (
          <span className="quota-default">
            {limitText(view.memberQuota)}
            <button className="admin-btn" type="button" onClick={() => edit('default')}>
              {Q.edit}
            </button>
          </span>
        )}
      </Row>
      <div className="usage-body">
        {view.members.length === 0 ? (
          <div className="set-empty">{Q.noMembers}</div>
        ) : (
          <table className="usage-table quota-table">
            <thead>
              <tr>
                <th scope="col">{Q.cols.name}</th>
                <th scope="col">{Q.cols.used}</th>
                <th scope="col">{Q.cols.limit}</th>
                <th scope="col" aria-hidden="true" />
              </tr>
            </thead>
            <tbody>
              {view.members.flatMap((m) => {
                const row = <MemberRow key={m.userId} m={m} editing={editing === m.userId} onEdit={() => edit(m.userId)} />
                if (editing !== m.userId) return [row]
                return [
                  row,
                  <tr key={`${m.userId}:edit`} className="quota-edit-row">
                    <td colSpan={4}>
                      <QuotaEditor
                        initial={m.override}
                        allowDefault
                        onSave={(v) => apply(v === 'none' ? quotaApi.clearMember(spaceId, m.userId) : quotaApi.setMember(spaceId, m.userId, v))}
                        onCancel={() => setEditing(null)}
                      />
                    </td>
                  </tr>,
                ]
              })}
            </tbody>
          </table>
        )}
        {error && <div className="set-form-msg is-error">{error}</div>}
      </div>
    </Card>
  )
}

/** 空间 AI 页上，成员自己本月的额度：不限（owner、没设）就什么都不显示 */
export function SpaceAiQuotaChip({ spaceId }: { spaceId: string }) {
  const [budget, setBudget] = useState<QuotaBudget | null>(null)

  useEffect(() => {
    let alive = true
    const load = (): void => {
      quotaApi.mine(spaceId).then(
        (b) => alive && setBudget(b),
        (err: unknown) => console.error(err),
      )
    }
    load()
    window.addEventListener('focus', load)
    return () => {
      alive = false
      window.removeEventListener('focus', load)
    }
  }, [spaceId])

  if (!budget || budget.limit === null) return null
  const out = quotaUsedUp(budget)
  const limit = formatTokens(budget.limit)
  const text = out ? Q.mineUsedUp(limit) : Q.mine(formatTokens(budget.used), limit)
  return (
    <span className={'quota-chip' + (out ? ' is-out' : '')} data-tip={Q.mineTip(resetDay(budget.resetsAt))} aria-label={text}>
      <span className="quota-chip-bar" aria-hidden="true">
        <span style={{ width: `${quotaPercent(budget)}%` }} />
      </span>
      {text}
    </span>
  )
}
