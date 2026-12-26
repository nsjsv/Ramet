// 按一下回车只该重算新插进来的那一块。下面两种写法会让浏览器每增删一块就把整篇重算一遍（几千段的文档一次几十毫秒），
// 哪怕规则写在别的界面里：左边是光秃秃标签的兄弟选择器没有类名可查，会算到所有增删的元素头上。
import { readdirSync, readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

const sheets = readdirSync(import.meta.dirname).filter((f) => f.endsWith('.css'))
const selectors = sheets.flatMap((file) =>
  readFileSync(`${import.meta.dirname}/${file}`, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split(/[{};]/)
    .flatMap((text, i, all) => (all.length > i + 1 && /[.#*>+~:\w]/.test(text) && !text.trim().startsWith('@') ? [{ file, text: text.trim() }] : [])),
)

test('兄弟选择器左边要有类名、属性或伪类：`p + p` 写成 `p:where(:not(:first-child))`', () => {
  const bare = selectors.filter((s) => /(^|[\s>,(])(\*|[a-z][a-z0-9]*)\s*[+~]\s*[*.#:[a-z]/.test(s.text) && !/calc|^--|^[a-z-]+\s*:/.test(s.text))
  expect(bare).toEqual([])
})

test('装着正文的容器上，:has 只看直接孩子或相邻兄弟', () => {
  const wide = selectors.filter((s) => /(\.main|\.editor-page|\.editor-root|\.ProseMirror|body|:root)(\.[\w-]+)*:has\(\s*[^>+~\s]/.test(s.text))
  expect(wide).toEqual([])
})
