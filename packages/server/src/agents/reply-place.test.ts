// 占位的回复块落在哪：agent 没看过的消息一定排在它后面，不然就等于已经答过，谁也不会再看。
import { expect, test } from 'vitest'
import * as Y from 'yjs'
import { encodeStats } from '@ramet/shared/reply-stats'
import { hasUnanswered, ReplyWriter } from './doc.js'

const body = (doc: Y.Doc): Y.XmlFragment => doc.getXmlFragment('prosemirror')

function docOf(clientID: number, from?: Y.Doc): Y.Doc {
  const doc = new Y.Doc()
  doc.clientID = clientID
  if (from) Y.applyUpdate(doc, Y.encodeStateAsUpdate(from))
  return doc
}

function say(doc: Y.Doc, text: string, at = body(doc).length): void {
  const message = new Y.XmlElement('user_message')
  message.setAttribute('id', text)
  const para = new Y.XmlElement('paragraph')
  para.insert(0, [new Y.XmlText(text)])
  message.insert(0, [para])
  body(doc).insert(at, [message])
}

const merge = (a: Y.Doc, b: Y.Doc): void => {
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b))
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
}
/** 此刻的页尾：agent 看到这里 */
const seenAll = (doc: Y.Doc): Y.RelativePosition => Y.createRelativePositionFromTypeIndex(body(doc), body(doc).length, -1)
const order = (doc: Y.Doc): string[] => body(doc).toArray().map((b) => (b instanceof Y.XmlElement && b.nodeName === 'user_message' ? String(b.getAttribute('id')) : '回复'))
const finish = (writer: ReplyWriter): void => writer.finalize('好的', encodeStats({ o: 'end' }), null)

test('读完页面、还没插占位块时来的消息：排在回复后面，还算没回复', () => {
  const doc = docOf(1)
  say(doc, '第一条')
  const seen = seenAll(doc)
  say(doc, '第二条')
  finish(new ReplyWriter(doc, 'claude', seen))
  expect(order(doc)).toEqual(['第一条', '回复', '第二条'])
  expect(hasUnanswered(body(doc))).toBe(true)
})

test('空白页：照样插得进去', () => {
  const doc = docOf(1)
  finish(new ReplyWriter(doc, 'claude', seenAll(doc)))
  expect(order(doc)).toEqual(['回复'])
})

test('同时在页尾加的消息合并到了回复前面：收尾时挪到后面，内容和先后不变', () => {
  const bot = docOf(9)
  say(bot, '第一条')
  // 编号小的排前面：两条都会合并到占位块前面
  const other = docOf(1, bot)
  const writer = new ReplyWriter(bot, 'claude', seenAll(bot))
  say(other, '第二条')
  say(other, '第三条')
  merge(bot, other)
  expect(order(bot)).toEqual(['第一条', '第二条', '第三条', '回复'])
  finish(writer)
  merge(bot, other)
  for (const doc of [bot, other]) {
    expect(order(doc)).toEqual(['第一条', '回复', '第二条', '第三条'])
    expect(body(doc).toString()).toContain('<user_message id="第二条"><paragraph>第二条</paragraph></user_message>')
  }
})

test('看着占位块、特意写在它上面的：不动', () => {
  const bot = docOf(9)
  say(bot, '第一条')
  const writer = new ReplyWriter(bot, 'claude', seenAll(bot))
  const other = docOf(1, bot)
  say(other, '插在上面', 1)
  merge(bot, other)
  finish(writer)
  expect(order(bot)).toEqual(['第一条', '插在上面', '回复'])
})
