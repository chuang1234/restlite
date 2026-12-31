import {
  api,
  type SavedRequest,
  type HistoryEntry,
  type HistoryResponse,
  type ResponseExample,
  type HttpResponse,
  type FormField,
  type Folder,
  type CookieItem,
  type SendRequestInput,
  type RequestOptions,
} from './api'
import { check as checkForUpdate } from '@tauri-apps/plugin-updater'
import { relaunch } from '@tauri-apps/plugin-process'

const $ = (id: string) => document.getElementById(id)!

type KvRow = [string, string, boolean]
type ExtractType = 'json' | 'regex' | 'header' | 'status' | 'body'
type AssertType = 'status' | 'json' | 'header' | 'contains' | 'regex' | 'time'
type RequestMode = 'http' | 'ws' | 'sse'
type ConnState = 'idle' | 'connecting' | 'open' | 'closed' | 'error'
type SignParamJoin = 'raw' | 'kv' | 'kvAmp'
type SignOutput = 'hex-lower' | 'hex-upper' | 'base64'
type SignPlacement = 'header' | 'query'
type SignSep = 'none' | 'newline' | 'amp' | 'colon'
/** 签名算法：HMAC-SHA256（前端 Web Crypto）；其余为普通摘要，由 Rust 后端计算。 */
type SignAlgorithm = 'hmac-sha256' | 'md5' | 'sha1' | 'sha256'

interface SignConfig {
  enabled: boolean
  template: string
  algorithm: SignAlgorithm
  secret: string
  appKey: string
  apiName: string
  includeParams: boolean
  paramSort: 'key' | 'none'
  paramJoin: SignParamJoin
  includeBody: boolean
  secretWrap: boolean
  /** 各签名段（时间戳/前置段/参数段/body）之间的分隔符 */
  segmentSep: SignSep
  /** 是否把当前毫秒时间戳作为签名串前缀，并写入独立请求头 */
  useTimestamp: boolean
  /** 时间戳写入的请求头名（如 timestamp），留空则只参与签名不单独写头 */
  timestampHeader: string
  output: SignOutput
  placement: SignPlacement
  targetName: string
}

interface ConnMessage {
  direction: 'sent' | 'received' | 'system' | 'error'
  time: string
  text: string
  event?: string
}

interface ExtractRule {
  name: string
  type: ExtractType
  expr: string
}

interface AssertRule {
  type: AssertType
  target: string
  op: string
  expected: string
}

interface AssertResult {
  rule: AssertRule
  passed: boolean
  actual: string
  message: string
}

interface Environment {
  id: string
  name: string
  vars: EnvVar[]
}

interface LastRequestSnapshot {
  method: string
  url: string
  headers: Array<[string, string]>
  bodyType: string
  body: string
  formFields: FormField[]
}

interface RequestTab {
  id: string
  savedId: number | null
  name: string
  folderId: number | null
  mode: RequestMode
  method: string
  url: string
  body: string
  bodyType: string
  headers: KvRow[]
  params: KvRow[]
  formFields: FormField[]
  extractRules: ExtractRule[]
  assertRules: AssertRule[]
  preScript: string
  signConfig: SignConfig
  tags: string[]
  inFlightId: number | null
  response: HttpResponse | null
  lastRequest: LastRequestSnapshot | null
  assertResults: AssertResult[] | null
  extractSummary: string
  connState: ConnState
  messages: ConnMessage[]
  options?: RequestOptions
}

interface EnvVar {
  key: string
  value: string
}

interface AppSettings {
  timeoutSecs: number
  followRedirects: boolean
  proxy: string
  acceptInvalidCerts: boolean
  maskSensitive: boolean
}

const APP_VERSION = '1.4.0'
let updateInFlight = false

type AvailableUpdate = NonNullable<Awaited<ReturnType<typeof checkForUpdate>>>

function askInstallUpdate(version: string, notes: string): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false
    openModal({
      title: `发现新版本 ${version}`,
      build: (body) => {
        const current = document.createElement('div')
        current.className = 'update-meta'
        current.textContent = `当前版本：${APP_VERSION}`
        body.append(current)
        if (notes) {
          const noteBox = document.createElement('div')
          noteBox.className = 'update-notes'
          noteBox.textContent = notes
          body.append(noteBox)
        }
      },
      footer: (close) => [
        makeBtn('取消', 'btn-default', () => {
          settled = true
          resolve(false)
          close()
        }),
        makeBtn('立即更新', 'btn-primary', () => {
          settled = true
          resolve(true)
          close()
        }),
      ],
      onClose: () => {
        if (!settled) resolve(false)
      },
    })
  })
}

function downloadUpdateWithProgress(update: AvailableUpdate): Promise<void> {
  return new Promise((resolve, reject) => {
    let downloaded = 0
    let total = 0
    let statusEl: HTMLDivElement | null = null
    let barEl: HTMLDivElement | null = null
    let metaEl: HTMLDivElement | null = null

    const closeProgress = openModal({
      title: '正在更新',
      closable: false,
      build: (body) => {
        statusEl = document.createElement('div')
        statusEl.className = 'update-status'
        statusEl.textContent = '准备下载更新包…'

        const track = document.createElement('div')
        track.className = 'update-progress-track'
        barEl = document.createElement('div')
        barEl.className = 'update-progress-bar'
        track.append(barEl)

        metaEl = document.createElement('div')
        metaEl.className = 'update-meta'

        body.append(statusEl, track, metaEl)
      },
    })

    const renderProgress = (status: string, percent: number | null) => {
      if (statusEl) statusEl.textContent = status
      if (barEl) {
        if (percent === null) {
          barEl.classList.add('indeterminate')
          barEl.style.width = '100%'
        } else {
          barEl.classList.remove('indeterminate')
          barEl.style.width = `${Math.min(100, percent)}%`
        }
      }
      if (metaEl) {
        if (total > 0) {
          const pctText = percent === null ? '' : ` · ${percent}%`
          metaEl.textContent = `${formatBytes(downloaded)} / ${formatBytes(total)}${pctText}`
        } else {
          metaEl.textContent = formatBytes(downloaded)
        }
      }
    }

    update
      .downloadAndInstall((event) => {
        if (event.event === 'Started') {
          total = event.data.contentLength ?? 0
          downloaded = 0
          renderProgress('开始下载更新包…', total > 0 ? 0 : null)
        } else if (event.event === 'Progress') {
          downloaded += event.data.chunkLength
          const percent = total > 0 ? Math.min(99, Math.round((downloaded / total) * 100)) : null
          renderProgress('正在下载更新包…', percent)
        } else if (event.event === 'Finished') {
          renderProgress('下载完成，正在安装并重启…', 100)
        }
      })
      .then(() => {
        closeProgress()
        resolve()
      })
      .catch((err) => {
        closeProgress()
        reject(err)
      })
  })
}

async function checkForUpdates(manual = false) {
  if (updateInFlight) return
  let update: AvailableUpdate | null = null
  try {
    update = await checkForUpdate()
    if (!update) {
      if (manual) showToast('当前已是最新版本', 'info')
      return
    }

    const notes = update.body?.trim() ?? ''
    const shouldInstall = await askInstallUpdate(update.version, notes)
    if (!shouldInstall) {
      await update.close()
      return
    }

    updateInFlight = true
    await downloadUpdateWithProgress(update)
    await relaunch()
  } catch (e) {
    updateInFlight = false
    if (update) {
      try {
        await update.close()
      } catch {
        // 更新资源可能已被安装流程释放，忽略关闭错误
      }
    }
    const msg = e instanceof Error ? e.message : String(e)
    showToast(manual ? `检查更新失败：${msg}` : '自动检查更新失败', manual ? 'error' : 'info')
  }
}

interface FileAttachment {
  name: string
  type: string
  base64: string
}

// 三条互相独立的链路：已保存 / 收藏 / 历史
const archive = { items: [] as SavedRequest[] }
const favorites = { items: [] as SavedRequest[] }
const history = { items: [] as HistoryEntry[] }
const histFilter = { q: '', method: 'all', status: 'all' }
const examples = { items: [] as ResponseExample[] }
const folders = { items: [] as Folder[] }

const SIDE_TAB_KEY = 'restlite.sidebar.tab.v1'
const FOLDER_COLLAPSE_KEY = 'restlite.sidebar.folderCollapsed.v1'
const SAVED_SORT_KEY = 'restlite.sidebar.savedSort.v1'
type SideTab = 'saved' | 'favorites' | 'history' | 'envs'
type SavedSort = 'updated' | 'name'
let activeSideTab: SideTab = 'saved'
const folderCollapsed = new Set<string>()
let savedSort: SavedSort = 'updated'
let activeTag: string | null = null

function loadSideUiState() {
  try {
    const tab = localStorage.getItem(SIDE_TAB_KEY)
    if (tab === 'saved' || tab === 'favorites' || tab === 'history' || tab === 'envs') activeSideTab = tab
  } catch {
    // ignore invalid local cache
  }
  try {
    const sort = localStorage.getItem(SAVED_SORT_KEY)
    if (sort === 'updated' || sort === 'name') savedSort = sort
  } catch {
    // ignore invalid local cache
  }
  try {
    const raw = localStorage.getItem(FOLDER_COLLAPSE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as unknown
      if (Array.isArray(parsed)) parsed.forEach((key) => typeof key === 'string' && folderCollapsed.add(key))
    }
  } catch {
    // ignore invalid local cache
  }
}

function saveFolderCollapsed() {
  try {
    localStorage.setItem(FOLDER_COLLAPSE_KEY, JSON.stringify(Array.from(folderCollapsed)))
  } catch {
    // ignore storage error
  }
}

function saveSavedSort() {
  try {
    localStorage.setItem(SAVED_SORT_KEY, savedSort)
  } catch {
    // ignore storage error
  }
}

function saveSideTab() {
  try {
    localStorage.setItem(SIDE_TAB_KEY, activeSideTab)
  } catch {
    // ignore storage error
  }
}

function setSideTab(tab: SideTab, persist = true) {
  activeSideTab = tab
  document.querySelectorAll<HTMLButtonElement>('.side-tab').forEach((btn) => {
    const on = btn.dataset.sideTab === tab
    btn.classList.toggle('active', on)
    btn.setAttribute('aria-selected', String(on))
  })
  document.querySelectorAll<HTMLElement>('.side-pane').forEach((pane) => {
    pane.classList.toggle('active', pane.id === `pane-${tab}`)
  })
  if (persist) saveSideTab()
}

function initSideUi() {
  loadSideUiState()
  setSideTab(activeSideTab, false)
  document.querySelectorAll<HTMLButtonElement>('.side-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.sideTab as SideTab
      if (tab) setSideTab(tab)
    })
  })
  document.getElementById('saved-collapse-all')?.addEventListener('click', () => {
    const keys = currentFolderGroupKeys()
    const allCollapsed = keys.length > 0 && keys.every((k) => folderCollapsed.has(k))
    if (allCollapsed) {
      keys.forEach((k) => folderCollapsed.delete(k))
    } else {
      keys.forEach((k) => folderCollapsed.add(k))
    }
    saveFolderCollapsed()
    renderArchive()
  })
  const sortSelect = document.getElementById('saved-sort') as HTMLSelectElement | null
  if (sortSelect) {
    sortSelect.value = savedSort
    sortSelect.addEventListener('change', () => {
      savedSort = sortSelect.value === 'name' ? 'name' : 'updated'
      saveSavedSort()
      renderArchive()
    })
  }
}

let activeFolderId: number | null = null
let lastBinary: { base64: string; contentType: string; size: number } | null = null
let lastResponseIsBinary = false
const formFiles = new WeakMap<HTMLElement, FileAttachment>()

const DEFAULT_SETTINGS: AppSettings = {
  timeoutSecs: 30,
  followRedirects: true,
  proxy: '',
  acceptInvalidCerts: false,
  maskSensitive: true,
}

// ---------- 多标签页状态 ----------

const tabs: RequestTab[] = []
const connections = new Map<string, { ws?: WebSocket; source?: EventSource }>()
let activeTabId = ''
let tabSeq = 1
let requestSeq = 1

function makeTabId(): string {
  return `tab-${Date.now().toString(36)}-${tabSeq++}`
}

function createBlankTab(): RequestTab {
  return {
    id: makeTabId(),
    savedId: null,
    name: '',
    folderId: null,
    mode: 'http',
    method: 'GET',
    url: '',
    body: '',
    bodyType: 'raw',
    headers: [['', '', true]],
    params: [['', '', true]],
    formFields: [],
    extractRules: [],
    assertRules: [],
    preScript: '',
    signConfig: defaultSignConfig(),
    tags: [],
    inFlightId: null,
    response: null,
    lastRequest: null,
    assertResults: null,
    extractSummary: '',
    connState: 'idle',
    messages: [],
  }
}

function activeTab(): RequestTab {
  let tab = tabs.find((t) => t.id === activeTabId)
  if (!tab) {
    tab = tabs[0] ?? createBlankTab()
    if (!tabs.length) tabs.push(tab)
    activeTabId = tab.id
  }
  return tab
}

// ---------- 标签页持久化（重启后恢复） ----------

const TABS_KEY = 'restlite.tabs'
let restoringTabs = false
let tabsPersistTimer: number | null = null

function serializeTabForStorage(tab: RequestTab, stripFileData = false): Record<string, unknown> {
  return {
    id: tab.id,
    savedId: tab.savedId,
    name: tab.name,
    folderId: tab.folderId,
    mode: tab.mode,
    method: tab.method,
    url: tab.url,
    body: tab.body,
    bodyType: tab.bodyType,
    headers: tab.headers,
    params: tab.params,
    formFields: stripFileData
      ? tab.formFields.map((f) => ({ ...f, data_base64: null }))
      : tab.formFields,
    extractRules: tab.extractRules,
    assertRules: tab.assertRules,
    preScript: tab.preScript,
    signConfig: tab.signConfig,
    tags: tab.tags,
  }
}

function persistTabsNow() {
  if (restoringTabs) return
  if (tabsPersistTimer != null) {
    clearTimeout(tabsPersistTimer)
    tabsPersistTimer = null
  }
  try {
    let json = JSON.stringify({ activeId: activeTabId, tabs: tabs.map((t) => serializeTabForStorage(t)) })
    if (json.length > 2_000_000) {
      json = JSON.stringify({ activeId: activeTabId, tabs: tabs.map((t) => serializeTabForStorage(t, true)) })
    }
    localStorage.setItem(TABS_KEY, json)
  } catch {
    try {
      localStorage.setItem(
        TABS_KEY,
        JSON.stringify({ activeId: activeTabId, tabs: tabs.map((t) => serializeTabForStorage(t, true)) }),
      )
    } catch {
      // 存储空间不足时忽略，下一次改动再尝试
    }
  }
}

function schedulePersistTabs() {
  if (restoringTabs) return
  if (tabsPersistTimer != null) clearTimeout(tabsPersistTimer)
  tabsPersistTimer = window.setTimeout(() => {
    tabsPersistTimer = null
    persistTabsNow()
  }, 150)
}

function normalizePersistedKv(raw: unknown): KvRow[] {
  const rows = parseKvRows(JSON.stringify(raw ?? []))
  return rows.length ? rows : [['', '', true]]
}

function restoreTabsFromStorage(): RequestTab[] {
  let raw: any
  try {
    raw = JSON.parse(localStorage.getItem(TABS_KEY) || 'null')
  } catch {
    raw = null
  }
  if (!raw || !Array.isArray(raw.tabs)) return []
  const allowedMethods = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS']
  const allowedBodyTypes = ['raw', 'json', 'graphql', 'text', 'form-data']
  const allowedModes: RequestMode[] = ['http', 'ws', 'sse']
  const seen = new Set<string>()
  const restored: RequestTab[] = []
  raw.tabs.forEach((t: any) => {
    if (!t || typeof t !== 'object') return
    const base = createBlankTab()
    let id = typeof t.id === 'string' && t.id ? t.id : base.id
    if (seen.has(id)) id = makeTabId()
    seen.add(id)
    const formFields: FormField[] = Array.isArray(t.formFields)
      ? t.formFields
          .filter((f: any) => f && typeof f === 'object')
          .map((f: any) => ({
            key: String(f.key ?? ''),
            value: String(f.value ?? ''),
            file_name: typeof f.file_name === 'string' ? f.file_name : null,
            file_type: typeof f.file_type === 'string' ? f.file_type : null,
            data_base64: typeof f.data_base64 === 'string' ? f.data_base64 : null,
          }))
      : []
    restored.push({
      ...base,
      id,
      savedId: typeof t.savedId === 'number' ? t.savedId : null,
      name: typeof t.name === 'string' ? t.name : '',
      folderId: typeof t.folderId === 'number' ? t.folderId : null,
      mode: allowedModes.includes(t.mode) ? t.mode : 'http',
      method: allowedMethods.includes(String(t.method)) ? String(t.method) : 'GET',
      url: typeof t.url === 'string' ? t.url : '',
      body: typeof t.body === 'string' ? t.body : '',
      bodyType: allowedBodyTypes.includes(String(t.bodyType)) ? String(t.bodyType) : 'raw',
      headers: normalizePersistedKv(t.headers),
      params: normalizePersistedKv(t.params),
      formFields,
      extractRules: parseExtractRules(JSON.stringify(Array.isArray(t.extractRules) ? t.extractRules : [])),
      assertRules: parseAssertRules(JSON.stringify(Array.isArray(t.assertRules) ? t.assertRules : [])),
      preScript: typeof t.preScript === 'string' ? t.preScript : '',
      signConfig: normalizeSignConfig(t.signConfig),
      tags: Array.isArray(t.tags) ? t.tags.filter((x: unknown) => typeof x === 'string') : [],
    })
  })
  if (!restored.length) return []
  const activeRaw = typeof raw.activeId === 'string' ? raw.activeId : ''
  activeTabId = restored.some((t) => t.id === activeRaw) ? activeRaw : restored[0].id
  return restored
}

// ---------- 环境变量 ----------

const ENVS_KEY = 'restlite.envs'
const ACTIVE_ENV_KEY = 'restlite.activeEnv'
const GLOBALS_KEY = 'restlite.globals'

function normalizeVars(raw: unknown): EnvVar[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((v: any) => v && typeof v.key === 'string')
    .map((v: any) => ({ key: String(v.key), value: String(v.value ?? '') }))
}

/** 解析粘贴 / 文件读取的变量文本：兼容 JSON 对象（{"a":"b"}）与 .env 风格（KEY=value，# 注释）。 */
function parseVarText(text: string): EnvVar[] {
  const trimmed = text.trim()
  if (!trimmed) return []
  // 优先按 JSON 对象解析
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed)
      const obj = !Array.isArray(parsed) && parsed && typeof parsed === 'object' ? parsed : null
      if (obj) {
        return Object.entries(obj as Record<string, unknown>)
          .filter(([k]) => k.trim())
          .map(([k, v]) => ({ key: k.trim(), value: typeof v === 'string' ? v : JSON.stringify(v) }))
      }
    } catch {
      // 落到 .env 解析
    }
  }
  const out: EnvVar[] = []
  for (const line of trimmed.split(/\r?\n/)) {
    const ln = line.trim()
    if (!ln || ln.startsWith('#')) continue
    const eq = ln.indexOf('=')
    if (eq <= 0) continue
    const key = ln.slice(0, eq).trim()
    let value = ln.slice(eq + 1).trim()
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1)
    }
    if (key) out.push({ key, value })
  }
  return out
}

/** 序列化为 .env 文本（KEY=value）。 */
function toVarEnvText(vars: EnvVar[]): string {
  return vars
    .filter((v) => v.key.trim())
    .map((v) => {
      const k = v.key.trim()
      const needsQuote = /[\s=#"']/.test(v.value)
      return needsQuote ? `${k}="${v.value.replace(/"/g, '\\"')}"` : `${k}=${v.value}`
    })
    .join('\n')
}

/** 序列化为 JSON 对象文本。 */
function toVarJson(vars: EnvVar[]): string {
  const obj: Record<string, string> = {}
  vars.forEach((v) => {
    const k = v.key.trim()
    if (k) obj[k] = v.value
  })
  return JSON.stringify(obj, null, 2)
}

function readLegacyVars(): EnvVar[] {
  try {
    return normalizeVars(JSON.parse(localStorage.getItem('restlite.vars') || '[]'))
  } catch {
    return []
  }
}

function makeEnvId(): string {
  return `env-${Date.now().toString(36)}-${Math.floor(Math.random() * 100000)}`
}

function saveEnvs(envs: Environment[]) {
  localStorage.setItem(ENVS_KEY, JSON.stringify(envs))
}

/** 全局变量：跨所有环境共享；同名环境变量会覆盖全局值。 */
function loadGlobals(): EnvVar[] {
  try {
    return normalizeVars(JSON.parse(localStorage.getItem(GLOBALS_KEY) || '[]'))
  } catch {
    return []
  }
}

function saveGlobals(vars: EnvVar[]) {
  localStorage.setItem(GLOBALS_KEY, JSON.stringify(normalizeVars(vars)))
}

function loadEnvs(): Environment[] {
  try {
    const raw = JSON.parse(localStorage.getItem(ENVS_KEY) || 'null')
    if (Array.isArray(raw)) {
      const envs = raw
        .filter((e: any) => e && typeof e.name === 'string')
        .map((e: any) => ({
          id: typeof e.id === 'string' && e.id ? e.id : makeEnvId(),
          name: String(e.name).trim() || '未命名环境',
          vars: normalizeVars(e.vars),
        }))
      if (envs.length) return envs
    }
  } catch {
    // ignore
  }
  // 首次升级：把旧版单组变量迁移为「默认环境」
  const migrated: Environment[] = [{ id: 'default', name: '默认环境', vars: readLegacyVars() }]
  saveEnvs(migrated)
  return migrated
}

function getActiveEnvId(envs: Environment[] = loadEnvs()): string {
  const saved = localStorage.getItem(ACTIVE_ENV_KEY)
  if (saved && envs.some((e) => e.id === saved)) return saved
  return envs[0].id
}

function getActiveEnv(): Environment {
  const envs = loadEnvs()
  const id = getActiveEnvId(envs)
  return envs.find((e) => e.id === id) ?? envs[0]
}

function loadVars(): EnvVar[] {
  return getActiveEnv().vars
}

/**
 * 合并后的有效变量表，优先级从低到高：全局变量 → 当前环境变量 → 批量参数 extraVars。
 * 同名环境变量覆盖全局值；extraVars 最终覆盖一切。
 */
function resolveVarMap(extraVars?: Map<string, string>): Map<string, string> {
  const map = new Map<string, string>()
  loadGlobals().forEach((v) => {
    const k = v.key.trim()
    if (k) map.set(k, v.value)
  })
  getActiveEnv().vars.forEach((v) => {
    const k = v.key.trim()
    if (k) map.set(k, v.value)
  })
  if (extraVars) extraVars.forEach((value, key) => map.set(key.trim(), value))
  return map
}

/** 兼容旧接口：覆盖当前环境的变量表 */
function saveVars(vars: EnvVar[]) {
  const envs = loadEnvs()
  const id = getActiveEnvId(envs)
  const env = envs.find((e) => e.id === id) ?? envs[0]
  env.vars = normalizeVars(vars)
  saveEnvs(envs)
}

/** 写入/更新当前环境里的某个变量（响应提取自动调用） */
function setActiveEnvVar(key: string, value: string) {
  const name = key.trim()
  if (!name) return
  const envs = loadEnvs()
  const id = getActiveEnvId(envs)
  const env = envs.find((e) => e.id === id) ?? envs[0]
  const hit = env.vars.find((v) => v.key.trim() === name)
  if (hit) hit.value = value
  else env.vars.push({ key: name, value })
  saveEnvs(envs)
  renderEnvSelect()
  renderEnvVarsPanel()
}

function renderEnvSelect() {
  const sel = document.getElementById('env-select') as HTMLSelectElement | null
  if (!sel) return
  const envs = loadEnvs()
  const activeId = getActiveEnvId(envs)
  sel.innerHTML = ''
  envs.forEach((env) => {
    const opt = document.createElement('option')
    opt.value = env.id
    opt.textContent = env.name
    sel.appendChild(opt)
  })
  sel.value = activeId
}

/** 侧栏「变量」面板：当前环境变量的可视化查看、复制、删除。 */
const visibleEnvVars = new Set<string>()

function renderEnvVarsPanel() {
  const list = document.getElementById('env-var-list') as HTMLElement | null
  const title = document.getElementById('env-pane-title') as HTMLElement | null
  const countEl = document.getElementById('env-count') as HTMLElement | null
  if (!list) return
  const env = getActiveEnv()
  const envVars = env.vars.filter((v) => v.key.trim())
  const globals = loadGlobals().filter((v) => v.key.trim())
  const globalKeys = new Set(globals.map((v) => v.key.trim()))
  const envKeys = new Set(envVars.map((v) => v.key.trim()))
  if (title) title.textContent = env.name
  if (countEl) countEl.textContent = String(envVars.length + globals.length)
  list.innerHTML = ''

  if (!envVars.length && !globals.length) {
    const empty = document.createElement('div')
    empty.className = 'env-var-empty'
    empty.textContent = '暂无变量。在请求里用 {{变量名}} 引用，或点「＋ 变量」添加。'
    list.appendChild(empty)
    return
  }

  const maskOn = maskSensitiveEnabled()

  const appendVarRow = (v: EnvVar, scope: 'env' | 'global', badge: string | null) => {
    const key = v.key.trim()
    const sensitive = isSensitiveKey(key)
    const visKey = `${scope}:${key}`
    const revealed = visibleEnvVars.has(visKey)
    const row = document.createElement('div')
    row.className = 'env-var-row'

    const top = document.createElement('div')
    top.className = 'env-var-top'
    const kEl = document.createElement('span')
    kEl.className = 'env-var-key'
    kEl.textContent = key
    if (sensitive) {
      const mark = document.createElement('span')
      mark.className = 'env-var-sensitive'
      mark.title = '敏感凭证字段'
      mark.textContent = '🔒'
      kEl.appendChild(mark)
    }
    if (badge) {
      const tag = document.createElement('span')
      tag.className = 'env-var-badge'
      tag.title = badge
      tag.textContent = badge
      kEl.appendChild(tag)
    }

    const actions = document.createElement('span')
    actions.className = 'env-var-actions'

    if (sensitive) {
      const eye = document.createElement('button')
      eye.type = 'button'
      eye.className = 'env-var-icon'
      eye.title = revealed ? '隐藏值' : '显示值'
      eye.textContent = revealed ? '🙈' : '👁'
      eye.addEventListener('click', () => {
        if (revealed) visibleEnvVars.delete(visKey)
        else visibleEnvVars.add(visKey)
        renderEnvVarsPanel()
      })
      actions.appendChild(eye)
    }

    const copy = document.createElement('button')
    copy.type = 'button'
    copy.className = 'env-var-icon'
    copy.title = '复制变量值'
    copy.textContent = '⧉'
    copy.addEventListener('click', () => {
      if (navigator.clipboard && window.isSecureContext) {
        navigator.clipboard.writeText(v.value)
          .then(() => showToast('已复制变量值', 'success'))
          .catch(() => showToast('复制失败', 'error'))
      } else {
        showToast('当前环境不支持剪贴板', 'error')
      }
    })
    actions.appendChild(copy)

    const del = document.createElement('button')
    del.type = 'button'
    del.className = 'env-var-icon danger'
    del.title = scope === 'global' ? '删除该全局变量' : '删除该变量'
    del.textContent = '×'
    del.addEventListener('click', async () => {
      if (!(await confirmModal('删除变量', `确定删除变量「${key}」吗？`))) return
      if (scope === 'global') {
        saveGlobals(loadGlobals().filter((x) => x.key.trim() !== key))
      } else {
        const envs = loadEnvs()
        const active = envs.find((e) => e.id === getActiveEnvId(envs)) ?? envs[0]
        active.vars = active.vars.filter((x) => x.key.trim() !== key)
        saveEnvs(envs)
      }
      visibleEnvVars.delete(visKey)
      renderEnvSelect()
      renderEnvVarsPanel()
      showToast('已删除变量', 'success')
    })
    actions.appendChild(del)

    top.append(kEl, actions)

    const val = document.createElement('div')
    val.className = 'env-var-value'
    const masked = maskOn && sensitive && !revealed
    val.textContent = masked ? maskValue(v.value) : v.value
    val.title = v.value

    row.append(top, val)
    list.appendChild(row)
  }

  const appendGroupTitle = (text: string) => {
    const g = document.createElement('div')
    g.className = 'env-var-group-title'
    g.textContent = text
    list.appendChild(g)
  }

  if (envVars.length) {
    appendGroupTitle('当前环境')
    envVars.forEach((v) => {
      const badge = globalKeys.has(v.key.trim()) ? '覆盖全局' : null
      appendVarRow(v, 'env', badge)
    })
  }
  if (globals.length) {
    appendGroupTitle('全局（所有环境共享）')
    globals.forEach((v) => {
      const badge = envKeys.has(v.key.trim()) ? '被环境覆盖' : null
      appendVarRow(v, 'global', badge)
    })
  }
}

/** 动态变量：{{$timestamp}}、{{$timestampMs}}、{{$isoDate}}、{{$isoDateTime}}、{{$uuid}}、{{$randomInt}}、{{$randomString}}、{{$randomInt(1,100)}} */
function evalDynamicVar(name: string): string | null {
  const now = new Date()
  switch (name) {
    case '$timestamp':
      return String(Math.floor(now.getTime() / 1000))
    case '$timestampMs':
      return String(now.getTime())
    case '$isoDate':
      return now.toISOString().slice(0, 10)
    case '$isoDateTime':
      return now.toISOString()
    case '$uuid': {
      if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
      return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
        const r = (Math.random() * 16) | 0
        return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16)
      })
    }
    case '$randomInt':
      return String(Math.floor(Math.random() * 100000))
    case '$randomString': {
      const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
      let out = ''
      for (let i = 0; i < 10; i++) out += chars[Math.floor(Math.random() * chars.length)]
      return out
    }
    default: {
      const m = /^\$randomInt\(\s*(-?\d+)\s*,\s*(-?\d+)\s*\)$/.exec(name)
      if (m) {
        let min = Number(m[1])
        let max = Number(m[2])
        if (min > max) [min, max] = [max, min]
        return String(Math.floor(Math.random() * (max - min + 1)) + min)
      }
      return null
    }
  }
}

/** 将字符串中的 {{变量名}} / 动态变量按变量表替换；未定义的变量保持原样。extraVars 用于批量参数覆盖当前环境变量。变量值里可再引用其他变量，最多展开 5 层以避免循环引用。 */
function resolveVars(input: string, extraVars?: Map<string, string>): string {
  const map = resolveVarMap(extraVars)
  let out = input
  for (let pass = 0; pass < 5; pass++) {
    let changed = false
    out = out.replace(/\{\{\s*([^{}\s]+)\s*\}\}/g, (m, name: string) => {
      const dynamic = evalDynamicVar(name)
      if (dynamic !== null) return dynamic
      if (map.has(name)) {
        changed = true
        return map.get(name) ?? ''
      }
      return m
    })
    if (!changed) break
  }
  return out
}

// ---------- 签名（HMAC-SHA256 / MD5 / SHA-1 / SHA-256 摘要） ----------

function defaultSignConfig(): SignConfig {
  return {
    enabled: false,
    template: 'custom',
    algorithm: 'hmac-sha256',
    secret: '',
    appKey: '',
    apiName: '',
    includeParams: true,
    paramSort: 'key',
    paramJoin: 'raw',
    includeBody: true,
    secretWrap: false,
    segmentSep: 'none',
    useTimestamp: false,
    timestampHeader: '',
    output: 'hex-lower',
    placement: 'header',
    targetName: 'sign',
  }
}

/** 预置签名模板：只覆盖拼接规则与输出编码，保留用户填写的 secret / appKey / apiName / 目标名。 */
const SIGN_TEMPLATES: Array<{ id: string; label: string; hint: string; patch: Partial<SignConfig> }> = [
  {
    id: 'lazada-wrap',
    label: '中台 HMAC·密钥首尾包裹（小写）',
    hint: 'base = secret + apiName + 排序参数(直连) + body + secret；HMAC-SHA256，小写 hex。',
    patch: {
      algorithm: 'hmac-sha256',
      appKey: '',
      apiName: '',
      includeParams: true,
      paramSort: 'key',
      paramJoin: 'raw',
      includeBody: true,
      secretWrap: true,
      output: 'hex-lower',
      placement: 'header',
      targetName: 'sign',
    },
  },
  {
    id: 'sort-upper',
    label: '中台 HMAC·排序拼接（大写）',
    hint: 'base = apiName + 排序参数(直连) + body；不包裹 secret；HMAC-SHA256，大写 hex。',
    patch: {
      algorithm: 'hmac-sha256',
      includeParams: true,
      paramSort: 'key',
      paramJoin: 'raw',
      includeBody: true,
      secretWrap: false,
      output: 'hex-upper',
      placement: 'header',
      targetName: 'sign',
    },
  },
  {
    id: 'appkey-body',
    label: 'AppKey + Body HMAC（小写）',
    hint: 'base = appKey + body；不拼参数；HMAC-SHA256，小写 hex。',
    patch: {
      algorithm: 'hmac-sha256',
      includeParams: false,
      includeBody: true,
      secretWrap: false,
      output: 'hex-lower',
      placement: 'header',
      targetName: 'sign',
    },
  },
  {
    id: 'ts-body-newline',
    label: '时间戳前缀 + Body（换行分隔）',
    hint: 'base = 毫秒时间戳 + 换行 + body；时间戳同时写入独立请求头；不拼参数、不包裹 secret；HMAC-SHA256，小写 hex。',
    patch: {
      algorithm: 'hmac-sha256',
      appKey: '',
      apiName: '',
      includeParams: false,
      paramSort: 'key',
      paramJoin: 'raw',
      includeBody: true,
      secretWrap: false,
      segmentSep: 'newline',
      useTimestamp: true,
      timestampHeader: 'timestamp',
      output: 'hex-lower',
      placement: 'header',
      targetName: 'sign',
    },
  },
  {
    id: 'ts-body-base64',
    label: '时间戳 + Body（Base64 输出）',
    hint: 'base = 毫秒时间戳 + 换行 + body；不拼参数、不包裹 secret；HMAC-SHA256，结果做 Base64 编码。',
    patch: {
      algorithm: 'hmac-sha256',
      appKey: '',
      apiName: '',
      includeParams: false,
      paramSort: 'key',
      paramJoin: 'raw',
      includeBody: true,
      secretWrap: false,
      segmentSep: 'newline',
      useTimestamp: true,
      timestampHeader: 'timestamp',
      output: 'base64',
      placement: 'header',
      targetName: 'sign',
    },
  },
  {
    id: 'timestamp-appkey-body-amp',
    label: '时间戳 + AppKey + Body（& 连接）',
    hint: 'base = 毫秒时间戳 + & + AppKey + & + body；AppKey 在上方填写；不拼参数、不包裹 secret；HMAC-SHA256，小写 hex。',
    patch: {
      algorithm: 'hmac-sha256',
      apiName: '',
      includeParams: false,
      paramSort: 'key',
      paramJoin: 'raw',
      includeBody: true,
      secretWrap: false,
      segmentSep: 'amp',
      useTimestamp: true,
      timestampHeader: 'timestamp',
      output: 'hex-lower',
      placement: 'header',
      targetName: 'sign',
    },
  },
  {
    id: 'params-kv-amp-only',
    label: '查询参数字典序签名（k=v&k=v，不含 Body）',
    hint: 'base = 按 key 字典序排列的查询参数（k=v 以 & 连接）；不拼时间戳、不拼 body、不包裹 secret；HMAC-SHA256，小写 hex。适合 GET 类纯参数接口。',
    patch: {
      algorithm: 'hmac-sha256',
      appKey: '',
      apiName: '',
      includeParams: true,
      paramSort: 'key',
      paramJoin: 'kvAmp',
      includeBody: false,
      secretWrap: false,
      segmentSep: 'none',
      useTimestamp: false,
      timestampHeader: '',
      output: 'hex-lower',
      placement: 'header',
      targetName: 'sign',
    },
  },
  {
    id: 'md5-params-wrap',
    label: 'MD5·字典序参数 + 首尾 Secret（小写）',
    hint: 'base = 首尾 Secret 包裹的字典序参数串（k=v&k=v）；MD5 摘要，小写 hex。适合参数字典序 + 密钥拼接的老接口。',
    patch: {
      algorithm: 'md5',
      appKey: '',
      apiName: '',
      includeParams: true,
      paramSort: 'key',
      paramJoin: 'kvAmp',
      includeBody: false,
      secretWrap: true,
      segmentSep: 'none',
      useTimestamp: false,
      timestampHeader: '',
      output: 'hex-lower',
      placement: 'header',
      targetName: 'sign',
    },
  },
  {
    id: 'sha1-ts-body-newline',
    label: 'SHA-1·时间戳 + Body（换行分隔）',
    hint: 'base = 毫秒时间戳 + 换行 + body；不拼参数、不包裹 secret；SHA-1 摘要，小写 hex。',
    patch: {
      algorithm: 'sha1',
      appKey: '',
      apiName: '',
      includeParams: false,
      paramSort: 'key',
      paramJoin: 'raw',
      includeBody: true,
      secretWrap: false,
      segmentSep: 'newline',
      useTimestamp: true,
      timestampHeader: 'timestamp',
      output: 'hex-lower',
      placement: 'header',
      targetName: 'sign',
    },
  },
  {
    id: 'sha256-appkey-body',
    label: 'SHA-256 摘要·AppKey + Body（小写）',
    hint: 'base = AppKey + body；AppKey 在上方填写；不拼参数、不包裹 secret；SHA-256 普通摘要（非 HMAC），小写 hex。',
    patch: {
      algorithm: 'sha256',
      apiName: '',
      includeParams: false,
      paramSort: 'key',
      paramJoin: 'raw',
      includeBody: true,
      secretWrap: false,
      segmentSep: 'none',
      useTimestamp: false,
      timestampHeader: '',
      output: 'hex-lower',
      placement: 'header',
      targetName: 'sign',
    },
  },
  {
    id: 'custom',
    label: '自定义拼接',
    hint: '按下方规则自行调整拼接顺序、参数格式与输出编码。',
    patch: {},
  },
]

function normalizeSignConfig(raw: unknown): SignConfig {
  const base = defaultSignConfig()
  if (raw == null) return base
  let obj: any = raw
  if (typeof raw === 'string') {
    try {
      obj = JSON.parse(raw)
    } catch {
      return base
    }
  }
  if (!obj || typeof obj !== 'object') return base
  const joinAllowed: SignParamJoin[] = ['raw', 'kv', 'kvAmp']
  const outputAllowed: SignOutput[] = ['hex-lower', 'hex-upper', 'base64']
  const placementAllowed: SignPlacement[] = ['header', 'query']
  const sepAllowed: SignSep[] = ['none', 'newline', 'amp', 'colon']
  const algoAllowed: SignAlgorithm[] = ['hmac-sha256', 'md5', 'sha1', 'sha256']
  return {
    enabled: obj.enabled === true,
    template: typeof obj.template === 'string' && obj.template ? obj.template : 'custom',
    algorithm: algoAllowed.includes(obj.algorithm) ? obj.algorithm : 'hmac-sha256',
    secret: typeof obj.secret === 'string' ? obj.secret : '',
    appKey: typeof obj.appKey === 'string' ? obj.appKey : '',
    apiName: typeof obj.apiName === 'string' ? obj.apiName : '',
    includeParams: obj.includeParams !== false,
    paramSort: obj.paramSort === 'none' ? 'none' : 'key',
    paramJoin: joinAllowed.includes(obj.paramJoin) ? obj.paramJoin : 'raw',
    includeBody: obj.includeBody !== false,
    secretWrap: obj.secretWrap === true,
    segmentSep: sepAllowed.includes(obj.segmentSep) ? obj.segmentSep : 'none',
    useTimestamp: obj.useTimestamp === true,
    timestampHeader: typeof obj.timestampHeader === 'string' ? obj.timestampHeader : '',
    output: outputAllowed.includes(obj.output) ? obj.output : 'hex-lower',
    placement: placementAllowed.includes(obj.placement) ? obj.placement : 'header',
    targetName: typeof obj.targetName === 'string' && obj.targetName.trim() ? obj.targetName : 'sign',
  }
}

function applySignTemplate(cfg: SignConfig, templateId: string): SignConfig {
  const tpl = SIGN_TEMPLATES.find((t) => t.id === templateId) ?? SIGN_TEMPLATES[SIGN_TEMPLATES.length - 1]
  return { ...cfg, template: tpl.id, ...tpl.patch }
}

async function hmacSha256Buffer(secret: string, base: string): Promise<ArrayBuffer> {
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  return crypto.subtle.sign('HMAC', key, enc.encode(base))
}

function bufferToHex(buf: ArrayBuffer, upper: boolean): string {
  const bytes = new Uint8Array(buf)
  let s = ''
  for (const b of bytes) s += b.toString(16).padStart(2, '0')
  return upper ? s.toUpperCase() : s
}

function bufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf)
  let bin = ''
  bytes.forEach((b) => (bin += String.fromCharCode(b)))
  return btoa(bin)
}

/** 按算法返回签名原始字节：HMAC-SHA256 走前端 Web Crypto；其余普通摘要走 Rust 后端。普通摘要的 Secret 已由拼接规则包进待签串，不作为 HMAC 密钥。 */
async function computeSignBuffer(algorithm: SignAlgorithm, secret: string, base: string): Promise<ArrayBuffer> {
  if (algorithm === 'hmac-sha256') return hmacSha256Buffer(secret, base)
  const bytes = await api.computeDigest(algorithm, base)
  return new Uint8Array(bytes).buffer
}

function upsertKvRow(rows: KvRow[], name: string, value: string) {
  const hit = rows.find(([k]) => k.trim().toLowerCase() === name.toLowerCase())
  if (hit) {
    hit[1] = value
    hit[2] = true
  } else {
    rows.push([name, value, true])
  }
}

/** 按配置把当前请求的参数 / 体拼成待签名串；所有占位符先完成变量替换。timestamp 为发送时生成的毫秒时间戳。 */
function buildSignBaseString(
  cfg: SignConfig,
  src: PayloadSource,
  extraVars?: Map<string, string>,
  timestamp?: string,
): string {
  const resolve = (s: string) => resolveVars(s ?? '', extraVars)
  const parts: string[] = []
  if (cfg.useTimestamp && timestamp) parts.push(timestamp)
  const prefix = `${resolve(cfg.appKey)}${resolve(cfg.apiName)}`
  if (prefix) parts.push(prefix)
  if (cfg.includeParams) {
    const rows = src.params
      .filter(([k, , en]) => en)
      .map(([k, v]) => [resolve(k).trim(), resolve(v)] as [string, string])
      .filter(([k, v]) => k || v)
    if (cfg.paramSort === 'key') rows.sort((a, b) => a[0].localeCompare(b[0]))
    let seg = ''
    if (cfg.paramJoin === 'kv') seg = rows.map(([k, v]) => `${k}=${v}`).join('')
    else if (cfg.paramJoin === 'kvAmp') seg = rows.map(([k, v]) => `${k}=${v}`).join('&')
    else seg = rows.map(([k, v]) => `${k}${v}`).join('')
    if (seg) parts.push(seg)
  }
  if (cfg.includeBody && src.body) parts.push(resolve(src.body))
  const sepMap: Record<SignSep, string> = { none: '', newline: '\n', amp: '&', colon: ':' }
  let base = parts.join(sepMap[cfg.segmentSep])
  const secret = resolve(cfg.secret)
  if (cfg.secretWrap) base = `${secret}${base}${secret}`
  return base
}

/** 根据当前签名配置生成可读的计算逻辑步骤，供鉴权弹窗预览展示。 */
function describeSignLogic(cfg: SignConfig, src: PayloadSource): string[] {
  const parts: string[] = []
  if (cfg.useTimestamp) parts.push('毫秒时间戳')
  if (cfg.appKey.trim() || cfg.apiName.trim()) parts.push('AppKey / API 名')
  if (cfg.includeParams) {
    const sort = cfg.paramSort === 'key' ? '按 key 字典序排序' : '保持原序'
    const join =
      cfg.paramJoin === 'kv' ? 'key=value' : cfg.paramJoin === 'kvAmp' ? 'key=value 以 & 连接' : 'key+value 直连'
    parts.push(`查询参数（${sort}，${join}）`)
  }
  if (cfg.includeBody && src.body) parts.push('请求体')
  const sepLabel: Record<SignSep, string> = { none: '直连（无分隔符）', newline: '换行 \\n', amp: '以 & 连接', colon: '以 : 连接' }
  const outputLabel: Record<SignOutput, string> = { 'hex-lower': '小写 HEX', 'hex-upper': '大写 HEX', base64: 'Base64' }
  const algoLabel: Record<SignAlgorithm, string> = {
    'hmac-sha256': 'HMAC-SHA256（UTF-8 编码）',
    md5: 'MD5 摘要（UTF-8 编码）',
    sha1: 'SHA-1 摘要（UTF-8 编码）',
    sha256: 'SHA-256 摘要（UTF-8 编码）',
  }
  const isHmac = cfg.algorithm === 'hmac-sha256'
  const secretLine = isHmac
    ? cfg.secretWrap
      ? 'Secret 处理：作为 HMAC 密钥，且待签名串首尾各包裹一次 Secret'
      : 'Secret 处理：作为 HMAC 密钥，不拼入待签名串'
    : cfg.secretWrap
      ? 'Secret 处理：拼在待签名串首尾各一次（普通摘要，Secret 不作密钥）'
      : 'Secret 处理：不参与待签名串（普通摘要，Secret 不作密钥）'
  const name = cfg.targetName.trim() || 'sign'
  const placement = cfg.placement === 'header' ? `请求头 ${name}` : `查询参数 ${name}`
  return [
    `待签名串组成：${parts.length ? parts.join('、') : '（当前无参与段）'}，段间${sepLabel[cfg.segmentSep]}`,
    secretLine,
    `签名算法：${algoLabel[cfg.algorithm]}`,
    `输出编码：${outputLabel[cfg.output]}`,
    `签名投放：${placement}`,
  ]
}

/** 发送前根据签名配置计算签名，并把签名写入请求头或查询参数。 */
async function applySignConfig(
  cfg: SignConfig | undefined,
  src: PayloadSource,
  extraVars?: Map<string, string>,
): Promise<void> {
  if (!cfg || !cfg.enabled) return
  const secret = resolveVars(cfg.secret, extraVars)
  const needSecret = cfg.algorithm === 'hmac-sha256' || cfg.secretWrap
  if (needSecret && !secret) throw new Error('签名已启用，但 AppSecret 为空')
  const timestamp = cfg.useTimestamp ? Date.now().toString() : ''
  const base = buildSignBaseString(cfg, src, extraVars, timestamp)
  const buf = await computeSignBuffer(cfg.algorithm, secret, base)
  const sign =
    cfg.output === 'base64' ? bufferToBase64(buf) : bufferToHex(buf, cfg.output === 'hex-upper')
  if (cfg.useTimestamp && cfg.timestampHeader.trim()) {
    upsertKvRow(src.headers, cfg.timestampHeader.trim(), timestamp)
  }
  const name = resolveVars(cfg.targetName, extraVars).trim() || 'sign'
  upsertKvRow(cfg.placement === 'query' ? src.params : src.headers, name, sign)
}

/** 执行请求前置脚本（异步沙箱，提供 request / env / log，可读写当前环境变量） */
async function runPreScript(
  script: string,
  src: PayloadSource,
  extraVars?: Map<string, string>,
): Promise<{ source: PayloadSource; logs: string[] }> {
  if (!script || !script.trim()) return { source: src, logs: [] }
  const envMap = resolveVarMap(extraVars)
  const pendingEnv: Array<[string, string]> = []
  const logs: string[] = []
  const fmt = (args: unknown[]) =>
    args
      .map((a) => {
        if (typeof a === 'string') return a
        try {
          return JSON.stringify(a)
        } catch {
          return String(a)
        }
      })
      .join(' ')

  const headersObj: Record<string, string> = {}
  src.headers
    .filter(([k, , en]) => en && k.trim())
    .forEach(([k, v]) => {
      headersObj[k.trim()] = v
    })
  const requestObj: Record<string, any> = {
    method: src.method,
    url: src.url,
    body: src.body,
    bodyType: src.bodyType,
    headers: headersObj,
    setHeader(name: string, value: string) {
      headersObj[String(name)] = String(value)
    },
    removeHeader(name: string) {
      const want = String(name).toLowerCase()
      Object.keys(headersObj).forEach((key) => {
        if (key.toLowerCase() === want) delete headersObj[key]
      })
    },
  }
  const envObj = {
    get(name: string) {
      return envMap.get(String(name)) ?? ''
    },
    set(name: string, value: string) {
      const key = String(name).trim()
      if (!key) return
      const val = String(value)
      envMap.set(key, val)
      pendingEnv.push([key, val])
    },
  }
  const log = (...args: unknown[]) => {
    logs.push(fmt(args))
  }
  const sandboxConsole = {
    log,
    info: log,
    warn: log,
    error: log,
    debug: log,
  }
  const blocked = (label: string) => {
    throw new Error(`前置脚本中不可使用 ${label}`)
  }
  const blockedWindow = new Proxy(
    {},
    {
      get() {
        return blocked('window')
      },
    },
  )
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (
    ...args: string[]
  ) => (...values: unknown[]) => Promise<unknown>
  let result: unknown
  try {
    const runner = new AsyncFunction(
      'request',
      'env',
      'log',
      'console',
      'window',
      'document',
      'fetch',
      'XMLHttpRequest',
      'localStorage',
      'sessionStorage',
      'location',
      'history',
      'navigator',
      'WebSocket',
      'EventSource',
      'indexedDB',
      script,
    )
    result = await Promise.race([
      runner(
        requestObj,
        envObj,
        log,
        sandboxConsole,
        blockedWindow,
        blockedWindow,
        blockedWindow,
        blockedWindow,
        blockedWindow,
        blockedWindow,
        blockedWindow,
        blockedWindow,
        blockedWindow,
        blockedWindow,
        blockedWindow,
        blockedWindow,
      ),
      new Promise((_, reject) => setTimeout(() => reject(new Error('前置脚本执行超时（5 秒）')), 5000)),
    ])
  } catch (e) {
    throw new Error(e instanceof Error ? e.message : String(e))
  }
  if (result && typeof result === 'object') {
    const r = result as Record<string, any>
    if (typeof r.url === 'string') requestObj.url = r.url
    if (typeof r.method === 'string') requestObj.method = r.method
    if (typeof r.body === 'string') requestObj.body = r.body
    if (r.headers && typeof r.headers === 'object') {
      Object.keys(headersObj).forEach((k) => delete headersObj[k])
      Object.entries(r.headers).forEach(([k, v]) => {
        headersObj[k] = String(v)
      })
    }
  }
  pendingEnv.forEach(([k, v]) => setActiveEnvVar(k, v))
  if (pendingEnv.length) renderEnvSelect()
  const finalUrl = String(requestObj.url ?? src.url)
  let finalParams = src.params
  // 脚本改写了 URL：把新 URL 的查询串同步回参数表，避免随后按参数表重建 URL 时丢失脚本新增的查询参数
  if (finalUrl !== src.url) {
    const keptDisabled = src.params.filter(([, , en]) => !en)
    const parsed: KvRow[] = []
    const qIdx = finalUrl.indexOf('?')
    let query = qIdx >= 0 ? finalUrl.slice(qIdx + 1) : ''
    const hIdx = query.indexOf('#')
    if (hIdx >= 0) query = query.slice(0, hIdx)
    const decode = (s: string) => {
      try {
        return decodeURIComponent(s.replace(/\+/g, ' '))
      } catch {
        return s
      }
    }
    if (query) {
      query.split('&').forEach((part) => {
        if (!part) return
        const eq = part.indexOf('=')
        if (eq >= 0) parsed.push([decode(part.slice(0, eq)), decode(part.slice(eq + 1)), true])
        else parsed.push([decode(part), '', true])
      })
    }
    finalParams = [...parsed, ...keptDisabled]
  }
  const disabledHeaders = src.headers.filter(([, , en]) => !en)
  const headers: KvRow[] = [
    ...Object.entries(headersObj)
      .filter(([k]) => k.trim())
      .map(([k, v]) => [k, String(v), true] as KvRow),
    ...disabledHeaders,
  ]
  return {
    source: {
      ...src,
      method: String(requestObj.method || src.method || 'GET').toUpperCase(),
      url: finalUrl,
      params: finalParams,
      body: String(requestObj.body ?? ''),
      headers: headers.length ? headers : [['', '', true]],
    },
    logs,
  }
}

function loadSettings(): AppSettings {
  try {
    const raw = JSON.parse(localStorage.getItem('restlite.settings') || '{}')
    return {
      timeoutSecs: Number(raw.timeoutSecs) > 0 ? Math.min(600, Number(raw.timeoutSecs)) : DEFAULT_SETTINGS.timeoutSecs,
      followRedirects: raw.followRedirects !== false,
      proxy: typeof raw.proxy === 'string' ? raw.proxy : '',
      acceptInvalidCerts: raw.acceptInvalidCerts === true,
      maskSensitive: raw.maskSensitive !== false,
    }
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}

function saveSettings(s: AppSettings) {
  localStorage.setItem('restlite.settings', JSON.stringify(s))
}

// ---------- 敏感信息识别与脱敏 ----------

const SENSITIVE_KEY_PATTERNS: RegExp[] = [
  /^authorization$/,
  /^proxy-authorization$/,
  /^cookie$/,
  /^set-cookie$/,
  /^x-api-key$/,
  /^api[-_]?key$/,
  /^apikey$/,
  /^access[-_]?token$/,
  /^access[-_]?token[-_]?secret$/,
  /^secret[-_]?key$/,
  /^secretkey$/,
  /^access[-_]?key$/,
  /^accesskey$/,
  /^client[-_]?secret$/,
  /^client[-_]?key$/,
  /^password$/,
  /^passwd$/,
  /^pwd$/,
  /^credential/,
  /^token$/,
  /^secret$/,
  /^auth$/,
  /^signature$/,
  /^sign(ature)?$/,
  /^x[-_]?sign$/,
  /^sign[-_]?/,
  /token|secret|password|passwd|pwd|apikey|api[-_]?key|credential/,
]

/** 判断请求头 / 参数 / 变量名是否属于敏感凭证字段。 */
function isSensitiveKey(name: string): boolean {
  const n = name.trim().toLowerCase()
  if (!n) return false
  return SENSITIVE_KEY_PATTERNS.some((re) => re.test(n))
}

/** 是否开启了敏感信息掩码（由设置控制）。 */
function maskSensitiveEnabled(): boolean {
  return loadSettings().maskSensitive !== false
}

/** 把敏感值处理成展示用掩码：保留首尾各 2 位，中间打码；短值整体打码。 */
function maskValue(value: string): string {
  const v = (value ?? '').trim()
  if (!v) return ''
  if (v.length <= 6) return '••••••'
  const head = v.slice(0, 2)
  const tail = v.slice(-2)
  return `${head}••••••${tail}`
}

/** 设置开关变更后，把页面上已存在的请求头 / 参数行按最新设置刷新掩码类型。 */
function refreshExistingMasking() {
  document.querySelectorAll<HTMLElement>('.kv-row').forEach((row) => {
    const kEl = row.querySelector<HTMLInputElement>('input[data-role="key"]')
    const vEl = row.querySelector<HTMLInputElement>('input[data-role="value"]')
    if (!kEl || !vEl) return
    if (vEl.readOnly) return
    vEl.type = maskSensitiveEnabled() && isSensitiveKey(kEl.value) ? 'password' : 'text'
  })
}

function settingsToOptions(): RequestOptions {
  const s = loadSettings()
  return {
    timeout_secs: s.timeoutSecs,
    follow_redirects: s.followRedirects,
    proxy: s.proxy.trim() || undefined,
    accept_invalid_certs: s.acceptInvalidCerts,
  }
}

// ---------- 弹窗框架 ----------

function openModal(options: {
  title: string
  wide?: boolean
  cardClass?: string
  closable?: boolean
  build: (body: HTMLElement, close: () => void) => void
  footer?: (close: () => void) => HTMLElement[]
  onClose?: () => void
}): () => void {
  const root = $('modal-root')
  root.innerHTML = ''
  root.classList.remove('hidden')

  const backdrop = document.createElement('div')
  backdrop.className = 'modal-backdrop'
  const card = document.createElement('div')
  card.className = `modal-card${options.wide ? ' wide' : ''}${options.cardClass ? ` ${options.cardClass}` : ''}`
  const head = document.createElement('div')
  head.className = 'modal-head'
  const title = document.createElement('div')
  title.className = 'modal-title'
  title.textContent = options.title
  const closeBtn = document.createElement('button')
  closeBtn.className = 'modal-close'
  closeBtn.type = 'button'
  closeBtn.textContent = '×'
  closeBtn.title = '关闭'
  if (options.closable === false) closeBtn.classList.add('hidden')
  head.append(title, closeBtn)
  const body = document.createElement('div')
  body.className = 'modal-body'
  card.append(head, body)
  root.append(backdrop, card)

  let closed = false
  const close = () => {
    if (closed) return
    closed = true
    root.classList.add('hidden')
    root.innerHTML = ''
    document.removeEventListener('keydown', onKey)
    options.onClose?.()
  }
  const closable = options.closable !== false
  const onKey = (e: KeyboardEvent) => {
    if (closable && e.key === 'Escape') close()
  }
  document.addEventListener('keydown', onKey)
  if (closable) backdrop.addEventListener('click', close)
  closeBtn.addEventListener('click', () => {
    if (closable) close()
  })

  options.build(body, close)
  if (options.footer) {
    const foot = document.createElement('div')
    foot.className = 'modal-foot'
    foot.append(...options.footer(close))
    card.append(foot)
  }
  return close
}

function makeBtn(label: string, cls: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button')
  b.type = 'button'
  b.className = cls
  b.textContent = label
  b.addEventListener('click', onClick)
  return b
}

function makeLabeled(labelText: string, control: HTMLElement): HTMLLabelElement {
  const label = document.createElement('label')
  label.className = 'modal-label'
  const span = document.createElement('span')
  span.textContent = labelText
  label.append(span, control)
  return label
}

function promptModal(title: string, label: string, initial = '', placeholder = ''): Promise<string | null> {
  return new Promise((resolve) => {
    let settled = false
    let input: HTMLInputElement
    openModal({
      title,
      build: (body) => {
        input = document.createElement('input')
        input.className = 'modal-input'
        input.placeholder = placeholder
        input.value = initial
        input.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            const okBtn = document.querySelector('.modal-foot .btn-primary') as HTMLButtonElement | null
            okBtn?.click()
          }
        })
        body.append(makeLabeled(label, input))
        setTimeout(() => {
          input.focus()
          input.select()
        }, 30)
      },
      footer: (close) => [
        makeBtn('取消', 'btn-default', () => close()),
        makeBtn('确定', 'btn-primary', () => {
          const val = input.value.trim()
          if (!val) {
            showToast('内容不能为空', 'error')
            input.focus()
            return
          }
          settled = true
          resolve(val)
          close()
        }),
      ],
      onClose: () => {
        if (!settled) resolve(null)
      },
    })
  })
}

/** 统一的二次确认弹窗（删除、移出等操作使用） */
function confirmModal(
  title: string,
  message: string,
  okText = '确定',
  options?: { danger?: boolean; cancelText?: string },
): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false
    openModal({
      title,
      build: (body) => {
        const p = document.createElement('div')
        p.className = 'confirm-message'
        p.textContent = message
        body.append(p)
      },
      footer: (close) => [
        makeBtn(options?.cancelText ?? '取消', 'btn-default', () => close()),
        makeBtn(okText, options?.danger === false ? 'btn-primary' : 'btn-danger', () => {
          settled = true
          resolve(true)
          close()
        }),
      ],
      onClose: () => {
        if (!settled) resolve(false)
      },
    })
  })
}

// ---------- 全局搜索 ----------

type SearchScope = 'all' | 'history' | 'favorites' | 'saved'

function openSearchModal() {
  let scope: SearchScope = 'all'
  let tokens: string[] = []

  const norm = (v: unknown) => String(v ?? '').toLowerCase()
  const matchFields = (fields: unknown[]) => tokens.every((t) => fields.some((f) => norm(f).includes(t)))
  const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const appendHighlighted = (el: HTMLElement, text: string) => {
    if (!tokens.length) {
      el.textContent = text
      return
    }
    const re = new RegExp(`(${tokens.map(escapeRegExp).join('|')})`, 'gi')
    const parts = text.split(re)
    parts.forEach((part) => {
      if (!part) return
      if (tokens.includes(part.toLowerCase())) {
        const mark = document.createElement('mark')
        mark.textContent = part
        el.appendChild(mark)
      } else {
        el.appendChild(document.createTextNode(part))
      }
    })
  }

  const folderName = (id: number | null) => folders.items.find((f) => f.id === id)?.name ?? '未分组'

  openModal({
    title: '搜索',
    cardClass: 'search-card',
    build: (body, close) => {
      body.innerHTML = ''
      const top = document.createElement('div')
      top.className = 'search-top'

      const inputWrap = document.createElement('div')
      inputWrap.className = 'search-input-wrap'
      const icon = document.createElement('span')
      icon.className = 'search-input-icon'
      icon.innerHTML = '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M10.5 10.5L14 14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>'
      const input = document.createElement('input')
      input.className = 'search-input'
      input.type = 'text'
      input.placeholder = '搜索名称、URL、方法、状态码…（空格分隔多个关键词）'
      input.autocomplete = 'off'
      input.spellcheck = false
      const clearBtn = document.createElement('button')
      clearBtn.type = 'button'
      clearBtn.className = 'search-clear hidden'
      clearBtn.title = '清空搜索'
      clearBtn.textContent = '×'
      inputWrap.append(icon, input, clearBtn)

      const filters = document.createElement('div')
      filters.className = 'search-filters'
      const filterDefs: { key: SearchScope; label: string }[] = [
        { key: 'all', label: '全部' },
        { key: 'history', label: '历史记录' },
        { key: 'favorites', label: '收藏夹' },
        { key: 'saved', label: '已保存' },
      ]
      const filterBtns = new Map<SearchScope, HTMLButtonElement>()
      filterDefs.forEach((def) => {
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.className = 'search-filter-chip'
        btn.dataset.scope = def.key
        btn.addEventListener('click', () => {
          scope = def.key
          render()
        })
        filters.appendChild(btn)
        filterBtns.set(def.key, btn)
      })

      const summary = document.createElement('div')
      summary.className = 'search-summary'
      const results = document.createElement('div')
      results.className = 'search-results'

      top.append(inputWrap, filters)
      body.append(top, summary, results)

      const renderResultRow = (
        kind: 'history' | 'saved' | 'favorite',
        item: HistoryEntry | SavedRequest,
      ): HTMLButtonElement => {
        const row = document.createElement('button')
        row.type = 'button'
        row.className = 'search-result'

        const method = kind === 'history' ? (item as HistoryEntry).method : (item as SavedRequest).method
        const badge = document.createElement('span')
        badge.className = `method-badge ${methodBadge(method || 'GET')}`
        badge.textContent = method || 'GET'

        const main = document.createElement('span')
        main.className = 'search-result-main'
        const title = document.createElement('span')
        title.className = 'search-result-title'
        const sub = document.createElement('span')
        sub.className = 'search-result-sub'

        const meta = document.createElement('span')
        meta.className = 'search-result-meta'

        if (kind === 'history') {
          const h = item as HistoryEntry
          appendHighlighted(title, h.url || '(无地址)')
          appendHighlighted(sub, `历史记录 · ${fmtTime(h.created_at)}`)
          meta.textContent = h.status_code != null ? String(h.status_code) : '-'
          row.addEventListener('click', () => {
            close()
            void loadFromHistory(h)
          })
        } else {
          const s = item as SavedRequest
          appendHighlighted(title, s.name || s.url || '(未命名请求)')
          appendHighlighted(sub, s.url || '(无地址)')
          const tag = document.createElement('span')
          tag.className = 'search-result-tag'
          tag.textContent = kind === 'favorite' ? '收藏夹' : folderName(s.folder_id)
          meta.append(tag)
          if (s.is_favorite) {
            const star = document.createElement('span')
            star.className = 'search-result-star'
            star.textContent = '★'
            star.title = '已收藏'
            meta.prepend(star)
          }
          row.addEventListener('click', () => {
            close()
            loadFromSaved(s)
          })
        }

        main.append(title, sub)
        row.append(badge, main, meta)
        return row
      }

      const addGroup = (label: string, items: Array<HistoryEntry | SavedRequest>, kind: 'history' | 'saved' | 'favorite') => {
        if (!items.length) return
        const group = document.createElement('div')
        group.className = 'search-group'
        const head = document.createElement('div')
        head.className = 'search-group-head'
        const title = document.createElement('span')
        title.textContent = label
        const count = document.createElement('span')
        count.className = 'search-group-count'
        count.textContent = String(items.length)
        head.append(title, count)
        group.appendChild(head)
        items.forEach((item) => group.appendChild(renderResultRow(kind, item)))
        results.appendChild(group)
      }

      const render = () => {
        filterBtns.forEach((btn, key) => {
          btn.classList.toggle('active', scope === key)
          btn.setAttribute('aria-pressed', String(scope === key))
        })

        const historyMatches = history.items.filter((h) =>
          matchFields([h.method, h.url, h.status_code, fmtTime(h.created_at)]),
        )
        const savedMatches = archive.items.filter((s) =>
          matchFields([s.name, s.method, s.url, folderName(s.folder_id), s.is_favorite ? '收藏' : '']),
        )
        const favMatches = favorites.items.filter((s) =>
          matchFields([s.name, s.method, s.url, folderName(s.folder_id)]),
        )

        filterBtns.get('all')!.textContent = `全部 ${historyMatches.length + savedMatches.length}`
        filterBtns.get('history')!.textContent = `历史记录 ${historyMatches.length}`
        filterBtns.get('favorites')!.textContent = `收藏夹 ${favMatches.length}`
        filterBtns.get('saved')!.textContent = `已保存 ${savedMatches.length}`

        results.innerHTML = ''
        let total = 0
        if (scope === 'all') {
          addGroup('历史记录', historyMatches, 'history')
          addGroup('已保存', savedMatches, 'saved')
          total = historyMatches.length + savedMatches.length
        } else if (scope === 'history') {
          addGroup('历史记录', historyMatches, 'history')
          total = historyMatches.length
        } else if (scope === 'favorites') {
          addGroup('收藏夹', favMatches, 'favorite')
          total = favMatches.length
        } else {
          addGroup('已保存', savedMatches, 'saved')
          total = savedMatches.length
        }

        if (!total) {
          const empty = document.createElement('div')
          empty.className = 'search-empty'
          if (tokens.length) {
            empty.textContent = `没有找到包含「${tokens.join(' ')}」的记录`
          } else if (scope === 'history') {
            empty.textContent = '还没有历史记录'
          } else if (scope === 'favorites') {
            empty.textContent = '收藏夹还是空的'
          } else if (scope === 'saved') {
            empty.textContent = '还没有已保存的请求'
          } else {
            empty.textContent = '还没有可搜索的记录'
          }
          results.appendChild(empty)
        }

        summary.textContent = tokens.length
          ? `找到 ${total} 条匹配记录`
          : `共 ${total} 条记录（输入关键词开始搜索）`
        clearBtn.classList.toggle('hidden', !input.value)
      }

      input.addEventListener('input', () => {
        tokens = input.value.trim().toLowerCase().split(/\s+/).filter(Boolean)
        render()
      })
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          const first = results.querySelector('.search-result') as HTMLButtonElement | null
          if (first) {
            e.preventDefault()
            first.click()
          }
        }
      })
      clearBtn.addEventListener('click', () => {
        input.value = ''
        tokens = []
        render()
        input.focus()
      })

      render()
      setTimeout(() => input.focus(), 30)
    },
    footer: (close) => [makeBtn('关闭', 'btn-default', () => close())],
  })
}

// ---------- 工具 ----------

function addKvRow(container: HTMLElement, k = '', v = '', focus = false, enabled = true) {
  const row = document.createElement('div')
  row.className = `kv-row${enabled ? '' : ' row-disabled'}`
  const chk = document.createElement('input')
  chk.type = 'checkbox'
  chk.className = 'kv-enable'
  chk.checked = enabled
  chk.title = enabled ? '已启用：点击停用该行（保留内容但不发送）' : '已停用：点击启用该行'
  chk.addEventListener('change', () => {
    row.classList.toggle('row-disabled', !chk.checked)
    chk.title = chk.checked ? '已启用：点击停用该行（保留内容但不发送）' : '已停用：点击启用该行'
    if (container.id === 'params-rows') {
      syncUrlFromParams()
      updateActiveTabDraft()
      renderTabBar()
    } else if (container.id === 'headers-rows') {
      updateActiveTabDraft()
    }
  })
  const kInput = document.createElement('input')
  kInput.placeholder = '键'
  kInput.value = k
  kInput.dataset.role = 'key'
  const vInput = document.createElement('input')
  vInput.placeholder = '值'
  vInput.value = v
  vInput.dataset.role = 'value'

  // 敏感凭证字段（Authorization / Cookie / token / password 等）的值默认掩码显示，真实值仍保留在内存中用于发送与保存。
  const applyMaskType = () => {
    const sensitive = isSensitiveKey(kInput.value)
    vInput.type = maskSensitiveEnabled() && sensitive ? 'password' : 'text'
  }
  kInput.addEventListener('input', applyMaskType)
  applyMaskType()
  const del = document.createElement('button')
  del.className = 'btn-del'
  del.textContent = '×'
  del.title = '删除这一行'
  del.addEventListener('click', async () => {
    if (!(await confirmModal('删除请求行', '确定删除这一行吗？'))) return
    row.remove()
    if (container.id === 'params-rows') {
      syncUrlFromParams()
      updateActiveTabDraft()
      renderTabBar()
    } else if (container.id === 'headers-rows') {
      updateActiveTabDraft()
    }
  })
  row.append(chk, kInput, vInput, del)
  container.append(row)
  if (focus) kInput.focus()
  return row
}

/** 所有非空行（含停用状态），用于保存与状态快照 */
function kvRowsAll(container: HTMLElement): KvRow[] {
  const rows: KvRow[] = []
  container.querySelectorAll('.kv-row').forEach((row) => {
    const kEl = row.querySelector<HTMLInputElement>('input[data-role="key"]')
    const vEl = row.querySelector<HTMLInputElement>('input[data-role="value"]')
    const chk = row.querySelector<HTMLInputElement>('input.kv-enable')
    if (!kEl || !vEl) return
    const k = kEl.value.trim()
    const v = vEl.value.trim()
    if (k || v) rows.push([k, v, chk ? chk.checked : true])
  })
  return rows
}

/** 仅启用且非空的行，用于发送与复制入参 */
function kvRows(container: HTMLElement): Array<[string, string]> {
  return kvRowsAll(container)
    .filter(([, , enabled]) => enabled)
    .map(([k, v]) => [k, v] as [string, string])
}

function setKvRows(container: HTMLElement, rows: KvRow[]) {
  container.innerHTML = ''
  rows.forEach(([k, v, enabled]) => addKvRow(container, k, v, false, enabled !== false))
  if (!container.children.length) addKvRow(container)
}

/** 解析保存/快照里的 [[k,v]] 或 [[k,v,false]] 行数据 */
function parseKvRows(raw: string): KvRow[] {
  try {
    const parsed = JSON.parse(raw || '[]')
    if (!Array.isArray(parsed)) return []
    const rows: KvRow[] = []
    parsed.forEach((item: any) => {
      if (Array.isArray(item)) {
        rows.push([String(item[0] ?? ''), String(item[1] ?? ''), item.length < 3 ? true : item[2] !== false])
      } else if (item && typeof item === 'object') {
        rows.push([String(item.key ?? ''), String(item.value ?? ''), item.enabled !== false])
      }
    })
    return rows
  } catch {
    return []
  }
}

function parseTags(raw?: string): string[] {
  try {
    const parsed = JSON.parse(raw || '[]')
    if (!Array.isArray(parsed)) return []
    return parsed.map((x) => String(x).trim()).filter(Boolean)
  } catch {
    return []
  }
}

function serializeKvRows(rows: KvRow[]): string {
  return JSON.stringify(rows.map(([k, v, enabled]) => (enabled ? [k, v] : [k, v, false])))
}

// ---------- form-data 行 ----------

function createFormRow(field?: Partial<FormField>, focus = false): HTMLElement {
  const row = document.createElement('div')
  row.className = 'kv-row form-row'
  const keyInput = document.createElement('input')
  keyInput.placeholder = '字段名'
  keyInput.value = field?.key ?? ''
  const valInput = document.createElement('input')
  valInput.placeholder = '字段值'
  valInput.value = field?.value ?? ''
  const applyMaskType = () => {
    if (!valInput.readOnly) {
      valInput.type = maskSensitiveEnabled() && isSensitiveKey(keyInput.value) ? 'password' : 'text'
    }
  }
  keyInput.addEventListener('input', applyMaskType)
  applyMaskType()
  const fileBtn = document.createElement('button')
  fileBtn.type = 'button'
  fileBtn.className = 'file-btn'
  fileBtn.textContent = '选文件'
  fileBtn.title = '选择本地文件作为该字段的值'
  const fileInput = document.createElement('input')
  fileInput.type = 'file'
  fileInput.className = 'hidden'
  const del = document.createElement('button')
  del.type = 'button'
  del.className = 'btn-del'
  del.textContent = '×'
  del.title = '删除这一行'
  del.addEventListener('click', async () => {
    if (!(await confirmModal('删除表单字段', '确定删除这一行吗？'))) return
    row.remove()
    updateActiveTabDraft()
  })

  const attachFile = (file: FileAttachment) => {
    formFiles.set(row, file)
    valInput.value = file.name
    valInput.readOnly = true
    row.classList.add('has-file')
    fileBtn.textContent = '换文件'
  }

  fileBtn.addEventListener('click', () => fileInput.click())
  fileInput.addEventListener('change', () => {
    const f = fileInput.files?.[0]
    if (!f) return
    if (f.size > 20 * 1024 * 1024) {
      showToast('文件超过 20MB 限制，请选择更小的文件', 'error')
      fileInput.value = ''
      return
    }
    const reader = new FileReader()
    reader.onload = () => {
      const result = String(reader.result || '')
      const base64 = result.includes(',') ? result.slice(result.indexOf(',') + 1) : result
      attachFile({ name: f.name, type: f.type || 'application/octet-stream', base64 })
      updateActiveTabDraft()
      showToast(`已附加文件：${f.name}`, 'success')
    }
    reader.onerror = () => showToast('读取文件失败', 'error')
    reader.readAsDataURL(f)
  })

  row.append(keyInput, valInput, fileBtn, fileInput, del)
  if (field) {
    if (field.data_base64) {
      attachFile({
        name: field.file_name || 'file',
        type: field.file_type || 'application/octet-stream',
        base64: field.data_base64,
      })
    } else if (field.file_name) {
      // 历史快照可能为了体积未保存文件内容，仅提示文件名
      valInput.value = field.value || `[文件未保存] ${field.file_name}`
    }
  }
  if (focus) keyInput.focus()
  return row
}

function collectFormFields(): FormField[] {
  const fields: FormField[] = []
  $('form-rows')
    .querySelectorAll<HTMLElement>('.form-row')
    .forEach((row) => {
      const inputs = row.querySelectorAll('input')
      const key = (inputs[0] as HTMLInputElement).value.trim()
      const file = formFiles.get(row)
      const value = file ? '' : (inputs[1] as HTMLInputElement).value.trim()
      if (!key && !value && !file) return
      fields.push({
        key,
        value,
        file_name: file?.name ?? null,
        file_type: file?.type ?? null,
        data_base64: file?.base64 ?? null,
      })
    })
  return fields
}

function setFormRows(fields: FormField[], ensureEmpty = true) {
  const box = $('form-rows')
  box.innerHTML = ''
  fields.forEach((f) => box.appendChild(createFormRow(f)))
  if (ensureEmpty && !box.children.length) box.appendChild(createFormRow())
}

function updateBodyMode() {
  const type = ($('body-type') as HTMLSelectElement).value
  const isForm = type === 'form-data'
  const isGraphql = isGraphqlBody(type)
  $('form-editor').classList.toggle('hidden', !isForm)
  document.querySelector('.body-editor')?.classList.toggle('hidden', isForm)
  $('graphql-editor').classList.toggle('hidden', !isGraphql)
  $('format-json').classList.toggle('hidden', isForm || isGraphql)
  const input = $('body-input') as HTMLTextAreaElement
  input.placeholder = isGraphql ? 'GraphQL 查询，例如 query { user(id: "1") { name } }' : '请求体内容'
  if (!isForm) updateBodyHighlight()
}

function fmtTime(ts: number): string {
  return new Date(ts).toLocaleString('zh-CN', { hour12: false })
}

function methodBadge(method: string): string {
  const map: Record<string, string> = {
    GET: 'm-get',
    POST: 'm-post',
    PUT: 'm-put',
    DELETE: 'm-del',
    PATCH: 'm-patch',
    HEAD: 'm-head',
    OPTIONS: 'm-head',
  }
  return map[method.toUpperCase()] ?? 'm-head'
}

// ---------- 三链渲染 ----------

function renderFavorites() {
  const list = $('fav-list')
  list.innerHTML = ''
  const count = document.getElementById('fav-count')
  if (count) count.textContent = String(favorites.items.length)
  if (!favorites.items.length) {
    const empty = document.createElement('li')
    empty.className = 'empty-hint'
    empty.textContent = '还没有收藏，点击请求栏的「☆ 收藏」添加'
    list.appendChild(empty)
    return
  }
  favorites.items.forEach((item) => list.appendChild(savedItemEl(item, 'favorite')))
}

interface SavedGroup {
  key: string
  folder: Folder | null
  name: string
  items: SavedRequest[]
}

function filteredArchive(): SavedRequest[] {
  if (!activeTag) return archive.items
  return archive.items.filter((i) => parseTags(i.tags).includes(activeTag as string))
}

function sortSavedItems(items: SavedRequest[]): SavedRequest[] {
  const arr = [...items]
  if (savedSort === 'name') {
    arr.sort((a, b) =>
      (a.name || a.url || '').localeCompare(b.name || b.url || '', 'zh-Hans-CN'),
    )
  } else {
    arr.sort((a, b) => b.updated_at - a.updated_at)
  }
  return arr
}

function savedGroups(): SavedGroup[] {
  const validIds = new Set(folders.items.map((f) => f.id))
  const filtered = filteredArchive()
  const groups: SavedGroup[] = folders.items.map((folder) => ({
    key: `f-${folder.id}`,
    folder,
    name: folder.name,
    items: sortSavedItems(filtered.filter((i) => i.folder_id === folder.id)),
  }))
  const ungrouped = filtered.filter((i) => i.folder_id == null || !validIds.has(i.folder_id))
  if (ungrouped.length || !folders.items.length) {
    groups.push({ key: 'ungrouped', folder: null, name: '未分组', items: sortSavedItems(ungrouped) })
  }
  return groups
}

function allSavedTags(): Array<{ tag: string; count: number }> {
  const map = new Map<string, number>()
  archive.items.forEach((i) => {
    parseTags(i.tags).forEach((t) => map.set(t, (map.get(t) ?? 0) + 1))
  })
  return [...map.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => a.tag.localeCompare(b.tag, 'zh-Hans-CN'))
}

function renderTagFilter() {
  const box = $('saved-tag-filter')
  if (!box) return
  box.innerHTML = ''
  const tags = allSavedTags()
  if (!tags.length) return

  const allChip = document.createElement('button')
  allChip.type = 'button'
  allChip.className = `saved-tag-chip${activeTag == null ? ' active' : ''}`
  allChip.textContent = '全部'
  allChip.addEventListener('click', () => {
    activeTag = null
    renderArchive()
  })
  box.appendChild(allChip)

  tags.forEach(({ tag, count }) => {
    const chip = document.createElement('button')
    chip.type = 'button'
    chip.className = `saved-tag-chip${activeTag === tag ? ' active' : ''}`
    chip.textContent = `${tag} · ${count}`
    chip.addEventListener('click', () => {
      activeTag = activeTag === tag ? null : tag
      renderArchive()
    })
    box.appendChild(chip)
  })
}

function currentFolderGroupKeys(): string[] {
  return savedGroups().map((g) => g.key)
}

/** 已保存请求统一按文件夹分组渲染（文件夹分组可逐个收起/展开） */
function renderArchive() {
  renderTagFilter()
  const tree = $('archive-list')
  if (!tree) return
  const scroller = document.getElementById('saved-scroll')
  const keepScrollTop = scroller?.scrollTop ?? 0
  tree.innerHTML = ''
  const restoreScroll = () => {
    if (scroller) scroller.scrollTop = keepScrollTop
  }
  const count = document.getElementById('saved-count')
  if (count) count.textContent = String(archive.items.length)
  const collapseAllBtn = document.getElementById('saved-collapse-all') as HTMLButtonElement | null
  const groups = savedGroups()
  if (!archive.items.length && !folders.items.length) {
    collapseAllBtn?.classList.add('hidden')
    const empty = document.createElement('div')
    empty.className = 'empty-hint'
    empty.textContent = '暂无已保存请求，点击「保存」即可存入这里'
    tree.appendChild(empty)
    restoreScroll()
    return
  }
  if (!filteredArchive().length) {
    collapseAllBtn?.classList.add('hidden')
    const empty = document.createElement('div')
    empty.className = 'empty-hint'
    empty.textContent = activeTag ? `标签「${activeTag}」下没有匹配的请求` : '暂无已保存请求'
    tree.appendChild(empty)
    restoreScroll()
    return
  }
  if (collapseAllBtn) {
    collapseAllBtn.classList.toggle('hidden', groups.length === 0)
    const allCollapsed = groups.length > 0 && groups.every((g) => folderCollapsed.has(g.key))
    collapseAllBtn.textContent = allCollapsed ? '全部展开' : '全部收起'
  }
  groups.forEach((group) => {
    const collapsed = folderCollapsed.has(group.key)
    const groupEl = document.createElement('div')
    groupEl.className = `saved-group${collapsed ? ' collapsed' : ''}`

    const head = document.createElement('div')
    head.className = 'saved-group-head'
    const toggle = document.createElement('button')
    toggle.type = 'button'
    toggle.className = 'saved-group-toggle'
    toggle.setAttribute('aria-expanded', String(!collapsed))
    toggle.title = collapsed ? '展开分组' : '收起分组'
    const caret = document.createElement('span')
    caret.className = 'group-caret'
    caret.textContent = '▾'
    const icon = document.createElement('span')
    icon.className = 'folder-icon'
    icon.textContent = group.folder ? '📁' : '🗂'
    const name = document.createElement('span')
    name.className = 'group-name'
    name.textContent = group.name
    const cnt = document.createElement('span')
    cnt.className = 'group-count'
    cnt.textContent = String(group.items.length)
    toggle.append(caret, icon, name, cnt)
    toggle.addEventListener('click', () => {
      if (folderCollapsed.has(group.key)) folderCollapsed.delete(group.key)
      else folderCollapsed.add(group.key)
      saveFolderCollapsed()
      renderArchive()
    })
    head.appendChild(toggle)
    if (group.folder) {
      const folder = group.folder
      const rename = document.createElement('button')
      rename.type = 'button'
      rename.className = 'group-rename'
      rename.textContent = '✎'
      rename.title = '重命名文件夹'
      rename.setAttribute('aria-label', '重命名文件夹')
      rename.addEventListener('click', (e) => {
        e.stopPropagation()
        void onRenameFolder(folder)
      })
      const del = document.createElement('button')
      del.type = 'button'
      del.className = 'group-del'
      del.textContent = '×'
      del.title = '删除文件夹'
      del.setAttribute('aria-label', '删除文件夹')
      del.addEventListener('click', (e) => {
        e.stopPropagation()
        void onDeleteFolder(folder)
      })
      head.append(rename, del)
    }
    groupEl.appendChild(head)

    const list = document.createElement('ul')
    list.className = 'side-list saved-group-list'
    if (!group.items.length) {
      const empty = document.createElement('li')
      empty.className = 'saved-group-empty'
      empty.textContent = group.folder ? '暂无请求' : '暂无未分组请求'
      list.appendChild(empty)
    } else {
      group.items.forEach((item) => list.appendChild(savedItemEl(item, 'archive')))
    }
    groupEl.appendChild(list)
    tree.appendChild(groupEl)
  })
  restoreScroll()
}

function renderFolders() {
  // 文件夹已经整合进「已保存」的分组树里，统一重新渲染即可
  renderArchive()
}

async function onRenameFolder(folder: Folder) {
  const name = await promptModal('重命名文件夹', '文件夹名称', folder.name, '例如：订单服务')
  if (!name) return
  const trimmed = name.trim()
  if (trimmed === folder.name) return
  try {
    await api.renameFolder(folder.id, trimmed)
    await refreshFolders()
    await refreshArchive()
    showToast('已重命名文件夹', 'success')
  } catch (e) {
    showToast(`重命名失败：${e instanceof Error ? e.message : String(e)}`, 'error')
  }
}

async function onDeleteFolder(folder: Folder) {
  if (!(await confirmModal('删除文件夹', `确定删除文件夹「${folder.name}」吗？文件夹内的请求不会被删除，仍会保留在已保存中。`))) return
  try {
    await api.deleteFolder(folder.id)
    if (activeFolderId === folder.id) activeFolderId = null
    folderCollapsed.delete(`f-${folder.id}`)
    saveFolderCollapsed()
    await refreshFolders()
    await refreshArchive()
    showToast('已删除文件夹', 'success')
  } catch (e) {
    showToast(`删除文件夹失败：${String(e)}`, 'error')
  }
}

async function onCreateFolder() {
  const name = await promptModal('新建文件夹', '文件夹名称', '', '例如：订单服务')
  if (!name) return
  try {
    const folder = await api.createFolder(name)
    folderCollapsed.delete(`f-${folder.id}`)
    saveFolderCollapsed()
    setSideTab('saved')
    await refreshFolders()
    showToast(`已创建文件夹「${folder.name}」`, 'success')
  } catch (e) {
    showToast(String(e instanceof Error ? e.message : e), 'error')
  }
}

function matchHistory(h: HistoryEntry): boolean {
  const q = histFilter.q.trim().toLowerCase()
  if (q && !h.url.toLowerCase().includes(q) && !h.method.toLowerCase().includes(q)) return false
  if (histFilter.method !== 'all' && h.method.toUpperCase() !== histFilter.method) return false
  if (histFilter.status !== 'all') {
    const sc = h.status_code
    if (histFilter.status === 'ok') {
      if (sc == null || sc < 200 || sc >= 300) return false
    } else if (histFilter.status === 'err') {
      if (sc == null || sc < 400) return false
    } else if (histFilter.status === 'fail') {
      if (sc != null) return false
    }
  }
  return true
}

function renderHistory() {
  const list = $('history-list')
  list.innerHTML = ''
  const filtered = history.items.filter(matchHistory)
  const count = document.getElementById('history-count')
  if (count) count.textContent = String(filtered.length)
  if (!history.items.length) {
    const empty = document.createElement('li')
    empty.className = 'empty-hint'
    empty.textContent = '暂无历史记录'
    list.appendChild(empty)
    return
  }
  if (!filtered.length) {
    const empty = document.createElement('li')
    empty.className = 'empty-hint'
    empty.textContent = '没有匹配当前筛选的历史记录'
    list.appendChild(empty)
    return
  }
  filtered.forEach((item) => {
    const li = document.createElement('li')
    li.className = 'history-item'
    li.title = item.url
    const badge = document.createElement('span')
    badge.className = `method-badge ${methodBadge(item.method)}`
    badge.textContent = item.method
    const body = document.createElement('span')
    body.className = 'side-item-body'
    const url = document.createElement('span')
    url.className = 'side-item-url'
    url.textContent = item.url
    const sub = document.createElement('span')
    sub.className = 'side-item-sub'
    const status = document.createElement('span')
    const isFailed = item.status_code == null && item.response_saved === true
    const bad = item.status_code != null ? item.status_code >= 400 : isFailed
    status.className = `history-status ${bad ? 'status-bad' : 'status-ok'}`
    status.textContent =
      item.status_code != null ? String(item.status_code) : isFailed ? '失败' : '-'
    const time = document.createElement('span')
    time.textContent = fmtTime(item.created_at)
    sub.append(status, time)
    body.append(url, sub)
    li.append(badge, body)
    li.addEventListener('click', () => void loadFromHistory(item))

    const actions = document.createElement('span')
    actions.className = 'side-item-actions'
    const dupBtn = document.createElement('button')
    dupBtn.type = 'button'
    dupBtn.className = 'item-action-btn'
    dupBtn.textContent = '副本'
    dupBtn.title = '在新标签页打开该请求副本'
    dupBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      void loadFromHistory(item, true)
    })
    const saveBtn = document.createElement('button')
    saveBtn.type = 'button'
    saveBtn.className = 'item-action-btn'
    saveBtn.textContent = '存为'
    saveBtn.title = '把该请求保存到已保存'
    saveBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      void (async () => {
        await loadFromHistory(item, false)
        await onSave()
      })()
    })
    actions.append(dupBtn, saveBtn)
    li.appendChild(actions)
    list.appendChild(li)
  })
}

function savedItemEl(item: SavedRequest, source: 'favorite' | 'archive'): HTMLLIElement {
  const li = document.createElement('li')
  li.className = 'saved-item'
  li.title = item.url || item.name
  const badge = document.createElement('span')
  badge.className = `method-badge ${methodBadge(item.method)}`
  badge.textContent = item.method

  const body = document.createElement('span')
  body.className = 'side-item-body'
  const top = document.createElement('span')
  top.className = 'side-item-top'
  const name = document.createElement('span')
  name.className = 'side-item-name'
  name.textContent = item.name || item.url || '(未命名请求)'
  top.appendChild(name)
  if (item.is_favorite) {
    const star = document.createElement('span')
    star.className = 'item-star'
    star.textContent = '★'
    star.title = '已在收藏夹'
    top.appendChild(star)
  }
  const url = document.createElement('span')
  url.className = 'side-item-url'
  url.textContent = item.url || ''
  body.append(top, url)

  const tags = parseTags(item.tags)
  if (tags.length) {
    const tagsRow = document.createElement('span')
    tagsRow.className = 'side-item-tags'
    tags.forEach((t) => {
      const tag = document.createElement('span')
      tag.className = 'side-item-tag'
      tag.textContent = t
      tagsRow.appendChild(tag)
    })
    body.appendChild(tagsRow)
  }
  li.append(badge, body)
  li.addEventListener('click', () => loadFromSaved(item))

  const actions = document.createElement('span')
  actions.className = 'side-item-actions'
  const tagBtn = document.createElement('button')
  tagBtn.type = 'button'
  tagBtn.className = 'item-action-btn'
  tagBtn.textContent = '标签'
  tagBtn.title = '编辑标签'
  tagBtn.addEventListener('click', (e) => {
    e.stopPropagation()
    void promptEditTags(item)
  })
  actions.appendChild(tagBtn)
  const moveBtn = document.createElement('button')
  moveBtn.type = 'button'
  moveBtn.className = 'item-action-btn'
  moveBtn.textContent = '移动'
  moveBtn.title = '移动到分组'
  moveBtn.addEventListener('click', (e) => {
    e.stopPropagation()
    void promptMoveToFolder(item)
  })
  actions.appendChild(moveBtn)
  if (source === 'favorite') {
    // 收藏夹里的「移出」只是取消收藏，记录仍保留在已保存，不删数据。
    const unfav = document.createElement('button')
    unfav.type = 'button'
    unfav.className = 'item-action-btn'
    unfav.textContent = '移出'
    unfav.title = '移出收藏夹（记录仍保留在已保存）'
    unfav.addEventListener('click', (e) => {
      e.stopPropagation()
      void onUnfavorite(item.id)
    })
    actions.appendChild(unfav)
  } else {
    // 已保存展示全部已保存请求（含已收藏的）；这里是永久删除。
    const del = document.createElement('button')
    del.type = 'button'
    del.className = 'item-action-btn danger'
    del.textContent = '删除'
    del.title = '永久删除该请求'
    del.addEventListener('click', (e) => {
      e.stopPropagation()
      void onDeleteSaved(item.id)
    })
    actions.appendChild(del)
  }
  li.appendChild(actions)
  return li
}

function parseTagInput(text: string): string[] {
  const parts = text
    .split(/[,，、;；\n]+/)
    .map((s) => s.trim())
    .filter(Boolean)
  const seen = new Set<string>()
  const out: string[] = []
  parts.forEach((p) => {
    if (!seen.has(p)) {
      seen.add(p)
      out.push(p)
    }
  })
  return out
}

async function promptEditTags(item: SavedRequest) {
  const current = parseTags(item.tags)
  let input: HTMLInputElement
  openModal({
    title: '编辑标签',
    build(body) {
      input = document.createElement('input')
      input.className = 'modal-input'
      input.value = current.join(', ')
      input.placeholder = '多个标签用逗号分隔，例如：登录, 订单, 冒烟'
      const hint = document.createElement('div')
      hint.className = 'modal-hint'
      hint.textContent = '标签用于在左侧按类别筛选；留空表示移除全部标签。'
      body.append(makeLabeled('标签', input), hint)
      setTimeout(() => {
        input.focus()
        input.select()
      }, 30)
    },
    footer: (close) => [
      makeBtn('取消', 'btn-default', () => close()),
      makeBtn('保存', 'btn-primary', async () => {
        const tags = parseTagInput(input.value)
        try {
          await api.setSavedTags(item.id, tags)
          if (activeTab().savedId === item.id) activeTab().tags = tags
          await refreshArchiveAndFavorites()
          showToast('标签已更新', 'success')
          close()
        } catch (e) {
          showToast(`保存标签失败：${e instanceof Error ? e.message : String(e)}`, 'error')
        }
      }),
    ],
  })
}

// ---------- 载入草稿 ----------

async function promptMoveToFolder(item: SavedRequest) {
  const currentId = item.folder_id ?? null
  const options: Array<{ id: number | null; name: string; hint: string }> = [
    { id: null, name: '未分组', hint: '不放入任何分组' },
    ...folders.items.map((f) => ({ id: f.id as number | null, name: f.name, hint: '已有分组' })),
  ]
  openModal({
    title: '移动到分组',
    build(body, close) {
      const picker = document.createElement('div')
      picker.className = 'save-group-picker'
      options.forEach((opt) => {
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.className = `save-group-option${currentId === opt.id ? ' active' : ''}`
        btn.setAttribute('aria-pressed', String(currentId === opt.id))
        const mark = document.createElement('span')
        mark.className = 'save-group-mark'
        const texts = document.createElement('span')
        texts.className = 'save-group-texts'
        const label = document.createElement('span')
        label.className = 'save-group-name'
        label.textContent = opt.name
        const hint = document.createElement('span')
        hint.className = 'save-group-hint'
        hint.textContent = opt.hint
        texts.append(label, hint)
        btn.append(mark, texts)
        btn.addEventListener('click', async () => {
          if (currentId === opt.id) {
            close()
            return
          }
          try {
            await api.setSavedFolder(item.id, opt.id)
            item.folder_id = opt.id
            if (activeTab().savedId === item.id) activeTab().folderId = opt.id
            await refreshArchiveAndFavorites()
            showToast('已移动到分组', 'success')
            close()
          } catch (e) {
            showToast(`移动失败：${e instanceof Error ? e.message : String(e)}`, 'error')
          }
        })
        picker.appendChild(btn)
      })
      body.append(picker)
    },
    footer: (close) => [makeBtn('取消', 'btn-default', () => close())],
  })
}

// ---------- 载入草稿 ----------

function setBodyForDraft(bodyType: string, body: string, fields?: FormField[]) {
  ;($('body-type') as HTMLSelectElement).value = bodyType
  if (bodyType === 'form-data') {
    let list: FormField[] = fields ?? []
    if (!fields) {
      try {
        const parsed = JSON.parse(body || '[]')
        if (Array.isArray(parsed)) list = parsed as FormField[]
      } catch {
        list = []
      }
    }
    setFormRows(list)
    ;($('body-input') as HTMLTextAreaElement).value = ''
  } else if (isGraphqlBody(bodyType)) {
    const { query, varsText } = parseGraphqlBody(body)
    ;($('body-input') as HTMLTextAreaElement).value = query
    const varsEl = $('graphql-vars') as HTMLTextAreaElement | null
    if (varsEl) varsEl.value = varsText
  } else {
    ;($('body-input') as HTMLTextAreaElement).value = body
  }
  updateBodyMode()
}

// ---------- 多标签页 ----------

function isTabBlank(tab: RequestTab): boolean {
  return (
    tab.savedId == null &&
    !tab.name.trim() &&
    !tab.url.trim() &&
    !tab.body.trim() &&
    tab.formFields.length === 0 &&
    tab.response == null &&
    tab.inFlightId == null
  )
}

function deriveTabTitle(tab: RequestTab): string {
  if (tab.name.trim()) return tab.name.trim()
  const url = tab.url.trim()
  if (url) {
    const stripped = url.replace(/^https?:\/\//i, '')
    return stripped.length > 36 ? `${stripped.slice(0, 35)}…` : stripped
  }
  return '新请求'
}

/** 把当前 DOM 编辑器状态写回当前标签对象（切换/保存/批量前调用） */
function updateActiveTabDraft() {
  if (!activeTabId) return
  const tab = activeTab()
  const modeValue = ($('mode-select') as HTMLSelectElement).value
  tab.mode = modeValue === 'ws' || modeValue === 'sse' ? modeValue : 'http'
  tab.method = ($('method') as HTMLSelectElement).value
  tab.url = ($('url') as HTMLInputElement).value
  tab.bodyType = ($('body-type') as HTMLSelectElement).value
  tab.body = collectEditorBody()
  tab.headers = kvRowsAll($('headers-rows'))
  tab.params = kvRowsAll($('params-rows'))
  if (tab.bodyType === 'form-data') tab.formFields = collectFormFields()
  tab.assertRules = collectAssertRules()
  const scriptEl = document.getElementById('pre-script') as HTMLTextAreaElement | null
  if (scriptEl) tab.preScript = scriptEl.value
  schedulePersistTabs()
}

function renderTabBar() {
  closeTabContextMenu()
  const list = $('tab-list')
  if (!list) return
  const prevScroll = list.scrollLeft
  list.innerHTML = ''
  tabs.forEach((tab) => {
    const el = document.createElement('div')
    el.className = `request-tab${tab.id === activeTabId ? ' active' : ''}${tab.inFlightId != null ? ' sending' : ''}`
    el.title = tab.url || tab.name || '新请求'
    const methodLabel = tab.mode === 'ws' ? 'WS' : tab.mode === 'sse' ? 'SSE' : tab.method
    const method = document.createElement('span')
    method.className = `tab-method ${methodBadge(methodLabel)}`
    method.textContent = methodLabel
    const title = document.createElement('span')
    title.className = 'tab-title'
    title.textContent = deriveTabTitle(tab)
    const close = document.createElement('button')
    close.className = 'tab-close'
    close.type = 'button'
    close.textContent = '×'
    close.title = '关闭标签页'
    close.addEventListener('click', (e) => {
      e.stopPropagation()
      void closeTab(tab.id)
    })
    el.append(method)
    if (tab.inFlightId != null) {
      const dot = document.createElement('span')
      dot.className = 'tab-spinner'
      el.append(dot)
    }
    el.append(title, close)
    el.addEventListener('click', () => switchTab(tab.id))
    el.addEventListener('auxclick', (e) => {
      if (e.button === 1) {
        e.preventDefault()
        void closeTab(tab.id)
      }
    })
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault()
      e.stopPropagation()
      openTabContextMenu(tab.id, e.clientX, e.clientY)
    })
    list.appendChild(el)
  })
  list.scrollLeft = prevScroll
  const activeEl = list.querySelector<HTMLElement>('.request-tab.active')
  if (activeEl) activeEl.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  schedulePersistTabs()
}

// ---------- 标签页右键菜单 ----------

type TabCloseMode = 'others' | 'left' | 'right'
let tabMenuEl: HTMLElement | null = null
let tabMenuCleanup: (() => void) | null = null

function closeTabContextMenu() {
  if (!tabMenuEl) return
  tabMenuEl.remove()
  tabMenuEl = null
  tabMenuCleanup?.()
  tabMenuCleanup = null
}

function openTabContextMenu(tabId: string, x: number, y: number) {
  const targetIdx = tabs.findIndex((t) => t.id === tabId)
  if (targetIdx < 0) return
  closeTabContextMenu()
  const menu = document.createElement('div')
  menu.className = 'tab-context-menu'
  menu.setAttribute('role', 'menu')
  const entries: Array<{ label: string; mode: TabCloseMode; disabled: boolean }> = [
    { label: '关闭其他', mode: 'others', disabled: tabs.length <= 1 },
    { label: '关闭左侧', mode: 'left', disabled: targetIdx === 0 },
    { label: '关闭右侧', mode: 'right', disabled: targetIdx === tabs.length - 1 },
  ]
  entries.forEach((entry) => {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'tab-context-item'
    btn.textContent = entry.label
    btn.setAttribute('role', 'menuitem')
    btn.disabled = entry.disabled
    btn.addEventListener('click', () => {
      closeTabContextMenu()
      void closeTabsByMode(tabId, entry.mode)
    })
    menu.appendChild(btn)
  })
  document.body.appendChild(menu)
  const rect = menu.getBoundingClientRect()
  const left = Math.max(8, Math.min(x, window.innerWidth - rect.width - 8))
  const top = Math.max(8, Math.min(y, window.innerHeight - rect.height - 8))
  menu.style.left = `${left}px`
  menu.style.top = `${top}px`
  tabMenuEl = menu
  const onPointerDown = (e: PointerEvent) => {
    if (tabMenuEl && e.target instanceof Node && tabMenuEl.contains(e.target)) return
    closeTabContextMenu()
  }
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      closeTabContextMenu()
    }
  }
  const onDismiss = () => closeTabContextMenu()
  document.addEventListener('pointerdown', onPointerDown, true)
  document.addEventListener('keydown', onKeyDown, true)
  window.addEventListener('blur', onDismiss)
  window.addEventListener('resize', onDismiss)
  window.addEventListener('wheel', onDismiss, true)
  tabMenuCleanup = () => {
    document.removeEventListener('pointerdown', onPointerDown, true)
    document.removeEventListener('keydown', onKeyDown, true)
    window.removeEventListener('blur', onDismiss)
    window.removeEventListener('resize', onDismiss)
    window.removeEventListener('wheel', onDismiss, true)
  }
}

/** 右键菜单批量关闭：保留被右键的标签，关闭其他 / 左侧 / 右侧 */
async function closeTabsByMode(targetId: string, mode: TabCloseMode) {
  const targetIdx = tabs.findIndex((t) => t.id === targetId)
  if (targetIdx < 0) return
  const ids = new Set<string>()
  tabs.forEach((t, i) => {
    if (mode === 'others' ? t.id !== targetId : mode === 'left' ? i < targetIdx : i > targetIdx) {
      ids.add(t.id)
    }
  })
  if (!ids.size) return
  updateActiveTabDraft()
  const closing = tabs.filter((t) => ids.has(t.id))
  for (const t of closing) {
    closeConnection(t.id)
    if (t.inFlightId != null) {
      try {
        await api.cancelRequest(t.inFlightId)
      } catch {
        // ignore
      }
      t.inFlightId = null
    }
  }
  // await 期间标签可能变化：按 id 删除仍存在的被关闭标签，且永远不删除被右键的目标标签
  for (let i = tabs.length - 1; i >= 0; i--) {
    if (ids.has(tabs[i].id) && tabs[i].id !== targetId) tabs.splice(i, 1)
  }
  const targetStill = tabs.find((t) => t.id === targetId)
  if (!targetStill) {
    if (!tabs.length) {
      const blank = createBlankTab()
      tabs.push(blank)
      activeTabId = blank.id
      loadTabIntoEditor(blank)
    } else if (!tabs.some((t) => t.id === activeTabId)) {
      activeTabId = tabs[0].id
      loadTabIntoEditor(tabs[0])
    } else {
      renderTabBar()
    }
    persistTabsNow()
    return
  }
  if (!tabs.some((t) => t.id === activeTabId)) {
    activeTabId = targetStill.id
    loadTabIntoEditor(targetStill)
  } else {
    renderTabBar()
  }
  persistTabsNow()
  showToast(`已关闭 ${closing.length} 个标签页`, 'success')
}

function updateSendButton(tab: RequestTab = activeTab()) {
  const btn = $('send') as HTMLButtonElement
  btn.classList.remove('cancel-mode')
  if (tab.inFlightId != null) {
    btn.textContent = '取消'
    btn.classList.add('cancel-mode')
    btn.title = '取消正在进行的请求'
  } else if (tab.mode === 'ws') {
    if (tab.connState === 'connecting') {
      btn.textContent = '断开'
      btn.classList.add('cancel-mode')
      btn.title = '断开 WebSocket 连接'
    } else if (tab.connState === 'open') {
      btn.textContent = '发送消息'
      btn.title = '通过 WebSocket 发送当前请求体'
    } else {
      btn.textContent = '连接'
      btn.title = '连接 WebSocket'
    }
  } else if (tab.mode === 'sse') {
    if (tab.connState === 'open' || tab.connState === 'connecting') {
      btn.textContent = '断开'
      btn.classList.add('cancel-mode')
      btn.title = '断开 SSE 订阅'
    } else {
      btn.textContent = '连接'
      btn.title = '连接 SSE 订阅'
    }
  } else {
    btn.textContent = '发送'
    btn.title = '发送请求（Ctrl+Enter）'
  }
  btn.disabled = false
  const closeBtn = $('close-conn') as HTMLButtonElement
  const showClose = tab.mode === 'ws' && tab.connState === 'open'
  closeBtn.classList.toggle('hidden', !showClose)
  syncAuthBtn(tab)
}

function syncAuthBtn(tab: RequestTab = activeTab()) {
  const btn = $('auth-btn') as HTMLButtonElement
  const hasAuthHeader = tab.headers.some(([k, , en]) => en && /^authorization$/i.test(k.trim()))
  const signOn = tab.signConfig?.enabled === true
  btn.classList.toggle('has-auth', hasAuthHeader || signOn)
  btn.title = signOn
    ? '已启用签名（HMAC / 摘要，发送时按当前请求动态计算）'
    : hasAuthHeader
      ? '已设置 Authorization 请求头'
      : '快速设置 Authorization 请求头'
}

function connStatusText(state: ConnState): string {
  switch (state) {
    case 'connecting': return '连接中…'
    case 'open': return '已连接'
    case 'closed': return '已断开'
    case 'error': return '连接错误'
    default: return '未连接'
  }
}

function addConnMessage(tab: RequestTab, direction: ConnMessage['direction'], text: string, event?: string) {
  tab.messages.push({
    direction,
    time: new Date().toLocaleTimeString(),
    text,
    event,
  })
  if (tab.messages.length > 500) tab.messages.shift()
  if (tab.id === activeTabId) renderConnMessages(tab)
}

function renderConnMessages(tab: RequestTab) {
  const box = $('conn-messages')
  if (!box) return
  box.innerHTML = ''
  if (!tab.messages.length) {
    const empty = document.createElement('div')
    empty.className = 'batch-empty'
    empty.textContent = tab.mode === 'sse' ? '连接后会在这里显示服务端推送的事件消息。' : '连接后会在这里显示 WebSocket 收发消息。'
    box.appendChild(empty)
    return
  }
  tab.messages.forEach((msg) => {
    const row = document.createElement('div')
    row.className = `conn-message ${msg.direction}`
    const meta = document.createElement('span')
    meta.className = 'conn-message-meta'
    meta.textContent = `${msg.time} · ${msg.event ?? (msg.direction === 'sent' ? '发送' : msg.direction === 'received' ? '接收' : msg.direction === 'error' ? '错误' : '系统')}`
    const text = document.createElement('pre')
    text.className = 'conn-message-text'
    text.textContent = msg.text
    row.append(meta, text)
    box.appendChild(row)
  })
  box.scrollTop = box.scrollHeight
}

function closeConnection(tabId: string) {
  const conn = connections.get(tabId)
  if (conn?.ws) {
    conn.ws.onclose = null
    conn.ws.onerror = null
    conn.ws.onmessage = null
    conn.ws.onopen = null
    conn.ws.close()
  }
  if (conn?.source) {
    conn.source.onopen = null
    conn.source.onmessage = null
    conn.source.onerror = null
    conn.source.close()
  }
  connections.delete(tabId)
}

function normalizeWsUrl(input: string): string {
  let url = resolveVars(input.trim())
  if (!url) throw new Error('请输入 WebSocket 地址')
  if (/^wss?:\/\//i.test(url)) return url
  if (/^https?:\/\//i.test(url)) return url.replace(/^https?:\/\//i, (m) => (m.startsWith('https') ? 'wss://' : 'ws://'))
  return `ws://${url}`
}

function normalizeSseUrl(input: string): string {
  let url = resolveVars(input.trim())
  if (!url) throw new Error('请输入 SSE 地址')
  if (/^https?:\/\//i.test(url)) return url
  if (/^wss?:\/\//i.test(url)) return url.replace(/^wss?:\/\//i, (m) => (m.startsWith('wss') ? 'https://' : 'http://'))
  return `http://${url}`
}

function setConnStatus(tab: RequestTab, state: ConnState) {
  tab.connState = state
  const statusEl = $('resp-status')
  statusEl.textContent = connStatusText(state)
  statusEl.className = `status-badge conn-${state}`
  if (tab.id === activeTabId) updateSendButton(tab)
  renderTabBar()
}

function connectWebSocket(tab: RequestTab) {
  closeConnection(tab.id)
  let url: string
  try {
    url = normalizeWsUrl(tab.url)
  } catch (e) {
    showToast(e instanceof Error ? e.message : String(e), 'error')
    return
  }
  setConnStatus(tab, 'connecting')
  addConnMessage(tab, 'system', `正在连接 ${url}`)
  let ws: WebSocket
  try {
    ws = new WebSocket(url)
  } catch (e) {
    setConnStatus(tab, 'error')
    addConnMessage(tab, 'error', `连接失败：${e instanceof Error ? e.message : String(e)}`)
    showToast('WebSocket 连接失败', 'error')
    return
  }
  connections.set(tab.id, { ws })
  ws.onopen = () => {
    if (tab.id !== activeTabId) return
    setConnStatus(tab, 'open')
    addConnMessage(tab, 'system', '连接已建立')
  }
  ws.onmessage = (event) => {
    const text = typeof event.data === 'string' ? event.data : '[二进制消息]'
    addConnMessage(tab, 'received', text)
  }
  ws.onerror = () => {
    setConnStatus(tab, 'error')
    addConnMessage(tab, 'error', 'WebSocket 发生错误，请检查地址、网络或服务端鉴权')
  }
  ws.onclose = (event) => {
    connections.delete(tab.id)
    if (tab.connState !== 'error') setConnStatus(tab, 'closed')
    addConnMessage(tab, 'system', `连接已关闭${event.code ? `（code ${event.code}）` : ''}`)
  }
}

function connectSse(tab: RequestTab) {
  closeConnection(tab.id)
  let url: string
  try {
    url = normalizeSseUrl(tab.url)
  } catch (e) {
    showToast(e instanceof Error ? e.message : String(e), 'error')
    return
  }
  setConnStatus(tab, 'connecting')
  addConnMessage(tab, 'system', `正在订阅 ${url}`)
  let source: EventSource
  try {
    source = new EventSource(url)
  } catch (e) {
    setConnStatus(tab, 'error')
    addConnMessage(tab, 'error', `订阅失败：${e instanceof Error ? e.message : String(e)}`)
    showToast('SSE 订阅失败', 'error')
    return
  }
  connections.set(tab.id, { source })
  source.onopen = () => {
    if (tab.id !== activeTabId) return
    setConnStatus(tab, 'open')
    addConnMessage(tab, 'system', 'SSE 连接已建立')
  }
  source.onmessage = (event) => {
    const evt = event as MessageEvent & { event?: string }
    addConnMessage(tab, 'received', String(evt.data ?? ''), evt.event || 'message')
  }
  source.addEventListener('error', () => {
    setConnStatus(tab, 'error')
    addConnMessage(tab, 'error', 'SSE 连接发生错误或已断开；浏览器 EventSource 无法手动设置自定义请求头。')
  })
}

function onCloseConn() {
  const tab = activeTab()
  closeConnection(tab.id)
  setConnStatus(tab, 'closed')
  addConnMessage(tab, 'system', '已手动断开连接')
  showToast('已断开 WebSocket 连接', 'info')
  updateSendButton(tab)
}

function handleConnAction() {
  const tab = activeTab()
  updateActiveTabDraft()
  if (tab.connState === 'connecting') {
    closeConnection(tab.id)
    setConnStatus(tab, 'closed')
    addConnMessage(tab, 'system', '已手动断开')
    return
  }
  if (tab.mode === 'ws') {
    const conn = connections.get(tab.id)
    if (conn?.ws && tab.connState === 'open') {
      const text = tab.body.trim()
      if (!text) {
        showToast('请在请求体中填写要发送的 WebSocket 消息', 'error')
        return
      }
      conn.ws.send(text)
      addConnMessage(tab, 'sent', text)
      return
    }
    connectWebSocket(tab)
    return
  }
  if (tab.mode === 'sse') {
    connectSse(tab)
  }
}

function syncRequestModeUi(tab: RequestTab = activeTab()) {
  const modeSel = $('mode-select') as HTMLSelectElement
  const methodSel = $('method') as HTMLSelectElement
  const urlInput = $('url') as HTMLInputElement
  modeSel.value = tab.mode
  methodSel.disabled = tab.mode !== 'http'
  urlInput.placeholder = tab.mode === 'ws'
    ? 'wss://example.com/ws'
    : tab.mode === 'sse'
      ? 'https://example.com/events'
      : 'https://api.example.com/endpoint'
  const isConn = tab.mode !== 'http'
  if (isConn) {
    const statusEl = $('resp-status')
    statusEl.textContent = connStatusText(tab.connState)
    statusEl.className = `status-badge conn-${tab.connState}`
    $('resp-time').textContent = ''
  }
  $('editor-section').classList.toggle('conn-mode', isConn)
  const respTabs = document.querySelector<HTMLElement>('.response-tabs')
  if (respTabs) respTabs.classList.toggle('hidden', isConn)
  $('resp-body-wrap').classList.toggle('hidden', isConn)
  $('resp-headers').classList.add('hidden')
  $('resp-asserts').classList.add('hidden')
  $('conn-messages').classList.toggle('hidden', !isConn)
  if (isConn) renderConnMessages(tab)
  updateSendButton(tab)
}

function activateTab(tab: RequestTab) {
  activeTabId = tab.id
  loadTabIntoEditor(tab)
}

function switchTab(id: string) {
  if (id === activeTabId) return
  updateActiveTabDraft()
  const next = tabs.find((t) => t.id === id)
  if (!next) return
  activeTabId = next.id
  loadTabIntoEditor(next)
  persistTabsNow()
}

function addNewTab() {
  if (activeTabId) updateActiveTabDraft()
  const tab = createBlankTab()
  tabs.push(tab)
  activeTabId = tab.id
  loadTabIntoEditor(tab)
  persistTabsNow()
  ;($('url') as HTMLInputElement).focus()
}

async function closeTab(id: string) {
  const idx = tabs.findIndex((t) => t.id === id)
  if (idx < 0) return
  const tab = tabs[idx]
  if (tab.inFlightId != null) {
    try {
      await api.cancelRequest(tab.inFlightId)
    } catch {
      // ignore
    }
    tab.inFlightId = null
  }
  closeConnection(id)
  if (tabs.length === 1) {
    const blank = createBlankTab()
    tabs.splice(0, 1, blank)
    activeTabId = blank.id
    loadTabIntoEditor(blank)
    persistTabsNow()
    return
  }
  const wasActive = tab.id === activeTabId
  tabs.splice(idx, 1)
  if (wasActive) {
    const next = tabs[Math.min(idx, tabs.length - 1)]
    activeTabId = next.id
    loadTabIntoEditor(next)
  } else {
    renderTabBar()
  }
  persistTabsNow()
}

/** 打开已保存/历史时：当前标签为空白就复用，否则新开标签，避免覆盖已有草稿。 */
function tabForLoad(forceNew = false): RequestTab {
  const cur = activeTab()
  if (!forceNew && isTabBlank(cur)) return cur
  updateActiveTabDraft()
  const tab = createBlankTab()
  tabs.push(tab)
  activeTabId = tab.id
  return tab
}

function loadTabIntoEditor(tab: RequestTab) {
  activeTabId = tab.id
  ;($('mode-select') as HTMLSelectElement).value = tab.mode
  ;($('method') as HTMLSelectElement).value = tab.method || 'GET'
  ;($('url') as HTMLInputElement).value = tab.url || ''
  setBodyForDraft(tab.bodyType || 'raw', tab.body || '', tab.formFields || [])
  setKvRows($('headers-rows'), tab.headers || [])
  setKvRows($('params-rows'), tab.params || [])
  const scriptEl = document.getElementById('pre-script') as HTMLTextAreaElement | null
  if (scriptEl) scriptEl.value = tab.preScript || ''
  renderAssertRows(tab.assertRules || [])
  syncFavBtn()
  updateSendButton(tab)
  renderTabBar()
  renderExtractInfo(tab.extractSummary || '')
  renderAssertBadge(tab.assertResults || null)
  if (tab.response) {
    renderResponse(tab.response)
    renderAssertResults(tab.assertResults || null, tab.assertRules || [])
  } else {
    resetResponseView(tab.inFlightId != null ? '发送中…' : '未发送')
    renderAssertResults(tab.assertResults || null, tab.assertRules || [])
  }
  syncRequestModeUi(tab)
  updateBodyHighlight()
}

function loadFromSaved(item: SavedRequest) {
  const tab = tabForLoad()
  tab.savedId = item.id
  tab.name = item.name
  tab.folderId = item.folder_id
  tab.mode = 'http'
  tab.method = item.method || 'GET'
  tab.url = (item.url || '').replace(/^https?:\/\/(?=\{\{)/i, '')
  tab.body = item.body || ''
  tab.bodyType = item.body_type || 'raw'
  tab.headers = parseKvRows(item.headers || '[]')
  tab.params = parseKvRows(item.params || '[]')
  tab.formFields = []
  if (tab.bodyType === 'form-data') {
    try {
      const parsed = JSON.parse(tab.body || '[]')
      if (Array.isArray(parsed)) tab.formFields = parsed as FormField[]
    } catch {
      tab.formFields = []
    }
  }
  tab.extractRules = parseExtractRules(item.extracts)
  tab.assertRules = parseAssertRules(item.asserts)
  tab.preScript = item.pre_script || ''
  tab.signConfig = normalizeSignConfig(item.sign_config)
  tab.tags = parseTags(item.tags)
  tab.response = null
  tab.lastRequest = null
  tab.assertResults = null
  tab.extractSummary = ''
  tab.inFlightId = null
  // 旧版保存的 URL 可能不含查询串，参数单独存在 params 里：补全到 URL
  if (!tab.url.includes('?') && tab.params.some(([k, v, en]) => en && (k.trim() || v.trim()))) {
    tab.url = composeUrlFromParams(tab.url, tab.params)
  }
  loadTabIntoEditor(tab)
}

async function loadFromHistory(entry: HistoryEntry, forceNew = false) {
  let snapshot: {
    method?: string
    url?: string
    headers?: Array<[string, string]>
    body?: string
    body_type?: string
    form_data?: FormField[]
    options?: RequestOptions
  } = {}
  try {
    snapshot = JSON.parse(entry.snapshot)
  } catch {
    snapshot = {}
  }
  const tab = tabForLoad(forceNew)
  tab.savedId = null
  tab.name = ''
  tab.folderId = null
  tab.mode = 'http'
  tab.method = snapshot.method ?? entry.method ?? 'GET'
  tab.url = snapshot.url ?? entry.url
  tab.body = snapshot.body ?? ''
  tab.bodyType = snapshot.body_type ?? 'raw'
  tab.headers = (snapshot.headers ?? []).map(([k, v]) => [k, v, true] as KvRow)
  tab.params = []
  tab.formFields = tab.bodyType === 'form-data' && Array.isArray(snapshot.form_data) ? snapshot.form_data : []
  tab.extractRules = []
  tab.assertRules = []
  tab.preScript = ''
  tab.signConfig = defaultSignConfig()
  tab.response = null
  tab.lastRequest = {
    method: snapshot.method ?? entry.method ?? 'GET',
    url: snapshot.url ?? entry.url,
    headers: (snapshot.headers ?? []).map(([k, v]) => [k, v] as [string, string]),
    bodyType: snapshot.body_type ?? 'raw',
    body: snapshot.body ?? '',
    formFields: tab.formFields,
  }
  tab.assertResults = null
  tab.extractSummary = ''
  tab.inFlightId = null
  tab.options = snapshot.options ?? undefined
  let savedResp: HistoryResponse | null = null
  try {
    savedResp = await api.getHistoryResponse(entry.id)
  } catch {
    savedResp = null
  }
  if (savedResp) {
    tab.response = {
      status: savedResp.status,
      status_text: savedResp.status_text,
      headers: savedResp.headers,
      body: savedResp.body,
      is_binary: savedResp.is_binary,
      content_type: savedResp.content_type,
      body_size: savedResp.body_size,
      duration_ms: savedResp.duration_ms,
    }
  } else {
    showToast('这条历史记录创建于旧版本，未保存当次响应内容', 'info')
  }
  loadTabIntoEditor(tab)
  // 历史里的 URL 带着查询串，解析进参数表以便继续编辑
  syncParamsFromUrl()
  updateActiveTabDraft()
}

// ---------- 三链刷新（互不影响） ----------

async function refreshFavorites() {
  favorites.items = await api.listFavorites()
  renderFavorites()
}

async function refreshFolders() {
  folders.items = await api.listFolders()
  renderFolders()
}

async function refreshArchive() {
  archive.items = await api.listSaved()
  renderArchive()
}

async function refreshHistory() {
  history.items = await api.listHistory(200)
  renderHistory()
}

async function refreshExamples() {
  try {
    examples.items = await api.listExamples()
  } catch {
    // 旧版本后端或读取失败时保留已有列表
  }
}

async function refreshArchiveAndFavorites() {
  await Promise.all([refreshFavorites(), refreshArchive()])
  syncFavBtn()
}

async function refreshAll() {
  await Promise.all([refreshFavorites(), refreshArchive(), refreshHistory(), refreshFolders(), refreshExamples()])
  renderFavorites()
  renderArchive()
  renderHistory()
  syncFavBtn()
}

// ---------- 收藏按钮 ----------

function isCurrentFavorite(): boolean {
  const tab = activeTab()
  return tab.savedId != null && favorites.items.some((item) => item.id === tab.savedId)
}

function syncFavBtn() {
  $('fav-toggle').textContent = isCurrentFavorite() ? '★ 已收藏' : '☆ 收藏'
}

// ---------- 请求组装（单次发送与批量运行共用） ----------

interface PayloadSource {
  method: string
  url: string
  headers: KvRow[]
  params: KvRow[]
  bodyType: string
  body: string
  formFields: FormField[]
  options?: RequestOptions
}

function stripQueryHash(url: string): { base: string; hash: string } {
  const hashIdx = url.indexOf('#')
  const hash = hashIdx >= 0 ? url.slice(hashIdx) : ''
  const beforeHash = hashIdx >= 0 ? url.slice(0, hashIdx) : url
  const qIdx = beforeHash.indexOf('?')
  const base = qIdx >= 0 ? beforeHash.slice(0, qIdx) : beforeHash
  return { base, hash }
}

/** 只对普通字符做百分号编码，保留 {{变量}} 占位符原样，便于 URL 里直接看到变量名 */
function encodeQueryLite(s: string): string {
  return s
    .split(/(\{\{[^{}]+\}\})/g)
    .map((part) => (/^\{\{[^{}]+\}\}$/.test(part) ? part : encodeURIComponent(part)))
    .join('')
}

function composeUrlFromParams(url: string, params: KvRow[]): string {
  const { base, hash } = stripQueryHash(url)
  const enabled = params.filter(([k, v, en]) => en && (k.trim() || v.trim()))
  if (!enabled.length) return `${base}${hash}`
  const qs = enabled.map(([k, v]) => `${encodeQueryLite(k)}=${encodeQueryLite(v)}`).join('&')
  return `${base}?${qs}${hash}`
}

let syncingUrlParams = false

/** 参数表变化 -> 同步改写 URL 中的查询串（只写入启用中的行） */
function syncUrlFromParams() {
  if (syncingUrlParams || !$('url') || !$('params-rows')) return
  const urlInput = $('url') as HTMLInputElement
  const next = composeUrlFromParams(urlInput.value, kvRowsAll($('params-rows')))
  if (next !== urlInput.value) urlInput.value = next
}

/** URL 查询串变化 -> 解析成参数表（用户直接改 URL 时联动） */
function syncParamsFromUrl() {
  if (syncingUrlParams || !$('url') || !$('params-rows')) return
  const raw = ($('url') as HTMLInputElement).value
  // 停用的参数不会出现在 URL 里，重建参数表时要把它们保留下来
  const keptDisabled = kvRowsAll($('params-rows')).filter(([, , en]) => !en)
  const qIdx = raw.indexOf('?')
  let query = ''
  if (qIdx >= 0) {
    query = raw.slice(qIdx + 1)
    const hIdx = query.indexOf('#')
    if (hIdx >= 0) query = query.slice(0, hIdx)
  }
  const rows: KvRow[] = []
  if (query) {
    const decode = (s: string) => {
      try {
        return decodeURIComponent(s.replace(/\+/g, ' '))
      } catch {
        return s
      }
    }
    query.split('&').forEach((part) => {
      if (!part) return
      const eq = part.indexOf('=')
      if (eq >= 0) rows.push([decode(part.slice(0, eq)), decode(part.slice(eq + 1)), true])
      else rows.push([decode(part), '', true])
    })
  }
  keptDisabled.forEach(([k, v, en]) => {
    if (!rows.some(([rk, rv]) => rk === k && rv === v)) rows.push([k, v, en])
  })
  syncingUrlParams = true
  try {
    setKvRows($('params-rows'), rows)
  } finally {
    syncingUrlParams = false
  }
}

function buildRequestPayload(src: PayloadSource, extraVars?: Map<string, string>): SendRequestInput {
  let url = src.url.trim()
  // 兼容历史数据：曾把 {{baseUrl}}/api 误保存成 https://{{baseUrl}}/api，解析前去掉错误前缀
  url = url.replace(/^https?:\/\/(?=\{\{)/i, '')
  const enabledParams = src.params.filter(([k, v, en]) => en && (k.trim() || v.trim()))
  const { base, hash } = stripQueryHash(url)
  if (enabledParams.length) {
    const qs = enabledParams
      .map(([k, v]) => `${encodeURIComponent(resolveVars(k, extraVars).trim())}=${encodeURIComponent(resolveVars(v, extraVars).trim())}`)
      .join('&')
    url = `${resolveVars(base, extraVars)}${base.includes('?') ? '&' : '?'}${qs}${resolveVars(hash, extraVars)}`
  } else {
    url = resolveVars(url, extraVars)
  }
  if (!/^https?:\/\//i.test(url)) url = `https://${url}`

  const headers = src.headers
    .filter(([k, , en]) => en && k.trim())
    .map(([k, v]) => [resolveVars(k, extraVars).trim(), resolveVars(v, extraVars)] as [string, string])

  const bodyType = src.bodyType || 'raw'
  const isForm = bodyType === 'form-data'
  const body = isForm ? null : resolveVars(src.body, extraVars)
  const formData = isForm
    ? src.formFields
        .filter((f) => f.key.trim() || f.value.trim() || f.file_name)
        .map((f) => ({
          ...f,
          key: resolveVars(f.key, extraVars),
          value: resolveVars(f.value, extraVars),
          file_name: f.file_name ? resolveVars(f.file_name, extraVars) : f.file_name,
        }))
    : null

  return {
    method: src.method || 'GET',
    url,
    headers,
    body,
    body_type: bodyType,
    form_data: formData,
    options: src.options ?? settingsToOptions(),
  }
}

function buildSourceFromDom(): PayloadSource | null {
  syncUrlFromParams()
  const url = ($('url') as HTMLInputElement).value.trim()
  if (!url) {
    showToast('请输入请求地址', 'error')
    return null
  }
  const bodyType = ($('body-type') as HTMLSelectElement).value
  return {
    method: ($('method') as HTMLSelectElement).value,
    url,
    headers: kvRowsAll($('headers-rows')),
    params: kvRowsAll($('params-rows')),
    bodyType,
    body: collectEditorBody(),
    formFields: bodyType === 'form-data' ? collectFormFields() : [],
    options: activeTab().options,
  }
}

function buildSourceFromSaved(item: SavedRequest): PayloadSource {
  const bodyType = item.body_type || 'raw'
  let formFields: FormField[] = []
  if (bodyType === 'form-data') {
    try {
      const parsed = JSON.parse(item.body || '[]')
      if (Array.isArray(parsed)) formFields = parsed as FormField[]
    } catch {
      formFields = []
    }
  }
  return {
    method: item.method || 'GET',
    url: item.url || '',
    headers: parseKvRows(item.headers || '[]'),
    params: parseKvRows(item.params || '[]'),
    bodyType,
    body: item.body || '',
    formFields,
  }
}

// ---------- 发送 / 取消 ----------

async function onSend() {
  const tab = activeTab()
  if (tab.mode !== 'http') {
    handleConnAction()
    return
  }
  if (tab.inFlightId != null) {
    const id = tab.inFlightId
    try {
      await api.cancelRequest(id)
      showToast('正在取消请求…', 'info')
    } catch (e) {
      showToast(`取消失败：${String(e)}`, 'error')
    }
    return
  }
  const rawSource = buildSourceFromDom()
  if (!rawSource) return
  rawSource.body = compactJsonBody(rawSource.bodyType, rawSource.body)
  updateActiveTabDraft()
  let payload: SendRequestInput
  try {
    const scripted = await runPreScript(tab.preScript || '', rawSource)
    await applySignConfig(tab.signConfig, scripted.source)
    payload = buildRequestPayload(scripted.source)
    tab.lastRequest = snapshotPayload(payload)
    if (scripted.logs.length) {
      const last = scripted.logs.slice(-3).join(' · ')
      showToast(`脚本输出：${last}`, 'info')
    }
  } catch (e) {
    showToast(`前置脚本错误：${e instanceof Error ? e.message : String(e)}`, 'error')
    return
  }

  const reqId = requestSeq++
  tab.inFlightId = reqId
  tab.response = null
  tab.assertResults = null
  tab.extractSummary = ''
  updateSendButton(tab)
  renderTabBar()
  const statusEl = $('resp-status')
  statusEl.textContent = '发送中…'
  statusEl.className = 'status-badge'
  $('resp-time').textContent = ''
  $('assert-badge').classList.add('hidden')
  $('extract-info').textContent = ''

  try {
    const res = await api.sendRequest({ ...payload, request_id: reqId })
    tab.response = res
    tab.assertResults = evaluateAssertions(tab.assertRules, res)
    tab.extractSummary = runExtractRulesAndCommit(tab.extractRules, res)
    if (tab.id === activeTabId) {
      renderResponse(res)
      renderAssertResults(tab.assertResults, tab.assertRules)
      renderExtractInfo(tab.extractSummary)
      if (tab.assertRules.length && tab.assertResults.some((r) => !r.passed)) {
        const failed = tab.assertResults.filter((r) => !r.passed).length
        showToast(`断言未通过：${failed} / ${tab.assertRules.length} 项失败`, 'error')
      }
    } else if (tab.assertRules.length && tab.assertResults.some((r) => !r.passed)) {
      showToast(`「${deriveTabTitle(tab)}」断言未通过`, 'error')
    }
    // 历史记录是独立链路：发送只刷新历史，不触碰已保存/收藏。
    await refreshHistory()
  } catch (e) {
    const msg = String(e)
    const cancelled = /已取消/.test(msg)
    const failResp: HttpResponse = {
      status: 0,
      status_text: cancelled ? '已取消' : '请求失败',
      headers: [],
      body: cancelled ? '请求已取消' : `请求失败：${msg}`,
      is_binary: false,
      content_type: '',
      body_size: 0,
      duration_ms: 0,
    }
    tab.response = failResp
    tab.assertResults = null
    tab.extractSummary = ''
    if (tab.id === activeTabId) {
      renderResponse(failResp)
      showToast(cancelled ? '请求已取消' : `请求失败：${msg}`, cancelled ? 'info' : 'error')
    } else {
      showToast(cancelled ? `「${deriveTabTitle(tab)}」已取消` : `「${deriveTabTitle(tab)}」请求失败`, cancelled ? 'info' : 'error')
    }
    // 后端已把本次失败/取消请求的入参与错误信息写入历史快照，这里刷新列表以便回看。
    await refreshHistory()
  } finally {
    tab.inFlightId = null
    if (tab.id === activeTabId) updateSendButton(tab)
    renderTabBar()
  }
}type JsonTokType = 'key' | 'string' | 'number' | 'literal' | 'punct' | 'comma' | 'plain'
interface JsonTok {
  type: JsonTokType
  text: string
  start: number
}

function tokenizeJson(text: string): JsonTok[] {
  const tokens: JsonTok[] = []
  let i = 0
  const n = text.length
  const push = (type: JsonTokType, start: number, end: number) => {
    tokens.push({ type, text: text.slice(start, end), start })
  }
  while (i < n) {
    const ch = text[i]
    if (ch === '"') {
      // 字符串：根据后面是否紧跟冒号区分 key 与 value
      let j = i + 1
      while (j < n) {
        if (text[j] === '\\') {
          j += 2
          continue
        }
        if (text[j] === '"') {
          j++
          break
        }
        j++
      }
      let k = j
      while (k < n && /\s/.test(text[k])) k++
      push(text[k] === ':' ? 'key' : 'string', i, j)
      i = j
    } else if (ch === '-' || (ch >= '0' && ch <= '9')) {
      let j = i + 1
      while (j < n && /[0-9eE+\-.]/.test(text[j])) j++
      push('number', i, j)
      i = j
    } else if (text.startsWith('true', i) || text.startsWith('false', i) || text.startsWith('null', i)) {
      const len = text.startsWith('false', i) ? 5 : 4
      push('literal', i, i + len)
      i += len
    } else if (ch === '{' || ch === '}' || ch === '[' || ch === ']') {
      push('punct', i, i + 1)
      i++
    } else if (ch === ',' || ch === ':') {
      push('comma', i, i + 1)
      i++
    } else if (/\s/.test(ch)) {
      let j = i + 1
      while (j < n && /\s/.test(text[j])) j++
      push('plain', i, j)
      i = j
    } else {
      let j = i + 1
      while (j < n && !/["{}\[\],:]/.test(text[j]) && !/\s/.test(text[j])) j++
      push('plain', i, j)
      i = j
    }
  }
  return tokens
}

/**
 * 给 JSON 文本上色（不改变原始空白，适合输入框叠加层），
 * 并为每个大/中括号标记配对的另一半；matched 可指定需要高亮的两个字符位置。
 */
function highlightJson(text: string, matched?: [number, number] | null): string {
  const tokens = tokenizeJson(text)
  const stack: number[] = []
  const pairs = new Map<number, number>()
  tokens.forEach((t, idx) => {
    if (t.type !== 'punct') return
    if (t.text === '{' || t.text === '[') {
      stack.push(idx)
    } else {
      const open = stack.pop()
      if (open !== undefined) {
        const openText = tokens[open].text
        if ((openText === '{' && t.text === '}') || (openText === '[' && t.text === ']')) {
          pairs.set(open, idx)
          pairs.set(idx, open)
        }
      }
    }
  })
  const matchedSet = new Set<number>()
  if (matched) {
    matchedSet.add(matched[0])
    matchedSet.add(matched[1])
  }
  return tokens
    .map((t, idx) => {
      const safe = escapeHtml(t.text)
      if (t.type === 'punct') {
        const m = pairs.get(idx)
        const cls = matchedSet.has(t.start) ? 'json-brace matched' : 'json-brace'
        return `<span class="${cls}" data-pos="${t.start}"${m !== undefined ? ` data-match="${tokens[m].start}"` : ''}>${safe}</span>`
      }
      if (t.type === 'plain') return safe
      return `<span class="json-${t.type}">${safe}</span>`
    })
    .join('')
}

/** 根据光标位置找到包含该位置的大/中括号的配对位置（忽略字符串内部的括号） */
function findMatchingBrace(text: string, pos: number): [number, number] | null {
  const stack: number[] = []
  let inStr = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (inStr) {
      if (c === '\\') {
        i++
        continue
      }
      if (c === '"') inStr = false
      continue
    }
    if (c === '"') {
      inStr = true
      continue
    }
    if (c === '{' || c === '[') {
      stack.push(i)
    } else if (c === '}' || c === ']') {
      const open = stack.pop()
      if (open === undefined) continue
      const openCh = text[open]
      const valid = (openCh === '{' && c === '}') || (openCh === '[' && c === ']')
      if (valid && (open === pos || i === pos)) return [open, i]
    }
  }
  return null
}

function isJsonText(text: string): boolean {
  const t = text.trim()
  if (!t) return false
  try {
    JSON.parse(t)
    return true
  } catch {
    return false
  }
}

/** 刷新请求体输入框的 JSON 高亮叠加层与括号配对 */
function updateBodyHighlight() {
  const input = $('body-input') as HTMLTextAreaElement | null
  const pre = $('body-highlight') as HTMLPreElement | null
  if (!input || !pre) return
  const text = input.value
  const type = ($('body-type') as HTMLSelectElement | null)?.value ?? 'raw'
  const jsonMode = type === 'json' || (!isGraphqlBody(type) && isJsonText(text))
  if (jsonMode) {
    let matched: [number, number] | null = null
    const caret = input.selectionStart ?? 0
    const selEnd = input.selectionEnd ?? 0
    if (caret === selEnd) {
      if (caret > 0 && /[{}[\]]/.test(text[caret - 1])) {
        matched = findMatchingBrace(text, caret - 1)
      } else if (caret < text.length && /[{}[\]]/.test(text[caret])) {
        matched = findMatchingBrace(text, caret)
      }
    }
    pre.innerHTML = highlightJson(text, matched) + (text.endsWith('\n') ? '\n' : '')
  } else {
    pre.textContent = text + (text.endsWith('\n') ? '\n' : '')
  }
  pre.scrollTop = input.scrollTop
  pre.scrollLeft = input.scrollLeft
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(2)} MB`
}

function highlightXmlTag(tag: string): string {
  if (tag.startsWith('<!--')) {
    return `<span class="xml-comment">${escapeHtml(tag)}</span>`
  }
  const m = tag.match(/^(<\/?)([^\s/>]+)([\s\S]*?)(\/?>)$/)
  if (!m) return `<span class="xml-tag">${escapeHtml(tag)}</span>`
  const [, open, name, attrs, close] = m
  const attrHtml = escapeHtml(attrs).replace(
    /([A-Za-z_:][\w:.-]*)(\s*=\s*)(&quot;[\s\S]*?&quot;|&#39;[\s\S]*?&#39;)/g,
    (_all, k: string, eq: string, v: string) =>
      `<span class="xml-attr">${k}</span>${eq}<span class="xml-string">${v}</span>`,
  )
  return `<span class="xml-tag">${escapeHtml(open)}${escapeHtml(name)}</span>${attrHtml}<span class="xml-tag">${escapeHtml(close)}</span>`
}

function highlightXml(text: string): string {
  const re = /<!--[\s\S]*?-->|<\/?[A-Za-z_][^>]*?>|[^<]+/g
  let out = ''
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const token = m[0]
    if (token.startsWith('<')) out += highlightXmlTag(token)
    else out += `<span class="xml-text">${escapeHtml(token)}</span>`
  }
  return out
}

function highlightFormEncoded(text: string): string {
  return text
    .split('&')
    .map((pair) => {
      const i = pair.indexOf('=')
      if (i < 0) return escapeHtml(pair)
      return `<span class="json-key">${escapeHtml(pair.slice(0, i))}</span><span class="json-comma">=</span><span class="json-string">${escapeHtml(pair.slice(i + 1))}</span>`
    })
    .join('<span class="json-comma">&amp;</span>')
}

function base64ToBytes(b64: string): Uint8Array {
  try {
    const bin = atob(b64)
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    return bytes
  } catch {
    return new Uint8Array()
  }
}

function buildHexDump(bytes: Uint8Array, limit = 512): string {
  const lines: string[] = []
  const n = Math.min(bytes.length, limit)
  for (let off = 0; off < n; off += 16) {
    const chunk = bytes.slice(off, Math.min(off + 16, n))
    const hex = Array.from(chunk)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join(' ')
      .padEnd(47, ' ')
    const ascii = Array.from(chunk)
      .map((b) => (b >= 32 && b <= 126 ? String.fromCharCode(b) : '.'))
      .join('')
    lines.push(`${off.toString(16).padStart(8, '0')}  ${hex}  ${ascii}`)
  }
  if (bytes.length > limit) lines.push(`… 仅预览前 ${limit} 字节，共 ${bytes.length} 字节`)
  return lines.join('\n')
}

function extensionForContentType(ct: string): string {
  const lower = ct.toLowerCase()
  const map: Record<string, string> = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/gif': 'gif',
    'image/webp': 'webp',
    'image/svg+xml': 'svg',
    'application/pdf': 'pdf',
    'application/zip': 'zip',
    'application/gzip': 'gz',
    'audio/mpeg': 'mp3',
    'video/mp4': 'mp4',
    'application/octet-stream': 'bin',
  }
  const base = lower.split(';')[0].trim()
  return map[base] ?? 'bin'
}

function renderBinaryResponse(res: HttpResponse) {
  const box = $('resp-binary')
  box.innerHTML = ''
  const bytes = base64ToBytes(res.body)
  const info = document.createElement('div')
  info.className = 'binary-info'
  info.textContent = `二进制响应 · ${res.content_type || '未知类型'} · ${formatBytes(res.body_size)}（${res.body_size} 字节）`
  box.appendChild(info)
  if (res.content_type.toLowerCase().startsWith('image/')) {
    const img = document.createElement('img')
    img.className = 'binary-img'
    img.alt = '响应图片预览'
    img.src = `data:${res.content_type.split(';')[0]};base64,${res.body}`
    box.appendChild(img)
  } else {
    const dump = document.createElement('pre')
    dump.className = 'hex-dump'
    dump.textContent = buildHexDump(bytes)
    box.appendChild(dump)
  }
}

function snapshotPayload(payload: SendRequestInput): LastRequestSnapshot {
  return {
    method: payload.method,
    url: payload.url,
    headers: payload.headers.map(([k, v]) => [k, v] as [string, string]),
    bodyType: payload.body_type || 'raw',
    body: payload.body ?? '',
    formFields: payload.form_data ?? [],
  }
}

function formatResponseTime(res: HttpResponse): string {
  const size = formatBytes(res.body_size)
  const hasSeg =
    typeof res.ttfb_ms === 'number' &&
    typeof res.body_ms === 'number' &&
    res.duration_ms > 0
  if (hasSeg) {
    return `总耗时 ${res.duration_ms} ms · 首字节 ${res.ttfb_ms} ms · 接收体 ${res.body_ms} ms · ${size}`
  }
  return `耗时 ${res.duration_ms} ms · ${size}`
}

function reqEmptyBox(text: string): HTMLElement {
  const div = document.createElement('div')
  div.className = 'req-empty'
  div.textContent = text
  return div
}

function renderRequestBody(snap: LastRequestSnapshot | null) {
  const box = $('resp-request')
  box.innerHTML = ''
  if (!snap) {
    box.appendChild(reqEmptyBox('暂无可展示的请求内容'))
    return
  }
  const line = document.createElement('div')
  line.className = 'req-line'
  const badge = document.createElement('span')
  badge.className = `method-badge m-${snap.method.toLowerCase()}`
  badge.textContent = snap.method
  const urlSpan = document.createElement('span')
  urlSpan.className = 'req-url'
  urlSpan.textContent = snap.url
  line.appendChild(badge)
  line.appendChild(urlSpan)
  box.appendChild(line)

  if (snap.bodyType === 'form-data') {
    if (!snap.formFields.length) {
      box.appendChild(reqEmptyBox('无表单字段'))
      return
    }
    snap.formFields.forEach((f) => {
      const div = document.createElement('div')
      div.className = 'header-line'
      if (f.file_name) {
        div.innerHTML = `<b>${escapeHtml(f.key)}</b>：文件 <span class="req-file">@${escapeHtml(f.file_name)}</span>`
      } else {
        div.innerHTML = `<b>${escapeHtml(f.key)}</b>：${escapeHtml(f.value)}`
      }
      box.appendChild(div)
    })
    return
  }

  if (isGraphqlBody(snap.bodyType)) {
    const { query, varsText } = parseGraphqlBody(snap.body)
    if (query.trim()) {
      const qPre = document.createElement('pre')
      qPre.className = 'resp-body req-body'
      qPre.textContent = query
      box.appendChild(qPre)
    }
    if (varsText.trim()) {
      const vLabel = document.createElement('div')
      vLabel.className = 'graphql-label'
      vLabel.textContent = 'Variables'
      const vPre = document.createElement('pre')
      vPre.className = 'resp-body req-body'
      vPre.innerHTML = highlightJson(varsText)
      box.append(vLabel, vPre)
    }
    if (!query.trim() && !varsText.trim()) box.appendChild(reqEmptyBox('该请求无请求体'))
    return
  }

  if (!snap.body || !snap.body.trim()) {
    box.appendChild(reqEmptyBox('该请求无请求体'))
    return
  }
  const pre = document.createElement('pre')
  pre.className = 'resp-body req-body'
  let pretty = snap.body
  let isJson = false
  if (snap.bodyType === 'json') {
    try {
      pretty = JSON.stringify(JSON.parse(snap.body), null, 2)
      isJson = true
    } catch {
      // 非 JSON
    }
  }
  if (isJson) pre.innerHTML = highlightJson(pretty)
  else pre.textContent = snap.body
  box.appendChild(pre)
}

function renderResponse(res: HttpResponse) {
  const statusEl = $('resp-status')
  const isFailed = res.status === 0
  statusEl.textContent = isFailed ? (res.status_text || '请求失败') : `${res.status} ${res.status_text}`
  statusEl.className = `status-badge ${isFailed ? 'err' : res.status < 300 ? 'ok' : res.status < 500 ? 'warn' : 'err'}`
  ;($('resp-time') as HTMLSpanElement).textContent = formatResponseTime(res)

  const pre = $('resp-body') as HTMLPreElement
  const binaryBox = $('resp-binary')
  const downloadLink = $('download-resp') as HTMLAnchorElement
  lastResponseIsBinary = res.is_binary
  lastBinary = res.is_binary
    ? { base64: res.body, contentType: res.content_type || 'application/octet-stream', size: res.body_size }
    : null

  if (res.is_binary) {
    pre.classList.add('hidden')
    binaryBox.classList.remove('hidden')
    renderBinaryResponse(res)
    downloadLink.classList.remove('hidden')
    downloadLink.download = `response.${extensionForContentType(res.content_type)}`
  } else {
    binaryBox.classList.add('hidden')
    pre.classList.remove('hidden')
    downloadLink.classList.add('hidden')
    let isJson = false
    let pretty = res.body
    try {
      pretty = JSON.stringify(JSON.parse(res.body), null, 2)
      isJson = true
    } catch {
      // 非 JSON
    }
    if (isJson) {
      pre.innerHTML = highlightJson(pretty)
    } else if (res.body.trimStart().startsWith('<')) {
      pre.innerHTML = highlightXml(res.body)
    } else if (res.content_type.toLowerCase().includes('x-www-form-urlencoded') && res.body.includes('=')) {
      pre.innerHTML = highlightFormEncoded(res.body)
    } else {
      pre.textContent = pretty
    }
  }

  const headBox = $('resp-headers')
  headBox.innerHTML = ''
  res.headers.forEach(([k, v]) => {
    const div = document.createElement('div')
    div.className = 'header-line'
    div.innerHTML = `<b>${escapeHtml(k)}</b>: ${escapeHtml(v)}`
    headBox.appendChild(div)
  })
  renderRequestBody(activeTab()?.lastRequest ?? null)
}

function activateResponseTab(tab: 'body' | 'request' | 'headers' | 'asserts') {
  document.querySelectorAll('.response-tabs button').forEach((b) => {
    const el = b as HTMLElement
    el.classList.toggle('active', el.dataset.rtab === tab)
  })
  $('resp-body-wrap').classList.toggle('hidden', tab !== 'body')
  $('resp-request').classList.toggle('hidden', tab !== 'request')
  $('resp-headers').classList.toggle('hidden', tab !== 'headers')
  $('resp-asserts').classList.toggle('hidden', tab !== 'asserts')
}

function resetResponseView(statusText = '未发送') {
  lastResponseIsBinary = false
  lastBinary = null
  const statusEl = $('resp-status')
  statusEl.textContent = statusText
  statusEl.className = 'status-badge'
  ;($('resp-time') as HTMLSpanElement).textContent = ''
  $('download-resp').classList.add('hidden')
  $('resp-body').classList.remove('hidden')
  $('resp-body').innerHTML = ''
  $('resp-binary').classList.add('hidden')
  $('resp-binary').replaceChildren()
  $('resp-headers').replaceChildren()
  $('resp-asserts').replaceChildren()
  renderRequestBody(null)
  $('assert-badge').classList.add('hidden')
  $('extract-info').textContent = ''
  activateResponseTab('body')
}

function renderExtractInfo(summary: string) {
  const el = $('extract-info')
  if (!el) return
  el.textContent = summary || ''
  el.title = summary || ''
}

// ---------- 响应示例 / 历史响应 / 差异对比 ----------

interface DiffLine {
  kind: 'same' | 'add' | 'del'
  text: string
}

function prepareDiffText(text: string): { text: string; isJson: boolean } {
  try {
    const parsed = JSON.parse(text)
    return { text: JSON.stringify(parsed, null, 2), isJson: true }
  } catch {
    return { text, isJson: false }
  }
}

function computeLineDiff(aText: string, bText: string): { rows: DiffLine[]; added: number; removed: number } {
  const a = prepareDiffText(aText).text.replace(/\r\n/g, '\n').split('\n')
  const b = prepareDiffText(bText).text.replace(/\r\n/g, '\n').split('\n')
  const rows: DiffLine[] = []
  let added = 0
  let removed = 0
  // 超大文本不建 LCS 矩阵，退化为公共前后缀 + 中间整块替换
  if (a.length * b.length > 4_000_000) {
    let start = 0
    while (start < a.length && start < b.length && a[start] === b[start]) start++
    let endA = a.length - 1
    let endB = b.length - 1
    while (endA >= start && endB >= start && a[endA] === b[endB]) {
      endA--
      endB--
    }
    for (let i = 0; i < start; i++) rows.push({ kind: 'same', text: a[i] })
    for (let i = start; i <= endA; i++) {
      rows.push({ kind: 'del', text: a[i] })
      removed++
    }
    for (let j = start; j <= endB; j++) {
      rows.push({ kind: 'add', text: b[j] })
      added++
    }
    for (let i = endA + 1; i < a.length; i++) rows.push({ kind: 'same', text: a[i] })
    return { rows, added, removed }
  }
  const n = a.length
  const m = b.length
  const width = m + 1
  const dp = new Uint32Array((n + 1) * width)
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      if (a[i] === b[j]) dp[i * width + j] = dp[(i + 1) * width + j + 1] + 1
      else dp[i * width + j] = Math.max(dp[(i + 1) * width + j], dp[i * width + j + 1])
    }
  }
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      rows.push({ kind: 'same', text: a[i] })
      i++
      j++
    } else if (dp[(i + 1) * width + j] >= dp[i * width + j + 1]) {
      rows.push({ kind: 'del', text: a[i] })
      removed++
      i++
    } else {
      rows.push({ kind: 'add', text: b[j] })
      added++
      j++
    }
  }
  while (i < n) {
    rows.push({ kind: 'del', text: a[i++] })
    removed++
  }
  while (j < m) {
    rows.push({ kind: 'add', text: b[j++] })
    added++
  }
  return { rows, added, removed }
}

function responseBodyForCompare(res: HttpResponse): string | null {
  if (res.is_binary) return null
  return res.body
}

async function resolveDiffSource(value: string): Promise<{ label: string; text: string; isJson: boolean }> {
  if (value === 'current') {
    const res = activeTab().response
    if (!res) throw new Error('当前标签还没有响应内容')
    const text = responseBodyForCompare(res)
    if (text == null) throw new Error('二进制响应不支持差异对比')
    return { label: '当前响应', text, isJson: prepareDiffText(text).isJson }
  }
  if (value.startsWith('example:')) {
    const id = Number(value.slice('example:'.length))
    const ex = examples.items.find((e) => e.id === id)
    if (!ex) throw new Error('响应示例不存在或已被删除')
    if (ex.is_binary) throw new Error('二进制示例不支持差异对比')
    return { label: `示例「${ex.name}」`, text: ex.body, isJson: prepareDiffText(ex.body).isJson }
  }
  if (value.startsWith('history:')) {
    const id = Number(value.slice('history:'.length))
    const hr = await api.getHistoryResponse(id)
    if (!hr) throw new Error('该历史记录没有保存响应内容')
    if (hr.is_binary) throw new Error('二进制历史响应不支持差异对比')
    return { label: `历史 #${id}`, text: hr.body, isJson: prepareDiffText(hr.body).isJson }
  }
  throw new Error('未知的对比来源')
}

function compactDiffUrl(url: string): string {
  const cleaned = url.split('?')[0]
  if (cleaned.length <= 22) return cleaned
  return `${cleaned.slice(0, 21)}…`
}

function buildDiffSourceOptions(select: HTMLSelectElement, selected: string) {
  select.innerHTML = ''
  const addOption = (parent: HTMLElement, value: string, label: string, title: string = label) => {
    const opt = document.createElement('option')
    opt.value = value
    opt.textContent = label
    opt.title = title
    parent.appendChild(opt)
  }
  addOption(select, 'current', '当前响应', '当前响应')
  if (examples.items.length) {
    const group = document.createElement('optgroup')
    group.label = '响应示例'
    examples.items.forEach((ex) => {
      const label = `${ex.name} · ${ex.status} ${ex.status_text}`.trim()
      const title = `${ex.name} · ${ex.method} ${ex.url} · ${ex.status} ${ex.status_text}`.trim()
      addOption(group, `example:${ex.id}`, label, title)
    })
    select.appendChild(group)
  }
  const recentHistory = history.items.slice(0, 60)
  if (recentHistory.length) {
    const group = document.createElement('optgroup')
    group.label = '历史记录'
    recentHistory.forEach((item) => {
      const shortLabel = `#${item.id} ${item.method} ${compactDiffUrl(item.url)} · ${item.status_code ?? '-'}`
      const fullLabel = `#${item.id} ${item.method} ${item.url} · ${item.status_code ?? '-'} · ${fmtTime(item.created_at)}`
      addOption(group, `history:${item.id}`, shortLabel.length > 48 ? `${shortLabel.slice(0, 47)}…` : shortLabel, fullLabel)
    })
    select.appendChild(group)
  }
  const hasSelected = Array.from(select.options).some((o) => o.value === selected)
  select.value = hasSelected ? selected : select.options[0]?.value ?? 'current'
  const syncSelectedTitle = () => {
    const opt = select.options[select.selectedIndex]
    select.title = opt?.title ?? ''
  }
  select.removeEventListener('change', syncSelectedTitle)
  select.addEventListener('change', syncSelectedTitle)
  syncSelectedTitle()
}

function openDiffModal(presetLeft = 'current', presetRight = ''): void {
  openModal({
    title: '响应差异对比',
    wide: true,
    build: (body) => {
      const hint = document.createElement('div')
      hint.className = 'modal-hint'
      hint.textContent = '选择左右两侧的内容进行对比；JSON 会先格式化再按行比较，新增行显示为绿色，删除行显示为红色。'
      const controls = document.createElement('div')
      controls.className = 'diff-controls'
      const leftSel = document.createElement('select')
      leftSel.className = 'modal-select'
      leftSel.id = 'diff-left'
      const rightSel = document.createElement('select')
      rightSel.className = 'modal-select'
      rightSel.id = 'diff-right'
      buildDiffSourceOptions(leftSel, presetLeft)
      const rightDefault =
        presetRight ||
        (examples.items.length ? `example:${examples.items[0].id}` : history.items.length > 1 ? `history:${history.items[1].id}` : 'current')
      buildDiffSourceOptions(rightSel, rightDefault)
      const swapBtn = makeBtn('⇄ 交换', 'btn-default modal-btn-small', () => {
        const tmp = leftSel.value
        leftSel.value = rightSel.value
        rightSel.value = tmp
      })
      const compareBtn = makeBtn('开始对比', 'btn-primary modal-btn-small', () => void runCompare())
      const actionGroup = document.createElement('div')
      actionGroup.className = 'diff-actions'
      actionGroup.append(swapBtn, compareBtn)
      controls.append(makeLabeled('左侧（A）', leftSel), makeLabeled('右侧（B）', rightSel), actionGroup)
      const summary = document.createElement('div')
      summary.className = 'diff-summary'
      const view = document.createElement('div')
      view.className = 'diff-view'
      view.id = 'diff-view'
      const empty = document.createElement('div')
      empty.className = 'batch-empty'
      empty.textContent = '点击「开始对比」查看两侧差异'
      view.append(empty)

      const runCompare = async () => {
        compareBtn.disabled = true
        const original = compareBtn.textContent
        compareBtn.textContent = '对比中…'
        try {
          const [left, right] = await Promise.all([resolveDiffSource(leftSel.value), resolveDiffSource(rightSel.value)])
          const { rows, added, removed } = computeLineDiff(left.text, right.text)
          summary.textContent = `A：${left.label}${left.isJson ? '（JSON）' : '（文本）'} ↔ B：${right.label}${right.isJson ? '（JSON）' : '（文本）'} · 新增 ${added} 行 · 删除 ${removed} 行${added === 0 && removed === 0 ? ' · 两侧完全一致' : ''}`
          summary.className = `diff-summary${added === 0 && removed === 0 ? ' same' : ''}`
          view.innerHTML = ''
          if (!rows.length) {
            const emptyRow = document.createElement('div')
            emptyRow.className = 'batch-empty'
            emptyRow.textContent = '两侧内容均为空'
            view.append(emptyRow)
          } else {
            rows.forEach((row) => {
              const line = document.createElement('div')
              line.className = `diff-line diff-${row.kind}`
              const mark = document.createElement('span')
              mark.className = 'diff-mark'
              mark.textContent = row.kind === 'add' ? '+' : row.kind === 'del' ? '−' : ' '
              const text = document.createElement('span')
              text.className = 'diff-text'
              text.textContent = row.text || ' '
              line.append(mark, text)
              view.append(line)
            })
          }
        } catch (e) {
          summary.className = 'diff-summary err'
          summary.textContent = `对比失败：${e instanceof Error ? e.message : String(e)}`
          view.innerHTML = ''
        } finally {
          compareBtn.disabled = false
          compareBtn.textContent = original
        }
      }
      body.append(hint, controls, summary, view)
    },
    footer: (close) => [makeBtn('关闭', 'btn-default', () => close())],
  })
}

function applyExampleToPreview(ex: ResponseExample) {
  const tab = activeTab()
  if (tab.inFlightId != null) {
    showToast('当前标签有请求进行中，请等待完成后再查看示例', 'error')
    return false
  }
  const res: HttpResponse = {
    status: ex.status,
    status_text: ex.status_text,
    headers: ex.headers || [],
    body: ex.body,
    is_binary: ex.is_binary,
    content_type: ex.content_type,
    body_size: ex.body_size,
    duration_ms: ex.duration_ms,
  }
  tab.response = res
  tab.lastRequest = null
  tab.assertResults = null
  tab.extractSummary = ''
  renderResponse(res)
  renderAssertResults(null, tab.assertRules)
  renderExtractInfo('')
  renderAssertBadge(null)
  showToast(`已在响应区查看示例「${ex.name}」`, 'success')
  return true
}

async function onSaveExample() {
  const tab = activeTab()
  const res = tab.response
  if (!res || tab.inFlightId != null) {
    showToast('请先发送请求并拿到响应，再保存为示例', 'error')
    return
  }
  const title = deriveTabTitle(tab)
  const defaultName = `${title} · ${res.status}`.slice(0, 80)
  const name = await promptModal('保存响应示例', '示例名称', defaultName, '例如：登录成功响应')
  if (!name) return
  try {
    await api.saveExample({
      name,
      method: tab.method,
      url: tab.url,
      status: res.status,
      status_text: res.status_text,
      duration_ms: res.duration_ms,
      headers: res.headers,
      body: res.is_binary ? '' : res.body,
      is_binary: res.is_binary,
      content_type: res.content_type,
      body_size: res.body_size,
    })
    await refreshExamples()
    showToast(`已保存响应示例「${name}」`, 'success')
  } catch (e) {
    showToast(`保存示例失败：${e instanceof Error ? e.message : String(e)}`, 'error')
  }
}

async function openExamplesModal() {
  await refreshExamples()
  const container = document.createElement('div')
  let closeFn: () => void = () => undefined
  const renderList = () => {
    container.innerHTML = ''
    if (!examples.items.length) {
      const empty = document.createElement('div')
      empty.className = 'batch-empty'
      empty.textContent = '还没有响应示例。发送请求后，点击响应区的「存为示例」即可保存。'
      container.append(empty)
      return
    }
    examples.items.forEach((ex) => {
      const card = document.createElement('div')
      card.className = 'example-card'
      const head = document.createElement('div')
      head.className = 'example-head'
      const badge = document.createElement('span')
      badge.className = `method-badge ${methodBadge(ex.method)}`
      badge.textContent = ex.method
      const status = document.createElement('span')
      const statusTone = ex.status < 300 ? 'ok' : ex.status < 500 ? 'warn' : 'err'
      status.className = `status-badge example-status ${statusTone}`
      status.textContent = `${ex.status} ${ex.status_text}`.trim()
      const name = document.createElement('span')
      name.className = 'example-name'
      name.textContent = ex.name
      head.append(badge, status, name)
      const url = document.createElement('div')
      url.className = 'example-url'
      url.textContent = ex.url
      url.title = ex.url
      const meta = document.createElement('div')
      meta.className = 'example-meta'
      meta.textContent = `${ex.method} · ${ex.duration_ms} ms · ${formatBytes(ex.body_size)} · ${fmtTime(ex.created_at)}`
      const actions = document.createElement('div')
      actions.className = 'example-actions'
      const viewBtn = makeBtn('查看响应', 'btn-chip', () => {
        const ok = applyExampleToPreview(ex)
        if (ok) closeFn()
      })
      const diffBtn = makeBtn('与当前响应对比', 'btn-chip', () => {
        closeFn()
        openDiffModal('current', `example:${ex.id}`)
      })
      const delBtn = makeBtn('删除', 'btn-chip btn-chip-danger', () => {
        if (!ex || !examples.items.some((e) => e.id === ex.id)) return
        void (async () => {
          const ok = await confirmModal('删除响应示例', `确定删除响应示例「${ex.name}」吗？删除后无法恢复。`, '删除')
          if (!ok) {
            void openExamplesModal()
            return
          }
          try {
            await api.deleteExample(ex.id)
            await refreshExamples()
            showToast('已删除响应示例', 'success')
            void openExamplesModal()
          } catch (e) {
            showToast(`删除失败：${e instanceof Error ? e.message : String(e)}`, 'error')
            void openExamplesModal()
          }
        })()
      })
      actions.append(viewBtn, diffBtn, delBtn)
      card.append(head, url, meta, actions)
      container.append(card)
    })
  }
  renderList()
  closeFn = openModal({
    title: '响应示例库',
    wide: true,
    build: (body) => {
      const hint = document.createElement('div')
      hint.className = 'modal-hint'
      hint.textContent = '响应示例保存在本地数据库中，可用于留档典型响应、查看历史返回，或与当前响应做差异对比。'
      body.append(hint, container)
    },
    footer: (close) => [makeBtn('关闭', 'btn-default', () => close())],
  })
}

// ---------- 断言 ----------

const ASSERT_TYPE_META: Record<AssertType, { label: string; targetPlaceholder: string; targetLabel: string }> = {
  status: { label: '状态码', targetPlaceholder: '', targetLabel: '' },
  json: { label: 'JSON 字段', targetPlaceholder: '路径，如 data.token 或 items[0].id', targetLabel: 'JSON 路径' },
  header: { label: '响应头', targetPlaceholder: '响应头名称，如 content-type', targetLabel: '响应头' },
  contains: { label: '响应体包含', targetPlaceholder: '', targetLabel: '' },
  regex: { label: '响应体正则', targetPlaceholder: '', targetLabel: '' },
  time: { label: '响应时间', targetPlaceholder: '', targetLabel: '' },
}

function assertOps(type: AssertType): Array<[string, string]> {
  switch (type) {
    case 'status':
      return [['eq', '等于'], ['ne', '不等于'], ['lt', '小于'], ['gt', '大于'], ['le', '小于等于'], ['ge', '大于等于'], ['success', '2xx 成功']]
    case 'json':
      return [['eq', '等于'], ['ne', '不等于'], ['contains', '包含'], ['exists', '存在'], ['type', '类型为'], ['length', '数组长度'], ['gt', '大于'], ['lt', '小于']]
    case 'header':
      return [['eq', '等于'], ['ne', '不等于'], ['contains', '包含'], ['exists', '存在']]
    case 'contains':
      return [['contains', '包含'], ['empty', '为空']]
    case 'regex':
      return [['matches', '匹配']]
    case 'time':
      return [['lt', '小于'], ['le', '小于等于'], ['gt', '大于'], ['ge', '大于等于']]
  }
}

function assertNeedsTarget(type: AssertType): boolean {
  return type === 'json' || type === 'header'
}

function assertNeedsOp(type: AssertType): boolean {
  return type !== 'regex'
}

function assertExpectedPlaceholder(type: AssertType, op: string): string {
  if (op === 'exists' || op === 'success' || op === 'empty') return '无需填写'
  if (op === 'type') return '类型：string / number / boolean / array / object / null'
  if (op === 'length') return '期望数组长度（数字）'
  switch (type) {
    case 'status': return '如 200'
    case 'json': return '期望值（如 abc 或 123）'
    case 'header': return '期望值'
    case 'contains': return '要包含的文本'
    case 'regex': return '正则，如 /token":"[^"]+/ 或 token=([a-z0-9]+)'
    case 'time': return '毫秒数，如 500'
  }
}

function parseAssertRules(raw?: string): AssertRule[] {
  try {
    const parsed = JSON.parse(raw || '[]')
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter((r: any) => r && typeof r.type === 'string' && r.type in ASSERT_TYPE_META)
      .map((r: any) => {
        const type = r.type as AssertType
        const ops = assertOps(type)
        const op = ops.some(([v]) => v === r.op) ? String(r.op) : ops[0][0]
        return {
          type,
          target: String(r.target ?? ''),
          op,
          expected: String(r.expected ?? ''),
        }
      })
  } catch {
    return []
  }
}

function updateAssertRowUi(row: HTMLElement) {
  const typeSel = row.querySelector<HTMLSelectElement>('select.assert-type')!
  const targetInput = row.querySelector<HTMLInputElement>('input.assert-target')!
  const opSel = row.querySelector<HTMLSelectElement>('select.assert-op')!
  const expInput = row.querySelector<HTMLInputElement>('input.assert-expected')!
  const type = typeSel.value as AssertType
  const meta = ASSERT_TYPE_META[type]
  const prevOp = opSel.value
  opSel.innerHTML = ''
  assertOps(type).forEach(([v, label]) => {
    const opt = document.createElement('option')
    opt.value = v
    opt.textContent = label
    opSel.appendChild(opt)
  })
  const ops = assertOps(type)
  opSel.value = ops.some(([v]) => v === prevOp) ? prevOp : ops[0][0]
  const needsTarget = assertNeedsTarget(type)
  targetInput.classList.toggle('hidden', !needsTarget)
  targetInput.placeholder = meta.targetPlaceholder
  targetInput.title = meta.targetLabel
  opSel.classList.toggle('hidden', !assertNeedsOp(type))
  const op = opSel.value
  const noExpected = op === 'exists' || op === 'success' || op === 'empty'
  expInput.placeholder = assertExpectedPlaceholder(type, op)
  expInput.disabled = noExpected
  if (noExpected) expInput.value = ''
}

function addAssertRow(rule?: AssertRule) {
  const list = $('assert-rows')
  const row = document.createElement('div')
  row.className = 'assert-row'
  const typeSel = document.createElement('select')
  typeSel.className = 'modal-select assert-select assert-type'
  ;(Object.keys(ASSERT_TYPE_META) as AssertType[]).forEach((t) => {
    const opt = document.createElement('option')
    opt.value = t
    opt.textContent = ASSERT_TYPE_META[t].label
    typeSel.appendChild(opt)
  })
  const targetInput = document.createElement('input')
  targetInput.className = 'assert-target'
  const opSel = document.createElement('select')
  opSel.className = 'modal-select assert-select assert-op'
  const expInput = document.createElement('input')
  expInput.className = 'assert-expected'
  const del = document.createElement('button')
  del.className = 'btn-del'
  del.type = 'button'
  del.textContent = '×'
  del.title = '删除这条断言'
  del.addEventListener('click', async () => {
    if (!(await confirmModal('删除断言', '确定删除这条断言吗？'))) return
    row.remove()
    updateActiveTabDraft()
  })
  typeSel.addEventListener('change', () => {
    updateAssertRowUi(row)
    updateActiveTabDraft()
  })
  opSel.addEventListener('change', () => {
    updateAssertRowUi(row)
    updateActiveTabDraft()
  })
  targetInput.addEventListener('input', updateActiveTabDraft)
  expInput.addEventListener('input', updateActiveTabDraft)
  row.append(typeSel, targetInput, opSel, expInput, del)
  if (rule) {
    typeSel.value = rule.type
    targetInput.value = rule.target || ''
    updateAssertRowUi(row)
    opSel.value = rule.op || opSel.value
    updateAssertRowUi(row)
    expInput.value = rule.expected || ''
  } else {
    updateAssertRowUi(row)
  }
  list.appendChild(row)
}

function renderAssertRows(rules: AssertRule[]) {
  const list = $('assert-rows')
  list.innerHTML = ''
  rules.forEach((r) => addAssertRow(r))
}

function collectAssertRules(): AssertRule[] {
  const list = $('assert-rows')
  if (!list) return []
  const rules: AssertRule[] = []
  list.querySelectorAll<HTMLElement>('.assert-row').forEach((row) => {
    const type = (row.querySelector<HTMLSelectElement>('select.assert-type')?.value || 'status') as AssertType
    const target = row.querySelector<HTMLInputElement>('input.assert-target')?.value.trim() || ''
    const op = row.querySelector<HTMLSelectElement>('select.assert-op')?.value || assertOps(type)[0][0]
    const expected = row.querySelector<HTMLInputElement>('input.assert-expected')?.value ?? ''
    const noExpected = op === 'exists' || op === 'success' || op === 'empty'
    if (assertNeedsTarget(type) && !target) return
    if (!noExpected && !expected.trim()) return
    rules.push({ type, target, op, expected: expected.trim() })
  })
  return rules
}

function extractJsonPath(data: unknown, path: string): { found: boolean; value: unknown } {
  const raw = path.trim()
  if (!raw || raw === '$') return { found: true, value: data }
  let p = raw
  if (p.startsWith('$')) p = p.slice(1)
  if (p.startsWith('.')) p = p.slice(1)
  p = p
    .replace(/\[(\d+)\]/g, '.$1')
    .replace(/\['([^']+)'\]/g, '.$1')
    .replace(/\["([^"]+)"\]/g, '.$1')
  const tokens = p.split('.').filter(Boolean)
  let cur: any = data
  for (const tok of tokens) {
    if (cur === null || cur === undefined) return { found: false, value: undefined }
    if (Array.isArray(cur)) {
      if (tok === 'length') {
        cur = cur.length
        continue
      }
      const idx = Number(tok)
      if (!Number.isInteger(idx) || idx < 0 || idx >= cur.length) return { found: false, value: undefined }
      cur = cur[idx]
    } else if (typeof cur === 'object') {
      if (!(tok in cur)) return { found: false, value: undefined }
      cur = cur[tok]
    } else {
      return { found: false, value: undefined }
    }
  }
  return { found: true, value: cur }
}

function stringifyActual(v: unknown): string {
  if (v === null) return 'null'
  if (v === undefined) return 'undefined'
  if (typeof v === 'string') return v
  if (typeof v === 'object') return JSON.stringify(v)
  return String(v)
}

/** 推断 JSON 值的类型名，用于「类型为」断言。 */
function jsonValueType(v: unknown): string {
  if (v === null) return 'null'
  if (Array.isArray(v)) return 'array'
  return typeof v
}

function valuesEqual(actual: unknown, expected: string): boolean {
  if (actual === null || actual === undefined) return expected === stringifyActual(actual)
  if (typeof actual === 'number') {
    const n = Number(expected.trim())
    return !Number.isNaN(n) && actual === n
  }
  if (typeof actual === 'boolean') {
    return String(actual) === expected.trim().toLowerCase()
  }
  if (typeof actual === 'object') {
    return JSON.stringify(actual) === expected.trim()
  }
  return String(actual) === expected
}

function compareNumbers(actual: number, op: string, expected: number): boolean {
  switch (op) {
    case 'eq': return actual === expected
    case 'ne': return actual !== expected
    case 'lt': return actual < expected
    case 'gt': return actual > expected
    case 'le': return actual <= expected
    case 'ge': return actual >= expected
    default: return false
  }
}

function assertRuleText(rule: AssertRule): string {
  const meta = ASSERT_TYPE_META[rule.type]
  const opLabel = assertOps(rule.type).find(([v]) => v === rule.op)?.[1] ?? rule.op
  let target = ''
  if (rule.type === 'json') target = ` ${rule.target}`
  else if (rule.type === 'header') target = ` ${rule.target}`
  if (rule.op === 'exists') return `${meta.label}${target} 存在`
  if (rule.op === 'success') return '状态码为 2xx 成功'
  if (rule.op === 'empty') return '响应体为空'
  let expected = `「${rule.expected}」`
  if (rule.type === 'time') expected = `${rule.expected} ms`
  return `${meta.label}${target} ${opLabel} ${expected}`
}

function evaluateAssertions(rules: AssertRule[], res: HttpResponse): AssertResult[] {
  return rules.map((rule) => {
    const opLabel = assertOps(rule.type).find(([v]) => v === rule.op)?.[1] ?? rule.op
    const text = assertRuleText(rule)
    let passed = false
    let actual = ''
    let message = ''
    switch (rule.type) {
      case 'status': {
        actual = String(res.status)
        if (rule.op === 'success') {
          passed = res.status >= 200 && res.status < 300
          if (!passed) message = `状态码不在 2xx 范围，实际 ${res.status}`
          break
        }
        const exp = Number(rule.expected)
        if (rule.expected.trim() === '' || Number.isNaN(exp)) {
          message = '期望状态码不是数字'
        } else {
          passed = compareNumbers(res.status, rule.op, exp)
          if (!passed) message = `期望${opLabel} ${rule.expected}，实际 ${res.status}`
        }
        break
      }
      case 'json': {
        if (res.is_binary) {
          message = '响应是二进制内容，无法按 JSON 解析'
          actual = '(二进制)'
          break
        }
        let data: unknown
        try {
          data = JSON.parse(res.body)
        } catch {
          message = '响应体不是合法 JSON'
          actual = '(非 JSON)'
          break
        }
        const hit = extractJsonPath(data, rule.target)
        if (!hit.found) {
          actual = '(未找到)'
          if (rule.op === 'exists') {
            passed = false
            message = `JSON 路径 ${rule.target} 不存在`
          } else {
            message = `JSON 路径 ${rule.target} 未匹配`
          }
          break
        }
        actual = stringifyActual(hit.value)
        if (rule.op === 'exists') {
          passed = hit.value !== undefined && hit.value !== null
          if (!passed) message = '字段值为 null'
        } else if (rule.op === 'type') {
          const t = jsonValueType(hit.value)
          passed = t === rule.expected.trim().toLowerCase()
          if (!passed) message = `期望类型为 ${rule.expected}，实际 ${t}`
        } else if (rule.op === 'length') {
          if (!Array.isArray(hit.value)) {
            passed = false
            message = '目标字段不是数组，无法取长度'
          } else {
            const exp = Number(rule.expected)
            if (Number.isNaN(exp)) {
              passed = false
              message = '期望长度不是数字'
            } else {
              passed = hit.value.length === exp
              if (!passed) message = `期望数组长度 ${rule.expected}，实际 ${hit.value.length}`
            }
          }
        } else if (rule.op === 'contains') {
          passed = actual.includes(rule.expected)
          if (!passed) message = `实际值不包含「${rule.expected}」`
        } else if (rule.op === 'gt' || rule.op === 'lt') {
          const a = Number(hit.value)
          const e = Number(rule.expected)
          if (Number.isNaN(a) || Number.isNaN(e)) {
            passed = false
            message = '大于/小于比较要求两边都是数字'
          } else {
            passed = rule.op === 'gt' ? a > e : a < e
          }
        } else if (rule.op === 'eq') {
          passed = valuesEqual(hit.value, rule.expected)
        } else if (rule.op === 'ne') {
          passed = !valuesEqual(hit.value, rule.expected)
        }
        break
      }
      case 'header': {
        const target = rule.target.trim().toLowerCase()
        const hit = res.headers.find(([k]) => k.toLowerCase() === target)
        if (!hit) {
          actual = '(不存在)'
          if (rule.op === 'exists') passed = false
          else if (rule.op === 'ne') passed = true
          message = `响应头没有 ${rule.target}`
          break
        }
        actual = hit[1]
        if (rule.op === 'exists') passed = true
        else if (rule.op === 'eq') {
          passed = hit[1] === rule.expected
          if (!passed) message = `响应头值不等于「${rule.expected}」`
        } else if (rule.op === 'ne') {
          passed = hit[1] !== rule.expected
          if (!passed) message = `响应头值等于「${rule.expected}」`
        } else if (rule.op === 'contains') {
          passed = hit[1].includes(rule.expected)
          if (!passed) message = `响应头值不包含「${rule.expected}」`
        }
        break
      }
      case 'contains': {
        if (res.is_binary) {
          actual = '(二进制)'
          message = '响应是二进制内容'
          break
        }
        if (rule.op === 'empty') {
          passed = res.body.trim() === ''
          actual = res.body.trim() === '' ? '为空' : '非空'
          if (!passed) message = '响应体不为空'
          break
        }
        passed = res.body.includes(rule.expected)
        actual = passed ? '包含' : '不包含'
        if (!passed) message = `响应体未包含「${rule.expected}」`
        break
      }
      case 'regex': {
        if (res.is_binary) {
          actual = '(二进制)'
          message = '响应是二进制内容'
          break
        }
        try {
          let re: RegExp
          const m = rule.expected.match(/^\/([\s\S]*)\/([a-z]*)$/i)
          if (m) re = new RegExp(m[1], m[2])
          else re = new RegExp(rule.expected)
          passed = re.test(res.body)
          actual = passed ? '匹配成功' : '未匹配'
          if (!passed) message = '响应体未匹配该正则'
        } catch (e) {
          message = `正则表达式无效：${String(e)}`
          actual = '(正则错误)'
        }
        break
      }
      case 'time': {
        actual = `${res.duration_ms} ms`
        const exp = Number(rule.expected)
        if (rule.expected.trim() === '' || Number.isNaN(exp)) {
          message = '期望耗时不是数字'
        } else {
          passed = compareNumbers(res.duration_ms, rule.op, exp)
          if (!passed) message = `期望${opLabel} ${rule.expected} ms，实际 ${res.duration_ms} ms`
        }
        break
      }
    }
    return { rule, passed, actual, message: passed ? '' : message || `断言未通过：${text}` }
  })
}

function renderAssertBadge(results: AssertResult[] | null) {
  const badge = $('assert-badge')
  if (!badge) return
  if (!results || !results.length) {
    badge.classList.add('hidden')
    return
  }
  const passed = results.filter((r) => r.passed).length
  badge.textContent = `断言 ${passed}/${results.length} 通过`
  badge.className = `assert-badge ${passed === results.length ? 'ok' : 'err'}`
}

function renderAssertResults(results: AssertResult[] | null, rules: AssertRule[]) {
  renderAssertBadge(results)
  const box = $('resp-asserts')
  if (!box) return
  box.innerHTML = ''
  if (!rules.length) {
    const empty = document.createElement('div')
    empty.className = 'assert-empty'
    empty.textContent = '当前请求还没有配置断言。切换到编辑器「断言」标签页即可添加状态码、JSON 字段、响应头、响应时间等校验。'
    box.appendChild(empty)
    return
  }
  if (!results) {
    const empty = document.createElement('div')
    empty.className = 'assert-empty'
    empty.textContent = '发送请求后在这里显示每条断言的校验结果。'
    box.appendChild(empty)
    return
  }
  results.forEach((r) => {
    const row = document.createElement('div')
    row.className = `assert-result ${r.passed ? 'pass' : 'fail'}`
    const icon = document.createElement('span')
    icon.className = 'assert-icon'
    icon.textContent = r.passed ? '✓' : '✗'
    const info = document.createElement('div')
    info.className = 'assert-info'
    const title = document.createElement('div')
    title.className = 'assert-rule-text'
    title.textContent = assertRuleText(r.rule)
    const detail = document.createElement('div')
    detail.className = 'assert-detail'
    detail.textContent = r.passed ? `实际：${r.actual}` : `${r.message}（实际：${r.actual}）`
    info.append(title, detail)
    row.append(icon, info)
    box.appendChild(row)
  })
}

// ---------- 响应变量提取 ----------

function parseExtractRules(raw?: string): ExtractRule[] {
  try {
    const parsed = JSON.parse(raw || '[]')
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter((r: any) => r && typeof r.name === 'string')
      .map((r: any) => ({
        name: String(r.name),
        type: (['json', 'regex', 'header', 'status', 'body'].includes(r.type) ? r.type : 'json') as ExtractType,
        expr: String(r.expr ?? ''),
      }))
  } catch {
    return []
  }
}

function runExtractRule(
  rule: ExtractRule,
  res: HttpResponse,
): { ok: true; value: string } | { ok: false; error: string } {
  const expr = rule.expr.trim()
  switch (rule.type) {
    case 'json': {
      if (res.is_binary) return { ok: false, error: '响应是二进制内容' }
      if (!expr) return { ok: false, error: '未填写 JSON 路径' }
      let data: unknown
      try {
        data = JSON.parse(res.body)
      } catch {
        return { ok: false, error: '响应体不是合法 JSON' }
      }
      const hit = extractJsonPath(data, expr)
      if (!hit.found) return { ok: false, error: 'JSON 路径未匹配' }
      if (hit.value === undefined) return { ok: false, error: '值为 undefined' }
      return { ok: true, value: stringifyActual(hit.value) }
    }
    case 'regex': {
      if (res.is_binary) return { ok: false, error: '响应是二进制内容' }
      if (!expr) return { ok: false, error: '未填写正则表达式' }
      try {
        let pattern = expr
        let group = 1
        const gm = expr.match(/^([\s\S]*?)#(\d+)$/)
        if (gm) {
          pattern = gm[1].trim()
          group = Number(gm[2])
        }
        let re: RegExp
        const m = pattern.match(/^\/([\s\S]*)\/([a-z]*)$/i)
        if (m) re = new RegExp(m[1], m[2])
        else re = new RegExp(pattern)
        const hit = re.exec(res.body)
        if (!hit) return { ok: false, error: '正则未匹配' }
        if (group < 0 || group >= hit.length) return { ok: false, error: `捕获组 ${group} 不存在` }
        return { ok: true, value: hit[group] !== undefined ? hit[group] : hit[0] }
      } catch (e) {
        return { ok: false, error: `正则表达式无效：${String(e)}` }
      }
    }
    case 'header': {
      if (!expr) return { ok: false, error: '未填写响应头名称' }
      const target = expr.toLowerCase()
      const hit = res.headers.find(([k]) => k.toLowerCase() === target)
      if (!hit) return { ok: false, error: `响应头 ${expr} 不存在` }
      return { ok: true, value: hit[1] }
    }
    case 'status':
      return { ok: true, value: String(res.status) }
    case 'body':
      if (res.is_binary) return { ok: false, error: '响应是二进制内容' }
      return { ok: true, value: res.body }
  }
}

function runExtractRulesAndCommit(rules: ExtractRule[], res: HttpResponse, notify = false): string {
  const valid = rules.filter((r) => r.name.trim())
  if (!valid.length) return ''
  const okNames: string[] = []
  const failed: string[] = []
  valid.forEach((rule) => {
    const result = runExtractRule(rule, res)
    if (result.ok) {
      setActiveEnvVar(rule.name.trim(), result.value)
      okNames.push(rule.name.trim())
    } else {
      failed.push(`${rule.name.trim()}（${result.error}）`)
    }
  })
  let summary = ''
  if (okNames.length && failed.length) summary = `已提取 ${okNames.join('、')}；失败 ${failed.join('、')}`
  else if (okNames.length) summary = `已提取变量：${okNames.join('、')}`
  else summary = `提取失败：${failed.join('、')}`
  if (notify) {
    if (failed.length) showToast(`变量提取失败：${failed.join('、')}`, 'error')
    else showToast(`已写入变量：${okNames.join('、')}`, 'success')
  }
  return summary
}function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] ?? c))
}

// ---------- 轻提示 / 剪贴板 ----------

let toastTimer: number | undefined

function showToast(message: string, kind: 'info' | 'success' | 'error' = 'info') {
  const el = $('toast')
  el.textContent = message
  el.className = kind === 'info' ? 'toast show' : `toast show ${kind}`
  if (toastTimer) window.clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => {
    el.className = 'toast'
  }, 2200)
}

/** 发送/签名前规范化 JSON body：合法 JSON 紧凑化为单行（去掉换行与美化空格）；非法 JSON 或非 JSON 类型保持原文。规避服务端按 readLine 读 body 丢换行导致的验签不一致。 */
function compactJsonBody(bodyType: string, body: string): string {
  if (!body) return body
  if (bodyType !== 'json') return body
  try {
    return JSON.stringify(JSON.parse(body))
  } catch {
    return body
  }
}

function isGraphqlBody(type: string): boolean {
  return type === 'graphql'
}

/** 把 GraphQL 的 query 与 variables 文本封装为标准 GraphQL 请求体 JSON */
function buildGraphqlBody(query: string, varsText: string): string {
  const obj: Record<string, unknown> = { query }
  const varsTrim = varsText.trim()
  if (varsTrim) {
    try {
      obj.variables = JSON.parse(varsTrim)
    } catch {
      // variables 非法 JSON 时不强行放入，避免破坏请求体结构
    }
  }
  return JSON.stringify(obj)
}

/** 从封装 JSON 解析回 query 与 variables 文本（容错兼容旧的纯文本 body） */
function parseGraphqlBody(body: string): { query: string; varsText: string } {
  const text = (body || '').trim()
  if (!text) return { query: '', varsText: '' }
  try {
    const parsed = JSON.parse(text)
    if (parsed && typeof parsed === 'object' && typeof parsed.query === 'string') {
      const vars = parsed.variables
      return {
        query: parsed.query,
        varsText: vars === undefined || vars === null ? '' : JSON.stringify(vars, null, 2),
      }
    }
  } catch {
    // 非 JSON 视为纯 query
  }
  return { query: body || '', varsText: '' }
}

/** 采集当前编辑器 body：GraphQL 封装为标准 JSON，其余直接取文本 */
function collectEditorBody(): string {
  const type = ($('body-type') as HTMLSelectElement).value
  if (isGraphqlBody(type)) {
    const query = ($('body-input') as HTMLTextAreaElement).value
    const varsEl = $('graphql-vars') as HTMLTextAreaElement | null
    return buildGraphqlBody(query, varsEl ? varsEl.value : '')
  }
  return ($('body-input') as HTMLTextAreaElement).value
}

function tryFormatJson(text: string): { ok: true; value: string } | { ok: false; error: string } {
  try {
    return { ok: true, value: JSON.stringify(JSON.parse(text), null, 2) }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // 继续尝试兼容方案
  }
  try {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.setAttribute('readonly', '')
    ta.style.position = 'fixed'
    ta.style.top = '-9999px'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    const ok = document.execCommand('copy')
    ta.remove()
    return ok
  } catch {
    return false
  }
}

// ---------- JSON 格式化 / 复制入参出参 ----------

function onFormatJson() {
  const input = $('body-input') as HTMLTextAreaElement
  const raw = input.value.trim()
  if (!raw) {
    showToast('请求体为空，请先输入 JSON 内容', 'error')
    return
  }
  const result = tryFormatJson(raw)
  if (!result.ok) {
    showToast(`JSON 格式有误：${result.error}`, 'error')
    return
  }
  input.value = result.value
  const bodyType = $('body-type') as HTMLSelectElement
  if (bodyType.value !== 'json') bodyType.value = 'json'
  updateBodyHighlight()
  showToast('已格式化 JSON', 'success')
}

/** 入参：优先复制请求体（有效 JSON 自动美化）；无请求体时回退到参数/请求头。 */
function buildInputText(): string {
  const bodyType = ($('body-type') as HTMLSelectElement).value
  if (bodyType === 'form-data') {
    const fields = collectFormFields()
    if (fields.length) {
      const obj: Record<string, string> = {}
      fields.forEach((f) => {
        obj[f.key || '(未命名字段)'] = f.data_base64 ? `[文件] ${f.file_name ?? 'file'}` : f.value
      })
      return JSON.stringify(obj, null, 2)
    }
  }
  const body = collectEditorBody().trim()
  if (body) {
    const formatted = tryFormatJson(body)
    return formatted.ok ? formatted.value : body
  }
  const params = kvRows($('params-rows'))
  const headers = kvRows($('headers-rows'))
  if (params.length || headers.length) {
    const payload: Record<string, unknown> = {}
    if (params.length) payload.params = Object.fromEntries(params)
    if (headers.length) payload.headers = Object.fromEntries(headers)
    return JSON.stringify(payload, null, 2)
  }
  return ''
}

async function onCopyInput() {
  const text = buildInputText()
  if (!text) {
    showToast('暂无可复制的入参（请求体与参数均为空）', 'error')
    return
  }
  const ok = await copyToClipboard(text)
  showToast(ok ? '已复制入参' : '复制失败，请手动选择复制', ok ? 'success' : 'error')
}

// ---------- 代码片段生成 ----------

type SnippetLang = 'curl' | 'fetch' | 'axios' | 'python' | 'go'

interface SnippetRequest {
  method: string
  url: string
  headers: Array<[string, string]>
  bodyType: string
  body: string
  formFields: FormField[]
}

function snippetContentType(headers: Array<[string, string]>, bodyType: string): string | null {
  if (headers.some(([k]) => k.toLowerCase() === 'content-type')) return null
  if (bodyType === 'json' || bodyType === 'graphql') return 'application/json'
  if (bodyType === 'text') return 'text/plain; charset=utf-8'
  return null
}

function snippetRequestFromPayload(payload: SendRequestInput): SnippetRequest {
  const headers = payload.headers.map(([k, v]) => [k.trim(), v] as [string, string])
  const bodyType = payload.body_type || 'raw'
  const body = payload.body ?? ''
  const formFields = payload.form_data ?? []

  const req: SnippetRequest = {
    method: payload.method,
    url: payload.url,
    headers,
    bodyType,
    body,
    formFields,
  }
  const contentType = snippetContentType(headers, bodyType)
  if (contentType) req.headers = [...headers, ['Content-Type', contentType]]
  return req
}

async function snippetRequestFromCurrentRequest(): Promise<SnippetRequest | null> {
  const tab = activeTab()
  if (tab.mode !== 'http') {
    showToast('代码片段仅支持 HTTP 请求', 'error')
    return null
  }
  const rawSource = buildSourceFromDom()
  if (!rawSource) return null
  rawSource.body = compactJsonBody(rawSource.bodyType, rawSource.body)

  try {
    const scripted = await runPreScript(tab.preScript || '', rawSource)
    await applySignConfig(tab.signConfig, scripted.source)
    const payload = buildRequestPayload(scripted.source)
    return snippetRequestFromPayload(payload)
  } catch (e) {
    showToast(`前置脚本错误：${e instanceof Error ? e.message : String(e)}`, 'error')
    return null
  }
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

function jsObject(entries: Array<[string, string]>, level = 1): string {
  if (!entries.length) return '{}'
  const indent = '  '.repeat(level)
  const childIndent = '  '.repeat(level + 1)
  return `{\n${entries.map(([k, v]) => `${childIndent}${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(',\n')}\n${indent}}`
}

function pyObject(entries: Array<[string, string]>, level = 1): string {
  if (!entries.length) return '{}'
  const indent = '  '.repeat(level)
  const childIndent = '  '.repeat(level + 1)
  return `{\n${entries.map(([k, v]) => `${childIndent}${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(',\n')}\n${indent}}`
}

function tryParseJsonBody(body: string): unknown | undefined {
  if (!body.trim()) return undefined
  try {
    return JSON.parse(body)
  } catch {
    return undefined
  }
}

function generateCurl(req: SnippetRequest): string {
  const lines = [`curl -X ${req.method} ${shellQuote(req.url)}`]
  req.headers.forEach(([k, v]) => lines.push(`  -H ${shellQuote(`${k}: ${v}`)}`))

  if (req.bodyType === 'form-data') {
    req.formFields.forEach((f) => {
      if (f.file_name) lines.push(`  -F ${shellQuote(`${f.key}=@${f.file_name}`)}`)
      else if (f.key) lines.push(`  -F ${shellQuote(`${f.key}=${f.value}`)}`)
    })
  } else if (req.body.trim()) {
    lines.push(`  --data-raw ${shellQuote(req.body)}`)
  }
  return lines.join(' \\\n')
}

function jsFormDecl(fields: FormField[]): string {
  const lines = ['const form = new FormData()']
  fields.forEach((f) => {
    if (f.file_name) {
      const fileType = f.file_type || 'application/octet-stream'
      lines.push(
        `form.append(${JSON.stringify(f.key)}, new File(["<binary placeholder>"], ${JSON.stringify(
          f.file_name,
        )}, { type: ${JSON.stringify(fileType)} })))`,
      )
    } else if (f.key) {
      lines.push(`form.append(${JSON.stringify(f.key)}, ${JSON.stringify(f.value)})`)
    }
  })
  return `${lines.join('\n')}\nconst data = form`
}

function jsBody(req: SnippetRequest): string {
  if (req.bodyType === 'form-data') return jsFormDecl(req.formFields)
  const parsed = tryParseJsonBody(req.body)
  if (parsed !== undefined && (req.bodyType === 'json' || req.bodyType === 'graphql')) {
    return `JSON.stringify(${JSON.stringify(parsed, null, 2)})`
  }
  return JSON.stringify(req.body)
}

function generateFetch(req: SnippetRequest): string {
  const init: string[] = [`  method: ${JSON.stringify(req.method)}`]
  if (req.headers.length) init.push(`  headers: ${jsObject(req.headers, 1)}`)

  let bodyDecl = ''
  if (req.bodyType === 'form-data') {
    bodyDecl = jsBody(req)
    init.push('  body: data')
  } else if (req.body.trim()) {
    init.push(`  body: ${jsBody(req)}`)
  }

  const initObj = `{\n${init.join(',\n')}\n}`
  return `${bodyDecl ? `${bodyDecl}\n\n` : ''}const response = await fetch(${JSON.stringify(req.url)}, ${initObj})\nconst data = await response.json()`
}

function generateAxios(req: SnippetRequest): string {
  const options: string[] = [`  method: ${JSON.stringify(req.method)}`, `  url: ${JSON.stringify(req.url)}`]
  if (req.headers.length) options.push(`  headers: ${jsObject(req.headers, 1)}`)

  let bodyDecl = ''
  if (req.bodyType === 'form-data') {
    bodyDecl = jsBody(req)
    options.push('  data: data')
  } else if (req.body.trim()) {
    options.push(`  data: ${jsBody(req)}`)
  }

  const optionsObj = `{\n${options.join(',\n')}\n}`
  return `import axios from 'axios'\n\n${bodyDecl ? `${bodyDecl}\n\n` : ''}const response = await axios.request(${optionsObj})\nconst result = response.data`
}

function generatePython(req: SnippetRequest): string {
  const lines: string[] = ['import requests']
  const args: string[] = []

  if (req.headers.length) {
    lines.push('', `headers = ${pyObject(req.headers, 0)}`)
    args.push('headers=headers')
  }

  if (req.bodyType === 'form-data') {
    const textFields = req.formFields.filter((f) => !f.file_name && f.key)
    const fileFields = req.formFields.filter((f) => f.file_name)
    if (textFields.length) {
      lines.push('', `data = ${pyObject(textFields.map((f) => [f.key, f.value] as [string, string]), 0)}`)
      args.push('data=data')
    }
    if (fileFields.length) {
      const fileDict = `{\n${fileFields
        .map((f) => `  ${JSON.stringify(f.key)}: open(${JSON.stringify(f.file_name || '')}, "rb")`)
        .join(',\n')}\n}`
      lines.push('', `files = ${fileDict}`)
      args.push('files=files')
    }
  } else if (req.body.trim()) {
    const parsed = tryParseJsonBody(req.body)
    if (parsed !== undefined && (req.bodyType === 'json' || req.bodyType === 'graphql')) {
      lines.push('', 'import json', `payload = json.loads(r'''${req.body.replace(/'''/g, "\\'")}''')`)
      args.push('json=payload')
    } else {
      args.push(`data=${JSON.stringify(req.body)}`)
    }
  }

  const method = req.method.toLowerCase()
  const argsText = args.length ? `,\n  ${args.join(',\n  ')}` : ''
  lines.push(
    '',
    `resp = requests.${method}(${JSON.stringify(req.url)}${argsText},\n  timeout=30,\n)`,
    'print(resp.text)',
  )
  return lines.join('\n')
}

function generateGo(req: SnippetRequest): string {
  const imports = new Set<string>(['net/http', 'time'])
  const isForm = req.bodyType === 'form-data'
  const hasFormFile = req.formFields.some((f) => f.file_name)
  if (isForm) {
    imports.add('bytes')
    imports.add('io')
    imports.add('mime/multipart')
    if (hasFormFile) imports.add('strings')
  } else {
    imports.add('strings')
  }

  const importLines = [...imports].map((name) => `\t"${name}"`)
  const code: string[] = [
    'package main',
    '',
    'import (',
    ...importLines,
    ')',
    '',
    'func main() {',
  ]

  if (isForm) {
    code.push('\tbody := &bytes.Buffer{}')
    code.push('\twriter := multipart.NewWriter(body)')
    req.formFields.forEach((f) => {
      if (f.file_name) {
        code.push(`\tpart, _ := writer.CreateFormFile(${JSON.stringify(f.key)}, ${JSON.stringify(f.file_name)})`)
        code.push(`\t_, _ = io.Copy(part, strings.NewReader("<binary placeholder>"))`)
      } else if (f.key) {
        code.push(`\t_ = writer.WriteField(${JSON.stringify(f.key)}, ${JSON.stringify(f.value)})`)
      }
    })
    code.push('\t_ = writer.Close()')
    code.push('')
    code.push(`\treq, err := http.NewRequest(${JSON.stringify(req.method)}, ${JSON.stringify(req.url)}, body)`)
    code.push('\treq.Header.Set("Content-Type", writer.FormDataContentType())')
  } else {
    const bodyReader = req.body.trim()
      ? `strings.NewReader(${JSON.stringify(req.body)})`
      : 'nil'
    code.push(`\treq, err := http.NewRequest(${JSON.stringify(req.method)}, ${JSON.stringify(req.url)}, ${bodyReader})`)
  }

  req.headers.forEach(([k, v]) => code.push(`\treq.Header.Set(${JSON.stringify(k)}, ${JSON.stringify(v)})`))
  code.push('')
  code.push('\tclient := &http.Client{Timeout: 30 * time.Second}')
  code.push('\tresp, err := client.Do(req)')
  code.push('\tif err != nil {')
  code.push('\t\tpanic(err)')
  code.push('\t}')
  code.push('\tdefer resp.Body.Close()')
  code.push('\t_ = resp')
  code.push('}')
  return code.join('\n')
}

function generateSnippets(req: SnippetRequest): Record<SnippetLang, string> {
  return {
    curl: generateCurl(req),
    fetch: generateFetch(req),
    axios: generateAxios(req),
    python: generatePython(req),
    go: generateGo(req),
  }
}

async function openCodeSnippetsModal() {
  const source = await snippetRequestFromCurrentRequest()
  if (!source) return
  const snippets = generateSnippets(source)
  const languages: Array<[SnippetLang, string]> = [
    ['curl', 'cURL'],
    ['fetch', 'JavaScript fetch'],
    ['axios', 'axios'],
    ['python', 'Python requests'],
    ['go', 'Go net/http'],
  ]
  let currentLang: SnippetLang = 'curl'

  openModal({
    title: '代码片段',
    wide: true,
    build(body) {
      const tabs = document.createElement('div')
      tabs.className = 'snippet-tabs'
      const code = document.createElement('pre')
      code.className = 'snippet-code'

      const render = () => {
        code.textContent = snippets[currentLang]
      }

      languages.forEach(([key, label]) => {
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.className = `snippet-tab${key === currentLang ? ' active' : ''}`
        btn.textContent = label
        btn.addEventListener('click', () => {
          currentLang = key
          tabs.querySelectorAll('.snippet-tab').forEach((el) => el.classList.remove('active'))
          btn.classList.add('active')
          render()
        })
        tabs.append(btn)
      })

      body.append(tabs, code)
      render()
    },
    footer(close) {
      const copy = makeBtn('复制当前片段', 'btn-primary', async () => {
        const ok = await copyToClipboard(snippets[currentLang])
        showToast(ok ? '已复制代码片段' : '复制失败，请手动选择复制', ok ? 'success' : 'error')
      })
      const closeBtn = makeBtn('关闭', 'btn-default', close)
      return [copy, closeBtn]
    },
  })
}

let downloadingResp = false;

async function onDownloadResponse() {
  if (downloadingResp) return;
  if (!lastBinary) {
    showToast('暂无可下载的响应，请先发送请求', 'error');
    return;
  }
  const ext = extensionForContentType(lastBinary.contentType);
  const filename = `response-${batchLogStamp()}.${ext}`;
  downloadingResp = true;
  try {
    const path = await api.saveResponseFile(filename, lastBinary.base64);
    showToast(`已保存到下载文件夹：${filename}（${formatBytes(lastBinary.size)}）`, 'success');
  } catch (e) {
    showToast(`保存失败：${e instanceof Error ? e.message : String(e)}`, 'error');
  } finally {
    downloadingResp = false;
  }
}

async function onCopyOutput() {
  if (lastResponseIsBinary && lastBinary) {
    const ok = await copyToClipboard(lastBinary.base64)
    showToast(ok ? '已复制出参（二进制响应，Base64 格式）' : '复制失败，请手动选择复制', ok ? 'success' : 'error')
    return
  }
  const text = ($('resp-body') as HTMLPreElement).textContent?.trim() ?? ''
  if (!text) {
    showToast('暂无可复制的出参，请先发送请求', 'error')
    return
  }
  const ok = await copyToClipboard(text)
  showToast(ok ? '已复制出参' : '复制失败，请手动选择复制', ok ? 'success' : 'error')
}

// ---------- 保存 / 收藏 / 删除 ----------

/** 把当前编辑器内容写入数据库：有关联 id 则更新，无关联（或记录已消失）则新建；返回真实记录 id。 */
async function persistDraft(name: string, folderId: number | null = activeTab().folderId, tags: string[] = activeTab().tags): Promise<number> {
  const tab = activeTab()
  syncUrlFromParams()
  const method = ($('method') as HTMLSelectElement).value
  let url = ($('url') as HTMLInputElement).value.trim()
  // 去掉历史误补的协议前缀；以 {{变量}} 开头的地址由变量提供协议，不再强行补 https://
  url = url.replace(/^https?:\/\/(?=\{\{)/i, '')
  if (!/^https?:\/\//i.test(url) && !/^\{\{/.test(url) && url) url = `https://${url}`
  const hRows = kvRowsAll($('headers-rows'))
  const pRows = kvRowsAll($('params-rows'))
  const headers = serializeKvRows(hRows)
  const params = serializeKvRows(pRows)
  const bodyType = ($('body-type') as HTMLSelectElement).value
  const body =
    bodyType === 'form-data'
      ? JSON.stringify(collectFormFields())
      : collectEditorBody()
  const assertRules = collectAssertRules()
  const extracts = JSON.stringify(tab.extractRules)
  const asserts = JSON.stringify(assertRules)
  const scriptEl = document.getElementById('pre-script') as HTMLTextAreaElement | null
  const preScript = scriptEl ? scriptEl.value : tab.preScript
  const id = tab.savedId
  const isFav = id != null && favorites.items.some((item) => item.id === id)

  const savedId = await api.saveSaved({
    id,
    name,
    method,
    url,
    headers,
    params,
    body,
    body_type: bodyType,
    folder_id: folderId,
    is_favorite: isFav,
    extracts,
    asserts,
    pre_script: preScript,
    tags: JSON.stringify(tags),
    sign_config: JSON.stringify(tab.signConfig),
  })
  tab.preScript = preScript
  tab.tags = tags
  tab.savedId = savedId
  tab.name = name
  tab.folderId = folderId
  tab.method = method
  tab.url = url
  tab.body = body
  tab.bodyType = bodyType
  tab.headers = hRows.length ? hRows : [['', '', true]]
  tab.params = pRows.length ? pRows : [['', '', true]]
  tab.assertRules = assertRules
  if (bodyType === 'form-data') tab.formFields = collectFormFields()
  renderTabBar()
  syncFavBtn()
  return savedId
}

/** 首次保存弹窗：输入名称并选择分组（可直接新建分组）；取消返回 null */
function promptSaveModal(): Promise<{ name: string; folderId: number | null; tags: string[] } | null> {
  return new Promise((resolve) => {
    let settled = false
    let nameInput: HTMLInputElement
    let tagInput: HTMLInputElement
    let selectedFolderId: number | null = null
    const url = ($('url') as HTMLInputElement).value.trim()
    const initialFolder = activeTab().folderId ?? activeFolderId
    if (initialFolder != null && folders.items.some((f) => f.id === initialFolder)) {
      selectedFolderId = initialFolder
    }

    openModal({
      title: '保存请求',
      build: (body) => {
        nameInput = document.createElement('input')
        nameInput.className = 'modal-input'
        nameInput.placeholder = '请求名称'
        nameInput.value = activeTab().name || url
        nameInput.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            const okBtn = document.querySelector('.modal-foot .btn-primary') as HTMLButtonElement | null
            okBtn?.click()
          }
        })

        tagInput = document.createElement('input')
        tagInput.className = 'modal-input'
        tagInput.placeholder = '多个标签用逗号分隔，例如：登录, 订单, 冒烟'
        tagInput.value = activeTab().tags.join(', ')

        const groupTitle = document.createElement('div')
        groupTitle.className = 'save-group-head'
        const groupLabel = document.createElement('span')
        groupLabel.textContent = '保存到分组'
        const groupTip = document.createElement('span')
        groupTip.className = 'save-group-tip'
        groupTip.textContent = '首次保存时选择，之后保存会直接更新'
        groupTitle.append(groupLabel, groupTip)

        const picker = document.createElement('div')
        picker.className = 'save-group-picker'

        const createRow = document.createElement('div')
        createRow.className = 'save-group-create hidden'
        const newGroupInput = document.createElement('input')
        newGroupInput.className = 'modal-input'
        newGroupInput.placeholder = '新分组名称，例如：订单服务'
        const createConfirm = document.createElement('button')
        createConfirm.type = 'button'
        createConfirm.className = 'btn-primary modal-btn-small'
        createConfirm.textContent = '创建并选择'
        const createCancel = document.createElement('button')
        createCancel.type = 'button'
        createCancel.className = 'btn-default modal-btn-small'
        createCancel.textContent = '取消'
        createRow.append(newGroupInput, createConfirm, createCancel)

        const renderGroupOptions = () => {
          picker.innerHTML = ''
          const options: { id: number | null; name: string; hint: string }[] = [
            { id: null, name: '未分组', hint: '不放入任何分组' },
            ...folders.items.map((f) => ({ id: f.id as number | null, name: f.name, hint: '已有分组' })),
          ]
          options.forEach((opt) => {
            const btn = document.createElement('button')
            btn.type = 'button'
            btn.className = `save-group-option${selectedFolderId === opt.id ? ' active' : ''}`
            btn.setAttribute('aria-pressed', String(selectedFolderId === opt.id))
            const mark = document.createElement('span')
            mark.className = 'save-group-mark'
            const texts = document.createElement('span')
            texts.className = 'save-group-texts'
            const label = document.createElement('span')
            label.className = 'save-group-name'
            label.textContent = opt.name
            const hint = document.createElement('span')
            hint.className = 'save-group-hint'
            hint.textContent = opt.hint
            texts.append(label, hint)
            btn.append(mark, texts)
            btn.addEventListener('click', () => {
              selectedFolderId = opt.id
              renderGroupOptions()
            })
            picker.appendChild(btn)
          })
          const addBtn = document.createElement('button')
          addBtn.type = 'button'
          addBtn.className = 'save-group-option save-group-add'
          const plus = document.createElement('span')
          plus.className = 'save-group-plus'
          plus.textContent = '＋'
          const addText = document.createElement('span')
          addText.className = 'save-group-name'
          addText.textContent = '新建分组'
          addBtn.append(plus, addText)
          addBtn.addEventListener('click', () => {
            createRow.classList.remove('hidden')
            setTimeout(() => newGroupInput.focus(), 20)
          })
          picker.appendChild(addBtn)
        }

        const createFolderInline = async () => {
          const name = newGroupInput.value.trim()
          if (!name) {
            showToast('请输入分组名称', 'error')
            newGroupInput.focus()
            return
          }
          if (folders.items.some((f) => f.name === name)) {
            showToast('已存在同名分组，请直接选择它', 'error')
            newGroupInput.focus()
            return
          }
          createConfirm.disabled = true
          try {
            const folder = await api.createFolder(name)
            await refreshFolders()
            selectedFolderId = folder.id
            newGroupInput.value = ''
            createRow.classList.add('hidden')
            renderGroupOptions()
            showToast(`已创建分组「${folder.name}」`, 'success')
          } catch (e) {
            showToast(`创建分组失败：${e instanceof Error ? e.message : String(e)}`, 'error')
          } finally {
            createConfirm.disabled = false
          }
        }
        createConfirm.addEventListener('click', () => void createFolderInline())
        createCancel.addEventListener('click', () => createRow.classList.add('hidden'))
        newGroupInput.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            void createFolderInline()
          }
        })

        renderGroupOptions()
        const hint = document.createElement('div')
        hint.className = 'modal-hint save-group-note'
        hint.textContent = '保存后可在左侧「已保存」和对应分组中找到；收藏是独立标记，不会移动或删除分组里的请求。'
        body.append(makeLabeled('请求名称', nameInput), makeLabeled('标签', tagInput), groupTitle, picker, createRow, hint)
        setTimeout(() => {
          nameInput.focus()
          nameInput.select()
        }, 30)
      },
      footer: (close) => [
        makeBtn('取消', 'btn-default', () => close()),
        makeBtn('保存', 'btn-primary', () => {
          const name = nameInput.value.trim()
          if (!name) {
            showToast('请求名称不能为空', 'error')
            nameInput.focus()
            return
          }
          const fid =
            selectedFolderId != null && folders.items.some((f) => f.id === selectedFolderId)
              ? selectedFolderId
              : null
          settled = true
          resolve({ name, folderId: fid, tags: parseTagInput(tagInput.value) })
          close()
        }),
      ],
      onClose: () => {
        if (!settled) resolve(null)
      },
    })
  })
}

async function onSave() {
  const url = ($('url') as HTMLInputElement).value.trim()
  if (!url) {
    showToast('请先填写请求地址', 'error')
    return
  }
  const tab = activeTab()
  const isFirstSave = tab.savedId == null
  let name: string
  let folderId: number | null
  let tags: string[]
  if (isFirstSave) {
    // 第一次保存：让用户选择分组（含新建分组）。
    const info = await promptSaveModal()
    if (!info) return
    name = info.name
    folderId = info.folderId
    tags = info.tags
  } else {
    // 已保存过：直接更新当前记录，不改变所在分组与标签。
    name = tab.name.trim() || url
    const record = archive.items.find((item) => item.id === tab.savedId)
    folderId = record ? record.folder_id : tab.folderId
    tags = tab.tags
  }
  try {
    const groupKey = folderId == null ? 'ungrouped' : `f-${folderId}`
    if (folderCollapsed.delete(groupKey)) saveFolderCollapsed()
    setSideTab('saved')
    await persistDraft(name, folderId, tags)
    await refreshArchiveAndFavorites()
    if (isFirstSave) {
      const groupName = folderId == null ? '未分组' : folders.items.find((f) => f.id === folderId)?.name ?? '未分组'
      showToast(`已保存到「${groupName}」`, 'success')
    } else {
      showToast('已更新保存', 'success')
    }
  } catch (e) {
    showToast(`保存失败：${String(e)}`, 'error')
  }
}

async function onToggleFavorite() {
  try {
    const tab = activeTab()
    // 尚未保存的草稿：先保存为一条记录，再收藏它。
    if (tab.savedId == null) {
      const url = ($('url') as HTMLInputElement).value.trim()
      if (!url) {
        showToast('请先填写请求地址', 'error')
        return
      }
      const info = await promptSaveModal()
      if (!info) return
      const groupKey = info.folderId == null ? 'ungrouped' : `f-${info.folderId}`
      if (folderCollapsed.delete(groupKey)) saveFolderCollapsed()
      await persistDraft(info.name, info.folderId)
    }

    let id = activeTab().savedId!
    const next = !favorites.items.some((item) => item.id === id)
    let ok = await api.setFavorite(id, next)
    if (!ok) {
      // 记录已被删除：断开关联后重建一条新记录，再执行收藏，避免静默失效。
      activeTab().savedId = null
      const info = await promptSaveModal()
      if (!info) return
      id = await persistDraft(info.name, info.folderId)
      ok = await api.setFavorite(id, next)
      if (!ok) throw new Error('目标记录不存在')
    }
    await refreshArchiveAndFavorites()
  } catch (e) {
    showToast(`收藏操作失败：${String(e)}`, 'error')
  }
}

async function onDeleteSaved(id: number) {
  const isFav = favorites.items.some((item) => item.id === id)
  const msg = isFav
    ? '从已保存删除后，收藏夹中的这条请求也会一并删除，确定删除吗？'
    : '确定永久删除这条请求吗？删除后无法恢复。'
  if (!(await confirmModal('删除请求', msg))) return
  try {
    await api.deleteSaved(id)
    // 删的正是某个标签页关联的记录：只断开关联、保留表单内容，方便直接再保存为新记录。
    tabs.forEach((t) => {
      if (t.savedId === id) t.savedId = null
    })
    syncFavBtn()
    renderTabBar()
    await refreshArchiveAndFavorites()
  } catch (e) {
    showToast(`删除失败：${String(e)}`, 'error')
  }
}

async function onUnfavorite(id: number) {
  if (!(await confirmModal('移出收藏', '确定从收藏夹移出这条请求吗？记录仍会保留在已保存中。', '移出', { danger: false }))) return
  try {
    await api.setFavorite(id, false)
    await refreshArchiveAndFavorites()
  } catch (e) {
    showToast(`移出收藏失败：${String(e)}`, 'error')
  }
}

// ---------- 鉴权弹窗 ----------

function b64EncodeUtf8(s: string): string {
  const bytes = new TextEncoder().encode(s)
  let bin = ''
  bytes.forEach((b) => {
    bin += String.fromCharCode(b)
  })
  return btoa(bin)
}

function b64DecodeUtf8(s: string): string {
  const bin = atob(s)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return new TextDecoder().decode(bytes)
}

function findAuthRow(): { row: HTMLElement; keyInput: HTMLInputElement; valInput: HTMLInputElement } | null {
  const rows = $('headers-rows').querySelectorAll<HTMLElement>('.kv-row')
  for (const row of rows) {
    const kEl = row.querySelector<HTMLInputElement>('input[data-role="key"]')
    const vEl = row.querySelector<HTMLInputElement>('input[data-role="value"]')
    if (kEl && vEl && kEl.value.trim().toLowerCase() === 'authorization') {
      return { row, keyInput: kEl, valInput: vEl }
    }
  }
  return null
}

function setHeaderRow(name: string, value: string) {
  const existing = findAuthRow()
  if (existing) {
    existing.keyInput.value = name
    existing.valInput.value = value
  } else {
    addKvRow($('headers-rows'), name, value)
  }
}

function setAuthHeader(value: string) {
  setHeaderRow('Authorization', value)
}

function openAuthModal() {
  const tab = activeTab()
  const currentSign = normalizeSignConfig(tab.signConfig)
  const existing = findAuthRow()
  const current = existing?.valInput.value.trim() ?? ''
  let initialType: 'none' | 'bearer' | 'basic' | 'apikey' | 'custom' | 'hmac' = 'none'
  let token = ''
  let username = ''
  let password = ''
  let headerName = existing?.keyInput.value.trim() || 'X-API-Key'
  if (currentSign.enabled) {
    initialType = 'hmac'
  } else if (/^bearer\s+/i.test(current)) {
    initialType = 'bearer'
    token = current.replace(/^bearer\s+/i, '').trim()
  } else if (/^basic\s+/i.test(current)) {
    initialType = 'basic'
    try {
      const decoded = b64DecodeUtf8(current.replace(/^basic\s+/i, '').trim())
      const idx = decoded.indexOf(':')
      if (idx >= 0) {
        username = decoded.slice(0, idx)
        password = decoded.slice(idx + 1)
      } else {
        username = decoded
      }
    } catch {
      // 无法解码时当作没有填写
    }
  }

  let typeSel!: HTMLSelectElement
  let tokenInput!: HTMLInputElement
  let userInput!: HTMLInputElement
  let passInput!: HTMLInputElement
  let headerNameInput!: HTMLInputElement
  let tokenLabel!: HTMLElement
  let userLabel!: HTMLElement
  let passLabel!: HTMLElement
  let headerNameLabel!: HTMLElement

  let hmacBox!: HTMLElement
  let hmacTpl!: HTMLSelectElement
  let hmacTplHint!: HTMLElement
  let algoSel!: HTMLSelectElement
  let secretInput!: HTMLInputElement
  let appKeyInput!: HTMLInputElement
  let apiNameInput!: HTMLInputElement
  let includeParamsChk!: HTMLInputElement
  let paramSortChk!: HTMLInputElement
  let paramJoinSel!: HTMLSelectElement
  let includeBodyChk!: HTMLInputElement
  let secretWrapChk!: HTMLInputElement
  let signSepSel!: HTMLSelectElement
  let timestampChk!: HTMLInputElement
  let timestampHeaderInput!: HTMLInputElement
  let previewWrap!: HTMLElement
  let previewLogic!: HTMLElement
  let previewBase!: HTMLTextAreaElement
  let previewSign!: HTMLElement
  let onPreview: () => void = () => {}
  let outputSel!: HTMLSelectElement
  let placementSel!: HTMLSelectElement
  let targetNameInput!: HTMLInputElement

  const makeSelect = (options: Array<[string, string]>, value: string): HTMLSelectElement => {
    const s = document.createElement('select')
    s.className = 'modal-select'
    options.forEach(([v, l]) => {
      const o = document.createElement('option')
      o.value = v
      o.textContent = l
      s.appendChild(o)
    })
    s.value = value
    return s
  }

  const readHmacFromControls = (): SignConfig => ({
    enabled: true,
    template: hmacTpl.value,
    algorithm: (['hmac-sha256', 'md5', 'sha1', 'sha256'] as SignAlgorithm[]).includes(algoSel.value as SignAlgorithm)
      ? (algoSel.value as SignAlgorithm)
      : 'hmac-sha256',
    secret: secretInput.value,
    appKey: appKeyInput.value,
    apiName: apiNameInput.value,
    includeParams: includeParamsChk.checked,
    paramSort: paramSortChk.checked ? 'key' : 'none',
    paramJoin: (['raw', 'kv', 'kvAmp'] as SignParamJoin[]).includes(paramJoinSel.value as SignParamJoin)
      ? (paramJoinSel.value as SignParamJoin)
      : 'raw',
    includeBody: includeBodyChk.checked,
    secretWrap: secretWrapChk.checked,
    segmentSep: (['none', 'newline', 'amp', 'colon'] as SignSep[]).includes(signSepSel.value as SignSep)
      ? (signSepSel.value as SignSep)
      : 'none',
    useTimestamp: timestampChk.checked,
    timestampHeader: timestampHeaderInput.value,
    output: (['hex-lower', 'hex-upper', 'base64'] as SignOutput[]).includes(outputSel.value as SignOutput)
      ? (outputSel.value as SignOutput)
      : 'hex-lower',
    placement: (['header', 'query'] as SignPlacement[]).includes(placementSel.value as SignPlacement)
      ? (placementSel.value as SignPlacement)
      : 'header',
    targetName: targetNameInput.value,
  })

  const writeHmacToControls = (cfg: SignConfig) => {
    hmacTpl.value = cfg.template
    algoSel.value = cfg.algorithm
    secretInput.value = cfg.secret
    appKeyInput.value = cfg.appKey
    apiNameInput.value = cfg.apiName
    includeParamsChk.checked = cfg.includeParams
    paramSortChk.checked = cfg.paramSort === 'key'
    paramJoinSel.value = cfg.paramJoin
    includeBodyChk.checked = cfg.includeBody
    secretWrapChk.checked = cfg.secretWrap
    signSepSel.value = cfg.segmentSep
    timestampChk.checked = cfg.useTimestamp
    timestampHeaderInput.value = cfg.timestampHeader
    outputSel.value = cfg.output
    placementSel.value = cfg.placement
    targetNameInput.value = cfg.targetName
    const tpl = SIGN_TEMPLATES.find((t) => t.id === cfg.template)
    hmacTplHint.textContent = tpl?.hint ?? ''
  }

  const toggleFields = () => {
    const t = typeSel.value
    const isHmac = t === 'hmac'
    hmacBox.classList.toggle('hidden', !isHmac)
    tokenLabel.classList.toggle('hidden', isHmac || (t !== 'bearer' && t !== 'apikey' && t !== 'custom'))
    userLabel.classList.toggle('hidden', t !== 'basic')
    passLabel.classList.toggle('hidden', t !== 'basic')
    headerNameLabel.classList.toggle('hidden', isHmac || (t !== 'apikey' && t !== 'custom'))
  }

  openModal({
    title: '鉴权',
    build: (body) => {
      typeSel = document.createElement('select')
      typeSel.className = 'modal-select'
      ;[
        ['none', '无鉴权'],
        ['bearer', 'Bearer Token'],
        ['basic', 'Basic Auth'],
        ['apikey', 'API Key'],
        ['custom', '自定义请求头'],
        ['hmac', '签名（HMAC / 摘要）'],
      ].forEach(([v, label]) => {
        const opt = document.createElement('option')
        opt.value = v
        opt.textContent = label
        typeSel.appendChild(opt)
      })
      typeSel.value = initialType

      tokenInput = document.createElement('input')
      tokenInput.className = 'modal-input'
      tokenInput.placeholder = (initialType as string) === 'custom' ? '完整请求头值' : '输入 Token / API Key（不需要手动写前缀）'
      tokenInput.value = token

      userInput = document.createElement('input')
      userInput.className = 'modal-input'
      userInput.placeholder = '用户名'
      userInput.value = username

      passInput = document.createElement('input')
      passInput.className = 'modal-input'
      passInput.type = 'password'
      passInput.placeholder = '密码'
      passInput.value = password

      headerNameInput = document.createElement('input')
      headerNameInput.className = 'modal-input'
      headerNameInput.placeholder = '请求头名称，如 X-API-Key'
      headerNameInput.value = headerName

      tokenLabel = makeLabeled('凭证 / 值', tokenInput)
      userLabel = makeLabeled('用户名', userInput)
      passLabel = makeLabeled('密码', passInput)
      headerNameLabel = makeLabeled('请求头名称', headerNameInput)

      // HMAC-SHA256 签名配置区
      hmacBox = document.createElement('div')
      hmacBox.className = 'modal-sign-box'

      hmacTpl = makeSelect(
        SIGN_TEMPLATES.map((t) => [t.id, t.label] as [string, string]),
        currentSign.template,
      )
      hmacTplHint = document.createElement('div')
      hmacTplHint.className = 'modal-hint'

      algoSel = makeSelect(
        [
          ['hmac-sha256', 'HMAC-SHA256'],
          ['md5', 'MD5 摘要'],
          ['sha1', 'SHA-1 摘要'],
          ['sha256', 'SHA-256 摘要'],
        ],
        currentSign.algorithm,
      )

      secretInput = document.createElement('input')
      secretInput.className = 'modal-input'
      secretInput.type = 'password'
      secretInput.placeholder = 'AppSecret（支持 {{变量}}）'
      secretInput.value = currentSign.secret

      appKeyInput = document.createElement('input')
      appKeyInput.className = 'modal-input'
      appKeyInput.placeholder = 'AppKey（可选，拼在待签名串最前面）'
      appKeyInput.value = currentSign.appKey

      apiNameInput = document.createElement('input')
      apiNameInput.className = 'modal-input'
      apiNameInput.placeholder = 'API 名 / 接口标识（可选，拼在 AppKey 之后）'
      apiNameInput.value = currentSign.apiName

      includeParamsChk = document.createElement('input')
      includeParamsChk.type = 'checkbox'
      includeParamsChk.checked = currentSign.includeParams
      const includeParamsLabel = document.createElement('label')
      includeParamsLabel.className = 'modal-check'
      includeParamsLabel.append(includeParamsChk, Object.assign(document.createElement('span'), { textContent: '拼接查询参数' }))

      paramSortChk = document.createElement('input')
      paramSortChk.type = 'checkbox'
      paramSortChk.checked = currentSign.paramSort === 'key'
      const paramSortLabel = document.createElement('label')
      paramSortLabel.className = 'modal-check'
      paramSortLabel.append(paramSortChk, Object.assign(document.createElement('span'), { textContent: '参数按 key 字典序排序' }))

      paramJoinSel = makeSelect(
        [['raw', 'key+value 直连（无分隔符）'], ['kv', 'key=value 直连'], ['kvAmp', 'key=value 以 & 连接']],
        currentSign.paramJoin,
      )

      includeBodyChk = document.createElement('input')
      includeBodyChk.type = 'checkbox'
      includeBodyChk.checked = currentSign.includeBody
      const includeBodyLabel = document.createElement('label')
      includeBodyLabel.className = 'modal-check'
      includeBodyLabel.append(includeBodyChk, Object.assign(document.createElement('span'), { textContent: '拼接请求体' }))

      secretWrapChk = document.createElement('input')
      secretWrapChk.type = 'checkbox'
      secretWrapChk.checked = currentSign.secretWrap
      const secretWrapLabel = document.createElement('label')
      secretWrapLabel.className = 'modal-check'
      secretWrapLabel.append(secretWrapChk, Object.assign(document.createElement('span'), { textContent: '待签名串首尾各包裹一次 Secret' }))

      signSepSel = makeSelect(
        [['none', '直连（无分隔符）'], ['newline', '换行 \\n'], ['amp', '&'], ['colon', ':']],
        currentSign.segmentSep,
      )

      timestampChk = document.createElement('input')
      timestampChk.type = 'checkbox'
      timestampChk.checked = currentSign.useTimestamp
      const timestampLabel = document.createElement('label')
      timestampLabel.className = 'modal-check'
      timestampLabel.append(timestampChk, Object.assign(document.createElement('span'), { textContent: '加入当前毫秒时间戳作为签名前缀' }))

      timestampHeaderInput = document.createElement('input')
      timestampHeaderInput.className = 'modal-input'
      timestampHeaderInput.placeholder = '时间戳写入的请求头名，如 timestamp（留空则只参与签名）'
      timestampHeaderInput.value = currentSign.timestampHeader

      outputSel = makeSelect(
        [['hex-lower', '小写 HEX'], ['hex-upper', '大写 HEX'], ['base64', 'Base64']],
        currentSign.output,
      )

      placementSel = makeSelect(
        [['header', '放入请求头'], ['query', '放入查询参数']],
        currentSign.placement,
      )

      targetNameInput = document.createElement('input')
      targetNameInput.className = 'modal-input'
      targetNameInput.placeholder = '签名投放位置名称，如 sign'
      targetNameInput.value = currentSign.targetName

      previewWrap = document.createElement('div')
      previewWrap.className = 'sign-preview'
      const previewTitle = document.createElement('div')
      previewTitle.className = 'modal-label'
      previewTitle.textContent = '签名预览（发送时按当前请求重新计算）'
      previewLogic = document.createElement('div')
      previewLogic.className = 'sign-preview-logic'
      previewBase = document.createElement('textarea')
      previewBase.className = 'modal-textarea sign-preview-base'
      previewBase.readOnly = true
      previewBase.rows = 4
      previewBase.placeholder = '参与签名的原文（时间戳、参数、body 拼接结果）'
      previewSign = document.createElement('div')
      previewSign.className = 'sign-preview-sign'
      previewWrap.append(previewTitle, previewLogic, previewBase, previewSign)

      hmacBox.append(
        makeLabeled('签名模板', hmacTpl),
        hmacTplHint,
        makeLabeled('签名算法', algoSel),
        makeLabeled('AppSecret', secretInput),
        makeLabeled('AppKey', appKeyInput),
        makeLabeled('API 名', apiNameInput),
        includeParamsLabel,
        paramSortLabel,
        makeLabeled('参数拼接格式', paramJoinSel),
        includeBodyLabel,
        secretWrapLabel,
        makeLabeled('段落分隔符', signSepSel),
        timestampLabel,
        makeLabeled('时间戳头名', timestampHeaderInput),
        makeLabeled('签名输出编码', outputSel),
        makeLabeled('签名投放位置', placementSel),
        makeLabeled('签名字段名', targetNameInput),
        previewWrap,
      )

      body.append(makeLabeled('鉴权方式', typeSel), tokenLabel, userLabel, passLabel, headerNameLabel, hmacBox)
      const hint = document.createElement('div')
      hint.className = 'modal-hint'
      hint.textContent = '签名在每次发送时按当前请求动态计算；其余鉴权方式应用后写入请求头并随请求一起发送和保存。'
      body.append(hint)

      const refreshSignPreview = async () => {
        const cfg = readHmacFromControls()
        const bodyType = ($('body-type') as HTMLSelectElement).value
        const src: PayloadSource = {
          method: '',
          url: '',
          headers: [],
          params: kvRowsAll($('params-rows')),
          bodyType,
          body: compactJsonBody(bodyType, collectEditorBody()),
          formFields: [],
        }
        const timestamp = cfg.useTimestamp ? Date.now().toString() : ''
        const base = buildSignBaseString(cfg, src, undefined, timestamp)
        previewLogic.textContent = ''
        describeSignLogic(cfg, src).forEach((line) => {
          const row = document.createElement('div')
          row.textContent = line
          previewLogic.append(row)
        })
        previewBase.value = base
        const secret = resolveVars(cfg.secret)
        const needSecret = cfg.algorithm === 'hmac-sha256' || cfg.secretWrap
        if (needSecret && !secret) {
          previewSign.textContent = 'AppSecret 未填写，暂不计算签名'
          return
        }
        try {
          const buf = await computeSignBuffer(cfg.algorithm, secret, base)
          const sign = cfg.output === 'base64' ? bufferToBase64(buf) : bufferToHex(buf, cfg.output === 'hex-upper')
          previewSign.textContent = `签名结果：${sign}`
        } catch (e) {
          previewSign.textContent = `签名计算失败：${e instanceof Error ? e.message : String(e)}`
        }
      }
      onPreview = () => void refreshSignPreview()

      const syncTimestampHeader = () => {
        timestampHeaderInput.disabled = !timestampChk.checked
      }
      timestampChk.addEventListener('change', () => {
        syncTimestampHeader()
        onPreview()
      })
      syncTimestampHeader()
      hmacTpl.addEventListener('change', () => {
        writeHmacToControls(applySignTemplate(readHmacFromControls(), hmacTpl.value))
        syncTimestampHeader()
        onPreview()
      })
      secretInput.addEventListener('input', onPreview)
      const previewBodyEl = $('body-input') as HTMLTextAreaElement
      if (previewBodyEl) previewBodyEl.addEventListener('input', onPreview)
      const previewVarsEl = $('graphql-vars') as HTMLTextAreaElement | null
      if (previewVarsEl) previewVarsEl.addEventListener('input', onPreview)
      algoSel.addEventListener('change', onPreview)
      appKeyInput.addEventListener('input', onPreview)
      apiNameInput.addEventListener('input', onPreview)
      targetNameInput.addEventListener('input', onPreview)
      includeParamsChk.addEventListener('change', onPreview)
      paramSortChk.addEventListener('change', onPreview)
      paramJoinSel.addEventListener('change', onPreview)
      includeBodyChk.addEventListener('change', onPreview)
      secretWrapChk.addEventListener('change', onPreview)
      signSepSel.addEventListener('change', onPreview)
      timestampHeaderInput.addEventListener('input', onPreview)
      outputSel.addEventListener('change', onPreview)
      placementSel.addEventListener('change', onPreview)
      typeSel.addEventListener('change', toggleFields)
      toggleFields()
      void refreshSignPreview()
    },
    onClose: () => {
      const previewBodyEl = $('body-input') as HTMLTextAreaElement
      if (previewBodyEl) previewBodyEl.removeEventListener('input', onPreview)
      const previewVarsEl = $('graphql-vars') as HTMLTextAreaElement | null
      if (previewVarsEl) previewVarsEl.removeEventListener('input', onPreview)
    },
    footer: (close) => [
      makeBtn('清除鉴权', 'btn-danger-soft', async () => {
        const row = findAuthRow()
        if (!row && !currentSign.enabled) {
          showToast('当前没有鉴权配置', 'info')
          return
        }
        if (!(await confirmModal('清除鉴权', '确定清除当前鉴权配置吗？'))) return
        if (row) row.row.remove()
        tab.signConfig = { ...currentSign, enabled: false }
        updateActiveTabDraft()
        syncAuthBtn(tab)
        close()
        showToast('已清除鉴权', 'success')
      }),
      makeBtn('取消', 'btn-default', () => close()),
      makeBtn('应用', 'btn-primary', () => {
        const t = typeSel.value
        if (t === 'none') {
          const row = findAuthRow()
          if (row) row.row.remove()
          tab.signConfig = { ...currentSign, enabled: false }
          updateActiveTabDraft()
          syncAuthBtn(tab)
          close()
          showToast('已移除鉴权', 'success')
          return
        }
        if (t === 'hmac') {
          const cfg = readHmacFromControls()
          if (!cfg.secret.trim()) {
            showToast('请填写 AppSecret', 'error')
            secretInput.focus()
            return
          }
          tab.signConfig = cfg
          updateActiveTabDraft()
          syncAuthBtn(tab)
          close()
          showToast('已启用签名', 'success')
          return
        }
        // 切换到其他鉴权方式时，关闭 HMAC 签名，避免两套鉴权同时生效
        tab.signConfig = { ...currentSign, enabled: false }
        if (t === 'bearer') {
          const val = tokenInput.value.trim()
          if (!val) {
            showToast('请输入 Token', 'error')
            tokenInput.focus()
            return
          }
          setAuthHeader(`Bearer ${val}`)
        } else if (t === 'basic') {
          const u = userInput.value.trim()
          if (!u) {
            showToast('请输入用户名', 'error')
            userInput.focus()
            return
          }
          setAuthHeader(`Basic ${b64EncodeUtf8(`${u}:${passInput.value}`)}`)
        } else if (t === 'apikey') {
          const name = headerNameInput.value.trim() || 'X-API-Key'
          const val = tokenInput.value.trim()
          if (!val) {
            showToast('请输入 API Key', 'error')
            tokenInput.focus()
            return
          }
          setHeaderRow(name, val)
        } else if (t === 'custom') {
          const name = headerNameInput.value.trim()
          const val = tokenInput.value.trim()
          if (!name || !val) {
            showToast('请填写自定义请求头名称和值', 'error')
            return
          }
          setHeaderRow(name, val)
        }
        updateActiveTabDraft()
        syncAuthBtn(tab)
        close()
        showToast('已更新 Authorization 请求头', 'success')
      }),
    ],
  })
}

// ---------- 设置弹窗 ----------

function openSettingsModal() {
  const s = loadSettings()
  let timeoutInput!: HTMLInputElement
  let redirectChk!: HTMLInputElement
  let proxyInput!: HTMLInputElement
  let certChk!: HTMLInputElement
  let maskChk!: HTMLInputElement
  let cookieList!: HTMLElement
  let cookieHostInput!: HTMLInputElement
  let cookieNameInput!: HTMLInputElement
  let cookieValueInput!: HTMLInputElement
  let cookieRows: CookieItem[] = []

  function renderCookies() {
    if (!cookieList) return
    cookieList.innerHTML = ''
    if (!cookieRows.length) {
      const empty = document.createElement('div')
      empty.className = 'batch-empty'
      empty.textContent = '当前会话还没有 Cookies。'
      cookieList.appendChild(empty)
      return
    }
    cookieRows.forEach((cookie, index) => {
      const row = document.createElement('div')
      row.className = 'cookie-row'
      const host = document.createElement('span')
      host.className = 'cookie-host'
      host.textContent = cookie.host
      host.title = cookie.host
      const name = document.createElement('span')
      name.className = 'cookie-name'
      name.textContent = cookie.name
      name.title = cookie.name
      const value = document.createElement('span')
      value.className = 'cookie-value'
      const masked = maskSensitiveEnabled()
      value.textContent = masked ? maskValue(cookie.value) : cookie.value
      value.title = cookie.value
      const delBtn = makeBtn('删除', 'btn-default modal-btn-small', async () => {
        try {
          await api.deleteCookie(cookie.host, cookie.name)
          cookieRows.splice(index, 1)
          renderCookies()
          showToast('Cookie 已删除', 'success')
        } catch (e) {
          showToast(`删除失败：${e instanceof Error ? e.message : String(e)}`, 'error')
        }
      })
      row.append(host, name, value, delBtn)
      cookieList.appendChild(row)
    })
  }

  async function loadCookies() {
    try {
      cookieRows = await api.listCookies()
      renderCookies()
    } catch (e) {
      if (cookieList) {
        const empty = document.createElement('div')
        empty.className = 'batch-empty'
        empty.textContent = `Cookie 加载失败：${e instanceof Error ? e.message : String(e)}`
        cookieList.innerHTML = ''
        cookieList.appendChild(empty)
      }
    }
  }

  openModal({
    title: '设置',
    build: (body) => {
      timeoutInput = document.createElement('input')
      timeoutInput.className = 'modal-input'
      timeoutInput.type = 'number'
      timeoutInput.min = '1'
      timeoutInput.max = '600'
      timeoutInput.value = String(s.timeoutSecs)

      proxyInput = document.createElement('input')
      proxyInput.className = 'modal-input'
      proxyInput.placeholder = '例如 http://127.0.0.1:7890（留空表示不使用）'
      proxyInput.value = s.proxy

      redirectChk = document.createElement('input')
      redirectChk.type = 'checkbox'
      redirectChk.checked = s.followRedirects
      const redirectLabel = document.createElement('label')
      redirectLabel.className = 'modal-check'
      const rs = document.createElement('span')
      rs.textContent = '自动跟随 HTTP 重定向（最多 10 次，POST 303/302 按规范转 GET）'
      redirectLabel.append(redirectChk, rs)

      certChk = document.createElement('input')
      certChk.type = 'checkbox'
      certChk.checked = s.acceptInvalidCerts
      const certLabel = document.createElement('label')
      certLabel.className = 'modal-check'
      const cs = document.createElement('span')
      cs.textContent = '允许自签 / 无效的 HTTPS 证书（仅内网调试时开启）'
      certLabel.append(certChk, cs)

      maskChk = document.createElement('input')
      maskChk.type = 'checkbox'
      maskChk.checked = s.maskSensitive
      const maskLabel = document.createElement('label')
      maskLabel.className = 'modal-check'
      const ms = document.createElement('span')
      ms.textContent = '敏感信息掩码：对 Authorization、Cookie、Token、密码、密钥等凭证值打码显示（真实值仍保留，不影响发送与保存）'
      maskLabel.append(maskChk, ms)

      body.append(makeLabeled('请求超时（秒，1–600）', timeoutInput), makeLabeled('代理地址（可选）', proxyInput), redirectLabel, certLabel, maskLabel)

      const cookieSection = document.createElement('div')
      cookieSection.className = 'cookie-manager'
      const cookieHead = document.createElement('div')
      cookieHead.className = 'modal-section-title'
      cookieHead.textContent = 'Cookies（已持久化）'
      const cookieHint = document.createElement('div')
      cookieHint.className = 'modal-hint'
      cookieHint.textContent = '自动携带服务端通过 Set-Cookie 下发的 Cookie；也可手动新增、编辑或删除。Cookies 已持久化保存，重启应用后仍然保留。'

      cookieList = document.createElement('div')
      cookieList.className = 'cookie-list'

      const addRow = document.createElement('div')
      addRow.className = 'cookie-add-row'
      cookieHostInput = document.createElement('input')
      cookieHostInput.className = 'modal-input grow'
      cookieHostInput.placeholder = '域名 / Host，如 api.example.com'
      cookieNameInput = document.createElement('input')
      cookieNameInput.className = 'modal-input grow'
      cookieNameInput.placeholder = '名称，如 SESSIONID'
      cookieValueInput = document.createElement('input')
      cookieValueInput.className = 'modal-input grow'
      cookieValueInput.placeholder = '值'
      const addCookieBtn = makeBtn('＋ 添加', 'btn-primary modal-btn-small', async () => {
        const host = cookieHostInput.value.trim()
        const name = cookieNameInput.value.trim()
        const value = cookieValueInput.value.trim()
        if (!host || !name) {
          showToast('Cookie 域名和名称不能为空', 'error')
          return
        }
        try {
          await api.setCookie(host, name, value)
          cookieHostInput.value = ''
          cookieNameInput.value = ''
          cookieValueInput.value = ''
          await loadCookies()
          showToast('Cookie 已添加', 'success')
        } catch (e) {
          showToast(`添加失败：${e instanceof Error ? e.message : String(e)}`, 'error')
        }
      })
      addRow.append(cookieHostInput, cookieNameInput, cookieValueInput, addCookieBtn)

      const clearRow = document.createElement('div')
      clearRow.className = 'modal-row'
      clearRow.append(
        makeBtn('清除全部 Cookies', 'btn-danger-soft modal-btn-small', async () => {
          if (!(await confirmModal('清除 Cookies', '确定清除当前会话保存的全部 Cookies 吗？'))) return
          try {
            await api.clearCookies()
            await loadCookies()
            showToast('已清除 Cookies', 'success')
          } catch (e) {
            showToast(`清除失败：${String(e)}`, 'error')
          }
        }),
      )
      cookieSection.append(cookieHead, cookieHint, cookieList, addRow, clearRow)
      body.append(cookieSection)

      const updateSection = document.createElement('div')
      updateSection.className = 'cookie-manager'
      const updateHead = document.createElement('div')
      updateHead.className = 'modal-section-title'
      updateHead.textContent = '关于与更新'
      const updateHint = document.createElement('div')
      updateHint.className = 'modal-hint'
      updateHint.textContent = `当前版本：${APP_VERSION}`
      const updateBtn = makeBtn('检查更新', 'btn-primary modal-btn-small', () => void checkForUpdates(true))
      updateSection.append(updateHead, updateHint, updateBtn)
      body.append(updateSection)

      void loadCookies()
    },
    footer: (close) => [
      makeBtn('取消', 'btn-default', () => close()),
      makeBtn('保存', 'btn-primary', () => {
        const timeout = Number(timeoutInput.value)
        if (!Number.isFinite(timeout) || timeout < 1 || timeout > 600) {
          showToast('超时时间请输入 1–600 之间的整数秒', 'error')
          timeoutInput.focus()
          return
        }
        saveSettings({
          timeoutSecs: Math.round(timeout),
          followRedirects: redirectChk.checked,
          proxy: proxyInput.value.trim(),
          acceptInvalidCerts: certChk.checked,
          maskSensitive: maskChk.checked,
        })
        refreshExistingMasking()
        close()
        showToast('设置已保存', 'success')
      }),
    ],
  })
}

// ---------- 使用说明 ----------

function openHelpModal() {
  openModal({
    title: '使用说明',
    wide: true,
    cardClass: 'help-card',
    build: (body) => {
      const guide = document.createElement('div')
      guide.className = 'help-guide'

      const nav = document.createElement('div')
      nav.className = 'help-nav'
      const sections: Array<{ id: string; icon: string; title: string; html: string }> = [
        {
          id: 'quick',
          icon: '🚀',
          title: '快速上手',
          html: `<ul>
            <li>在顶部选择 <b>HTTP</b> / <b>WebSocket</b> / <b>SSE</b> 协议模式；HTTP 模式选择方法（GET / POST / PUT / DELETE 等）后点击 <b>发送</b>，发送过程中再点一次按钮会<b>取消请求</b>。</li>
            <li>请求体支持 <code>raw</code>、<code>json</code>、<code>graphql</code>、<code>text</code>、<code>form-data</code>；GraphQL 填写查询与 Variables，按标准 <code>{ query, variables }</code> JSON 发送；form-data 选择本地文件后会以真正的 multipart 上传。</li>
            <li>点击「代码片段」可按本次实际发送的请求生成 cURL、JavaScript fetch/axios、Python requests、Go net/http 代码；环境变量与动态变量会替换为真实值，并支持一键复制。</li>
            <li><b>参数</b> 标签页与地址栏中的查询串双向联动，勾选/取消勾选可临时停用某一行；请求头同样支持逐行启停。</li>
            <li>请求区与响应区之间的横条可以<b>上下拖动</b>调整两块区域的高度，双击横条重置。</li>
          </ul>`,
        },
        {
          id: 'env',
          icon: '🌱',
          title: '环境变量与动态变量',
          html: `<ul>
            <li>在左侧「环境」下拉切换当前环境；「变量」标签页可查看当前环境的键值，敏感字段默认遮蔽，点「管理」增删环境与变量。</li>
            <li>在地址、参数、请求头、请求体和表单字段里写 <code>{{变量名}}</code>，发送时按「批量参数 → 当前环境 → 全局变量」取值；未定义的变量保持原样。全局变量对所有环境共享，同名环境变量覆盖全局；变量值里可嵌套引用其他变量。</li>
            <li>变量可在「管理」弹窗按 <code>.env</code>（KEY=value）或 JSON 导入，也可导出 .env / 复制 JSON。</li>
            <li>内置动态变量：<code>{{$timestamp}}</code>（秒级时间戳）、<code>{{$timestampMs}}</code>（毫秒）、<code>{{$isoDate}}</code>、<code>{{$isoDateTime}}</code>、<code>{{$uuid}}</code>、<code>{{$randomInt}}</code>、<code>{{$randomInt(1,100)}}</code>、<code>{{$randomString}}</code>。</li>
          </ul>`,
        },
        {
          id: 'auth',
          icon: '🔐',
          title: '鉴权与 Cookies',
          html: `<ul>
            <li>点击工具栏的鉴权按钮，可选择 <b>Bearer Token</b>、<b>Basic Auth</b>、<b>API Key</b> 或 <b>自定义请求头</b>；应用后会写入当前请求头并随请求一起保存。</li>
            <li>服务端通过 <code>Set-Cookie</code> 下发的 Cookie 会自动携带；在「设置 → Cookies」中可查看、新增、删除或清空，Cookies 已持久化保存，重启应用后仍然保留。</li>
            <li>WebSocket / SSE 鉴权通常需把 Token 放在 URL 查询参数中，浏览器原生长连接 API 不支持手动添加自定义请求头。</li>
          </ul>`,
        },
        {
          id: 'script',
          icon: '⚡',
          title: '前置脚本',
          html: `<p>在「前置脚本」标签页编写发送前执行的脚本（支持 <code>await</code>），可以动态修改请求、读写当前环境变量并输出日志：</p>
            <pre>env.set('sign', 'abc')
request.setHeader('sign', env.get('sign'))
request.url = request.url + '&from=script'
// 也可以直接返回覆盖：return { url, method, headers, body }</pre>
            <ul>
              <li><code>request.method / url / body / headers</code>，以及 <code>request.setHeader(name, value)</code>、<code>request.removeHeader(name)</code>。</li>
              <li><code>env.get(name)</code> / <code>env.set(name, value)</code>：读取或写入当前环境变量（立即保存）。</li>
              <li><code>log(...)</code>：在右下角提示中显示脚本输出。</li>
              <li>保存请求和批量运行时都会执行脚本；脚本出错会中止本次发送并提示原因。</li>
            </ul>`,
        },
        {
          id: 'organize',
          icon: '🗂️',
          title: '已保存、收藏与历史',
          html: `<ul>
            <li><b>保存</b>会把当前请求存入「已保存」：首次保存会弹出选择框，可输入名称并选择分组（也可直接新建分组），之后再次保存会直接更新原记录；<b>收藏</b>是独立标记，不会把请求从已保存或分组中移走，取消收藏也不会删除记录。</li>
            <li>从已保存删除会同时取消该请求的收藏，任何删除/移出操作都会先弹出确认框。</li>
            <li>侧边栏通过顶部「已保存 / 收藏夹 / 历史」切换，每个分类拥有完整列表空间；「已保存」按文件夹分组展示，点击分组可收起/展开；点击环境旁的「搜索」或按 <code>Ctrl + K</code> 可同时筛选历史记录、收藏夹和已保存数据。</li>
            <li>每次发送（含批量运行）都会写入「历史记录」并保存当次响应；点击历史记录可回看当时的响应体、响应头与状态码。历史列表支持按关键词、方法和状态筛选，悬停可「副本」新开标签或「存为」已保存请求。</li>
          </ul>`,
        },
        {
          id: 'response',
          icon: '🔍',
          title: '响应查看、示例与对比',
          html: `<ul>
            <li>响应体自动识别 JSON / XML / 表单文本并高亮；JSON 键与值分色，点击大括号会高亮配对的另一半。</li>
            <li><b>格式化 JSON</b> 整理请求体；<b>复制入参 / 复制出参</b> 一键复制。</li>
            <li><b>存为示例</b> 把当前响应保存到「示例库」，方便留档典型响应；<b>对比</b> 可在当前响应、示例和历史响应之间做行级差异对比（JSON 会先格式化，新增绿色、删除红色）。</li>
            <li>二进制响应会显示类型与大小，可预览图片或下载响应文件。</li>
          </ul>`,
        },
        {
          id: 'assert',
          icon: '✅',
          title: '断言、变量提取与批量运行',
          html: `<ul>
            <li><b>断言</b> 标签页支持状态码（等于 / 不等于 / 区间 / 2xx 成功）、JSON 字段（等于 / 包含 / 存在 / 类型为 / 数组长度 / 大小比较）、响应头（等于 / 不等于 / 包含 / 存在）、响应体包含 / 为空、正则匹配和耗时校验，发送后自动评估。</li>
            <li><b>提取变量</b> 可从 JSON、正则、响应头、状态码或响应体中取值并写回当前环境；正则末尾加 <code>#2</code> 可取第 2 个捕获组，供后续请求使用。</li>
            <li><b>批量运行</b> 按顺序执行已保存请求；每条请求发送前重新读取当前环境变量，前一条提取的变量会立即供后续请求使用，适合「先登录取 token 再调业务接口」。</li>
            <li><b>参数文件批量</b>：在批量运行弹窗切换到「参数文件批量」，选择一个已保存请求和含多批参数的 CSV / TSV / JSON 文件，按文件顺序逐批发送；每次请求的批次参数、入参（方法 / URL / 请求头 / 请求体）和出参（状态码 / 耗时 / 响应头 / 响应体）都会记录在运行日志中，完成后自动保存为 JSON 到「下载」文件夹。
              <ul>
                <li><b>CSV / TSV</b>：第一行是列名，每行一批参数；<b>JSON</b>：对象数组，每项一批参数。</li>
                <li>在 URL、查询参数、请求头、请求体、前置脚本中用 <code>{{列名}}</code> 引用文件列；批量运行时，该行参数会覆盖同名环境变量。</li>
                <li>POST JSON 模板只需把每批变化的字段写成占位符，固定字段保持原样，例如：</li>
<pre>{
  "saleChannel": 19001,
  "method": "GET",
  "urlParams": {
    "order_sn_list": "{{order_sn_list}}",
    "response_optional_fields": "buyer_user_id,order_sn_list,..."
  },
  "bodyParams": {},
  "url": "/api/v2/order/get_order_detail"
}</pre>
                <li>对应的 CSV 示例：</li>
<pre>order_sn_list
261214TMQ2A6NM
261215XXXXXXXXX</pre>
                <li>字符串占位符要写在双引号内；数字、布尔值不加引号。空对象（如 <code>bodyParams</code>）保持 <code>{}</code>，不要删除字段；请求头需包含 <code>Content-Type: application/json</code>。</li>
                <li>日志可在弹窗内展开每一批查看，也可一键复制；运行结束后会自动生成 JSON 日志并保存到「下载」文件夹。</li>
                <li>批量运行结果支持导出 <b>HTML 报告</b>（可直接浏览器打开查看统计、断言与快照）、<b>JUnit XML</b>（可接入 CI / 测试平台）和 <b>JSON 报告</b>（便于二次处理）。</li>
              </ul>
            </li>
          </ul>`,
        },
        {
          id: 'import',
          icon: '📦',
          title: '导入、导出与备份',
          html: `<ul>
            <li><b>从 curl 导入</b>：粘贴 curl 命令解析并填入编辑器，不会自动发送。</li>
            <li><b>OpenAPI / Swagger / Postman</b>：选择或粘贴 JSON 文件，批量导入并保存，自动创建文件夹（支持 OpenAPI 3、Swagger 2、Postman Collection v2.x）。</li>
            <li><b>导出本地数据</b>：把已保存的请求、收藏、文件夹、历史、环境变量和设置打包为 JSON 保存到「下载」文件夹；<b>从备份恢复</b> 只追加数据，不覆盖已有记录。</li>
          </ul>`,
        },
        {
          id: 'tabs',
          icon: '⌨️',
          title: '标签页与快捷键',
          html: `<ul>
            <li>顶部可同时打开多个请求标签页，支持横向滚动与滚轮滚动；重启软件后自动恢复上次的标签与草稿。</li>
            <li>在标签上右键可「关闭其他 / 关闭左侧 / 关闭右侧」。</li>
            <li><b>WebSocket</b> 模式填写 <code>ws://</code> 或 <code>wss://</code> 地址后连接，连接成功可把请求体作为文本消息发送，也可点「断开连接」主动关闭；<b>SSE</b> 模式填写 <code>http://</code> 或 <code>https://</code> 地址后订阅服务端推送，收发消息显示在响应区。</li>
            <li>快捷键：<code>Ctrl + T</code> 新建标签，<code>Ctrl + W</code> 关闭当前标签，<code>Ctrl + K</code> 打开搜索，<code>Ctrl + Enter</code> 发送/取消请求，<code>F1</code> 打开使用说明，<code>Esc</code> 关闭弹窗。</li>
          </ul>`,
        },
        {
          id: 'storage',
          icon: '💾',
          title: '本地数据存储',
          html: `<ul>
            <li>已保存的请求、收藏、历史记录、响应示例和文件夹保存在本机 SQLite 数据库（<code>%APPDATA%\\restlite\\restlite.db</code>）。</li>
            <li>环境变量、请求设置和标签页草稿保存在本机应用存储中；所有数据均不上传云端。</li>
          </ul>`,
        },
      ]

      sections.forEach((sec) => {
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.className = 'help-nav-btn'
        btn.textContent = `${sec.icon} ${sec.title}`
        btn.addEventListener('click', () => {
          const target = guide.querySelector<HTMLElement>(`#help-sec-${sec.id}`)
          const scroller = guide.closest('.modal-body') as HTMLElement | null
          if (target && scroller) {
            const delta = target.getBoundingClientRect().top - scroller.getBoundingClientRect().top
            scroller.scrollTop = Math.max(0, scroller.scrollTop + delta - 8)
          } else {
            target?.scrollIntoView({ behavior: 'auto', block: 'start' })
          }
        })
        nav.appendChild(btn)
      })

      const cards = document.createElement('div')
      cards.className = 'help-sections'
      sections.forEach((sec) => {
        const card = document.createElement('section')
        card.className = 'help-section'
        card.id = `help-sec-${sec.id}`
        const head = document.createElement('div')
        head.className = 'help-section-title'
        head.textContent = `${sec.icon} ${sec.title}`
        const content = document.createElement('div')
        content.className = 'help-section-body'
        content.innerHTML = sec.html
        card.append(head, content)
        cards.appendChild(card)
      })

      guide.append(nav, cards)
      body.append(guide)
    },
    footer: (close) => [makeBtn('知道了', 'btn-primary', () => close())],
  })
}

// ---------- 环境变量管理弹窗 ----------

const GLOBAL_SCOPE = '__global__'

function openVarsModal() {
  let draft: Environment[] = loadEnvs().map((e) => ({
    id: e.id,
    name: e.name,
    vars: e.vars.map((v) => ({ ...v })),
  }))
  let draftGlobals: EnvVar[] = loadGlobals().map((v) => ({ ...v }))
  let selectedId = getActiveEnvId(draft)
  let box!: HTMLElement
  let nameInput!: HTMLInputElement
  let envSelect!: HTMLSelectElement
  let addEnvBtn!: HTMLButtonElement
  let delEnvBtn!: HTMLButtonElement
  let importFile!: HTMLInputElement
  const rows: Array<{ row: HTMLElement; keyInput: HTMLInputElement; valInput: HTMLInputElement }> = []

  const isGlobal = () => selectedId === GLOBAL_SCOPE
  const currentEnv = () => draft.find((e) => e.id === selectedId) ?? draft[0]
  const currentVars = (): EnvVar[] => (isGlobal() ? draftGlobals : currentEnv().vars)
  const setCurrentVars = (vars: EnvVar[]) => {
    if (isGlobal()) draftGlobals = vars
    else currentEnv().vars = vars
  }

  const addRow = (k = '', v = '') => {
    const row = document.createElement('div')
    row.className = 'modal-row'
    const keyInput = document.createElement('input')
    keyInput.className = 'modal-input grow'
    keyInput.placeholder = '变量名（如 baseUrl）'
    keyInput.value = k
    const valInput = document.createElement('input')
    valInput.className = 'modal-input grow'
    valInput.placeholder = '变量值'
    valInput.value = v
    const applyMaskType = () => {
      valInput.type = maskSensitiveEnabled() && isSensitiveKey(keyInput.value) ? 'password' : 'text'
    }
    keyInput.addEventListener('input', applyMaskType)
    applyMaskType()
    const del = document.createElement('button')
    del.type = 'button'
    del.className = 'btn-del'
    del.textContent = '×'
    del.title = '删除该变量'
    del.addEventListener('click', async () => {
      if (!(await confirmModal('删除变量', '确定删除这个变量吗？'))) return
      const idx = rows.findIndex((r) => r.row === row)
      if (idx >= 0) rows.splice(idx, 1)
      row.remove()
    })
    row.append(keyInput, valInput, del)
    box.appendChild(row)
    rows.push({ row, keyInput, valInput })
  }

  const collectRows = (): EnvVar[] => {
    const vars: EnvVar[] = []
    rows.forEach(({ keyInput, valInput }) => {
      const key = keyInput.value.trim()
      if (!key) return
      vars.push({ key, value: valInput.value })
    })
    return vars
  }

  const commitRows = () => setCurrentVars(collectRows())

  const renderRows = () => {
    box.innerHTML = ''
    rows.length = 0
    currentVars().forEach((v) => addRow(v.key, v.value))
    if (!currentVars().length) addRow()
  }

  const updateScopeControls = () => {
    const global = isGlobal()
    nameInput.classList.toggle('hidden', global)
    addEnvBtn.classList.toggle('hidden', global)
    delEnvBtn.classList.toggle('hidden', global)
    nameInput.value = global ? '' : currentEnv().name
  }

  const refreshHeader = () => {
    envSelect.innerHTML = ''
    const gOpt = document.createElement('option')
    gOpt.value = GLOBAL_SCOPE
    gOpt.textContent = '🌐 全局变量（所有环境共享）'
    envSelect.appendChild(gOpt)
    draft.forEach((env) => {
      const opt = document.createElement('option')
      opt.value = env.id
      opt.textContent = env.name
      envSelect.appendChild(opt)
    })
    envSelect.value = selectedId
    updateScopeControls()
  }

  const mergeImport = (text: string) => {
    const parsed = parseVarText(text)
    if (!parsed.length) {
      showToast('未解析到有效变量（支持 JSON 对象或 KEY=value）', 'error')
      return
    }
    commitRows()
    const existing = new Map(currentVars().map((v) => [v.key.trim(), v.value]))
    parsed.forEach((v) => existing.set(v.key.trim(), v.value))
    setCurrentVars(Array.from(existing.entries()).map(([key, value]) => ({ key, value })))
    renderRows()
    showToast(`已导入 ${parsed.length} 个变量（同名覆盖）`, 'success')
  }

  const exportEnvText = async () => {
    commitRows()
    const vars = currentVars()
    if (!vars.length) {
      showToast('当前作用域还没有变量可导出', 'error')
      return
    }
    try {
      const name = isGlobal() ? 'restlite-global-vars.env' : `restlite-${currentEnv().name}-vars.env`
      const path = await api.exportBackupFile(toVarEnvText(vars), name)
      showToast('已导出 .env 到「下载」文件夹', 'success')
      await api.revealInFolder(path)
    } catch (e) {
      showToast(`导出失败：${String(e instanceof Error ? e.message : e)}`, 'error')
    }
  }

  const copyJson = async () => {
    commitRows()
    const ok = await copyToClipboard(toVarJson(currentVars()))
    showToast(ok ? '已复制变量 JSON' : '复制失败', ok ? 'success' : 'error')
  }

  openModal({
    title: '环境变量',
    wide: true,
    build: (body) => {
      const hint = document.createElement('div')
      hint.className = 'modal-hint'
      hint.textContent = '全局变量对所有环境生效；同名的环境变量会覆盖全局值。发送请求时按「批量参数 → 当前环境 → 全局」取值；响应提取的结果写入当前环境。变量值里可再引用其他变量，如 baseUrl={{host}}。'
      const bar = document.createElement('div')
      bar.className = 'env-editor-bar'

      envSelect = document.createElement('select')
      envSelect.className = 'modal-select env-edit-select'
      envSelect.title = '切换要编辑的作用域（全局或某个环境）'
      envSelect.addEventListener('change', () => {
        commitRows()
        selectedId = envSelect.value
        refreshHeader()
        renderRows()
      })

      nameInput = document.createElement('input')
      nameInput.className = 'modal-input grow'
      nameInput.placeholder = '环境名称（可重命名）'
      nameInput.addEventListener('input', () => {
        if (isGlobal()) return
        currentEnv().name = nameInput.value
        const opt = [...envSelect.options].find((o) => o.value === selectedId)
        if (opt) opt.textContent = nameInput.value.trim() || '未命名环境'
      })

      addEnvBtn = makeBtn('＋ 新建环境', 'btn-default modal-btn-small', () => {
        commitRows()
        let n = 1
        let name = '新环境'
        while (draft.some((e) => e.name === name)) name = `新环境 ${++n}`
        const env: Environment = { id: makeEnvId(), name, vars: [] }
        draft.push(env)
        selectedId = env.id
        refreshHeader()
        renderRows()
        nameInput.focus()
        nameInput.select()
      })

      delEnvBtn = makeBtn('删除环境', 'btn-danger-soft modal-btn-small', async () => {
        if (draft.length <= 1) {
          showToast('至少保留一个环境', 'error')
          return
        }
        const env = currentEnv()
        if (!(await confirmModal('删除环境', `确定删除环境「${env.name}」吗？其中的变量会一并删除，不影响其他环境。`))) return
        const idx = draft.findIndex((e) => e.id === selectedId)
        draft.splice(idx, 1)
        selectedId = draft[Math.max(0, idx - 1)].id
        refreshHeader()
        renderRows()
      })

      bar.append(envSelect, nameInput, addEnvBtn, delEnvBtn)

      box = document.createElement('div')
      box.className = 'kv-container env-vars-box'

      const toolRow = document.createElement('div')
      toolRow.className = 'env-import-bar'
      const addVarBtn = makeBtn('＋ 新增变量', 'btn-add-kv', () => addRow())
      const importBtn = makeBtn('导入 .env / JSON', 'btn-default modal-btn-small', () => {
        importFile.value = ''
        importFile.click()
      })
      const exportBtn = makeBtn('导出 .env', 'btn-default modal-btn-small', exportEnvText)
      const copyJsonBtn = makeBtn('复制 JSON', 'btn-default modal-btn-small', copyJson)
      importFile = document.createElement('input')
      importFile.type = 'file'
      importFile.accept = '.env,.json,.txt,text/plain,application/json'
      importFile.className = 'hidden'
      importFile.addEventListener('change', () => {
        const f = importFile.files?.[0]
        if (!f) return
        const reader = new FileReader()
        reader.onload = () => mergeImport(String(reader.result || ''))
        reader.onerror = () => showToast('读取文件失败', 'error')
        reader.readAsText(f)
      })
      toolRow.append(addVarBtn, importBtn, exportBtn, copyJsonBtn, importFile)

      body.append(hint, bar, box, toolRow)
      refreshHeader()
      renderRows()
    },
    footer: (close) => [
      makeBtn('取消', 'btn-default', () => close()),
      makeBtn('保存', 'btn-primary', () => {
        commitRows()
        draft.forEach((e) => {
          e.name = e.name.trim() || '未命名环境'
        })
        saveEnvs(draft)
        saveGlobals(draftGlobals)
        if (!isGlobal()) localStorage.setItem(ACTIVE_ENV_KEY, selectedId)
        visibleEnvVars.clear()
        renderEnvSelect()
        renderEnvVarsPanel()
        close()
        showToast(isGlobal() ? '全局变量已保存' : `环境已保存，当前环境：${currentEnv().name}`, 'success')
      }),
    ],
  })
}

// ---------- 响应变量提取弹窗 ----------

function openExtractModal() {
  const tab = activeTab()
  const refs: Array<{
    row: HTMLElement
    nameInput: HTMLInputElement
    typeSel: HTMLSelectElement
    exprInput: HTMLInputElement
  }> = []
  let listBox!: HTMLElement
  let preview!: HTMLElement

  const EXTRACT_TYPES: Array<[ExtractType, string, string]> = [
    ['json', 'JSON 路径', '路径，如 data.token 或 data.items[0].id'],
    ['regex', '正则表达式', '如 "token":"([^"]+)"；#2 表示取第 2 个捕获组'],
    ['header', '响应头', '响应头名称，如 set-cookie'],
    ['status', '状态码', '无需填写表达式'],
    ['body', '整段响应体', '无需填写表达式'],
  ]

  const updateExprUi = (typeSel: HTMLSelectElement, exprInput: HTMLInputElement) => {
    const meta = EXTRACT_TYPES.find(([t]) => t === typeSel.value) ?? EXTRACT_TYPES[0]
    exprInput.placeholder = meta[2]
    exprInput.disabled = typeSel.value === 'status' || typeSel.value === 'body'
    if (exprInput.disabled) exprInput.value = ''
  }

  const addRuleRow = (rule?: ExtractRule) => {
    const row = document.createElement('div')
    row.className = 'extract-row'
    const nameInput = document.createElement('input')
    nameInput.className = 'extract-name'
    nameInput.placeholder = '变量名（如 token）'
    nameInput.value = rule?.name ?? ''
    const typeSel = document.createElement('select')
    typeSel.className = 'modal-select assert-select extract-type'
    EXTRACT_TYPES.forEach(([v, label]) => {
      const opt = document.createElement('option')
      opt.value = v
      opt.textContent = label
      typeSel.appendChild(opt)
    })
    typeSel.value = rule?.type ?? 'json'
    const exprInput = document.createElement('input')
    exprInput.className = 'extract-expr'
    exprInput.value = rule?.expr ?? ''
    updateExprUi(typeSel, exprInput)
    typeSel.addEventListener('change', () => updateExprUi(typeSel, exprInput))
    const del = document.createElement('button')
    del.type = 'button'
    del.className = 'btn-del'
    del.textContent = '×'
    del.title = '删除这条提取规则'
    del.addEventListener('click', async () => {
      if (!(await confirmModal('删除提取规则', '确定删除这条提取规则吗？'))) return
      const idx = refs.findIndex((r) => r.row === row)
      if (idx >= 0) refs.splice(idx, 1)
      row.remove()
    })
    row.append(nameInput, typeSel, exprInput, del)
    listBox.appendChild(row)
    refs.push({ row, nameInput, typeSel, exprInput })
  }

  const collectRules = (): ExtractRule[] =>
    refs
      .map(({ nameInput, typeSel, exprInput }) => ({
        name: nameInput.value.trim(),
        type: typeSel.value as ExtractType,
        expr: exprInput.value.trim(),
      }))
      .filter((r) => r.name)

  const testExtract = () => {
    const rules = collectRules()
    if (!rules.length) {
      preview.textContent = '还没有填写提取规则（至少需要变量名和表达式）。'
      return
    }
    if (!tab.response) {
      preview.textContent = '当前标签页还没有响应，请先发送一次请求再测试。'
      return
    }
    if (tab.response.is_binary) {
      preview.textContent = '当前响应是二进制内容，无法按文本/JSON 提取（状态码类型除外）。'
    }
    const lines = rules.map((r) => {
      const res = runExtractRule(r, tab.response!)
      return res.ok ? `✓ ${r.name} = ${res.value.length > 120 ? res.value.slice(0, 120) + '…' : res.value}` : `✗ ${r.name}：${res.error}`
    })
    preview.textContent = lines.join('\n')
  }

  openModal({
    title: '响应变量提取',
    wide: true,
    build: (body) => {
      const envName = getActiveEnv().name
      const hint = document.createElement('div')
      hint.className = 'modal-hint'
      hint.textContent = `发送请求后自动按规则从响应中提取，并写入当前环境「${envName}」的同名变量（已存在则更新）。后续请求可用 {{变量名}} 引用，适合登录取 token 再调其他接口。`
      listBox = document.createElement('div')
      listBox.className = 'extract-list'
      tab.extractRules.forEach((r) => addRuleRow(r))
      body.append(hint, listBox)
      body.append(makeBtn('＋ 新增提取规则', 'btn-add-kv', () => addRuleRow()))
      const testRow = document.createElement('div')
      testRow.className = 'modal-row'
      testRow.append(makeBtn('用当前响应测试提取', 'btn-default modal-btn-small', testExtract))
      preview = document.createElement('pre')
      preview.className = 'extract-preview'
      preview.textContent = '点击「用当前响应测试提取」可预览结果；保存规则后，每次发送请求都会自动提取。'
      body.append(testRow, preview)
    },
    footer: (close) => [
      makeBtn('取消', 'btn-default', () => close()),
      makeBtn('保存规则', 'btn-primary', () => {
        const rules = collectRules()
        tab.extractRules = rules
        schedulePersistTabs()
        if (tab.response) {
          tab.extractSummary = runExtractRulesAndCommit(rules, tab.response, true)
          renderExtractInfo(tab.extractSummary)
        }
        close()
        if (!rules.length) showToast('已清空提取规则', 'success')
        else showToast(`已保存 ${rules.length} 条提取规则`, 'success')
      }),
    ],
  })
}

// ---------- 批量运行：参数文件解析与日志辅助 ----------

interface BatchParamSet {
  columns: string[]
  rows: Array<{ index: number; values: Record<string, string> }>
  format: 'csv' | 'tsv' | 'json'
  delimiter?: string
}

interface BatchParamRequestLog {
  method: string
  url: string
  headers: Array<[string, string]>
  body_type: string
  body: string | null
  form_data: FormField[] | null
  options: RequestOptions | null
}

interface BatchParamResponseLog {
  status: number
  status_text: string
  headers: Array<[string, string]>
  body: string
  is_binary: boolean
  content_type: string
  body_size: number
  duration_ms: number
}

interface BatchParamLogEntry {
  index: number
  params: Record<string, string>
  state: 'pending' | 'running' | 'done' | 'error' | 'cancelled' | 'stopped'
  started_at: string
  finished_at?: string
  request?: BatchParamRequestLog
  response?: BatchParamResponseLog
  error?: string
  assert_results?: AssertResult[]
  extract_summary?: string
  passed?: boolean
}

interface ReportAssertion {
  type: AssertType
  target: string
  op: string
  expected: string
  passed: boolean
  actual: string
  message: string
}

interface ReportCase {
  name: string
  method: string
  url: string
  state: string
  status: number | null
  statusText: string
  durationMs: number | null
  passed: boolean | null
  error: string | null
  extractSummary: string
  assertions: ReportAssertion[]
  params: Record<string, string>
  request: unknown
  response: unknown
}

interface ReportMeta {
  mode: 'sequence' | 'params'
  file?: string
  columns?: string[]
  request?: { id: number; name: string; method: string; url: string } | null
}

function reportStats(cases: ReportCase[]) {
  const success = cases.filter((c) => c.state === 'done' && c.passed).length
  const failed = cases.filter((c) => c.state === 'error' || (c.state === 'done' && c.passed === false)).length
  const cancelled = cases.filter((c) => c.state === 'cancelled' || c.state === 'stopped').length
  const skipped = cases.filter((c) => c.state === 'pending' || c.state === 'running').length
  return { total: cases.length, success, failed, cancelled, skipped }
}

function normalizeAssertions(assertions: AssertResult[] | undefined): ReportAssertion[] {
  return (assertions ?? []).map((a) => ({
    type: a.rule.type,
    target: a.rule.target,
    op: a.rule.op,
    expected: a.rule.expected,
    passed: a.passed,
    actual: a.actual,
    message: a.message,
  }))
}

function buildReportObject(title: string, meta: ReportMeta, cases: ReportCase[]) {
  const stats = reportStats(cases)
  return {
    tool: 'RestLite',
    type: 'batch-test-report',
    title,
    generated_at: new Date().toISOString(),
    mode: meta.mode,
    meta,
    ...stats,
    cases,
  }
}

function buildReportHtml(cases: ReportCase[], meta: ReportMeta, title: string): string {
  const stats = reportStats(cases)
  const rows = cases.map((c, i) => {
    const stateClass = c.passed ? 'ok' : c.error || c.state === 'error' ? 'err' : c.state === 'cancelled' || c.state === 'stopped' ? 'skip' : 'warn'
    const status = c.status == null ? '—' : String(c.status)
    const duration = c.durationMs == null ? '—' : `${c.durationMs} ms`
    const result = c.passed == null ? c.state : c.passed ? '通过' : '失败'
    const assertions = c.assertions
      .map((a) => `<li class="${a.passed ? 'ok' : 'err'}">${escapeHtml(assertRuleText({ type: a.type, target: a.target, op: a.op, expected: a.expected }))}：${escapeHtml(a.message)}（实际：${escapeHtml(a.actual)}）</li>`)
      .join('')
    const params = Object.keys(c.params).length
      ? `<details><summary>批次参数</summary><pre>${escapeHtml(JSON.stringify(c.params, null, 2))}</pre></details>`
      : ''
    const request = c.request ? `<details><summary>请求快照</summary><pre>${escapeHtml(JSON.stringify(c.request, null, 2))}</pre></details>` : ''
    const response = c.response ? `<details><summary>响应快照</summary><pre>${escapeHtml(JSON.stringify(c.response, null, 2))}</pre></details>` : ''
    const error = c.error ? `<div class="err">${escapeHtml(c.error)}</div>` : ''
    const extract = c.extractSummary ? `<div class="extract">${escapeHtml(c.extractSummary)}</div>` : ''
    return `<tr class="${stateClass}">
      <td>${i + 1}</td>
      <td><span class="method">${escapeHtml(c.method)}</span><br><b>${escapeHtml(c.name)}</b><br><span class="url" title="${escapeHtml(c.url)}">${escapeHtml(c.url)}</span></td>
      <td>${status}</td>
      <td>${duration}</td>
      <td><span class="badge ${stateClass}">${escapeHtml(result)}</span></td>
      <td><ul>${assertions}</ul></td>
      <td>${params}${request}${response}${error}${extract}</td>
    </tr>`
  }).join('')

  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="UTF-8"><title>${escapeHtml(title)}</title>
<style>
:root{--bg:#f6f8fb;--card:#fff;--text:#172033;--muted:#667085;--border:#e6eaf2;--ok:#12805c;--err:#d92d20;--warn:#b54708;--skip:#667085}
*{box-sizing:border-box}body{margin:0;padding:28px;background:var(--bg);color:var(--text);font-family:Segoe UI,Microsoft YaHei,Arial,sans-serif}h1{font-size:24px;margin:0 0 8px}h2{font-size:16px;margin:24px 0 12px}.meta{color:var(--muted);margin-bottom:18px}.cards{display:flex;gap:12px;flex-wrap:wrap;margin:18px 0}.card{background:var(--card);border:1px solid var(--border);border-radius:14px;padding:14px 18px;min-width:110px}.card b{display:block;font-size:22px}.ok{color:var(--ok)}.err{color:var(--err)}.warn{color:var(--warn)}.skip{color:var(--skip)}table{width:100%;border-collapse:collapse;background:var(--card);border:1px solid var(--border);border-radius:16px;overflow:hidden}th,td{border-top:1px solid var(--border);padding:10px 12px;vertical-align:top;text-align:left}th{background:#f9fafd;color:var(--muted);font-size:12px}.method{font-weight:700;font-size:12px;color:#3538cd}.url{color:var(--muted);font-size:12px}.badge{display:inline-block;border-radius:999px;padding:3px 10px;font-size:12px}.badge.ok{background:#ecfdf3}.badge.err{background:#fef3f2}.badge.skip{background:#f2f4f7}.badge.warn{background:#fffaeb}ul{margin:0;padding-left:16px}details{margin:6px 0}summary{cursor:pointer;color:#3538cd}pre{white-space:pre-wrap;word-break:break-word;background:#f9fafd;border:1px solid var(--border);border-radius:10px;padding:10px;font-size:12px}
</style></head><body>
<h1>${escapeHtml(title)}</h1>
<div class="meta">生成时间：${escapeHtml(new Date().toISOString())}${meta.file ? ` · 参数文件：${escapeHtml(meta.file)}` : ''}</div>
<div class="cards">
  <div class="card">总用例<b>${stats.total}</b></div>
  <div class="card ok">通过<b>${stats.success}</b></div>
  <div class="card err">失败<b>${stats.failed}</b></div>
  <div class="card skip">取消/停止<b>${stats.cancelled}</b></div>
</div>
<table><thead><tr><th>#</th><th>请求</th><th>状态码</th><th>耗时</th><th>结果</th><th>断言</th><th>详情</th></tr></thead><tbody>${rows}</tbody></table>
</body></html>`
}

function buildReportJunit(cases: ReportCase[], suiteName: string): string {
  const stats = reportStats(cases)
  const time = cases.reduce((sum, c) => sum + (c.durationMs ?? 0), 0) / 1000
  const testcases = cases.map((c, i) => {
    const name = escapeXml(c.name || `case-${i + 1}`)
    const classname = escapeXml(`${c.method} ${c.url}`)
    const duration = String((c.durationMs ?? 0) / 1000)
    if (c.state === 'error' || c.error) {
      return `<testcase name="${name}" classname="${classname}" time="${duration}"><failure message="${escapeXml(c.error ?? '请求出错')}">${escapeXml(c.assertions.map((a) => `${a.message}`).join('\n'))}</failure></testcase>`
    }
    if (c.state === 'cancelled' || c.state === 'stopped') {
      return `<testcase name="${name}" classname="${classname}" time="${duration}"><skipped/></testcase>`
    }
    if (c.passed === false) {
      const failed = c.assertions.filter((a) => !a.passed)
      const message = escapeXml(failed.map((a) => a.message).join('\n') || '断言未通过')
      return `<testcase name="${name}" classname="${classname}" time="${duration}"><failure message="${message}">${message}</failure></testcase>`
    }
    return `<testcase name="${name}" classname="${classname}" time="${duration}"/>`
  }).join('')
  return `<?xml version="1.0" encoding="UTF-8"?>
<testsuites>
  <testsuite name="${escapeXml(suiteName)}" tests="${stats.total}" failures="${stats.failed}" errors="${stats.cancelled}" skipped="${stats.cancelled}" time="${time.toFixed(3)}" timestamp="${escapeXml(new Date().toISOString())}">
${testcases}
  </testsuite>
</testsuites>`
}

function escapeXml(s: string): string {
  return escapeHtml(s).replace(/'/g, '&apos;')
}

/** 解析 CSV/TSV 文本，支持引号包裹的逗号、换行和转义双引号 */
function parseDelimitedTable(text: string, delimiter: string): string[][] {
  const s = text.replace(/^\uFEFF/, '')
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (inQuotes) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          field += '"'
          i++
        } else {
          inQuotes = false
        }
      } else {
        field += c
      }
      continue
    }
    if (c === '"' && field === '') {
      inQuotes = true
    } else if (c === delimiter) {
      row.push(field)
      field = ''
    } else if (c === '\n') {
      row.push(field)
      field = ''
      if (row.some((cell) => cell.trim() !== '')) rows.push(row)
      row = []
    } else if (c !== '\r') {
      field += c
    }
  }
  if (inQuotes) throw new Error('CSV 引号未闭合，请检查文件内容')
  if (field.length || row.length || !rows.length) {
    row.push(field)
    if (row.some((cell) => cell.trim() !== '')) rows.push(row)
  }
  return rows
}

function detectParamDelimiter(text: string, filename: string): string {
  if (/\.(tsv)$/i.test(filename)) return '\t'
  const firstLine = text.replace(/^\uFEFF/, '').split(/\r?\n/).find((l) => l.trim()) || ''
  const tabs = (firstLine.match(/\t/g) || []).length
  const commas = (firstLine.match(/,/g) || []).length
  return tabs > commas ? '\t' : ','
}

function parseBatchParamFile(text: string, filename: string): BatchParamSet {
  if (!text.trim()) throw new Error('参数文件为空')
  const trimmed = text.replace(/^\uFEFF/, '').trimStart()
  const looksJson = /\.json$/i.test(filename) || trimmed.startsWith('[') || trimmed.startsWith('{')
  if (looksJson) {
    let data: unknown
    try {
      data = JSON.parse(text.replace(/^\uFEFF/, ''))
    } catch (e) {
      throw new Error(`JSON 解析失败：${e instanceof Error ? e.message : String(e)}`)
    }
    if (!Array.isArray(data)) {
      throw new Error('JSON 参数文件必须是数组，例如 [{"id": 1, "name": "张三"}, {"id": 2, "name": "李四"}]')
    }
    if (!data.length) throw new Error('JSON 参数数组为空，至少需要一条参数对象')
    if (data.some((item) => !item || typeof item !== 'object' || Array.isArray(item))) {
      throw new Error('JSON 数组的每一项都必须是对象（键值对）')
    }
    const columns: string[] = []
    data.forEach((item) => {
      Object.keys(item as Record<string, unknown>).forEach((key) => {
        if (!columns.includes(key)) columns.push(key)
      })
    })
    if (!columns.length) throw new Error('JSON 参数对象里没有可用字段')
    const rows = data.map((item, idx) => {
      const values: Record<string, string> = Object.create(null)
      const obj = item as Record<string, unknown>
      columns.forEach((col) => {
        const v = obj[col]
        if (v == null) values[col] = ''
        else if (typeof v === 'string') values[col] = v
        else if (typeof v === 'object') values[col] = JSON.stringify(v)
        else values[col] = String(v)
      })
      return { index: idx + 1, values }
    })
    return { columns, rows, format: 'json' }
  }

  const delimiter = detectParamDelimiter(text, filename)
  const table = parseDelimitedTable(text, delimiter)
  if (!table.length) throw new Error('参数文件为空')
  const columns = table[0].map((h) => h.trim())
  if (!columns.length || columns.every((c) => !c)) throw new Error('CSV 第一行必须是列名（表头）')
  const seen = new Set<string>()
  columns.forEach((col, i) => {
    if (!col) throw new Error(`表头第 ${i + 1} 列的列名为空`)
    if (seen.has(col)) throw new Error(`表头列名重复：${col}`)
    seen.add(col)
  })
  if (table.length < 2) throw new Error('文件只有表头，没有参数行')
  const rows = table.slice(1).map((cells, idx) => {
    const rowCells = [...cells]
    while (rowCells.length > columns.length && rowCells[rowCells.length - 1].trim() === '') rowCells.pop()
    if (rowCells.length > columns.length) {
      throw new Error(`第 ${idx + 2} 行有 ${rowCells.length} 列，超过表头的 ${columns.length} 列`)
    }
    const values: Record<string, string> = Object.create(null)
    columns.forEach((col, i) => {
      values[col] = rowCells[i] ?? ''
    })
    return { index: idx + 1, values }
  })
  return { columns, rows, format: delimiter === '\t' ? 'tsv' : 'csv', delimiter }
}

/** 收集已保存请求模板里用到的 {{变量}}（不含动态变量 $xxx） */
function collectRequestTemplateVars(item: SavedRequest): string[] {
  const parts = [item.url || '', item.headers || '', item.params || '', item.body || '', item.pre_script || '']
  const found = new Set<string>()
  parts.forEach((part) => {
    const re = /\{\{\s*([^{}\s]+)\s*\}\}/g
    let m: RegExpExecArray | null
    while ((m = re.exec(part))) {
      if (!m[1].startsWith('$')) found.add(m[1])
    }
  })
  return [...found]
}

function formatBatchParamsText(params: Record<string, string>): string {
  try {
    return JSON.stringify(params, null, 2)
  } catch {
    return String(params)
  }
}

function formatBatchRequestBody(body: string | null | undefined): string {
  if (!body) return ''
  if (isJsonText(body)) {
    try {
      return JSON.stringify(JSON.parse(body), null, 2)
    } catch {
      return body
    }
  }
  return body
}

function formatBatchRequestLog(req: BatchParamRequestLog): string {
  const lines: string[] = [`${req.method} ${req.url}`]
  if (req.headers && req.headers.length) {
    lines.push('', 'Headers:')
    req.headers.forEach(([k, v]) => lines.push(`${k}: ${v}`))
  }
  if (req.form_data && req.form_data.length) {
    lines.push('', 'Form Data:')
    req.form_data.forEach((f) => {
      lines.push(`${f.key}: ${f.file_name ? `[文件] ${f.file_name}` : f.value}`)
    })
  } else if (req.body) {
    lines.push('', 'Body:')
    lines.push(formatBatchRequestBody(req.body))
  }
  return lines.join('\n')
}

function formatBatchResponseLog(res: BatchParamResponseLog): string {
  const lines: string[] = [
    `${res.status} ${res.status_text || ''} · ${res.duration_ms} ms · ${res.body_size} bytes`,
  ]
  if (res.content_type) lines.push(`Content-Type: ${res.content_type}`)
  if (res.headers && res.headers.length) {
    lines.push('', 'Headers:')
    res.headers.forEach(([k, v]) => lines.push(`${k}: ${v}`))
  }
  lines.push('', 'Body:')
  if (res.is_binary) {
    lines.push('[二进制响应]')
  } else {
    const body = formatBatchRequestBody(res.body)
    lines.push(body.length > 12000 ? `${body.slice(0, 12000)}\n…（内容过长，界面仅展示前 12000 字符，完整内容见日志文件）` : body)
  }
  return lines.join('\n')
}

/** 生成日志文件名时间戳：YYYYMMDD-HHmmss */
function batchLogStamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

// ---------- 批量运行 ----------

function openBatchModal() {
  let stopFlag = false
  let running = false
  let currentReqId: number | null = null
  let filterFolderId: number | null = activeFolderId
  let selectedIds = new Set<number>()
  let results: Array<{
    item: SavedRequest
    state: 'pending' | 'running' | 'done' | 'error' | 'cancelled' | 'stopped'
    res?: HttpResponse
    assertResults?: AssertResult[]
    error?: string
    extractSummary?: string
    passed?: boolean
  }> = []

  let filterSel!: HTMLSelectElement
  let listBox!: HTMLElement
  let resultBox!: HTMLElement
  let summaryEl!: HTMLElement
  let progressEl!: HTMLElement
  let startBtn!: HTMLButtonElement
  let stopBtn!: HTMLButtonElement
  let selectAllBtn!: HTMLButtonElement
  let clearBtn!: HTMLButtonElement

  // 参数文件批量模式状态
  let mode: 'sequence' | 'params' = 'sequence'
  let seqView!: HTMLElement
  let paramView!: HTMLElement
  const modeButtons: HTMLButtonElement[] = []
  let paramRunning = false
  let paramStopFlag = false
  let paramReqId: number | null = null
  let paramEntries: BatchParamLogEntry[] = []
  let paramFile: File | null = null
  let parsedParams: BatchParamSet | null = null
  let paramParseError = ''
  let paramRunMeta: { request: SavedRequest; file: string; columns: string[] } | null = null
  let paramLogPath = ''
  let paramLogJson = ''
  let autoOpenIndex = -1
  const userOpenIndexes = new Set<number>()
  let paramRequestSel!: HTMLSelectElement
  let paramFileInput!: HTMLInputElement
  let paramFileNameEl!: HTMLElement
  let paramTemplateEl!: HTMLElement
  let paramFileStateEl!: HTMLElement
  let paramStartBtn!: HTMLButtonElement
  let paramStopBtn!: HTMLButtonElement
  let paramProgressEl!: HTMLElement
  let paramLogHeadActions!: HTMLElement
  let paramLogBox!: HTMLElement
  let paramLogPathEl!: HTMLElement
  let paramRevealBtn!: HTMLButtonElement
  let paramCopyLogBtn!: HTMLButtonElement

  const visibleItems = () =>
    archive.items.filter((i) => filterFolderId == null || i.folder_id === filterFolderId)

  const selectVisible = () => {
    selectedIds = new Set(visibleItems().map((i) => i.id))
  }

  const updateSelectionSummary = () => {
    const total = visibleItems().length
    summaryEl.textContent = running
      ? `正在按顺序运行 ${results.length} 条请求…`
      : total
        ? `共 ${total} 条，已选择 ${visibleItems().filter((i) => selectedIds.has(i.id)).length} 条`
        : '还没有可运行的已保存请求'
    startBtn.disabled = running || !visibleItems().some((i) => selectedIds.has(i.id))
    startBtn.textContent = running ? '运行中…' : '▶ 运行选中请求'
    stopBtn.disabled = !running
    updateModeButtons()
  }

  const renderList = () => {
    listBox.innerHTML = ''
    const items = visibleItems()
    if (!items.length) {
      const empty = document.createElement('div')
      empty.className = 'batch-empty'
      empty.textContent = filterFolderId != null ? '该文件夹下暂无请求' : '还没有已保存请求，请先在编辑器保存请求'
      listBox.appendChild(empty)
      updateSelectionSummary()
      return
    }
    items.forEach((item) => {
      const row = document.createElement('label')
      row.className = 'batch-item'
      const chk = document.createElement('input')
      chk.type = 'checkbox'
      chk.checked = selectedIds.has(item.id)
      chk.addEventListener('change', () => {
        if (chk.checked) selectedIds.add(item.id)
        else selectedIds.delete(item.id)
        updateSelectionSummary()
      })
      const badge = document.createElement('span')
      badge.className = `method-badge ${methodBadge(item.method)}`
      badge.textContent = item.method
      const info = document.createElement('span')
      info.className = 'batch-item-info'
      const name = document.createElement('span')
      name.className = 'batch-item-name'
      name.textContent = item.name || item.url
      const url = document.createElement('span')
      url.className = 'batch-item-url'
      url.textContent = item.url
      info.append(name, url)
      const tags: string[] = []
      try {
        if (parseAssertRules(item.asserts).length) tags.push(`断言 ${parseAssertRules(item.asserts).length}`)
      } catch {
        // ignore
      }
      try {
        if (parseExtractRules(item.extracts).length) tags.push(`提取 ${parseExtractRules(item.extracts).length}`)
      } catch {
        // ignore
      }
      const tagEl = document.createElement('span')
      tagEl.className = 'batch-item-tags'
      tagEl.textContent = tags.join(' · ')
      row.append(chk, badge, info, tagEl)
      listBox.appendChild(row)
    })
    updateSelectionSummary()
  }

  const stateLabel = (r: (typeof results)[number]): string => {
    switch (r.state) {
      case 'pending': return '等待'
      case 'running': return '运行中…'
      case 'done':
        if (r.res && r.passed) return `成功 ${r.res.status}`
        if (r.res) return `失败 ${r.res.status}`
        return '失败'
      case 'cancelled': return '已取消'
      case 'error': return '出错'
      case 'stopped': return '已停止'
    }
  }

  const renderProgress = () => {
    if (!results.length) {
      progressEl.textContent = ''
      return
    }
    const passed = results.filter((r) => r.state === 'done' && r.passed).length
    const failed = results.filter((r) => r.state === 'error' || (r.state === 'done' && !r.passed)).length
    const cancelled = results.filter((r) => r.state === 'cancelled' || r.state === 'stopped').length
    const finished = results.filter((r) => ['done', 'error', 'cancelled', 'stopped'].includes(r.state)).length
    progressEl.textContent = `进度 ${finished}/${results.length} · 成功 ${passed} · 失败 ${failed}${cancelled ? ` · 取消/停止 ${cancelled}` : ''}`
  }

  const renderResults = () => {
    renderProgress()
    resultBox.innerHTML = ''
    if (!results.length) {
      const empty = document.createElement('div')
      empty.className = 'batch-empty'
      empty.textContent = '运行结果会实时显示在这里：每条请求的状态码、耗时、断言是否通过。'
      resultBox.appendChild(empty)
      return
    }
    results.forEach((r) => {
      const row = document.createElement('div')
      row.className = `batch-result-row state-${r.state}${r.state === 'done' ? (r.passed ? ' passed' : ' failed') : ''}`
      const head = document.createElement('div')
      head.className = 'batch-result-head'
      const badge = document.createElement('span')
      badge.className = `method-badge ${methodBadge(r.item.method)}`
      badge.textContent = r.item.method
      const title = document.createElement('span')
      title.className = 'batch-result-name'
      title.textContent = r.item.name || r.item.url
      title.title = r.item.url
      const meta = document.createElement('span')
      meta.className = 'batch-result-meta'
      if (r.state === 'done' && r.res) {
        const assertions = r.assertResults ?? []
        const assText = assertions.length
          ? ` · 断言 ${assertions.filter((a) => a.passed).length}/${assertions.length}`
          : ''
        meta.textContent = `${stateLabel(r)} · ${r.res.duration_ms} ms${assText}`
      } else {
        meta.textContent = stateLabel(r)
      }
      head.append(badge, title, meta)
      row.appendChild(head)

      if (r.state === 'done' && r.assertResults && r.assertResults.some((a) => !a.passed)) {
        const detail = document.createElement('div')
        detail.className = 'batch-result-detail err'
        r.assertResults
          .filter((a) => !a.passed)
          .forEach((a) => {
            const line = document.createElement('div')
            line.textContent = `✗ ${assertRuleText(a.rule)}：${a.message}（实际：${a.actual}）`
            detail.appendChild(line)
          })
        row.appendChild(detail)
      }
      if (r.error) {
        const detail = document.createElement('div')
        detail.className = 'batch-result-detail err'
        detail.textContent = `✗ ${r.error}`
        row.appendChild(detail)
      }
      if (r.extractSummary) {
        const detail = document.createElement('div')
        detail.className = 'batch-result-detail extract'
        detail.textContent = r.extractSummary
        row.appendChild(detail)
      }
      resultBox.appendChild(row)
    })
  }

  function seqReportCases(): ReportCase[] {
    return results.map((r) => ({
      name: r.item.name || r.item.url,
      method: r.item.method,
      url: r.item.url,
      state: r.state,
      status: r.res?.status ?? null,
      statusText: r.res?.status_text ?? '',
      durationMs: r.res?.duration_ms ?? null,
      passed: r.passed ?? null,
      error: r.error ?? null,
      extractSummary: r.extractSummary ?? '',
      assertions: normalizeAssertions(r.assertResults),
      params: {},
      request: {
        id: r.item.id,
        name: r.item.name,
        method: r.item.method,
        url: r.item.url,
        headers: r.item.headers,
        params: r.item.params,
        body: r.item.body,
        body_type: r.item.body_type,
      },
      response: r.res ?? null,
    }))
  }

  function paramReportCases(): ReportCase[] {
    const meta = paramRunMeta
    return paramEntries.map((e) => ({
      name: `#${e.index} ${meta?.request.name || ''}`.trim(),
      method: meta?.request.method ?? '',
      url: meta?.request.url ?? '',
      state: e.state,
      status: e.response?.status ?? null,
      statusText: e.response?.status_text ?? '',
      durationMs: e.response?.duration_ms ?? null,
      passed: e.passed ?? null,
      error: e.error ?? null,
      extractSummary: e.extract_summary ?? '',
      assertions: normalizeAssertions(e.assert_results),
      params: { ...e.params },
      request: e.request ?? null,
      response: e.response ?? null,
    }))
  }

  function currentReportMeta(): ReportMeta {
    if (mode === 'params' && paramRunMeta) {
      return {
        mode: 'params',
        file: paramRunMeta.file,
        columns: paramRunMeta.columns,
        request: {
          id: paramRunMeta.request.id,
          name: paramRunMeta.request.name,
          method: paramRunMeta.request.method,
          url: paramRunMeta.request.url,
        },
      }
    }
    return { mode: 'sequence', request: null }
  }

  async function exportBatchReport(format: 'json' | 'html' | 'junit') {
    const cases = mode === 'sequence' ? seqReportCases() : paramReportCases()
    if (!cases.length) {
      showToast('还没有可导出的运行结果', 'info')
      return
    }
    const meta = currentReportMeta()
    const title = mode === 'params' ? `RestLite 参数批量报告 - ${paramRunMeta?.request.name || paramRunMeta?.request.url || ''}` : 'RestLite 顺序批量运行报告'
    const stamp = batchLogStamp()
    let content = ''
    let filename = ''
    if (format === 'json') {
      content = JSON.stringify(buildReportObject(title, meta, cases), null, 2)
      filename = `restlite-report-${stamp}.json`
    } else if (format === 'html') {
      content = buildReportHtml(cases, meta, title)
      filename = `restlite-report-${stamp}.html`
    } else {
      content = buildReportJunit(cases, title)
      filename = `restlite-report-${stamp}.xml`
    }
    try {
      const path = await api.exportBackupFile(content, filename)
      showToast(`测试报告已保存到下载文件夹：${path}`, 'success')
    } catch (e) {
      showToast(`报告导出失败：${e instanceof Error ? e.message : String(e)}`, 'error')
    }
  }

  const stopRun = () => {
    if (!running) return
    stopFlag = true
    summaryEl.textContent = '正在停止…'
    if (currentReqId != null) {
      void api.cancelRequest(currentReqId).catch(() => undefined)
    }
  }

  const startRun = async () => {
    if (running || paramRunning) return
    const picked = visibleItems().filter((i) => selectedIds.has(i.id))
    if (!picked.length) {
      showToast('请先勾选要运行的请求', 'error')
      return
    }
    running = true
    stopFlag = false
    results = picked.map((item) => ({ item, state: 'pending' as const }))
    updateSelectionSummary()
    renderResults()

    for (let i = 0; i < results.length; i++) {
      if (stopFlag) {
        for (let j = i; j < results.length; j++) {
          if (results[j].state === 'pending') results[j].state = 'stopped'
        }
        renderResults()
        break
      }
      const r = results[i]
      r.state = 'running'
      renderResults()
      try {
        const rawSource = buildSourceFromSaved(r.item)
        rawSource.body = compactJsonBody(rawSource.bodyType, rawSource.body)
        const scripted = await runPreScript(r.item.pre_script || '', rawSource)
        await applySignConfig(normalizeSignConfig(r.item.sign_config), scripted.source)
        const payload = buildRequestPayload(scripted.source)
        const reqId = requestSeq++
        currentReqId = reqId
        const res = await api.sendRequest({ ...payload, request_id: reqId })
        r.res = res
        const assertRules = parseAssertRules(r.item.asserts)
        const extractRules = parseExtractRules(r.item.extracts)
        const assertResults = evaluateAssertions(assertRules, res)
        r.assertResults = assertResults
        r.extractSummary = runExtractRulesAndCommit(extractRules, res, false)
        r.passed = assertRules.length ? assertResults.every((a) => a.passed) : res.status < 400
        r.state = 'done'
      } catch (e) {
        const msg = String(e)
        if (/已取消/.test(msg)) {
          r.state = 'cancelled'
        } else {
          r.state = 'error'
          r.error = msg
        }
      }
      currentReqId = null
      renderResults()
      if (stopFlag) {
        for (let j = i + 1; j < results.length; j++) {
          if (results[j].state === 'pending') results[j].state = 'stopped'
        }
        renderResults()
        break
      }
    }
    running = false
    currentReqId = null
    updateSelectionSummary()
    renderResults()
    await refreshHistory()
  }

  // ---------- 批量运行：参数文件模式 ----------

  function updateModeButtons() {
    const busy = running || paramRunning
    modeButtons.forEach((b) => {
      b.classList.toggle('active', b.dataset.mode === mode)
      b.disabled = busy && b.dataset.mode !== mode
    })
  }

  function selectedParamRequest(): SavedRequest | null {
    if (!paramRequestSel) return null
    const id = Number(paramRequestSel.value)
    return archive.items.find((i) => i.id === id) ?? null
  }

  function populateParamRequestSelect() {
    if (!paramRequestSel) return
    paramRequestSel.innerHTML = ''
    const items = [...archive.items]
    if (!items.length) {
      const opt = document.createElement('option')
      opt.value = ''
      opt.textContent = '还没有已保存请求'
      paramRequestSel.appendChild(opt)
      paramRequestSel.disabled = true
      return
    }
    const groups: Array<{ label: string; items: SavedRequest[] }> = []
    folders.items.forEach((f) => {
      const list = items.filter((i) => i.folder_id === f.id)
      if (list.length) groups.push({ label: f.name, items: list })
    })
    const ungrouped = items.filter((i) => i.folder_id == null || !folders.items.some((f) => f.id === i.folder_id))
    if (ungrouped.length) groups.push({ label: '未分组', items: ungrouped })
    groups.forEach((g) => {
      const og = document.createElement('optgroup')
      og.label = g.label
      g.items.forEach((item) => {
        const opt = document.createElement('option')
        opt.value = String(item.id)
        opt.textContent = `${item.method} · ${item.name || item.url} · ${item.url}`
        og.appendChild(opt)
      })
      paramRequestSel.appendChild(og)
    })
    const preferred = activeTab().savedId
    if (preferred != null && archive.items.some((i) => i.id === preferred)) {
      paramRequestSel.value = String(preferred)
    } else {
      paramRequestSel.value = String(items[0].id)
    }
  }

  function resetParamRunOutput() {
    if (paramRunning) return
    paramEntries = []
    paramRunMeta = null
    paramLogPath = ''
    paramLogJson = ''
    autoOpenIndex = -1
    userOpenIndexes.clear()
    if (paramLogPathEl) {
      paramLogPathEl.classList.add('hidden')
      paramLogPathEl.textContent = ''
    }
    if (paramRevealBtn) paramRevealBtn.classList.add('hidden')
    if (paramCopyLogBtn) paramCopyLogBtn.disabled = true
    renderParamLog()
    renderParamProgress()
    updateParamUi()
  }

  function renderParamProgress() {
    if (!paramProgressEl) return
    if (!paramEntries.length) {
      paramProgressEl.textContent = ''
      return
    }
    const finished = paramEntries.filter((e) => ['done', 'error', 'cancelled', 'stopped'].includes(e.state)).length
    const success = paramEntries.filter((e) => e.state === 'done' && e.passed).length
    const failed = paramEntries.filter((e) => e.state === 'error' || (e.state === 'done' && !e.passed)).length
    const cancelled = paramEntries.filter((e) => e.state === 'cancelled' || e.state === 'stopped').length
    paramProgressEl.textContent = `进度 ${finished}/${paramEntries.length} · 成功 ${success} · 失败 ${failed}${cancelled ? ` · 取消/停止 ${cancelled}` : ''}`
  }

  function renderParamTemplateInfo() {
    if (!paramTemplateEl) return
    const item = selectedParamRequest()
    paramTemplateEl.innerHTML = ''
    if (!item) {
      const div = document.createElement('div')
      div.className = 'batch-param-info-line muted'
      div.textContent = '请选择一个已保存请求，然后在请求 URL、参数、请求头或请求体中使用 {{列名}} 引用文件里的参数。'
      paramTemplateEl.appendChild(div)
      return
    }
    const vars = collectRequestTemplateVars(item)
    const cols = parsedParams?.columns ?? []
    const envKeys = new Set(resolveVarMap().keys())
    const lines: Array<{ text: string; cls?: string }> = []
    if (vars.length) {
      lines.push({ text: `请求模板变量：${vars.map((v) => `{{${v}}}`).join('、')}` })
    } else {
      lines.push({ text: '请求模板没有 {{变量}} 占位符，将按原请求重复运行每一行参数。', cls: 'warn' })
    }
    if (parsedParams) {
      const matched = cols.filter((c) => vars.includes(c))
      const unused = cols.filter((c) => !vars.includes(c))
      const missing = vars.filter((v) => !cols.includes(v) && !envKeys.has(v))
      if (matched.length) lines.push({ text: `文件已匹配列：${matched.join('、')}`, cls: 'ok' })
      if (!matched.length && cols.length) {
        lines.push({ text: `⚠ 文件列（${cols.join('、')}）未在请求中通过 {{列名}} 引用，本次将重复发送相同请求。`, cls: 'warn' })
      }
      if (unused.length && matched.length) lines.push({ text: `未引用列：${unused.join('、')}`, cls: 'muted' })
      if (missing.length) {
        lines.push({ text: `⚠ 文件缺少列：${missing.join('、')}（若当前环境变量中存在同名变量仍可解析）`, cls: 'warn' })
      }
    }
    lines.forEach((l) => {
      const div = document.createElement('div')
      div.className = `batch-param-info-line ${l.cls || ''}`
      div.textContent = l.text
      paramTemplateEl!.appendChild(div)
    })
  }

  function renderParamFileState() {
    if (!paramFileStateEl) return
    paramFileStateEl.innerHTML = ''
    if (paramParseError) {
      const div = document.createElement('div')
      div.className = 'batch-param-error'
      div.textContent = `✗ ${paramParseError}`
      paramFileStateEl.appendChild(div)
    } else if (!paramFile) {
      const div = document.createElement('div')
      div.className = 'batch-empty'
      div.textContent = '尚未选择参数文件。支持 CSV（首行为列名）或 JSON 数组（每项一个对象）。'
      paramFileStateEl.appendChild(div)
    } else if (!parsedParams) {
      const div = document.createElement('div')
      div.className = 'batch-empty'
      div.textContent = '正在解析参数文件…'
      paramFileStateEl.appendChild(div)
    } else {
      const stats = document.createElement('div')
      stats.className = 'batch-param-stats'
      stats.textContent = `已解析 ${parsedParams.rows.length} 批参数 · ${parsedParams.columns.length} 列（${parsedParams.format.toUpperCase()}）`
      const chips = document.createElement('div')
      chips.className = 'batch-param-chips'
      parsedParams.columns.forEach((col) => {
        const chip = document.createElement('span')
        chip.className = 'batch-param-chip'
        chip.textContent = `{{${col}}}`
        chips.appendChild(chip)
      })
      const wrap = document.createElement('div')
      wrap.className = 'batch-param-table-wrap'
      const table = document.createElement('table')
      table.className = 'batch-param-table'
      const thead = document.createElement('thead')
      const headRow = document.createElement('tr')
      const idxTh = document.createElement('th')
      idxTh.textContent = '#'
      headRow.appendChild(idxTh)
      parsedParams.columns.forEach((col) => {
        const th = document.createElement('th')
        th.textContent = col
        headRow.appendChild(th)
      })
      thead.appendChild(headRow)
      table.appendChild(thead)
      const tbody = document.createElement('tbody')
      parsedParams.rows.slice(0, 5).forEach((r) => {
        const tr = document.createElement('tr')
        const tdIdx = document.createElement('td')
        tdIdx.textContent = String(r.index)
        tr.appendChild(tdIdx)
        parsedParams!.columns.forEach((col) => {
          const td = document.createElement('td')
          const val = r.values[col] ?? ''
          td.textContent = val.length > 80 ? `${val.slice(0, 80)}…` : val
          td.title = val
          tr.appendChild(td)
        })
        tbody.appendChild(tr)
      })
      table.appendChild(tbody)
      wrap.appendChild(table)
      paramFileStateEl.append(stats, chips, wrap)
      if (parsedParams.rows.length > 5) {
        const note = document.createElement('div')
        note.className = 'batch-param-note'
        note.textContent = `仅预览前 5 行，共 ${parsedParams.rows.length} 行参数。`
        paramFileStateEl.appendChild(note)
      }
    }
    renderParamTemplateInfo()
    updateParamUi()
  }

  function renderParamLog() {
    if (!paramLogBox) return
    paramLogBox.innerHTML = ''
    const shown = paramEntries.filter((e) => e.state !== 'pending')
    if (!shown.length) {
      const empty = document.createElement('div')
      empty.className = 'batch-empty'
      empty.textContent = paramRunning
        ? '正在发送第 1 批请求…'
        : '运行日志会显示在这里：每次请求的批次参数、请求入参（方法 / URL / 请求头 / 请求体）与响应出参（状态码 / 耗时 / 响应头 / 响应体）。'
      paramLogBox.appendChild(empty)
      return
    }
    shown.forEach((entry) => {
      const details = document.createElement('details')
      details.className = `batch-log-entry state-${entry.state}${entry.state === 'done' ? (entry.passed ? ' passed' : ' failed') : ''}`
      details.open = entry.index === autoOpenIndex || userOpenIndexes.has(entry.index)
      const summary = document.createElement('summary')
      summary.className = 'batch-log-summary'
      const idx = document.createElement('span')
      idx.className = 'batch-log-index'
      idx.textContent = `#${entry.index}`
      const badge = document.createElement('span')
      badge.className = `method-badge ${methodBadge(entry.request?.method || 'GET')}`
      badge.textContent = entry.request?.method || '...'
      const title = document.createElement('span')
      title.className = 'batch-log-title'
      const pairs = Object.entries(entry.params)
      const shortParams = pairs
        .slice(0, 3)
        .map(([k, v]) => `${k}=${v.length > 20 ? `${v.slice(0, 20)}…` : v}`)
        .join(' · ')
      title.textContent = shortParams ? `${shortParams}${pairs.length > 3 ? ' …' : ''}` : '（无参数）'
      title.title = shortParams
      const meta = document.createElement('span')
      meta.className = 'batch-log-meta'
      if (entry.state === 'done' && entry.response) {
        const asserts = entry.assert_results ?? []
        const assText = asserts.length ? ` · 断言 ${asserts.filter((a) => a.passed).length}/${asserts.length}` : ''
        meta.textContent = `${entry.response.status} ${entry.response.status_text} · ${entry.response.duration_ms} ms${assText}`
      } else if (entry.state === 'running') {
        meta.textContent = '运行中…'
      } else if (entry.state === 'error') {
        meta.textContent = '出错'
      } else if (entry.state === 'cancelled') {
        meta.textContent = '已取消'
      } else {
        meta.textContent = '已停止'
      }
      summary.append(idx, badge, title, meta)
      details.appendChild(summary)

      const content = document.createElement('div')
      content.className = 'batch-log-body'
      const addSection = (label: string, text: string, cls: string) => {
        const sec = document.createElement('div')
        sec.className = `batch-log-section ${cls}`
        const lab = document.createElement('div')
        lab.className = 'batch-log-label'
        lab.textContent = label
        const pre = document.createElement('pre')
        pre.className = 'batch-log-pre'
        pre.textContent = text
        sec.append(lab, pre)
        content.appendChild(sec)
      }
      addSection('批次参数', formatBatchParamsText(entry.params), 'full')
      if (entry.request) addSection('请求入参', formatBatchRequestLog(entry.request), 'req')
      if (entry.response) addSection('响应出参', formatBatchResponseLog(entry.response), 'resp')
      if (entry.error) {
        const err = document.createElement('div')
        err.className = 'batch-log-extra err'
        err.textContent = `✗ ${entry.error}`
        content.appendChild(err)
      }
      if (entry.assert_results && entry.assert_results.some((a) => !a.passed)) {
        const err = document.createElement('div')
        err.className = 'batch-log-extra err'
        err.textContent = entry.assert_results
          .filter((a) => !a.passed)
          .map((a) => `✗ ${assertRuleText(a.rule)}：${a.message}（实际：${a.actual}）`)
          .join('\n')
        content.appendChild(err)
      }
      if (entry.extract_summary) {
        const ex = document.createElement('div')
        ex.className = 'batch-log-extra'
        ex.textContent = entry.extract_summary
        content.appendChild(ex)
      }
      details.appendChild(content)
      details.addEventListener('toggle', () => {
        if (details.open) {
          userOpenIndexes.add(entry.index)
        } else {
          userOpenIndexes.delete(entry.index)
          if (autoOpenIndex === entry.index) autoOpenIndex = -1
        }
      })
      paramLogBox!.appendChild(details)
    })
    if (paramCopyLogBtn) paramCopyLogBtn.disabled = !paramEntries.length
  }

  function updateParamUi() {
    if (!paramStartBtn || !paramStopBtn) return
    const item = selectedParamRequest()
    const canStart = !paramRunning && !!item && !!parsedParams && parsedParams.rows.length > 0
    paramStartBtn.disabled = !canStart
    paramStartBtn.textContent = paramRunning
      ? '运行中…'
      : parsedParams && parsedParams.rows.length
        ? `▶ 开始运行（${parsedParams.rows.length} 批）`
        : '▶ 开始运行'
    paramStopBtn.disabled = !paramRunning
    if (paramRequestSel) paramRequestSel.disabled = paramRunning || archive.items.length === 0
    if (paramFileInput) paramFileInput.disabled = paramRunning
    updateModeButtons()
  }

  function buildParamLogObject() {
    const meta = paramRunMeta
    return {
      tool: 'RestLite',
      type: 'parameter-batch-run-log',
      generated_at: new Date().toISOString(),
      request: meta
        ? {
            id: meta.request.id,
            name: meta.request.name,
            method: meta.request.method,
            url: meta.request.url,
          }
        : null,
      file: meta?.file ?? '',
      columns: meta?.columns ?? [],
      total: paramEntries.length,
      success: paramEntries.filter((e) => e.state === 'done' && !!e.passed).length,
      failed: paramEntries.filter((e) => e.state === 'error' || (e.state === 'done' && !e.passed)).length,
      cancelled: paramEntries.filter((e) => e.state === 'cancelled' || e.state === 'stopped').length,
      entries: paramEntries.map((e) => ({
        index: e.index,
        params: { ...e.params },
        state: e.state,
        started_at: e.started_at,
        finished_at: e.finished_at || null,
        request: e.request || null,
        response: e.response || null,
        error: e.error || null,
        assert_results: e.assert_results || [],
        extract_summary: e.extract_summary || '',
        passed: e.passed ?? null,
      })),
    }
  }

  async function saveParamLogFile(auto = false) {
    if (!paramEntries.length || !paramRunMeta) return
    const json = JSON.stringify(buildParamLogObject(), null, 2)
    paramLogJson = json
    if (paramCopyLogBtn) paramCopyLogBtn.disabled = false
    const filename = `restlite-batch-log-${batchLogStamp()}.json`
    try {
      const path = await api.exportBackupFile(json, filename)
      paramLogPath = path
      paramLogPathEl.textContent = `运行日志已保存：${path}`
      paramLogPathEl.classList.remove('hidden')
      paramRevealBtn.classList.remove('hidden')
      if (auto) showToast(`批量运行日志已生成并保存到下载文件夹（${paramEntries.length} 条）`, 'success')
    } catch (e) {
      paramLogPath = ''
      paramLogPathEl.textContent = `日志自动保存失败：${e instanceof Error ? e.message : String(e)}（可点击「复制日志」）`
      paramLogPathEl.classList.remove('hidden')
      paramRevealBtn.classList.add('hidden')
      showToast('日志已生成，但自动保存失败，可点击「复制日志」', 'error')
    }
  }

  function stopParamRun() {
    if (!paramRunning) return
    paramStopFlag = true
    paramProgressEl.textContent = '正在停止…'
    if (paramReqId != null) {
      void api.cancelRequest(paramReqId).catch(() => undefined)
    }
  }

  async function startParamRun() {
    if (paramRunning || running) return
    const item = selectedParamRequest()
    if (!item) {
      showToast('请先选择一个已保存请求', 'error')
      return
    }
    if (!parsedParams || !parsedParams.rows.length) {
      showToast('请先选择并解析有效的参数文件', 'error')
      return
    }
    paramRunning = true
    paramStopFlag = false
    paramReqId = null
    paramLogPath = ''
    paramLogJson = ''
    autoOpenIndex = -1
    userOpenIndexes.clear()
    if (paramLogPathEl) {
      paramLogPathEl.classList.add('hidden')
      paramLogPathEl.textContent = ''
    }
    if (paramRevealBtn) paramRevealBtn.classList.add('hidden')
    paramRunMeta = {
      request: { ...item },
      file: paramFile?.name || '',
      columns: [...parsedParams.columns],
    }
    paramEntries = parsedParams.rows.map((row) => ({
      index: row.index,
      params: { ...row.values },
      state: 'pending' as const,
      started_at: '',
    }))
    updateParamUi()
    renderParamLog()
    renderParamProgress()

    for (let i = 0; i < paramEntries.length; i++) {
      if (paramStopFlag) {
        for (let j = i; j < paramEntries.length; j++) {
          if (paramEntries[j].state === 'pending') paramEntries[j].state = 'stopped'
        }
        break
      }
      const entry = paramEntries[i]
      entry.state = 'running'
      entry.started_at = new Date().toISOString()
      autoOpenIndex = entry.index
      renderParamLog()
      renderParamProgress()
      try {
        const extra = new Map<string, string>(Object.entries(entry.params))
        const rawSource = buildSourceFromSaved(item)
        rawSource.body = compactJsonBody(rawSource.bodyType, rawSource.body)
        const scripted = await runPreScript(item.pre_script || '', rawSource, extra)
        await applySignConfig(normalizeSignConfig(item.sign_config), scripted.source, extra)
        const payload = buildRequestPayload(scripted.source, extra)
        entry.request = {
          method: payload.method,
          url: payload.url,
          headers: payload.headers,
          body_type: payload.body_type,
          body: payload.body ?? null,
          form_data: payload.form_data ?? null,
          options: payload.options ?? null,
        }
        const reqId = requestSeq++
        paramReqId = reqId
        const res = await api.sendRequest({ ...payload, request_id: reqId })
        entry.response = {
          status: res.status,
          status_text: res.status_text,
          headers: res.headers,
          body: res.body,
          is_binary: res.is_binary,
          content_type: res.content_type,
          body_size: res.body_size,
          duration_ms: res.duration_ms,
        }
        const assertRules = parseAssertRules(item.asserts)
        const extractRules = parseExtractRules(item.extracts)
        const assertResults = assertRules.length ? evaluateAssertions(assertRules, res) : []
        entry.assert_results = assertResults
        entry.extract_summary = runExtractRulesAndCommit(extractRules, res, false)
        entry.passed = assertRules.length ? assertResults.every((a) => a.passed) : res.status < 400
        entry.state = 'done'
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        if (/已取消/.test(msg)) {
          entry.state = 'cancelled'
        } else {
          entry.state = 'error'
          entry.error = msg
        }
      }
      entry.finished_at = new Date().toISOString()
      paramReqId = null
      renderParamLog()
      renderParamProgress()
      if (paramStopFlag) {
        for (let j = i + 1; j < paramEntries.length; j++) {
          if (paramEntries[j].state === 'pending') paramEntries[j].state = 'stopped'
        }
        break
      }
    }
    paramEntries.forEach((e) => {
      if (e.state === 'pending') e.state = 'stopped'
    })
    paramRunning = false
    paramReqId = null
    updateParamUi()
    renderParamLog()
    renderParamProgress()
    await saveParamLogFile(true)
    await refreshHistory()
  }

  selectVisible()
  openModal({
    title: '批量运行',
    wide: true,
    cardClass: 'batch-modal',
    build: (body, close) => {
      const modeBar = document.createElement('div')
      modeBar.className = 'batch-mode-switch'
      const modeDefs: Array<{ key: 'sequence' | 'params'; label: string }> = [
        { key: 'sequence', label: '顺序运行请求' },
        { key: 'params', label: '参数文件批量' },
      ]
      modeDefs.forEach((def) => {
        const b = document.createElement('button')
        b.type = 'button'
        b.className = 'batch-mode-btn'
        b.dataset.mode = def.key
        b.textContent = def.label
        b.addEventListener('click', () => {
          if (running || paramRunning || mode === def.key) return
          mode = def.key
          seqView.classList.toggle('hidden', mode !== 'sequence')
          paramView.classList.toggle('hidden', mode !== 'params')
          updateModeButtons()
        })
        modeButtons.push(b)
        modeBar.appendChild(b)
      })

      seqView = document.createElement('div')
      seqView.className = 'batch-mode-view'
      const hint = document.createElement('div')
      hint.className = 'modal-hint'
      hint.textContent = '按列表顺序依次发送请求；每条请求发送前会重新读取当前环境变量，响应提取出的变量会立即供后续请求使用，适合「先登录取 token 再调业务接口」的串联场景。'
      const toolbar = document.createElement('div')
      toolbar.className = 'batch-toolbar'
      filterSel = document.createElement('select')
      filterSel.className = 'modal-select'
      filterSel.title = '按文件夹筛选'
      const allOpt = document.createElement('option')
      allOpt.value = ''
      allOpt.textContent = '全部已保存请求'
      filterSel.appendChild(allOpt)
      folders.items.forEach((f) => {
        const opt = document.createElement('option')
        opt.value = String(f.id)
        opt.textContent = f.name
        filterSel.appendChild(opt)
      })
      filterSel.value = filterFolderId != null && folders.items.some((f) => f.id === filterFolderId) ? String(filterFolderId) : ''
      filterSel.addEventListener('change', () => {
        if (running || paramRunning) return
        filterFolderId = filterSel.value ? Number(filterSel.value) : null
        selectVisible()
        renderList()
      })
      selectAllBtn = makeBtn('全选', 'btn-default modal-btn-small', () => {
        if (running) return
        visibleItems().forEach((i) => selectedIds.add(i.id))
        renderList()
      }) as HTMLButtonElement
      clearBtn = makeBtn('全不选', 'btn-default modal-btn-small', () => {
        if (running) return
        selectedIds.clear()
        renderList()
      }) as HTMLButtonElement
      toolbar.append(filterSel, selectAllBtn, clearBtn)

      summaryEl = document.createElement('div')
      summaryEl.className = 'batch-summary'
      listBox = document.createElement('div')
      listBox.className = 'batch-list'

      const actionRow = document.createElement('div')
      actionRow.className = 'batch-actions'
      startBtn = makeBtn('▶ 运行选中请求', 'btn-primary modal-btn-small', () => void startRun()) as HTMLButtonElement
      stopBtn = makeBtn('■ 停止', 'btn-danger-soft modal-btn-small', stopRun) as HTMLButtonElement
      stopBtn.disabled = true
      const reportRow = document.createElement('div')
      reportRow.className = 'batch-report-actions'
      reportRow.append(
        makeBtn('HTML 报告', 'btn-default modal-btn-small', () => void exportBatchReport('html')),
        makeBtn('JUnit XML', 'btn-default modal-btn-small', () => void exportBatchReport('junit')),
        makeBtn('JSON 报告', 'btn-default modal-btn-small', () => void exportBatchReport('json')),
      )
      actionRow.append(startBtn, stopBtn)

      progressEl = document.createElement('div')
      progressEl.className = 'batch-progress'
      resultBox = document.createElement('div')
      resultBox.className = 'batch-results'

      seqView.append(hint, toolbar, summaryEl, listBox, actionRow, reportRow, progressEl, resultBox)

      paramView = document.createElement('div')
      paramView.className = 'batch-mode-view hidden'
      const paramHint = document.createElement('div')
      paramHint.className = 'modal-hint'
      paramHint.textContent = '选择一个已保存请求，再选择包含多批参数的文件：JSON 数组（如 [{"id":1,"name":"张三"}, ...]）或 CSV（第一行是列名，每行一批参数）。在请求 URL / 查询参数 / 请求头 / 请求体 / 前置脚本中用 {{列名}} 引用每一行参数，运行会按文件顺序逐批发送请求，并生成每次请求入参与出参的日志。'
      const paramHintCode = document.createElement('div')
      paramHintCode.className = 'batch-param-example'
      paramHintCode.textContent = '示例：URL 写成 https://api.example.com/users/{{id}}?name={{name}}，CSV 写 id,name 两列即可。'

      const reqField = document.createElement('div')
      reqField.className = 'batch-param-field'
      const reqLab = document.createElement('div')
      reqLab.className = 'batch-param-field-label'
      reqLab.textContent = '① 选择要运行的请求'
      paramRequestSel = document.createElement('select')
      paramRequestSel.className = 'modal-select'
      paramRequestSel.id = 'batch-param-request'
      reqField.append(reqLab, paramRequestSel)

      const fileField = document.createElement('div')
      fileField.className = 'batch-param-field'
      const fileLabRow = document.createElement('div')
      fileLabRow.className = 'batch-param-field-label batch-param-field-label-row'
      const fileLab = document.createElement('span')
      fileLab.textContent = '② 选择参数文件（CSV / TSV / JSON）'
      const copySampleBtn = makeBtn('复制 CSV 示例', 'btn-default modal-btn-small', () => {
        void copyToClipboard('id,name,age\n1,张三,20\n2,李四,24').then((ok) => {
          showToast(ok ? '已复制 CSV 示例' : '复制失败', ok ? 'success' : 'error')
        })
      })
      fileLabRow.append(fileLab, copySampleBtn)
      const pickerRow = document.createElement('div')
      pickerRow.className = 'batch-file-picker'
      const pickBtn = makeBtn('选择文件', 'btn-default modal-btn-small', () => paramFileInput.click())
      paramFileNameEl = document.createElement('span')
      paramFileNameEl.className = 'batch-param-file-name'
      paramFileNameEl.textContent = '未选择文件'
      paramFileInput = document.createElement('input')
      paramFileInput.type = 'file'
      paramFileInput.accept = '.csv,.tsv,.txt,.json,text/csv,application/json,text/plain'
      paramFileInput.className = 'hidden'
      pickerRow.append(pickBtn, paramFileNameEl, paramFileInput)
      fileField.append(fileLabRow, pickerRow)

      paramTemplateEl = document.createElement('div')
      paramTemplateEl.className = 'batch-param-info'
      paramFileStateEl = document.createElement('div')
      paramFileStateEl.className = 'batch-param-file-state'

      const paramActionRow = document.createElement('div')
      paramActionRow.className = 'batch-actions'
      paramStartBtn = makeBtn('▶ 开始运行', 'btn-primary modal-btn-small', () => void startParamRun()) as HTMLButtonElement
      paramStopBtn = makeBtn('■ 停止', 'btn-danger-soft modal-btn-small', stopParamRun) as HTMLButtonElement
      paramStopBtn.disabled = true
      paramActionRow.append(paramStartBtn, paramStopBtn)
      paramProgressEl = document.createElement('div')
      paramProgressEl.className = 'batch-progress'

      const logHead = document.createElement('div')
      logHead.className = 'batch-log-head'
      const logTitle = document.createElement('div')
      logTitle.className = 'batch-log-heading'
      logTitle.textContent = '运行日志'
      paramLogHeadActions = document.createElement('div')
      paramLogHeadActions.className = 'batch-log-actions'
      paramCopyLogBtn = makeBtn('复制日志', 'btn-default modal-btn-small', () => {
        if (!paramEntries.length) return
        if (!paramLogJson) paramLogJson = JSON.stringify(buildParamLogObject(), null, 2)
        void copyToClipboard(paramLogJson).then((ok) => {
          showToast(ok ? '运行日志 JSON 已复制' : '复制失败', ok ? 'success' : 'error')
        })
      }) as HTMLButtonElement
      paramCopyLogBtn.disabled = true
      paramRevealBtn = makeBtn('打开所在位置', 'btn-default modal-btn-small', () => {
        if (!paramLogPath) return
        void api.revealInFolder(paramLogPath).catch((e) => {
          showToast(`无法打开所在位置：${e instanceof Error ? e.message : String(e)}`, 'error')
        })
      }) as HTMLButtonElement
      paramRevealBtn.classList.add('hidden')
      paramLogHeadActions.append(
        makeBtn('HTML 报告', 'btn-default modal-btn-small', () => void exportBatchReport('html')),
        makeBtn('JUnit XML', 'btn-default modal-btn-small', () => void exportBatchReport('junit')),
        makeBtn('JSON 报告', 'btn-default modal-btn-small', () => void exportBatchReport('json')),
        paramCopyLogBtn,
        paramRevealBtn,
      )
      logHead.append(logTitle, paramLogHeadActions)
      paramLogPathEl = document.createElement('div')
      paramLogPathEl.className = 'batch-log-path hidden'
      paramLogBox = document.createElement('div')
      paramLogBox.className = 'batch-log-list'

      paramView.append(
        paramHint,
        paramHintCode,
        reqField,
        fileField,
        paramTemplateEl,
        paramFileStateEl,
        paramActionRow,
        paramProgressEl,
        logHead,
        paramLogPathEl,
        paramLogBox,
      )

      body.append(modeBar, seqView, paramView)

      populateParamRequestSelect()
      paramRequestSel.addEventListener('change', () => {
        if (paramRunning) return
        resetParamRunOutput()
        renderParamTemplateInfo()
        updateParamUi()
      })
      paramFileInput.addEventListener('change', async () => {
        if (paramRunning) return
        const f = paramFileInput.files?.[0]
        if (!f) return
        paramFile = f
        paramFileNameEl.textContent = f.name
        paramFileNameEl.title = f.name
        parsedParams = null
        paramParseError = ''
        resetParamRunOutput()
        renderParamFileState()
        try {
          if (f.size > 8 * 1024 * 1024) throw new Error('参数文件过大（超过 8MB），请拆分后再运行')
          const text = await f.text()
          parsedParams = parseBatchParamFile(text, f.name)
        } catch (e) {
          paramParseError = e instanceof Error ? e.message : String(e)
        }
        renderParamFileState()
      })

      renderList()
      renderResults()
      renderParamFileState()
      renderParamLog()
      renderParamProgress()
      updateParamUi()
      updateModeButtons()
    },
    footer: (close) => [
      makeBtn('关闭', 'btn-default', () => {
        stopRun()
        stopParamRun()
        close()
      }),
    ],
    onClose: () => {
      stopRun()
      stopParamRun()
    },
  })
}// ---------- curl 导入 / 备份导出与恢复 ----------

function shellSplit(input: string): string[] {
  const tokens: string[] = []
  let cur = ''
  let quote: '"' | "'" | null = null
  let hadToken = false
  const s = input.replace(/\\\r?\n/g, ' ')
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (quote) {
      if (c === quote) {
        quote = null
        continue
      }
      if (quote === '"' && c === '\\' && i + 1 < s.length) {
        const n = s[i + 1]
        if ('"\\'.includes(n)) {
          cur += n
          i++
          continue
        }
      }
      cur += c
      continue
    }
    if (c === "'" || c === '"') {
      quote = c
      hadToken = true
      continue
    }
    if (c === '\\' && i + 1 < s.length) {
      const n = s[i + 1]
      cur += n === 'n' ? '\n' : n === 't' ? '\t' : n
      hadToken = true
      i++
      continue
    }
    if (/\s/.test(c)) {
      if (hadToken || cur) {
        tokens.push(cur)
        cur = ''
        hadToken = false
      }
      continue
    }
    cur += c
    hadToken = true
  }
  if (hadToken || cur) tokens.push(cur)
  return tokens
}

interface ParsedCurl {
  method: string
  url: string
  headers: Array<[string, string]>
  body: string
  bodyType: string
  formFields?: FormField[]
  warnings: string[]
}

function parseCurl(raw: string): ParsedCurl | null {
  const tokens = shellSplit(raw.trim())
  if (!tokens.length) return null
  let idx = 0
  if (tokens[0].toLowerCase() === 'curl') idx = 1
  let method = ''
  let url = ''
  const headers: Array<[string, string]> = []
  const dataParts: string[] = []
  const formFields: FormField[] = []
  const warnings: string[] = []
  let forceGet = false
  let isForm = false

  for (; idx < tokens.length; idx++) {
    let t = tokens[idx]
    let inlineVal: string | null = null
    if (t.startsWith('--') && t.includes('=')) {
      const p = t.indexOf('=')
      inlineVal = t.slice(p + 1)
      t = t.slice(0, p)
    }
    const nextVal = (): string | null => {
      if (inlineVal !== null) {
        const v = inlineVal
        inlineVal = null
        return v
      }
      if (idx + 1 < tokens.length) {
        idx++
        return tokens[idx]
      }
      return null
    }
    switch (t) {
      case '-X':
      case '--request':
        method = (nextVal() || 'GET').toUpperCase()
        break
      case '-H':
      case '--header': {
        const hv = nextVal() || ''
        const ci = hv.indexOf(':')
        if (ci > 0) headers.push([hv.slice(0, ci).trim(), hv.slice(ci + 1).trim()])
        break
      }
      case '-d':
      case '--data':
      case '--data-raw':
      case '--data-binary':
      case '--data-ascii':
        dataParts.push(nextVal() || '')
        break
      case '--data-urlencode': {
        const dv = nextVal() || ''
        dataParts.push(dv.includes('=') ? dv : encodeURIComponent(dv))
        break
      }
      case '--json':
        dataParts.push(nextVal() || '')
        headers.push(['Content-Type', 'application/json'])
        break
      case '-u':
      case '--user': {
        const uv = nextVal() || ''
        headers.push(['Authorization', `Basic ${b64EncodeUtf8(uv)}`])
        break
      }
      case '-A':
      case '--user-agent':
        headers.push(['User-Agent', nextVal() || ''])
        break
      case '-e':
      case '--referer':
        headers.push(['Referer', nextVal() || ''])
        break
      case '-b':
      case '--cookie':
        headers.push(['Cookie', nextVal() || ''])
        break
      case '-F':
      case '--form': {
        isForm = true
        const fv = nextVal() || ''
        const eq = fv.indexOf('=')
        if (eq > 0) {
          const name = fv.slice(0, eq)
          const val = fv.slice(eq + 1)
          if (val.startsWith('@') || val.startsWith('<')) {
            formFields.push({ key: name, value: '' })
            warnings.push(`字段 ${name} 的本地文件 ${val.slice(1)} 无法从命令行直接读取，请在界面中重新选择文件`)
          } else {
            formFields.push({ key: name, value: val })
          }
        }
        break
      }
      case '--url':
        url = nextVal() || ''
        break
      case '-G':
      case '--get':
        forceGet = true
        break
      case '-k':
      case '--insecure':
      case '-L':
      case '--location':
      case '--location-trusted':
      case '-s':
      case '--silent':
      case '-S':
      case '--show-error':
      case '-i':
      case '--include':
      case '-v':
      case '--verbose':
      case '--compressed':
      case '-N':
      case '--no-buffer':
      case '-f':
      case '--fail':
        break
      case '-m':
      case '--max-time':
      case '--connect-timeout':
      case '-o':
      case '--output':
      case '-x':
      case '--proxy':
      case '--resolve':
        nextVal()
        break
      default:
        if (t.startsWith('-')) break
        if (!url) url = t
        break
    }
  }
  if (!url) return null

  let body = dataParts.join('&')
  let bodyType = 'raw'
  if (isForm) {
    bodyType = 'form-data'
    body = JSON.stringify(formFields)
  } else if (body) {
    bodyType = tryFormatJson(body).ok ? 'json' : 'text'
  }
  if (forceGet) {
    if (body) {
      url += (url.includes('?') ? '&' : '?') + body
      body = ''
    }
    method = 'GET'
  }
  if (!method) method = dataParts.length && !forceGet ? 'POST' : 'GET'

  return {
    method,
    url,
    headers,
    body,
    bodyType,
    formFields: isForm ? formFields : undefined,
    warnings,
  }
}

function applyParsedCurl(p: ParsedCurl) {
  const tab = activeTab()
  tab.savedId = null
  tab.name = ''
  tab.folderId = activeFolderId
  tab.extractRules = []
  tab.assertRules = []
  tab.response = null
  tab.lastRequest = null
  tab.assertResults = null
  tab.extractSummary = ''
  ;($('method') as HTMLSelectElement).value = p.method
  ;($('url') as HTMLInputElement).value = p.url
  setKvRows($('headers-rows'), p.headers.map(([k, v]) => [k, v, true] as KvRow))
  setKvRows($('params-rows'), [])
  if (p.bodyType === 'form-data') {
    setFormRows(p.formFields ?? [])
    ;($('body-input') as HTMLTextAreaElement).value = ''
    ;($('body-type') as HTMLSelectElement).value = 'form-data'
  } else {
    ;($('body-input') as HTMLTextAreaElement).value = p.body
    ;($('body-type') as HTMLSelectElement).value = p.bodyType
  }
  updateBodyMode()
  renderAssertRows([])
  activateEditorTab('body')
  syncParamsFromUrl()
  updateActiveTabDraft()
  syncFavBtn()
  renderTabBar()
  resetResponseView()
  renderAssertResults(null, [])
}

async function buildBackup(): Promise<string> {
  const [allFolders, allSaved, allHistory, allCookies] = await Promise.all([
    api.listFolders(),
    api.listSaved(),
    api.listHistory(1000000),
    api.listCookies(),
  ])
  const folderNames = new Map(allFolders.map((f) => [f.id, f.name]))
  return JSON.stringify(
    {
      app: 'RestLite',
      version: 4,
      exported_at: new Date().toISOString(),
      folders: allFolders.map((f) => ({ name: f.name })),
      saved: allSaved.map((item) => ({
        name: item.name,
        method: item.method,
        url: item.url,
        headers: item.headers,
        params: item.params,
        body: item.body,
        body_type: item.body_type,
        folder: item.folder_id != null ? folderNames.get(item.folder_id) ?? null : null,
        is_favorite: item.is_favorite,
        extracts: item.extracts ?? '[]',
        asserts: item.asserts ?? '[]',
        pre_script: item.pre_script ?? '',
        tags: item.tags ?? '[]',
        sign_config: item.sign_config ?? '',
      })),
      history: allHistory.map((h) => ({
        method: h.method,
        url: h.url,
        status_code: h.status_code,
        duration_ms: h.duration_ms,
        snapshot: h.snapshot,
        created_at: h.created_at,
        response_status_text: h.response_status_text ?? '',
        response_headers: h.response_headers ?? '[]',
        response_body: h.response_body ?? '',
        response_is_binary: h.response_is_binary ?? false,
        response_content_type: h.response_content_type ?? '',
        response_body_size: h.response_body_size ?? 0,
      })),
      environments: loadEnvs(),
      globals: loadGlobals(),
      active_env_id: getActiveEnvId(),
      vars: loadVars(),
      cookies: allCookies.map((c) => ({ host: c.host, name: c.name, value: c.value })),
      settings: loadSettings(),
    },
    null,
    2,
  )
}

interface BackupRestoreResult {
  saved: number
  history: number
  vars: boolean
  settings: boolean
  cookies: number
}

async function importBackup(raw: string): Promise<BackupRestoreResult> {
  let data: any
  try {
    data = JSON.parse(raw)
  } catch {
    throw new Error('备份 JSON 格式有误')
  }
  if (!data || (!Array.isArray(data.saved) && !Array.isArray(data.history))) {
    throw new Error('备份文件内容不完整：缺少 saved / history 数据')
  }
  const existing = await api.listFolders()
  const byName = new Map<string, number>(existing.map((f) => [f.name, f.id]))
  const ensureFolder = async (name: unknown): Promise<number | null> => {
    if (!name) return null
    const trimmed = String(name).trim()
    if (!trimmed) return null
    const hit = byName.get(trimmed)
    if (hit !== undefined) return hit
    const f = await api.createFolder(trimmed)
    byName.set(trimmed, f.id)
    return f.id
  }
  if (Array.isArray(data.folders)) {
    for (const f of data.folders) {
      const name = typeof f === 'string' ? f : f?.name
      await ensureFolder(name)
    }
  }
  let savedCount = 0
  for (const item of Array.isArray(data.saved) ? data.saved : []) {
    if (!item || typeof item.url !== 'string' || !item.url.trim()) continue
    const folderId = await ensureFolder(item.folder)
    const tagsJson = Array.isArray(item.tags)
      ? JSON.stringify(item.tags.map((t: unknown) => String(t).trim()).filter(Boolean))
      : typeof item.tags === 'string' && item.tags.trim()
        ? item.tags
        : '[]'
    await api.saveSaved({
      id: null,
      name: String(item.name || item.url),
      method: String(item.method || 'GET').toUpperCase(),
      url: item.url,
      headers: typeof item.headers === 'string' ? item.headers : JSON.stringify(item.headers ?? []),
      params: typeof item.params === 'string' ? item.params : JSON.stringify(item.params ?? []),
      body: typeof item.body === 'string' ? item.body : JSON.stringify(item.body ?? ''),
      body_type: String(item.body_type || 'raw'),
      folder_id: folderId,
      is_favorite: !!item.is_favorite,
      extracts: typeof item.extracts === 'string' ? item.extracts : JSON.stringify(item.extracts ?? []),
      asserts: typeof item.asserts === 'string' ? item.asserts : JSON.stringify(item.asserts ?? []),
      pre_script: typeof item.pre_script === 'string' ? item.pre_script : '',
      tags: tagsJson,
      sign_config: typeof item.sign_config === 'string' ? item.sign_config : '',
    })
    savedCount++
  }

  let historyCount = 0
  if (Array.isArray(data.history) && data.history.length) {
    const entries = data.history
      .filter((h: any) => h && typeof h.url === 'string' && h.url.trim() && typeof h.method === 'string')
      .map((h: any) => ({
        method: String(h.method).toUpperCase(),
        url: String(h.url),
        status_code: typeof h.status_code === 'number' ? h.status_code : null,
        duration_ms: Number(h.duration_ms) || 0,
        snapshot:
          typeof h.snapshot === 'string' ? h.snapshot : JSON.stringify(h.snapshot ?? {}),
        created_at: Number(h.created_at) || 0,
        response_status_text: typeof h.response_status_text === 'string' ? h.response_status_text : '',
        response_headers: typeof h.response_headers === 'string' ? h.response_headers : '[]',
        response_body: typeof h.response_body === 'string' ? h.response_body : '',
        response_is_binary: !!h.response_is_binary,
        response_content_type: typeof h.response_content_type === 'string' ? h.response_content_type : '',
        response_body_size: Number(h.response_body_size) || 0,
      }))
    if (entries.length) historyCount = await api.importHistory(entries)
  }

  let varsRestored = false
  if (Array.isArray(data.environments) && data.environments.length) {
    const envs: Environment[] = data.environments
      .filter((e: any) => e && typeof e.name === 'string')
      .map((e: any) => ({
        id: typeof e.id === 'string' && e.id ? e.id : makeEnvId(),
        name: String(e.name).trim() || '未命名环境',
        vars: normalizeVars(e.vars),
      }))
    if (envs.length) {
      saveEnvs(envs)
      const active = typeof data.active_env_id === 'string' && envs.some((e) => e.id === data.active_env_id)
        ? data.active_env_id
        : envs[0].id
      localStorage.setItem(ACTIVE_ENV_KEY, active)
      renderEnvSelect()
      varsRestored = true
    }
  } else if (Array.isArray(data.vars)) {
    const vars = data.vars
      .filter((v: any) => v && typeof v.key === 'string')
      .map((v: any) => ({ key: String(v.key), value: String(v.value ?? '') }))
    saveVars(vars)
    renderEnvSelect()
    varsRestored = vars.length > 0
  }

  if (Array.isArray(data.globals)) {
    saveGlobals(normalizeVars(data.globals))
    varsRestored = true
  }

  let settingsRestored = false
  if (data.settings && typeof data.settings === 'object') {
    saveSettings({ ...loadSettings(), ...data.settings } as AppSettings)
    saveSettings(loadSettings())
    settingsRestored = true
  }

  let cookiesRestored = 0
  if (Array.isArray(data.cookies)) {
    for (const c of data.cookies) {
      if (!c || typeof c.host !== 'string' || typeof c.name !== 'string') continue
      await api.setCookie(c.host, c.name, String(c.value ?? ''))
      cookiesRestored++
    }
  }

  return {
    saved: savedCount,
    history: historyCount,
    vars: varsRestored,
    settings: settingsRestored,
    cookies: cookiesRestored,
  }
}

// ---------- OpenAPI / Swagger / Postman 导入 ----------

interface ImportedRequestItem {
  name: string
  method: string
  url: string
  headers: KvRow[]
  params: KvRow[]
  body: string
  body_type: string
  folderName: string | null
}

function resolveJsonPointer(doc: any, ref: string): any {
  if (typeof ref !== 'string' || !ref.startsWith('#/')) return null
  const parts = ref
    .slice(2)
    .split('/')
    .map((p) => p.replace(/~1/g, '/').replace(/~0/g, '~'))
  let cur = doc
  for (const p of parts) {
    if (cur == null) return null
    cur = cur[p]
  }
  return cur
}

function schemaSample(schema: any, doc: any, depth = 0, seen = new Set<string>()): any {
  if (!schema || typeof schema !== 'object' || depth > 8) return null
  if (schema.$ref) {
    if (seen.has(schema.$ref)) return null
    const target = resolveJsonPointer(doc, schema.$ref)
    if (!target) return null
    const nextSeen = new Set(seen)
    nextSeen.add(schema.$ref)
    return schemaSample(target, doc, depth + 1, nextSeen)
  }
  if (schema.example !== undefined) return schema.example
  if (schema.default !== undefined) return schema.default
  if (Array.isArray(schema.enum) && schema.enum.length) return schema.enum[0]
  if (Array.isArray(schema.allOf)) {
    const merged: Record<string, any> = {}
    schema.allOf.forEach((sub: any) => {
      const v = schemaSample(sub, doc, depth + 1, seen)
      if (v && typeof v === 'object' && !Array.isArray(v)) Object.assign(merged, v)
    })
    return merged
  }
  for (const key of ['oneOf', 'anyOf']) {
    if (Array.isArray(schema[key]) && schema[key].length) return schemaSample(schema[key][0], doc, depth + 1, seen)
  }
  let type = schema.type
  if (Array.isArray(type)) type = type.find((t: any) => t !== 'null') || type[0]
  if (type === 'object' || schema.properties) {
    const obj: Record<string, any> = {}
    const props = schema.properties || {}
    Object.keys(props).forEach((k) => {
      obj[k] = schemaSample(props[k], doc, depth + 1, seen)
    })
    return obj
  }
  if (type === 'array') {
    const item = schemaSample(schema.items, doc, depth + 1, seen)
    return item === null ? [] : [item]
  }
  if (type === 'string') {
    const fmt = String(schema.format || '')
    if (fmt === 'date-time') return new Date().toISOString()
    if (fmt === 'date') return new Date().toISOString().slice(0, 10)
    if (fmt === 'email') return 'user@example.com'
    if (fmt === 'uri' || fmt === 'url') return 'https://example.com'
    if (fmt === 'uuid') return '00000000-0000-4000-8000-000000000000'
    return 'string'
  }
  if (type === 'integer') return 1
  if (type === 'number') return 1.5
  if (type === 'boolean') return true
  if (type === 'null') return null
  return null
}

function paramSample(param: any, doc: any): string {
  if (param.example !== undefined) return String(param.example)
  if (param.schema?.example !== undefined) return String(param.schema.example)
  if (param.schema?.default !== undefined) return String(param.schema.default)
  if (param.schema) {
    const s = schemaSample(param.schema, doc)
    if (s !== null && typeof s !== 'object') return String(s)
  }
  if (param.default !== undefined) return String(param.default)
  if (Array.isArray(param.enum) && param.enum.length) return String(param.enum[0])
  return ''
}

function resolveOpenApiParam(param: any, doc: any): any {
  if (param && typeof param === 'object' && param.$ref) {
    return resolveJsonPointer(doc, param.$ref) || param
  }
  return param
}

function joinBaseAndPath(base: string, path: string): string {
  if (!base) return path.startsWith('/') ? `{{baseUrl}}${path}` : `{{baseUrl}}/${path}`
  if (base.startsWith('/')) return `{{baseUrl}}${base.replace(/\/$/, '')}${path.startsWith('/') ? path : `/${path}`}`
  if (!/^https?:\/\//i.test(base)) return `{{baseUrl}}${base.replace(/\/$/, '')}${path.startsWith('/') ? path : `/${path}`}`
  return `${base.replace(/\/$/, '')}${path.startsWith('/') ? path : `/${path}`}`
}

function buildQueryString(rows: KvRow[]): string {
  const enabled = rows.filter(([k, v, en]) => en && (k.trim() || v.trim()))
  if (!enabled.length) return ''
  return `?${enabled.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&')}`
}

function convertOpenApi(doc: any): { title: string; items: ImportedRequestItem[] } {
  const title = String(doc?.info?.title || 'OpenAPI 导入').trim() || 'OpenAPI 导入'
  let baseUrl = ''
  if (doc.openapi) {
    const server = Array.isArray(doc.servers) && doc.servers.length ? doc.servers[0] : null
    if (server) {
      baseUrl = String(server.url || '')
      const vars = server.variables || {}
      baseUrl = baseUrl.replace(/\{([^}]+)\}/g, (_m, name) => String(vars[name]?.default ?? ''))
    }
  } else if (doc.swagger) {
    const host = String(doc.host || '')
    const basePath = String(doc.basePath || '')
    const scheme = Array.isArray(doc.schemes) && doc.schemes.length ? String(doc.schemes[0]) : 'https'
    if (host) baseUrl = `${scheme}://${host}${basePath}`
    else if (basePath) baseUrl = basePath
  }
  const items: ImportedRequestItem[] = []
  const paths = doc.paths && typeof doc.paths === 'object' ? doc.paths : {}
  const methods = ['get', 'post', 'put', 'delete', 'patch', 'head', 'options']
  Object.entries(paths).forEach(([path, rawPathItem]) => {
    const pathItem = resolveOpenApiParam(rawPathItem, doc)
    if (!pathItem || typeof pathItem !== 'object') return
    const sharedParams: any[] = Array.isArray(pathItem.parameters) ? pathItem.parameters : []
    methods.forEach((m) => {
      const op = (pathItem as any)[m]
      if (!op || typeof op !== 'object') return
      const params: any[] = [
        ...sharedParams.map((p) => resolveOpenApiParam(p, doc)),
        ...(Array.isArray(op.parameters) ? op.parameters.map((p: any) => resolveOpenApiParam(p, doc)) : []),
      ].filter(Boolean)
      let urlPath = path
      const query: KvRow[] = []
      const headers: KvRow[] = []
      params.forEach((p) => {
        const where = String(p.in || '')
        const pname = String(p.name || '')
        if (!pname) return
        const sample = paramSample(p, doc)
        if (where === 'path') {
          urlPath = urlPath.replace(new RegExp(`\\{${pname.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\}`, 'g'), sample || `{${pname}}`)
        } else if (where === 'query') {
          query.push([pname, sample, true])
        } else if (where === 'header') {
          headers.push([pname, sample, true])
        }
      })
      let body = ''
      let bodyType = 'raw'
      let formFields: FormField[] = []
      const addHeaderIfMissing = (key: string, value: string) => {
        if (!headers.some(([k]) => k.toLowerCase() === key.toLowerCase())) headers.push([key, value, true])
      }
      if (op.requestBody) {
        const rb = resolveOpenApiParam(op.requestBody, doc)
        const content = rb?.content && typeof rb.content === 'object' ? rb.content : {}
        const keys = Object.keys(content)
        const ct =
          keys.find((k) => k.includes('json')) ||
          keys.find((k) => k.includes('x-www-form-urlencoded')) ||
          keys.find((k) => k.includes('multipart/form-data')) ||
          keys[0] ||
          'application/json'
        const media = content[ct] || {}
        if (ct.includes('x-www-form-urlencoded')) {
          const sample = schemaSample(media.schema, doc) as Record<string, any> | null
          const pairs: string[] = []
          if (sample && typeof sample === 'object') {
            Object.entries(sample).forEach(([k, v]) => {
              pairs.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v ?? ''))}`)
            })
          }
          body = pairs.join('&')
          bodyType = 'text'
          addHeaderIfMissing('Content-Type', ct)
        } else if (ct.includes('multipart/form-data')) {
          const sample = schemaSample(media.schema, doc) as Record<string, any> | null
          if (sample && typeof sample === 'object') {
            formFields = Object.entries(sample).map(([k, v]) => ({
              key: k,
              value: typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v ?? ''),
              file_name: null,
              file_type: null,
              data_base64: null,
            }))
          }
          body = JSON.stringify(formFields)
          bodyType = 'form-data'
        } else {
          const sample = media.schema ? schemaSample(media.schema, doc) : media.example ?? {}
          body = JSON.stringify(sample ?? {}, null, 2)
          bodyType = ct.includes('json') ? 'json' : 'raw'
          addHeaderIfMissing('Content-Type', ct)
        }
      } else if (op.parameters) {
        // Swagger 2：body / formData 参数在 parameters 中
        const rawParams: any[] = Array.isArray(op.parameters) ? op.parameters : []
        rawParams.forEach((p: any) => {
          if (!p || typeof p !== 'object') return
          if (p.in === 'body') {
            const sample = schemaSample(p.schema, doc) ?? {}
            body = JSON.stringify(sample, null, 2)
            bodyType = 'json'
            addHeaderIfMissing('Content-Type', 'application/json')
          } else if (p.in === 'formData') {
            const val = p.example !== undefined ? p.example : schemaSample(p.schema, doc)
            formFields.push({
              key: String(p.name || ''),
              value: typeof val === 'object' && val !== null ? JSON.stringify(val) : String(val ?? ''),
              file_name: null,
              file_type: null,
              data_base64: null,
            })
            bodyType = 'form-data'
          }
        })
        if (bodyType === 'form-data') body = JSON.stringify(formFields)
      }
      // path 级与 operation 级同名 query：以后出现的 operation 级为准
      const finalQuery: KvRow[] = []
      query.slice().reverse().forEach((row) => {
        if (!finalQuery.some(([k]) => k === row[0])) finalQuery.unshift(row)
      })
      const baseFull = joinBaseAndPath(baseUrl, urlPath)
      const url = `${baseFull}${buildQueryString(finalQuery)}`
      const name = String(op.summary || op.operationId || `${m.toUpperCase()} ${path}`).trim().slice(0, 120)
      items.push({
        name,
        method: m.toUpperCase(),
        url,
        headers,
        params: finalQuery,
        body,
        body_type: bodyType,
        folderName: title,
      })
    })
  })
  return { title, items }
}

function decodeQueryPart(s: string): string {
  try {
    return decodeURIComponent(s.replace(/\+/g, ' '))
  } catch {
    return s
  }
}

function parsePostmanRawUrl(raw: string): { base: string; params: KvRow[] } {
  const qIdx = raw.indexOf('?')
  if (qIdx < 0) return { base: raw, params: [] }
  const before = raw.slice(0, qIdx)
  let query = raw.slice(qIdx + 1)
  const hIdx = query.indexOf('#')
  const hash = hIdx >= 0 ? query.slice(hIdx) : ''
  if (hIdx >= 0) query = query.slice(0, hIdx)
  const params: KvRow[] = []
  query.split('&').forEach((part) => {
    if (!part) return
    const eq = part.indexOf('=')
    if (eq >= 0) params.push([decodeQueryPart(part.slice(0, eq)), decodeQueryPart(part.slice(eq + 1)), true])
    else params.push([decodeQueryPart(part), '', true])
  })
  return { base: before + hash, params }
}

function postmanUrlInfo(u: any): { fullUrl: string; params: KvRow[]; rawQuery: boolean } {
  if (typeof u === 'string') {
    const parsed = parsePostmanRawUrl(u)
    return { fullUrl: u, params: parsed.params, rawQuery: true }
  }
  if (!u || typeof u !== 'object') return { fullUrl: '', params: [], rawQuery: false }
  const query: KvRow[] = Array.isArray(u.query)
    ? u.query
        .filter((q: any) => q && q.disabled !== true)
        .map((q: any) => [String(q.key ?? ''), String(q.value ?? ''), true] as KvRow)
    : []
  let raw = typeof u.raw === 'string' ? u.raw : ''
  // 优先保留 raw 的 query（与 query 列表保持一致），否则按 host/path 拼
  if (raw.includes('?')) {
    const parsed = parsePostmanRawUrl(raw)
    if (!query.length) return { fullUrl: raw, params: parsed.params, rawQuery: true }
    const base = parsed.base.replace(/[?#].*$/, '')
    return { fullUrl: `${base}${buildQueryString(query)}`, params: query, rawQuery: true }
  }
  if (!raw) {
    const protocol = typeof u.protocol === 'string' ? `${u.protocol}://` : ''
    const host = Array.isArray(u.host) ? u.host.join('.') : String(u.host || '')
    const path = Array.isArray(u.path) ? u.path.join('/') : String(u.path || '')
    let base = `${protocol}${host}${path ? (path.startsWith('/') ? path : `/${path}`) : ''}`
    if (u.port) base = base.replace(`://${host}`, `://${host}:${u.port}`)
    // host 可能是 ['{{baseUrl}}']，保持变量占位
    raw = base
  }
  const base = raw.replace(/[?#].*$/, '')
  return { fullUrl: `${base}${buildQueryString(query)}`, params: query, rawQuery: true }
}

function postmanAuthHeaders(auth: any): { headers: KvRow[]; params: KvRow[] } {
  const headers: KvRow[] = []
  const params: KvRow[] = []
  if (!auth || typeof auth !== 'object') return { headers, params }
  const type = String(auth.type || '')
  const getField = (arr: any, key: string): string => {
    if (!Array.isArray(arr)) return ''
    const hit = arr.find((x: any) => x && x.key === key)
    return hit && hit.value != null ? String(hit.value) : ''
  }
  if (type === 'bearer') {
    const token = getField(auth.bearer, 'token')
    if (token) headers.push(['Authorization', `Bearer ${token}`, true])
  } else if (type === 'basic') {
    const u = getField(auth.basic, 'username')
    const p = getField(auth.basic, 'password')
    let encoded = `${u}:${p}`
    try {
      encoded = btoa(`${u}:${p}`)
    } catch {
      // 含非 Latin1 字符时保留原文，用户可自行调整
    }
    headers.push(['Authorization', `Basic ${encoded}`, true])
  } else if (type === 'apikey') {
    const k = getField(auth.apikey, 'key')
    const v = getField(auth.apikey, 'value')
    const where = getField(auth.apikey, 'in') || 'header'
    if (k) {
      if (where === 'query') params.push([k, v, true])
      else headers.push([k, v, true])
    }
  }
  return { headers, params }
}

function convertPostman(doc: any): { title: string; items: ImportedRequestItem[] } {
  const title = String(doc?.info?.name || 'Postman 集合').trim() || 'Postman 集合'
  const items: ImportedRequestItem[] = []

  const parseRequest = (rawReq: any, name: string, folderName: string | null): ImportedRequestItem | null => {
    if (!rawReq) return null
    const method = typeof rawReq === 'string' ? 'GET' : String(rawReq.method || 'GET').toUpperCase()
    const url = typeof rawReq === 'string' ? rawReq : rawReq.url
    const info = postmanUrlInfo(url)
    if (!info.fullUrl) return null
    const headers: KvRow[] = []
    if (rawReq && typeof rawReq === 'object' && Array.isArray(rawReq.header)) {
      rawReq.header.forEach((h: any) => {
        if (!h || h.disabled === true) return
        const key = String(h.key ?? '').trim()
        if (!key) return
        headers.push([key, String(h.value ?? ''), true])
      })
    }
    const params = info.params.slice()
    if (rawReq && typeof rawReq === 'object' && rawReq.auth) {
      const a = postmanAuthHeaders(rawReq.auth)
      a.headers.forEach((h) => headers.push(h))
      a.params.forEach((p) => {
        if (!params.some(([k]) => k === p[0])) params.push(p)
      })
      if (a.params.length) {
        const base = info.fullUrl.replace(/\?.*$/, '')
        info.fullUrl = `${base}${buildQueryString(params)}`
      }
    }
    let body = ''
    let bodyType = 'raw'
    const rawBody = rawReq && typeof rawReq === 'object' ? rawReq.body : null
    if (rawBody && typeof rawBody === 'object') {
      const mode = String(rawBody.mode || '')
      if (mode === 'raw') {
        body = typeof rawBody.raw === 'string' ? rawBody.raw : ''
        const lang = String(rawBody.options?.raw?.language || '').toLowerCase()
        const ct = headers.find(([k]) => k.toLowerCase() === 'content-type')?.[1]?.toLowerCase() || ''
        if (lang === 'json' || ct.includes('json')) bodyType = 'json'
        else if (lang === 'xml' || lang === 'text') bodyType = 'text'
        else bodyType = 'raw'
        if (bodyType === 'json' && !headers.some(([k]) => k.toLowerCase() === 'content-type')) {
          headers.push(['Content-Type', 'application/json', true])
        }
      } else if (mode === 'urlencoded') {
        const arr: any[] = Array.isArray(rawBody.urlencoded) ? rawBody.urlencoded : []
        body = arr
          .filter((x) => x && x.disabled !== true)
          .map((x) => `${encodeURIComponent(String(x.key ?? ''))}=${encodeURIComponent(String(x.value ?? ''))}`)
          .join('&')
        bodyType = 'text'
        if (!headers.some(([k]) => k.toLowerCase() === 'content-type')) {
          headers.push(['Content-Type', 'application/x-www-form-urlencoded', true])
        }
      } else if (mode === 'formdata') {
        const arr: any[] = Array.isArray(rawBody.formdata) ? rawBody.formdata : []
        const fields: FormField[] = arr
          .filter((x) => x && x.disabled !== true && x.type !== 'file')
          .map((x) => ({
            key: String(x.key ?? ''),
            value: String(x.value ?? ''),
            file_name: null,
            file_type: null,
            data_base64: null,
          }))
        body = JSON.stringify(fields)
        bodyType = 'form-data'
      } else if (mode === 'graphql') {
        body = JSON.stringify(rawBody.graphql ?? {}, null, 2)
        bodyType = 'json'
        if (!headers.some(([k]) => k.toLowerCase() === 'content-type')) {
          headers.push(['Content-Type', 'application/json', true])
        }
      }
    }
    return {
      name: String(name || info.fullUrl).trim().slice(0, 120),
      method,
      url: info.fullUrl,
      headers,
      params,
      body,
      body_type: bodyType,
      folderName,
    }
  }

  const walk = (list: any[], folderName: string | null) => {
    if (!Array.isArray(list)) return
    list.forEach((node) => {
      if (!node || typeof node !== 'object') return
      if (Array.isArray(node.item)) {
        const nodeName = String(node.name || '文件夹').trim()
        const nextFolder = folderName ? `${folderName} / ${nodeName}` : `${title} / ${nodeName}`
        walk(node.item, nextFolder)
      } else if (node.request) {
        const itemName = String(node.name || '未命名请求')
        const parsed = parseRequest(node.request, itemName, folderName)
        if (parsed) items.push(parsed)
      }
    })
  }
  walk(Array.isArray(doc.item) ? doc.item : [], null)
  return { title, items }
}

async function importStructuredApi(raw: string): Promise<{ saved: number; folders: number; skipped: number; kind: string }> {
  let doc: any
  try {
    doc = JSON.parse(raw)
  } catch {
    throw new Error('内容不是合法 JSON。OpenAPI / Swagger / Postman 请先导出为 JSON 再粘贴')
  }
  if (!doc || typeof doc !== 'object') throw new Error('无法识别的文件内容')
  let converted: { title: string; items: ImportedRequestItem[] }
  let kind = ''
  if (Array.isArray(doc.item) && (doc.info || doc.item.length === 0)) {
    converted = convertPostman(doc)
    kind = 'Postman Collection'
  } else if (doc.openapi || doc.swagger || doc.paths) {
    converted = convertOpenApi(doc)
    kind = doc.swagger ? `Swagger ${doc.swagger}` : `OpenAPI ${doc.openapi || ''}`.trim()
  } else {
    throw new Error('未识别到 OpenAPI / Swagger 规范字段（openapi/swagger/paths），也不是 Postman Collection（item 数组）')
  }
  if (!converted.items.length) throw new Error('文件里没有可导入的接口请求')
  const folderCache = new Map<string, number>()
  let createdFolders = 0
  const ensureFolder = async (name: string): Promise<number> => {
    const clean = name.trim().slice(0, 80) || '导入的请求'
    if (folderCache.has(clean)) return folderCache.get(clean)!
    const existing = folders.items.find((f) => f.name === clean)
    if (existing) {
      folderCache.set(clean, existing.id)
      return existing.id
    }
    try {
      const created = await api.createFolder(clean)
      folders.items.push(created)
      folderCache.set(clean, created.id)
      createdFolders++
      return created.id
    } catch (e) {
      // 可能已在数据库中存在（列表尚未刷新），刷新后复用
      try {
        const latest = await api.listFolders()
        folders.items = latest
        const hit = latest.find((f) => f.name === clean)
        if (hit) {
          folderCache.set(clean, hit.id)
          return hit.id
        }
      } catch {
        // ignore
      }
      throw e
    }
  }
  let saved = 0
  let skipped = 0
  for (const item of converted.items) {
    try {
      let folderId: number | null = null
      if (item.folderName) folderId = await ensureFolder(item.folderName)
      await api.saveSaved({
        id: null,
        name: item.name || `${item.method} ${item.url}`,
        method: item.method,
        url: item.url,
        headers: serializeKvRows(item.headers.length ? item.headers : []),
        params: serializeKvRows(item.params.length ? item.params : []),
        body: item.body,
        body_type: item.body_type || 'raw',
        folder_id: folderId,
        is_favorite: false,
        extracts: '[]',
        asserts: '[]',
        pre_script: '',
        tags: '[]',
      })
      saved++
    } catch (e) {
      skipped++
      console.warn('导入请求失败', item.name, e)
    }
  }
  return { saved, folders: createdFolders, skipped, kind }
}

function openToolsModal() {
  let curlInput!: HTMLTextAreaElement
  let importInput!: HTMLTextAreaElement
  let importHint!: HTMLElement
  let exportResult!: HTMLElement
  let apiInput!: HTMLTextAreaElement

  const sectionCard = (title: string, desc: string): HTMLElement => {
    const card = document.createElement('div')
    card.className = 'backup-section'
    const h = document.createElement('div')
    h.className = 'backup-title'
    h.textContent = title
    const p = document.createElement('div')
    p.className = 'backup-desc'
    p.textContent = desc
    card.append(h, p)
    return card
  }

  openModal({
    title: '导入 / 导出',
    wide: true,
    build: (body, close) => {
      // ---------- 导出本地数据 ----------
      const expSection = sectionCard(
        '导出本地数据',
        '把本机的已保存请求（含收藏、断言和提取规则）、文件夹、历史记录、环境变量和请求设置打包成一个 JSON 文件，存到电脑的「下载」文件夹。',
      )
      const chips = document.createElement('div')
      chips.className = 'backup-summary'
      const addChip = (label: string, value: number) => {
        const chip = document.createElement('span')
        chip.className = 'backup-chip'
        chip.append(`${label} `)
        const b = document.createElement('b')
        b.textContent = String(value)
        chip.append(b)
        chips.append(chip)
      }
      addChip('已保存请求', archive.items.length)
      addChip('文件夹', folders.items.length)
      addChip('历史记录', history.items.length)
      addChip('环境', loadEnvs().length)

      const expRow = document.createElement('div')
      expRow.className = 'modal-row backup-actions'
      const exportBtn = makeBtn('导出到下载文件夹', 'btn-primary modal-btn-small', async () => {
        const btn = exportBtn as HTMLButtonElement
        btn.disabled = true
        const original = btn.textContent
        btn.textContent = '正在导出…'
        try {
          const json = await buildBackup()
          const d = new Date()
          const pad = (n: number) => String(n).padStart(2, '0')
          const filename = `restlite-backup-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.json`
          const path = await api.exportBackupFile(json, filename)
          exportResult.classList.remove('hidden')
          exportResult.replaceChildren()
          const info = document.createElement('div')
          info.className = 'backup-result-text'
          const okLine = document.createElement('div')
          okLine.className = 'backup-result-title'
          okLine.textContent = '✓ 备份文件已保存'
          const pathLine = document.createElement('div')
          pathLine.className = 'backup-result-path'
          pathLine.textContent = path
          info.append(okLine, pathLine)
          const revealBtn = makeBtn('打开所在文件夹', 'btn-default modal-btn-small', async () => {
            try {
              await api.revealInFolder(path)
            } catch (e) {
              showToast(String(e instanceof Error ? e.message : e), 'error')
            }
          })
          exportResult.append(info, revealBtn)
          showToast('已导出备份文件到「下载」文件夹', 'success')
        } catch (e) {
          showToast(`导出失败：${String(e instanceof Error ? e.message : e)}`, 'error')
        } finally {
          btn.disabled = false
          btn.textContent = original
        }
      })
      const copyBtn = makeBtn('复制备份 JSON', 'btn-default modal-btn-small', async () => {
        try {
          const ok = await copyToClipboard(await buildBackup())
          showToast(ok ? '已复制备份 JSON，可粘贴保存到任意位置' : '复制失败', ok ? 'success' : 'error')
        } catch (e) {
          showToast(`导出失败：${String(e instanceof Error ? e.message : e)}`, 'error')
        }
      })
      expRow.append(exportBtn, copyBtn)
      exportResult = document.createElement('div')
      exportResult.className = 'backup-result hidden'
      expSection.append(chips, expRow, exportResult)

      // ---------- 从备份恢复 ----------
      const impSection = sectionCard(
        '从备份恢复',
        '选择之前导出的 .json 备份文件，或把备份内容粘贴到下面。导入只会追加数据，不会覆盖或删除现有记录。',
      )
      const fileInput = document.createElement('input')
      fileInput.type = 'file'
      fileInput.accept = '.json,application/json'
      fileInput.className = 'hidden'
      importHint = document.createElement('span')
      importHint.className = 'backup-file-hint'
      importHint.textContent = '尚未选择备份文件'
      const pickBtn = makeBtn('选择备份文件…', 'btn-default modal-btn-small', () => {
        fileInput.value = ''
        fileInput.click()
      })
      fileInput.addEventListener('change', () => {
        const f = fileInput.files?.[0]
        if (!f) return
        const reader = new FileReader()
        reader.onload = () => {
          importInput.value = String(reader.result || '')
          importHint.textContent = `已读取：${f.name}（${formatBytes(f.size)}）`
        }
        reader.onerror = () => showToast('读取备份文件失败', 'error')
        reader.readAsText(f)
      })
      const pickRow = document.createElement('div')
      pickRow.className = 'modal-row backup-actions'
      pickRow.append(pickBtn, fileInput, importHint)

      importInput = document.createElement('textarea')
      importInput.className = 'modal-textarea'
      importInput.placeholder = '选择备份文件后内容会显示在这里，也可以直接粘贴备份 JSON'

      const doImport = makeBtn('导入备份', 'btn-primary modal-btn-small', async () => {
        const raw = importInput.value.trim()
        if (!raw) {
          showToast('请先选择备份文件或粘贴备份 JSON', 'error')
          return
        }
        let preview: any = null
        try {
          preview = JSON.parse(raw)
        } catch {
          showToast('备份 JSON 格式有误', 'error')
          return
        }
        const ns = Array.isArray(preview?.saved) ? preview.saved.length : 0
        const nh = Array.isArray(preview?.history) ? preview.history.length : 0
        const ne = Array.isArray(preview?.environments) ? preview.environments.length : 0
        const nv = ne || (Array.isArray(preview?.vars) ? preview.vars.length : 0)
        const detail = [
          ns ? `${ns} 条已保存请求` : '',
          nh ? `${nh} 条历史记录` : '',
          nv ? `${ne ? `${ne} 个环境` : `${nv} 个变量`}` : '',
        ]
          .filter(Boolean)
          .join('、')
        if (!(await confirmModal('导入备份', `将导入${detail || '备份数据'}（不会覆盖现有数据），确定继续吗？`, '继续导入', { danger: false }))) return
        try {
          const r = await importBackup(raw)
          await refreshAll()
          close()
          const parts = [`${r.saved} 条请求`]
          if (r.history) parts.push(`${r.history} 条历史`)
          if (r.vars) parts.push('环境变量')
          if (r.settings) parts.push('设置')
          if (r.cookies) parts.push(`${r.cookies} 条 Cookie`)
          showToast(`已恢复：${parts.join('、')}`, 'success')
        } catch (e) {
          showToast(String(e instanceof Error ? e.message : e), 'error')
        }
      })
      impSection.append(pickRow, importInput, doImport)

      // ---------- curl 导入 ----------
      const curlSection = sectionCard(
        '从 curl 导入请求',
        '粘贴一条 curl 命令，解析后会填入编辑器（不会自动发送），可再手动保存到「已保存」。',
      )
      curlInput = document.createElement('textarea')
      curlInput.className = 'modal-textarea'
      curlInput.placeholder = "粘贴 curl 命令，例如：curl -X POST 'https://api.example.com/orders' -H 'Content-Type: application/json' -d '{\"id\":1}'"
      const parseBtn = makeBtn('解析并填入编辑器', 'btn-default modal-btn-small', () => {
        const parsed = parseCurl(curlInput.value)
        if (!parsed) {
          showToast('无法解析该 curl 命令，请检查格式', 'error')
          return
        }
        applyParsedCurl(parsed)
        close()
        if (parsed.warnings.length) {
          showToast(`已导入 curl；${parsed.warnings[0]}`, 'info')
        } else {
          showToast('已导入 curl 请求', 'success')
        }
      })
      curlSection.append(curlInput, parseBtn)

      // ---------- OpenAPI / Swagger / Postman 导入 ----------
      const apiSection = sectionCard(
        '导入 OpenAPI / Swagger / Postman',
        '支持 OpenAPI 3、Swagger 2、Postman Collection v2.x 的 JSON 文件。解析后会按文件夹批量写入「已保存」，包含方法、地址、查询参数、请求头、JSON/表单请求体与常用鉴权；不会自动发送。',
      )
      const apiFile = document.createElement('input')
      apiFile.type = 'file'
      apiFile.accept = '.json,application/json'
      apiFile.className = 'hidden'
      const apiHint = document.createElement('span')
      apiHint.className = 'backup-file-hint'
      apiHint.textContent = '仅支持 JSON（YAML 请先在 Swagger Editor 等工具中转为 JSON）'
      const apiPickBtn = makeBtn('选择 JSON 文件…', 'btn-default modal-btn-small', () => {
        apiFile.value = ''
        apiFile.click()
      })
      apiFile.addEventListener('change', () => {
        const f = apiFile.files?.[0]
        if (!f) return
        const reader = new FileReader()
        reader.onload = () => {
          apiInput.value = String(reader.result || '')
          const kind = /"openapi"|"swagger"|"paths"/.test(apiInput.value)
            ? 'OpenAPI / Swagger'
            : /"item"/.test(apiInput.value)
              ? 'Postman Collection'
              : 'API 文件'
          apiHint.textContent = `已读取：${f.name}（${formatBytes(f.size)}，看起来像 ${kind}）`
        }
        reader.onerror = () => showToast('读取文件失败', 'error')
        reader.readAsText(f)
      })
      const apiPickRow = document.createElement('div')
      apiPickRow.className = 'modal-row backup-actions'
      apiPickRow.append(apiPickBtn, apiFile, apiHint)

      apiInput = document.createElement('textarea')
      apiInput.className = 'modal-textarea api-import-textarea'
      apiInput.placeholder = '选择 OpenAPI / Swagger / Postman 的 JSON 文件，或直接粘贴 JSON 内容'

      const apiImportBtn = makeBtn('解析并导入', 'btn-primary modal-btn-small', async () => {
        const raw = apiInput.value.trim()
        if (!raw) {
          showToast('请先选择 JSON 文件或粘贴内容', 'error')
          return
        }
        const btn = apiImportBtn as HTMLButtonElement
        btn.disabled = true
        const original = btn.textContent
        btn.textContent = '正在导入…'
        try {
          const r = await importStructuredApi(raw)
          await Promise.all([refreshFolders(), refreshArchive()])
          apiHint.textContent = `✓ 已从 ${r.kind} 保存 ${r.saved} 条请求${r.folders ? `，新建 ${r.folders} 个文件夹` : ''}${r.skipped ? `，跳过失败 ${r.skipped} 条` : ''}`
          showToast(`已保存 ${r.saved} 条请求（${r.kind}）`, 'success')
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e)
          apiHint.textContent = `✗ ${msg}`
          showToast(`导入失败：${msg}`, 'error')
        } finally {
          btn.disabled = false
          btn.textContent = original
        }
      })
      apiSection.append(apiPickRow, apiInput, apiImportBtn)

      body.append(expSection, impSection, curlSection, apiSection)
    },
    footer: (close) => [makeBtn('关闭', 'btn-default', () => close())],
  })
}// ---------- 标签页切换 ----------

function activateEditorTab(tab: string) {
  document.querySelectorAll('.editor-tabs button').forEach((b) => {
    const el = b as HTMLElement
    el.classList.toggle('active', el.dataset.tab === tab)
  })
  ;['params', 'headers', 'body', 'assert', 'script'].forEach((t) => {
    const panel = document.getElementById(`panel-${t}`)
    if (panel) panel.classList.toggle('hidden', t !== tab)
  })
  if (tab === 'body') {
    updateBodyMode()
    updateBodyHighlight()
  }
}

function initTabs() {
  document.querySelectorAll('.editor-tabs button').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tab = (btn as HTMLElement).dataset.tab!
      activateEditorTab(tab)
    })
  })
  document.querySelectorAll('.response-tabs button').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tab = (btn as HTMLElement).dataset.rtab as 'body' | 'request' | 'headers' | 'asserts'
      activateResponseTab(tab)
    })
  })
}

// ---------- 请求区 / 响应区上下拖动 ----------

function initSplitter() {
  const splitter = $('v-splitter')
  const section = $('editor-section')
  const main = document.querySelector('.main') as HTMLElement | null
  if (!splitter || !section || !main) return

  const MIN_TOP = 140
  const MIN_BOTTOM = 180
  const STORAGE_KEY = 'restlite.editorHeight'

  const clampHeight = (h: number) => {
    const mainRect = main.getBoundingClientRect()
    const secTop = section.getBoundingClientRect().top
    const max = Math.max(MIN_TOP, mainRect.bottom - secTop - 14 - MIN_BOTTOM)
    return Math.max(MIN_TOP, Math.min(h, max))
  }

  const saved = Number(localStorage.getItem(STORAGE_KEY))
  if (saved > 0) {
    section.style.height = `${clampHeight(saved)}px`
  }

  let dragging = false
  let startY = 0
  let startH = 0

  splitter.addEventListener('pointerdown', (e) => {
    e.preventDefault()
    dragging = true
    startY = e.clientY
    startH = section.getBoundingClientRect().height
    splitter.classList.add('dragging')
    document.body.classList.add('resizing-v')
    try {
      splitter.setPointerCapture(e.pointerId)
    } catch {
      /* ignore */
    }
  })

  splitter.addEventListener('pointermove', (e) => {
    if (!dragging) return
    const next = clampHeight(startH + (e.clientY - startY))
    section.style.height = `${next}px`
  })

  const finish = (e: PointerEvent) => {
    if (!dragging) return
    dragging = false
    splitter.classList.remove('dragging')
    document.body.classList.remove('resizing-v')
    try {
      splitter.releasePointerCapture(e.pointerId)
    } catch {
      /* ignore */
    }
    localStorage.setItem(STORAGE_KEY, String(Math.round(section.getBoundingClientRect().height)))
  }

  splitter.addEventListener('pointerup', finish)
  splitter.addEventListener('pointercancel', finish)

  // 双击恢复默认高度
  splitter.addEventListener('dblclick', () => {
    section.style.height = ''
    localStorage.removeItem(STORAGE_KEY)
  })

  // 键盘上下方向键调整高度
  splitter.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
    e.preventDefault()
    const delta = e.key === 'ArrowUp' ? 24 : -24
    const next = clampHeight(section.getBoundingClientRect().height + delta)
    section.style.height = `${next}px`
    localStorage.setItem(STORAGE_KEY, String(Math.round(next)))
  })

  window.addEventListener('resize', () => {
    if (section.style.height) {
      section.style.height = `${clampHeight(section.getBoundingClientRect().height)}px`
    }
  })
}

// ---------- 启动 ----------

async function init() {
  initTabs()
  initSplitter()
  initSideUi()

  addKvRow($('headers-rows'))
  addKvRow($('params-rows'))
  setFormRows([])

  // 初始化多标签页：优先恢复上次退出时的标签与草稿，否则创建第一个空白标签
  renderEnvSelect()
  renderEnvVarsPanel()
  restoringTabs = true
  const restoredTabs = restoreTabsFromStorage()
  if (restoredTabs.length) {
    tabs.push(...restoredTabs)
    loadTabIntoEditor(activeTab())
  } else {
    const firstTab = createBlankTab()
    tabs.push(firstTab)
    activeTabId = firstTab.id
    loadTabIntoEditor(firstTab)
  }
  restoringTabs = false
  persistTabsNow()

  // 标签栏横向滚动：鼠标滚轮 / 触控板横向滑动 / Shift+滚轮均可滚动
  const tabListEl = $('tab-list')
  tabListEl.addEventListener(
    'wheel',
    (e) => {
      if (tabListEl.scrollWidth <= tabListEl.clientWidth) return
      const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX
      if (!delta) return
      e.preventDefault()
      tabListEl.scrollLeft += delta
    },
    { passive: false },
  )
  window.addEventListener('beforeunload', persistTabsNow)
  window.addEventListener('beforeunload', () => {
    Array.from(connections.keys()).forEach(closeConnection)
  })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') persistTabsNow()
  })

  $('add-tab').addEventListener('click', addNewTab)

  // URL <-> 参数表 双向联动
  const urlInput = $('url') as HTMLInputElement
  urlInput.addEventListener('input', () => {
    if (syncingUrlParams) return
    syncParamsFromUrl()
    updateActiveTabDraft()
    renderTabBar()
  })
  $('params-rows').addEventListener('input', () => {
    if (syncingUrlParams) return
    syncUrlFromParams()
    updateActiveTabDraft()
    renderTabBar()
  })
  $('headers-rows').addEventListener('input', updateActiveTabDraft)
  $('body-input').addEventListener('input', updateActiveTabDraft)
  const graphqlVarsEl = $('graphql-vars') as HTMLTextAreaElement | null
  if (graphqlVarsEl) graphqlVarsEl.addEventListener('input', updateActiveTabDraft)
  $('form-rows').addEventListener('input', updateActiveTabDraft)
  const preScriptEl = document.getElementById('pre-script') as HTMLTextAreaElement | null
  if (preScriptEl) {
    preScriptEl.addEventListener('input', updateActiveTabDraft)
  }
  document.querySelectorAll('.script-var-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      const el = document.getElementById('pre-script') as HTMLTextAreaElement | null
      if (!el) return
      const text = (chip as HTMLElement).dataset.var || ''
      const start = el.selectionStart ?? el.value.length
      const end = el.selectionEnd ?? start
      el.value = el.value.slice(0, start) + text + el.value.slice(end)
      el.selectionStart = el.selectionEnd = start + text.length
      el.focus()
      updateActiveTabDraft()
      showToast(`已插入动态变量 ${text}`, 'info')
    })
  })
  ;($('mode-select') as HTMLSelectElement).addEventListener('change', () => {
    updateActiveTabDraft()
    syncRequestModeUi(activeTab())
    renderTabBar()
  })
  ;($('method') as HTMLSelectElement).addEventListener('change', () => {
    updateActiveTabDraft()
    renderTabBar()
  })

  $('add-param').addEventListener('click', () => {
    addKvRow($('params-rows'), '', '', true)
    updateActiveTabDraft()
  })
  $('add-header').addEventListener('click', () => {
    addKvRow($('headers-rows'), '', '', true)
    updateActiveTabDraft()
  })
  $('add-form-field').addEventListener('click', () => {
    $('form-rows').appendChild(createFormRow(undefined, true))
    updateActiveTabDraft()
  })
  $('add-assert').addEventListener('click', () => {
    addAssertRow()
    updateActiveTabDraft()
  })

  $('send').addEventListener('click', () => void onSend())
  $('close-conn').addEventListener('click', onCloseConn)
  $('save').addEventListener('click', () => void onSave())
  $('fav-toggle').addEventListener('click', () => void onToggleFavorite())
  $('format-json').addEventListener('click', onFormatJson)
  $('code-snippet-btn').addEventListener('click', () => void openCodeSnippetsModal())
  $('copy-input').addEventListener('click', () => void onCopyInput())
  $('copy-output').addEventListener('click', () => void onCopyOutput())
  $('download-resp').addEventListener('click', (e) => { e.preventDefault(); void onDownloadResponse() })
  $('save-example').addEventListener('click', () => void onSaveExample())
  $('open-examples').addEventListener('click', () => void openExamplesModal())
  $('diff-resp').addEventListener('click', () => void openDiffModal('current', ''))
  $('extract-btn').addEventListener('click', openExtractModal)
  $('auth-btn').addEventListener('click', openAuthModal)
  $('open-envs').addEventListener('click', openVarsModal)
  $('open-batch').addEventListener('click', openBatchModal)
  $('open-tools').addEventListener('click', openToolsModal)
  $('open-help').addEventListener('click', openHelpModal)
  $('open-search').addEventListener('click', openSearchModal)
  $('open-settings').addEventListener('click', openSettingsModal)
  $('add-folder').addEventListener('click', () => void onCreateFolder())

  ;($('env-select') as HTMLSelectElement).addEventListener('change', (e) => {
    const sel = e.target as HTMLSelectElement
    localStorage.setItem(ACTIVE_ENV_KEY, sel.value)
    const env = loadEnvs().find((x) => x.id === sel.value)
    visibleEnvVars.clear()
    renderEnvVarsPanel()
    showToast(env ? `已切换环境：${env.name}` : '已切换环境', 'info')
  })

  $('env-manage').addEventListener('click', openVarsModal)
  $('env-add-var').addEventListener('click', openVarsModal)

  // 快捷键：F1 打开使用说明
  window.addEventListener('keydown', (e) => {
    if (e.key === 'F1') {
      e.preventDefault()
      openHelpModal()
    }
  })

  // 快捷键：Ctrl+T 新标签页 / Ctrl+W 关闭当前标签页 / Ctrl+Enter 发送（或取消）
  window.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey)) return
    const modalOpen = !$('modal-root').classList.contains('hidden')
    if (e.key === 'Enter') {
      if (modalOpen) return
      e.preventDefault()
      void onSend()
    } else if (!modalOpen && e.key.toLowerCase() === 't') {
      e.preventDefault()
      addNewTab()
    } else if (!modalOpen && e.key.toLowerCase() === 'w') {
      e.preventDefault()
      void closeTab(activeTabId)
    } else if (!modalOpen && e.key.toLowerCase() === 'k') {
      e.preventDefault()
      openSearchModal()
    }
  })

  // JSON 大括号配对高亮：点击某个括号，高亮它和配对的另一半
  const respBodyEl = $('resp-body')
  respBodyEl.addEventListener('click', (e) => {
    const target = (e.target as HTMLElement).closest?.('.json-brace') as HTMLElement | null
    const wasMatched = !!target && target.classList.contains('matched')
    respBodyEl.querySelectorAll('.json-brace.matched').forEach((b) => b.classList.remove('matched'))
    if (!target || wasMatched) return
    target.classList.add('matched')
    const match = target.dataset.match
    if (match !== undefined) {
      const pair = respBodyEl.querySelector(`.json-brace[data-pos="${match}"]`)
      pair?.classList.add('matched')
    }
  })

  // 请求体输入框：叠加 JSON 高亮，跟随输入、光标、滚动与请求体类型实时刷新
  const bodyInput = $('body-input') as HTMLTextAreaElement
  ;['input', 'keyup', 'mouseup', 'click', 'select', 'focus', 'scroll'].forEach((ev) => {
    bodyInput.addEventListener(ev, updateBodyHighlight)
  })
  ;($('body-type') as HTMLSelectElement).addEventListener('change', () => {
    updateBodyMode()
    updateActiveTabDraft()
  })
  updateBodyMode()

  $('clear-history').addEventListener('click', async () => {
    if (!(await confirmModal('清空历史记录', '确定清空全部历史记录？'))) return
    await api.clearHistory()
    await refreshHistory()
  })

  const histQ = $('history-q') as HTMLInputElement
  histQ.addEventListener('input', () => {
    histFilter.q = histQ.value
    renderHistory()
  })
  const histM = $('history-method') as HTMLSelectElement
  histM.addEventListener('change', () => {
    histFilter.method = histM.value
    renderHistory()
  })
  const histS = $('history-status') as HTMLSelectElement
  histS.addEventListener('change', () => {
    histFilter.status = histS.value
    renderHistory()
  })

  await refreshAll()
  void checkForUpdates(false)
}

init().catch((e) => {
  console.error('init failed', e)
  showToast(`初始化失败：${String(e)}`, 'error')
})