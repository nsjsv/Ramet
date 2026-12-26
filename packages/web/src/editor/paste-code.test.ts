import { expect, test } from 'vitest'
import type { Node as PMNode } from '@milkdown/kit/prose/model'
import { pasteCodeAt } from './paste-code'
import { doc, p, posOf, schema, stateAt } from './test-schema'

const copied = (mode: string, text: string) => ({ getData: (type: string) => (type === 'text/plain' ? text : type === 'vscode-editor-data' ? `{"version":1,"isFromEmptySelection":false,"mode":"${mode}"}` : '') })
const code = (language: string, text: string): PMNode => schema.nodes.code_block!.create({ language }, schema.text(text))

test('几行代码成一个代码块，语言跟着来；空段落被换掉，有字的接在后面', () => {
  const tr = pasteCodeAt(stateAt(doc(p()), 1), copied('typescriptreact', 'a\r\n  b\r\n'))!
  expect(tr.doc.toJSON()).toEqual(doc(code('typescript', 'a\n  b')).toJSON())
  expect(tr.selection.from).toBe(tr.doc.content.size - 1)
  const d = doc(p('前后'), p('尾'))
  expect(pasteCodeAt(stateAt(d, posOf(d, '后')), copied('没见过的', 'a\nb'))!.doc.toJSON()).toEqual(doc(p('前后'), code('', 'a\nb'), p('尾')).toJSON())
})

test('一行的、纯文本、markdown、不是从那里复制来的：照旧', () => {
  const s = stateAt(doc(p()), 1)
  for (const data of [copied('typescript', 'const a = 1'), copied('plaintext', 'a\nb'), copied('markdown', '# a\nb'), { getData: () => '' }]) expect(pasteCodeAt(s, data)).toBeNull()
})
