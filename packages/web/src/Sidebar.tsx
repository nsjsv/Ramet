/* ---------- 侧边栏壳 + 数据编排 ----------
 * 页面树渲染 / 拖拽 / 正文镜像在 PageTree.tsx，树列表容器在 Boards.tsx；这里只有
 * 壳（头部 / 搜索 / 空间 footer）、listPages 编排、建页 / 删页 / 空间菜单，然后渲染
 * <Boards>（单一列表：该空间页面树 + 目录树）。 */
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { NavLink, useLocation, useNavigate } from 'react-router-dom'
import { api, type Page, type SearchHit, type Space, type User } from './api'
import { COPY } from './copy'
import { PageIcon } from './PageIcon'
import { Icon } from './icons'
import type { PageNode } from './PageTree'
import RecycleBin from './RecycleBin'
import { onOpenSettings, type SettingsTarget } from './settings-bus'
import Boards from './Boards'
import { collectionApi } from './collection/collection-api'
import FavoritesList from './FavoritesList'
import { Avatar } from './Avatar'
import { useInbox } from './inbox/inbox-store'
import { attentionCount, newsCount } from './inbox/inbox-model'
import { confirmDialog, promptDialog } from './ui/dialog'
import { toast, toastError } from './ui/toast'
import { Checkbox } from './ui/Checkbox'
import { canPrivatize } from './page-area'
import { useMyShares } from './page-share'
import SpaceAiRow from './assistant/SpaceAiRow'

const loadSettings = () => import('./SettingsModal')
const SettingsModal = lazy(loadSettings)
/** 设置平时不下载；登录后空闲时预取（App 外壳调用），点开不用等 */
export const preloadSettings = (): void => void loadSettings().catch(() => {})

