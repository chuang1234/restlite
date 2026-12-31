// Tauri 全局 API 类型声明（已在 tauri.conf.json 开启 withGlobalTauri）
declare global {
  interface Window {
    __TAURI__: {
      core: {
        invoke: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>
      }
    }
  }
}

export interface Folder {
  id: number
  name: string
  created_at: number
}

export interface SavedRequest {
  id: number
  name: string
  method: string
  url: string
  headers: string
  params: string
  body: string
  body_type: string
  folder_id: number | null
  is_favorite: boolean
  created_at: number
  updated_at: number
  extracts?: string
  asserts?: string
  pre_script?: string
  tags?: string
  sign_config?: string
}

export interface HistoryEntry {
  id: number
  method: string
  url: string
  status_code: number | null
  duration_ms: number
  snapshot: string
  created_at: number
  response_saved?: boolean
  response_status_text?: string
  response_headers?: string
  response_body?: string
  response_is_binary?: boolean
  response_content_type?: string
  response_body_size?: number
}

export interface HistoryResponse {
  id: number
  status: number
  status_text: string
  headers: Array<[string, string]>
  body: string
  is_binary: boolean
  content_type: string
  body_size: number
  duration_ms: number
  created_at: number
}

export interface ResponseExample {
  id: number
  name: string
  method: string
  url: string
  status: number
  status_text: string
  duration_ms: number
  headers: Array<[string, string]>
  body: string
  is_binary: boolean
  content_type: string
  body_size: number
  created_at: number
}

export interface ResponseExampleInput {
  id?: number | null
  name: string
  method: string
  url: string
  status: number
  status_text: string
  duration_ms: number
  headers: Array<[string, string]>
  body: string
  is_binary: boolean
  content_type: string
  body_size: number
}

export interface SavedRequestInput {
  id?: number | null
  name: string
  method: string
  url: string
  headers: string
  params: string
  body: string
  body_type: string
  folder_id: number | null
  is_favorite: boolean
  extracts?: string
  asserts?: string
  pre_script?: string
  tags?: string
  sign_config?: string
}

export interface FormField {
  key: string
  value: string
  file_name?: string | null
  file_type?: string | null
  data_base64?: string | null
}

export interface RequestOptions {
  timeout_secs?: number
  follow_redirects?: boolean
  proxy?: string
  accept_invalid_certs?: boolean
}

export interface SendRequestInput {
  method: string
  url: string
  headers: Array<[string, string]>
  body?: string | null
  body_type: string
  form_data?: FormField[] | null
  options?: RequestOptions | null
  request_id?: number | null
}

export interface HttpResponse {
  status: number
  status_text: string
  headers: Array<[string, string]>
  body: string
  is_binary: boolean
  content_type: string
  body_size: number
  duration_ms: number
  /** 首字节耗时（含 DNS/连接/TLS/等待响应头），旧记录可能缺失 */
  ttfb_ms?: number
  /** 接收响应体耗时，旧记录可能缺失 */
  body_ms?: number
  /** 重定向后最终地址 */
  final_url?: string
}

export interface HistoryImportEntry {
  method: string
  url: string
  status_code?: number | null
  duration_ms?: number
  snapshot?: string
  created_at?: number
  response_status_text?: string
  response_headers?: string
  response_body?: string
  response_is_binary?: boolean
  response_content_type?: string
  response_body_size?: number
}

export interface CookieItem {
  host: string
  name: string
  value: string
}

async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  return window.__TAURI__.core.invoke<T>(cmd, args)
}

export const api = {
  listFolders: () => invoke<Folder[]>('list_folders'),
  createFolder: (name: string) => invoke<Folder>('create_folder', { name }),
  deleteFolder: (id: number) => invoke<void>('delete_folder', { id }),
  renameFolder: (id: number, name: string) => invoke<Folder>('rename_folder', { id, name }),
  setSavedFolder: (id: number, folder_id: number | null) => invoke<boolean>('set_saved_folder', { id, folderId: folder_id }),
  listSaved: (folder_id?: number | null) => invoke<SavedRequest[]>('list_saved', { folderId: folder_id }),
  saveSaved: (input: SavedRequestInput) => invoke<number>('save_saved', { input }),
  deleteSaved: (id: number) => invoke<boolean>('delete_saved', { id }),
  setFavorite: (id: number, favorite: boolean) => invoke<boolean>('set_favorite', { id, favorite }),
  listFavorites: () => invoke<SavedRequest[]>('list_favorites'),
  setSavedTags: (id: number, tags: string[]) => invoke<boolean>('set_saved_tags', { id, tags }),
  listHistory: (limit?: number) => invoke<HistoryEntry[]>('list_history', { limit }),
  getHistoryResponse: (id: number) => invoke<HistoryResponse | null>('get_history_response', { id }),
  listExamples: () => invoke<ResponseExample[]>('list_examples'),
  saveExample: (input: ResponseExampleInput) => invoke<number>('save_example', { input }),
  deleteExample: (id: number) => invoke<boolean>('delete_example', { id }),
  clearHistory: () => invoke<void>('clear_history'),
  listCookies: () => invoke<CookieItem[]>('list_cookies'),
  setCookie: (host: string, name: string, value: string) => invoke<void>('set_cookie', { host, name, value }),
  deleteCookie: (host: string, name: string) => invoke<void>('delete_cookie', { host, name }),
  clearCookies: () => invoke<void>('clear_cookies'),
  importHistory: (entries: HistoryImportEntry[]) => invoke<number>('import_history', { entries }),
  exportBackupFile: (content: string, filename: string) =>
    invoke<string>('export_backup_file', { content, filename }),
  saveResponseFile: (filename: string, base64: string) =>
    invoke<string>('save_response_file', { filename, base64 }),
  revealInFolder: (path: string) => invoke<void>('reveal_in_folder', { path }),
  sendRequest: (input: SendRequestInput) => invoke<HttpResponse>('send_request', { input }),
  cancelRequest: (requestId: number) => invoke<boolean>('cancel_request', { requestId }),
  computeDigest: (algorithm: string, base: string) => invoke<number[]>('compute_digest', { algorithm, base }),
}