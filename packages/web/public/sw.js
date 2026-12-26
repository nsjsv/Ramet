/* ---------- Ramet 的 service worker：打开网站时给存着的入口页，以及系统通知（推送 + 点击） ----------
 * 入口页由页面存（src/app-shell.ts），这里只取。接口、脚本、公开页、授权页一概不碰，照旧直连服务器。
 * 推送内容由服务端组好（packages/shared/src/inbox-notice.ts）：{ title, body, url, tag }。
 * 页面自己弹的桌面通知（推送用不了时的兜底）也走 registration.showNotification，点击同样落到这里。 */

const SHELL = 'ramet-shell'
/** 登录后的界面。/connect、/oauth 这些要用户点头的页面不在里面，永远用线上的 */
const APP_PATH = /^\/($|page\/|inbox$|ai($|\/)|spaces\/)/
/** 服务器上旧脚本只留 14 天：入口页存得太久，它要的脚本可能已经没了 */
const SHELL_MAX_MS = 7 * 86_400_000

self.addEventListener('install', (event) => {
  // 打开页面以外的请求不必叫醒这里（支持静态路由的浏览器）；不支持就都经过一下 fetch 事件，结果一样
  if (event.addRoutes) event.waitUntil(event.addRoutes({ condition: { not: { requestMode: 'navigate' } }, source: 'network' }).catch(() => undefined))
  self.skipWaiting()
})
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))

async function appShell(request) {
  const kept = await (await caches.open(SHELL)).match('/')
  // 没有日期头算出来是 NaN，比较为假，走网络
  return kept && Date.now() - Date.parse(kept.headers.get('date')) < SHELL_MAX_MS ? kept : fetch(request)
}

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.mode !== 'navigate' || request.destination !== 'document' || request.method !== 'GET') return
  if (APP_PATH.test(new URL(request.url).pathname)) event.respondWith(appShell(request))
})

self.addEventListener('push', (event) => {
  let data = {}
  try {
    data = event.data ? event.data.json() : {}
  } catch {
    data = {}
  }
  // 收到推送必须弹一条：Safari 对「收到却不显示」会撤销订阅，Chrome 会自己弹一条「网站在后台更新了」
  const title = typeof data.title === 'string' && data.title ? data.title : 'Ramet'
  event.waitUntil(
    self.registration.showNotification(title, {
      body: typeof data.body === 'string' ? data.body : '',
      tag: typeof data.tag === 'string' && data.tag ? data.tag : undefined,
      icon: '/icon-192.png',
      data: { url: typeof data.url === 'string' && data.url.startsWith('/') ? data.url : '/inbox' },
    }),
  )
})

/** 有已开的 Ramet 窗口：有焦点的优先，再可见的，再随便一个；聚焦后让页面自己跳（站内路由，不整页刷新）。没有就新开 */
async function openUrl(url) {
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
  const top = windows.filter((c) => c.frameType !== 'nested')
  const target = top.find((c) => c.focused) || top.find((c) => c.visibilityState === 'visible') || top[0]
  if (target) {
    await target.focus().catch(() => undefined)
    target.postMessage({ type: 'ramet:open', url })
    return
  }
  await self.clients.openWindow(url)
}

self.addEventListener('notificationclick', (event) => {
  // 安卓点了不会自己关
  event.notification.close()
  const url = (event.notification.data && event.notification.data.url) || '/inbox'
  event.waitUntil(openUrl(url))
})

/** 浏览器换了订阅（过期 / 轮换）：用新的重新登记、注销旧的。同源 fetch 带着登录 cookie；没登录就算了，下次打开页面会补登 */
self.addEventListener('pushsubscriptionchange', (event) => {
  const post = (path, body) =>
    fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  event.waitUntil(
    (async () => {
      let sub = event.newSubscription
      if (!sub) {
        const res = await fetch('/api/push/key')
        if (!res.ok) return
        const { publicKey } = await res.json()
        const raw = atob(publicKey.replace(/-/g, '+').replace(/_/g, '/'))
        const key = Uint8Array.from(raw, (c) => c.charCodeAt(0))
        sub = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
      }
      const json = sub.toJSON()
      await post('/api/push/subscriptions', { endpoint: json.endpoint, keys: json.keys })
      if (event.oldSubscription && event.oldSubscription.endpoint !== json.endpoint) {
        await post('/api/push/unsubscribe', { endpoint: event.oldSubscription.endpoint })
      }
    })().catch(() => undefined),
  )
})
