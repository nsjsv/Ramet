/* ---------- 入口页存在本机，打开不用等网络 ----------
 * 脚本和样式本来就长期缓存着，只有入口页（index.html）每次都要问一趟服务器，网慢时白屏就等在这里。
 * 登录过的浏览器把线上最新的入口页存进 Cache，打开网站时由 sw.js 直接给它。
 * - 存之前先把它要的脚本、样式都取好，所以存着的一定打得开；
 * - 有新版时换掉它再提示刷新（UpdateNotice.tsx），刷新拿到的就是新版；换不成就删掉，刷新走网络；
 * - 按需加载的脚本找不到（存着的太旧了）也删掉再刷新（main.tsx）。sw.js 自己还认日期，太旧的不用。 */
import { knownUser } from './known-user'

/** 与 public/sw.js 里的是同一个名字 */
const SHELL = 'ramet-shell'
const DAY_MS = 86_400_000

const supported = (): boolean => 'serviceWorker' in navigator && 'caches' in window

export async function dropShell(): Promise<void> {
  if (supported()) await caches.delete(SHELL)
}

/** 取进浏览器缓存。用 <link> 不用 fetch()：入口页里的标签带 crossorigin，请求头和 fetch() 的不一样，
 *  响应又按 Origin 分开缓存，fetch() 取来的打开时用不上，还会把原来能用的那份顶掉 */
function preload(path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const link = document.createElement('link')
    link.rel = 'preload'
    link.as = path.endsWith('.css') ? 'style' : 'script'
    link.crossOrigin = ''
    link.href = path
    link.onload = () => {
      link.remove()
      resolve()
    }
    link.onerror = () => {
      link.remove()
      reject(new Error(`preload ${path}`))
    }
    document.head.append(link)
  })
}

async function storeShell(): Promise<void> {
  const page = await fetch('/', { cache: 'no-store' })
  if (!page.ok) throw new Error(`GET / → ${page.status}`)
  const html = await page.clone().text()
  await Promise.all([...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => preload(m[1]!)))
  await (await caches.open(SHELL)).put('/', page)
}

/** 本页就是最新版：没存过、或存了超过一天，就（重新）存一份 */
export async function keepShell(): Promise<void> {
  if (!supported() || !knownUser()) return
  await navigator.serviceWorker.register('/sw.js')
  const kept = await (await caches.open(SHELL)).match('/')
  if (!kept || Date.now() - Date.parse(kept.headers.get('date') ?? '') > DAY_MS) await storeShell()
}

/** 线上有新版：旧的马上作废，再把新的备好 */
export async function replaceShell(): Promise<void> {
  if (!supported()) return
  await dropShell()
  if (knownUser()) await storeShell()
}
