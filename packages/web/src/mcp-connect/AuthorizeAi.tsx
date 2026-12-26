import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { api, ApiError, type Space, type User } from '../api'
import { COPY } from '../copy'
import { lastSpaceId } from '../last-place'
import { Select } from '../ui/Select'
import { mcpConnectApi, type AiRequest } from './api'

const C = COPY.mcpConnect

type Loaded = { request: AiRequest; spaces: Space[] } | { refused: string }

/** 外部 AI 的授权页（路由 /oauth/authorize，AI 打开浏览器到这里；登录后由 Root 单独渲染，不进主应用外壳）：
 *  写明谁在申请、授权交给哪个地址、现在是哪个账号，选一个空间，允许 / 拒绝之后带着结果回到 AI 那边。
 *  AI 可能用的是单独的账号，所以这里能换账号：退出后地址不变，登录完回到这一页 */
export default function AuthorizeAi({ user, onSwitchAccount }: { user: User; onSwitchAccount: () => void }) {
  const { search } = useLocation()
  const navigate = useNavigate()
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [spaceId, setSpaceId] = useState<string | null>(null)
  const [step, setStep] = useState<'asking' | 'busy' | 'returning'>('asking')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    Promise.all([mcpConnectApi.request(search), api.listSpaces()])
      .then(([request, spaces]) => {
        if (cancelled) return
        setLoaded({ request, spaces })
        const pick = spaces.find((s) => s.id === lastSpaceId(user.id)) ?? spaces.find((s) => !s.is_personal) ?? spaces[0]
        setSpaceId(pick?.id ?? null)
      })
      .catch((err: unknown) => {
        console.error(err)
        if (!cancelled) setLoaded({ refused: err instanceof ApiError ? err.message : C.failed })
      })
    return () => {
      cancelled = true
    }
  }, [search, user.id])

  async function answer(send: () => Promise<{ redirect: string }>) {
    setStep('busy')
    setError(null)
    try {
      const { redirect } = await send()
      setStep('returning')
      window.location.assign(redirect)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : C.failed)
      setStep('asking')
    }
  }

  return (
    <div className="login-page">
      <div className="login-card join-card connect-card">
        <h1 className="login-logo">{C.title}</h1>
        {!loaded ? (
          <p className="login-subtitle">{C.loading}</p>
        ) : 'refused' in loaded ? (
          <>
            <p className="join-line">{loaded.refused}</p>
            <button className="login-submit" onClick={() => navigate('/')}>
              {C.home}
            </button>
          </>
        ) : step === 'returning' ? (
          <>
            <p className="join-line">{C.returning}</p>
            <p className="connect-warn">{C.returnFailed}</p>
          </>
        ) : (
          <>
            <p className="login-subtitle">{C.lead(loaded.request.name)}</p>
            <dl className="connect-facts">
              <dt>{C.account}</dt>
              <dd className="connect-account">
                {user.username}
                <button type="button" className="connect-switch" disabled={step === 'busy'} onClick={onSwitchAccount}>
                  {C.switchAccount}
                </button>
              </dd>
              <dt>{C.returnsTo}</dt>
              <dd className="connect-mono">{loaded.request.returnsTo}</dd>
            </dl>
            {loaded.spaces.length === 0 ? (
              <p className="login-error">{C.noSpace}</p>
            ) : (
              <label className="login-field">
                {C.space}
                <Select
                  className="login-input"
                  label={C.space}
                  value={spaceId}
                  options={loaded.spaces.map((s) => ({ value: s.id, label: s.name }))}
                  onChange={setSpaceId}
                />
              </label>
            )}
            <p className="connect-warn">{C.can}</p>
            <p className="connect-warn">{C.warn}</p>
            {error && <div className="login-error">{error}</div>}
            <button className="login-submit" disabled={step === 'busy' || !spaceId} onClick={() => spaceId && void answer(() => mcpConnectApi.approve(search, spaceId))}>
              {step === 'busy' ? C.allowing : C.allow}
            </button>
            <button type="button" className="login-secondary" disabled={step === 'busy'} onClick={() => void answer(() => mcpConnectApi.deny(search))}>
              {C.deny}
            </button>
          </>
        )}
      </div>
    </div>
  )
}
