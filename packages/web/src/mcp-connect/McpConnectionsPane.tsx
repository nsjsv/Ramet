import { useCallback, useEffect, useState } from 'react'
import { CommandLine, Step } from '../ConnectorsPane'
import { COPY } from '../copy'
import { Card, ConfirmButton } from '../ui/form-kit'
import { relativeTime } from '../UpdatesFeed'
import { mcpConnectApi, type McpConnectionInfo } from './api'

const C = COPY.mcpConnect

/** 设置 → AI 连接：怎么连上一个外部 AI（填地址、点允许）、已经连着哪些、断开 */
export function McpConnectionsPane() {
  const [list, setList] = useState<McpConnectionInfo[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const address = `${location.origin}/mcp`
  const onCopyFailed = () => setError(C.copyFailed)

  const reload = useCallback(
    () =>
      mcpConnectApi.list().then(setList, (err: unknown) => {
        console.error(err)
        setError(C.loadFailed)
      }),
    [],
  )
  useEffect(() => void reload(), [reload])

  async function disconnect(id: string) {
    setError(null)
    try {
      await mcpConnectApi.disconnect(id)
    } catch (err) {
      console.error(err)
      setError(C.disconnectFailed)
    }
    await reload()
  }

  return (
    <>
      {error && <div className="modal-error">{error}</div>}
      <Card title={C.addTitle}>
        <ol className="connector-steps">
          <Step title={C.stepAddress} hint={C.stepAddressHint}>
            <CommandLine command={address} onFailed={onCopyFailed} />
            <CommandLine command={`claude mcp add --transport http ramet ${address}`} onFailed={onCopyFailed} />
          </Step>
          <Step title={C.stepAllow} hint={C.stepAllowHint} />
        </ol>
      </Card>
      <Card title={C.listTitle(list?.length ?? 0)}>
        {list === null && !error && <p className="set-empty">{C.loading}</p>}
        {list?.length === 0 && <p className="set-empty">{C.empty}</p>}
        {list?.map((ai) => (
          <div className="set-line" key={ai.id}>
            <div className="set-line-main">
              <span className="set-line-name" data-tip={ai.name}>
                {ai.name}
              </span>
              <span className="set-line-sub">{[ai.space.name, ai.lastUsedAt ? C.usedAt(relativeTime(ai.lastUsedAt)) : C.neverUsed].join(' · ')}</span>
            </div>
            <ConfirmButton confirmLabel={C.disconnectConfirm} tip={C.disconnectTip} onConfirm={() => void disconnect(ai.id)}>
              {C.disconnect}
            </ConfirmButton>
          </div>
        ))}
      </Card>
    </>
  )
}
