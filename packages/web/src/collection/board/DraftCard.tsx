// ---------- 看板列底的草稿：写了标题才建卡片 ----------
// 回车 = 建一张，草稿清空接着写下一张；点到别处 = 写了就建、没写就收，不留下「未命名」；Esc 收起、丢掉没建的字。
import { useRef, useState } from 'react'
import { TITLE_PROP } from '@ramet/shared/collection-model'
import { COPY } from '../../copy'
import { InlineInput } from '../cells/InlineInput'

export default function DraftCard({ onCreate, onClose }: { onCreate: (title: string) => void; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const [turn, setTurn] = useState(0)
  return (
    <div ref={ref} className="cl-card is-draft">
      <div className="cl-card-title">
        <InlineInput
          key={turn}
          prop={TITLE_PROP}
          initial=""
          placeholder={COPY.collection.board.draft}
          wrap
          onCommit={(value) => {
            const title = String(value ?? '').trim()
            if (title) onCreate(title)
            // 回车提交时焦点还在输入框里，点到别处提交时已经走了
            if (title && ref.current?.contains(document.activeElement)) setTurn((n) => n + 1)
            else onClose()
          }}
          onCancel={onClose}
        />
      </div>
    </div>
  )
}