// 侧栏顶部搜索框：GET /api/search?q= 防抖下拉，命中点击跳页
function SidebarSearch({ onPick }: { onPick: (id: string) => void }) {
  const [q, setQ] = useState('')
  const [hits, setHits] = useState<SearchHit[] | null>(null)
  const [open, setOpen] = useState(false)
  /** 是否连 agent 工具调用过程页一起搜（默认不搜，见 api.search） */
  const [includeAgent, setIncludeAgent] = useState(false)
  const boxRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  // 点外部收起下拉
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (!boxRef.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDown, true)
    return () => document.removeEventListener('mousedown', onDown, true)
  }, [open])

  // 防抖 300ms 搜索；失败（404/断网）静默清空结果，不弹错。切换范围立即重搜（勾选是明确意图）
  useEffect(() => {
    const term = q.trim()
    if (!term) {
      setHits(null)
      return
    }
    const timer = window.setTimeout(() => {
      api
        .search(term, includeAgent)
        .then((list) => {
          setHits(list)
          setOpen(true)
        })
        .catch(() => setHits(null))
    }, 300)
    return () => window.clearTimeout(timer)
  }, [q, includeAgent])

  return (
    <div className="sidebar-search" ref={boxRef}>
      {/* 不用 type=search：它的清除叉是系统画的，跟不了主题。清除按钮与 Esc 清空自己做 */}
      <div className="sidebar-search-field">
        <input
          ref={inputRef}
          className="sidebar-search-input"
          type="text"
          role="searchbox"
          placeholder={COPY.side.search}
          aria-label={COPY.side.search}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onFocus={() => hits && setOpen(true)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && q && !e.nativeEvent.isComposing) setQ('')
          }}
        />
        {q && (
          <button
            type="button"
            className="sidebar-search-clear"
            aria-label={COPY.side.clearSearch}
            data-tip={COPY.side.clearSearch}
            onClick={() => {
              setQ('')
              inputRef.current?.focus()
            }}
          >
            <Icon name="x" size={14} />
          </button>
        )}
      </div>
      {open && hits !== null && (
        <div className="sidebar-search-results">
          {/* agent 过程页默认不出现在结果里（工具调用文本会淹没真实内容）；要搜就显式勾上 */}
          <Checkbox className="sidebar-search-scope" label={COPY.side.includeRuns} checked={includeAgent} onChange={setIncludeAgent} />
          {hits.length === 0 && <div className="sidebar-search-empty">{COPY.side.noHits}</div>}
          {hits.map((hit) => (
            <button
              key={hit.id}
              className="sidebar-search-hit"
              onClick={() => {
                setOpen(false)
                setQ('')
                onPick(hit.id)
              }}
            >
              <span className="sidebar-search-hit-title">
                <PageIcon icon={hit.icon} placeholder />
                {hit.title || COPY.untitled}
              </span>
              {hit.snippet && <span className="sidebar-search-hit-snippet">{hit.snippet}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export default function Sidebar({
  pages,
  spaces,
  selectedSpaceId,
  onSelectSpace,
  onChanged,
  onPagesRemoved,
  onPageCreated,
  user,
  onLogout,
  onAvatarChange,
  collapsed = false,
  onToggleCollapse,
}: {
  pages: Page[] | null
  spaces: Space[] | null
  selectedSpaceId: string | null
  onSelectSpace: (id: string) => void
  onChanged: () => void
  /** 删除（软删/物理删）成功后的权威 id 集：Shell 立刻从本地列表摘掉这些行，不等广播刷新 */
  onPagesRemoved: (ids: string[]) => void
  /** 新建成功的页面（建页响应即权威）：Shell 先插进本地列表再跳过去，不等广播刷新 */
  onPageCreated: (page: Page) => void
  user: User
  onLogout: () => void
  /** 设置里换了头像（Shell 更新登录态） */
  onAvatarChange: (avatar: string | null) => void
  /** 折叠态（供 aria；宽度收起由 .app.sidebar-collapsed 的 CSS 负责） */
  collapsed?: boolean
  /** 折叠开关；不传则不渲染折叠按钮（PublicPage 等旁路无侧栏场景不受影响） */
  onToggleCollapse?: () => void
}) {
  const [trashOpen, setTrashOpen] = useState(false)
  const [spaceMenuOpen, setSpaceMenuOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  // 编辑器里 ⌘J 的「去设置」：打开设置并落在「⌘J」页（settings-bus.ts）
  const [settingsTab, setSettingsTab] = useState<SettingsTarget | undefined>(undefined)
  useEffect(
    () =>
      onOpenSettings((tab, spaceId) => {
        // 空间类分页（机器、空间设置）看的是当前选中的空间：条目在别的空间就先切过去
        if (spaceId && spaceId !== selectedSpaceId) onSelectSpace(spaceId)
        setSettingsTab(tab)
        setSettingsOpen(true)
      }),
    [selectedSpaceId, onSelectSpace],
  )
  const navigate = useNavigate()
  const location = useLocation()

  // 收件箱角标 = 需要你处理的条数；没有要处理的、只有新消息时亮一个小点（数据由 Shell 常驻的 inbox-store 维护）
  const inboxItems = useInbox().items
  const inboxCount = attentionCount(inboxItems)
  const inboxNews = inboxCount > 0 ? 0 : newsCount(inboxItems)
  // 账号处的头像（换头像后 Shell 更新 user，这里随之重渲染）
  const me = { id: user.id, username: user.username, avatar: user.avatar ?? null }
  const selected = spaces?.find((s) => s.id === selectedSpaceId) ?? null
  // 作为访客进得去的空间（有页分享给我、我又不是成员）：切换器单列一栏，选中时侧栏只有「分享给我的」，没有回收站和空间设置
  const guestSpaces = useMyShares(user.id).guestSpaces.filter((g) => !spaces?.some((s) => s.id === g.id))
  const guestSpace = selected ? null : (guestSpaces.find((g) => g.id === selectedSpaceId) ?? null)
  const isViewer = selected?.my_role === 'viewer'
  // 页面树写入口（新建 / 删除 / 拖拽 / 改名）在 viewer 空间全关（REST 写会 403）
  const readOnly = isViewer
  // ⚙ 主设置入口常驻（footer）：全局分页（默认 Agent / 编辑器 / 账户）任何登录用户都要能进；
  // 空间分页的可见性由 SettingsModal 按 my_role 裁剪，这里不靠条件渲染入口表达

  // inPrivate：顶层页建在哪一栏（有父页时服务端跟父页的区）
  async function createChild(parentId: string | null, inPrivate?: boolean) {
    const created = await api.createPage(parentId, selectedSpaceId ?? undefined, parentId === null && inPrivate ? { private: true } : undefined)
    // 不自动展开父节点：新建页面只 navigate，树的折叠状态由用户手动控制
    onChanged()
    navigate(`/page/${created.id}`)
  }

  // 新建整页集合（空间顶层，默认「状态」属性 + 表格视图由服务端写进初始文档），建好直接打开
  async function createCollection(inPrivate?: boolean) {
    if (!selectedSpaceId) return
    try {
      const created = await collectionApi.create({ space_id: selectedSpaceId, inline: false, ...(inPrivate ? { private: true } : {}) })
      // 先进本地列表再跳：PageRoute 按列表里的 kind 分流，列表没到时会先把集合当普通页挂上正文编辑器
      onPageCreated(created)
      onChanged()
      navigate(`/page/${created.id}`)
    } catch (err) {
      console.error(err)
      toastError(err, COPY.collection.createFailed)
    }
  }

  // 页面树 / 目录树的回收都走这里：先摘本地列表再离开，Home 才不会挑中刚删的页
  function pagesTrashed(ids: string[]) {
    onPagesRemoved(ids)
    if (ids.some((id) => location.pathname === `/page/${id}`)) navigate('/')
  }

  // 用户删页 = 移入回收站（可恢复）；只有回收站里的「永久删除」才走物理删（api.deletePage）
  async function remove(node: PageNode) {
    if (!(await confirmDialog({ message: COPY.tree.confirmTrash(node.title || COPY.untitled), danger: true }))) return
    try {
      const { trashed } = await api.trashPage(node.id)
      pagesTrashed(trashed)
      onChanged()
    } catch (err) {
      console.error(err)
      toast(COPY.side.trashFailed, { kind: 'error' })
    }
  }

  async function createSpace() {
    const name = await promptDialog({
      title: COPY.side.newSpaceName,
      validate: (v) => (v.trim() && v.trim().length <= 50 ? null : COPY.side.spaceNameInvalid),
    })
    if (name === null) return
    const trimmed = name.trim()
    try {
      const created = await api.createSpace(trimmed)
      onChanged()
      onSelectSpace(created.id)
      setSpaceMenuOpen(false)
    } catch (err) {
      console.error(err)
      toastError(err, COPY.retry)
    }
  }

  return (
    <aside className="sidebar" data-flip>
      {/* 头部：收起按钮在最左，不加 logo 方块，名字跟在后面 */}
      <div className="sidebar-header">
        {onToggleCollapse && (
          <button
            className="btn-collapse"
            onClick={onToggleCollapse}
            data-tip={collapsed ? COPY.side.expand : COPY.side.collapse}
            aria-label={collapsed ? COPY.side.expand : COPY.side.collapse}
            aria-expanded={!collapsed}
          >
            {/* 折叠态按钮在浮层预览里，语义为展开 → chevron 反向 */}
            <Icon name={collapsed ? 'panel-expand' : 'panel-collapse'} />
          </button>
        )}
        <b className="sidebar-name">Ramet</b>
      </div>
      <SidebarSearch onPick={(id) => navigate(`/page/${id}`)} />
      {/* 功能入口：Genet（Genet / 任务 / 自动 / 记忆，/ai 下哪个分页都算选中）与收件箱 */}
      <nav className="side-nav">
        <NavLink to="/ai" className={({ isActive }) => 'side-nav-item' + (isActive ? ' active' : '')}>
          <span className="side-nav-ic">
            <Icon name="genet" size={18} />
          </span>
          <span>{COPY.ai.nav}</span>
        </NavLink>
        <NavLink to="/inbox" className={({ isActive }) => 'side-nav-item' + (isActive ? ' active' : '')}>
          <span className="side-nav-ic">
            <Icon name="inbox" size={18} />
          </span>
          <span>{COPY.inbox.nav}</span>
          {inboxCount > 0 && (
            <span className="side-nav-badge" data-tip={COPY.inbox.badge(inboxCount)} aria-label={COPY.inbox.badge(inboxCount)}>
              {inboxCount > 99 ? '99+' : inboxCount}
            </span>
          )}
          {inboxNews > 0 && <span className="side-nav-dot" data-tip={COPY.inbox.newsDot(inboxNews)} aria-label={COPY.inbox.newsDot(inboxNews)} />}
        </NavLink>
      </nav>
      {/* 收藏：私人书签（页面 / 块 / AI 回复 / 过程页步骤） */}
      <FavoritesList pages={pages} spaceId={selectedSpaceId} onNavigate={(to) => navigate(to)} />
      {/* 当前空间的空间 AI（访客空间没有）：页面树上方一行，点进对话 / 记忆 / Skill */}
      {selected && <SpaceAiRow spaceId={selected.id} />}
      {/* 竖树列表：该空间的页面树 + 目录树同区滚动，名字恒定「页面树」「目录树」；
          页面树随空间派生（有页面即渲染），目录树按需落行。外壳 / 折叠 / 删除在 Boards.tsx，
          页面树内容 / 拖拽在 PageTree.tsx。页面拖拽 = 插入线，深空白落点 = 空间顶层末尾 */}
      <Boards
        pages={pages}
        me={user.id}
        selectedSpaceId={selectedSpaceId}
        spaceIds={spaces?.map((s) => s.id) ?? []}
        readOnly={readOnly}
        guest={guestSpace !== null}
        onNavigate={(id) => navigate(`/page/${id}`)}
        onCreatePage={(parentId, inPrivate) => void createChild(parentId, inPrivate)}
        onCreateCollection={(inPrivate) => void createCollection(inPrivate)}
        canPrivatize={(pageId) => {
          const page = pages?.find((p) => p.id === pageId)
          return !!page && canPrivatize(page, user.id, selected?.my_role)
        }}
        onRemovePage={(node) => void remove(node)}
        onPagesTrashed={pagesTrashed}
        onPageCreated={onPageCreated}
        onPageChanged={onChanged}
      />
      {/* Notion 式工作区切换器，菜单向上弹 */}
      <div className="sidebar-footer">
        <>
          <button className="ws-trigger" data-tip={COPY.side.switchSpace} onClick={() => setSpaceMenuOpen((v) => !v)}>
            <span className="ws-trigger-name">
              {selected?.name ?? guestSpace?.name ?? (spaces === null ? COPY.loading : COPY.side.noSpace)}
            </span>
            <span className="ws-trigger-caret">
              <Icon name="caret" size={12} />
            </span>
          </button>
          <button className="ws-cog" data-tip={COPY.side.settings} aria-label={COPY.side.settings} onClick={() => setSettingsOpen(true)}>
            <Icon name="cog" size={16} />
          </button>
          {/* 回收站：写入口，viewer 空间不出现 */}
          {!isViewer && selected && (
            <button className="ws-trash" data-tip={COPY.side.trash} aria-label={COPY.side.trash} onClick={() => setTrashOpen(true)}>
              <Icon name="trash" size={16} />
            </button>
          )}
          {spaceMenuOpen && (
            <>
              {/* 透明遮罩垫在菜单下面：点菜单外任意处关闭 */}
              <div className="space-menu-backdrop" onClick={() => setSpaceMenuOpen(false)} />
              <div className="space-menu">
                <div className="space-menu-list">
                  {spaces === null && <div className="space-item loading">{COPY.loading}</div>}
                  {spaces !== null && spaces.length === 0 && <div className="space-item loading">{COPY.side.noSpace}</div>}
                  {spaces?.map((s) => (
                    <button
                      key={s.id}
                      className={'space-item' + (s.id === selectedSpaceId ? ' active' : '')}
                      onClick={() => {
                        onSelectSpace(s.id)
                        setSpaceMenuOpen(false)
                      }}
                    >
                      <span className="space-item-name" data-tip={s.name}>
                        {s.name}
                      </span>
                      {s.id === selectedSpaceId && <Icon name="check" size={14} />}
                    </button>
                  ))}
                  {guestSpaces.length > 0 && <div className="space-menu-group">{COPY.side.guestSpaces}</div>}
                  {guestSpaces.map((g) => (
                    <button
                      key={g.id}
                      className={'space-item' + (g.id === selectedSpaceId ? ' active' : '')}
                      onClick={() => {
                        onSelectSpace(g.id)
                        setSpaceMenuOpen(false)
                      }}
                    >
                      <span className="space-item-name" data-tip={g.name}>
                        {g.name}
                      </span>
                      {g.id === selectedSpaceId && <Icon name="check" size={14} />}
                    </button>
                  ))}
                  {!isViewer && (
                    <button className="space-item space-item-add" onClick={() => void createSpace()}>
                      <Icon name="plus" size={14} /> {COPY.side.addSpace}
                    </button>
                  )}
                </div>
                <div className="ws-menu-user">
                  {user.role === 'admin' && (
                    <NavLink
                      to="/admin"
                      className="btn-admin"
                      data-tip={COPY.side.admin}
                      onClick={() => setSpaceMenuOpen(false)}
                    >
                      {COPY.side.admin}
                    </NavLink>
                  )}
                  <Avatar person={me} />
                  <span className="sidebar-user" data-tip={user.username}>
                    {user.username}
                  </span>
                  <button className="btn-logout" onClick={onLogout}>
                    {COPY.side.logout}
                  </button>
                </div>
              </div>
            </>
          )}
        </>
      </div>
      {trashOpen && selected && (
        <RecycleBin space={selected} pages={pages} onClose={() => setTrashOpen(false)} onChanged={onChanged} />
      )}
      {settingsOpen && (
        <Suspense fallback={null}><SettingsModal
          user={user}
          space={selected}
          initialTab={settingsTab}
          onClose={() => {
            setSettingsOpen(false)
            setSettingsTab(undefined)
          }}
          onChanged={onChanged}
          onSpaceGone={(spaceId) => {
            // 正看着被删/已退出的空间的页面时退回首页（页面已随之消失/不可达）
            const currentId = location.pathname.startsWith('/page/')
              ? location.pathname.slice('/page/'.length)
              : null
            if (currentId && pages?.some((p) => p.id === currentId && p.space_id === spaceId)) navigate('/')
            onChanged()
          }}
          onLogout={onLogout}
          onAvatarChange={onAvatarChange}
          pages={pages}
        /></Suspense>
      )}
    </aside>
  )
}
