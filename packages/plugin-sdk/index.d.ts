/**
 * Kiểu cho SDK plugin Deplao.
 *  - UI (iframe): biến toàn cục `deplao` do /__deplao/sdk.js tạo.
 *  - Backend (runtime local): `ctx.deplao` trong activate/nodes/routes/handlers/commands/aiProviders.
 * Hàm API: deplao.<nhóm>.<operationId>(params) — operationId xem ở /docs (vd chat.sendMessage).
 * Tham số phẳng: path params + query (GET/DELETE) hoặc body (POST/PUT/PATCH); có thể truyền
 * { query, body } tường minh.
 */

export interface DeplaoApiError extends Error {
  code: string;
  status?: number;
  details?: unknown;
}

export interface Pagination {
  limit?: number;
  offset?: number;
  total?: number;
  has_more?: boolean;
  next_offset?: number | null;
  next_before?: number | null;
  next_since?: number | null;
}

/** Danh sách trả về có thêm thuộc tính pagination (không liệt kê). */
export type Paged<T> = T[] & { readonly pagination?: Pagination };

/**
 * Hàm API trả file (qua HTTP là stream): downloadMessageMedia, downloadLibraryItem, downloadLibraryThumb.
 * Ứng dụng nhận nội dung base64, tối đa 25 MB (lớn hơn → lỗi PAYLOAD_TOO_LARGE). Cần quyền media:read.
 * Ghi âm Zalo (msg_type chat.voice) chưa có trên máy thì Deplao tự tải bằng phiên của tài khoản.
 */
export interface FileContent {
  name: string;
  mime: string;
  size: number;
  base64: string;
}

export interface DeplaoEvent<T = any> {
  id: string;
  seq: number;
  type: string;
  ts: number;
  account_id: string;
  channel: string;
  data: T;
}

export interface ChatContext {
  accountId: string;
  channel: string;
  threadId: string;
  threadType: 'user' | 'group';
  contact: { id: string; name: string; avatar: string; phone: string } | null;
}

export interface ThemeInfo {
  mode: 'light' | 'dark';
  /** CSS variables --dp-*. `--dp-font-size` is the root font size of Deplao (e.g. '16px'): set `html { font-size: var(--dp-font-size, 16px) }` and size in rem so the page follows Cài đặt → Cỡ chữ. */
  vars: Record<string, string>;
}

type ApiFn = (params?: Record<string, any>) => Promise<any>;
type ApiGroup = Record<string, ApiFn>;

export interface DeplaoCommon {
  /** Gọi theo operationId: deplao.call('sendMessage', {...}). */
  call(operationId: string, params?: Record<string, any>): Promise<any>;
  api: {
    call(operationId: string, params?: Record<string, any>): Promise<any>;
    request(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, opts?: { query?: any; body?: any }): Promise<any>;
  };
  storage: {
    get<T = any>(key: string): Promise<T | null>;
    set(key: string, value: any): Promise<{ ok: true }>;
    delete(key: string): Promise<{ deleted: boolean }>;
    list<T = any>(prefix?: string, limit?: number): Promise<Array<{ key: string; value: T; updated_at: number }>>;
  };
  settings: {
    get<T = Record<string, any>>(): Promise<T>;
    onChange(cb: (settings: Record<string, any>) => void): () => void;
  };
  log: {
    debug(...args: any[]): Promise<any>;
    info(...args: any[]): Promise<any>;
    warn(...args: any[]): Promise<any>;
    error(...args: any[]): Promise<any>;
  };
  events: {
    /** 'message.received', 'message.*', '*'. Cần scope events:subscribe. */
    on<T = any>(type: string, handler: (event: DeplaoEvent<T>) => void): () => void;
    /** Tên phải có trong contributes.events; phát thành plugin.<id>.<name>. */
    emit(name: string, data?: any): Promise<{ id: string | null; seq: number }>;
  };
  workflow: {
    /** type phải có trong contributes.triggers (dạng <tên>.trigger.<sự kiện>). */
    trigger(type: string, payload?: Record<string, any>): Promise<{ success: boolean; matched: number; workflowIds: string[] }>;
  };
  system: {
    /** `language` = the app's display language code ("vi", "en", "zh-CN"...), `locale` = its BCP 47 locale for Intl. */
    info(): Promise<{ appVersion: string; apiVersion: number; pluginId: string; pluginVersion: string; runtime: string; language: string; locale: string }>;
  };
  accounts: ApiGroup;
  chat: ApiGroup;
  contacts: ApiGroup;
  crm: ApiGroup;
  workflows: ApiGroup;
  integrations: ApiGroup;
  erp: ApiGroup;
  ai: ApiGroup;
  /** Ngoài upload: mọi operationId (vd downloadLibraryItem → FileContent). */
  media: ApiGroup & { upload?: any };
  analytics: ApiGroup;
  [group: string]: any;
}

/** SDK trong iframe UI. */
export interface DeplaoWeb extends DeplaoCommon {
  media: ApiGroup & {
    upload(file: Blob & { name?: string }, name?: string): Promise<{ upload_id: string; name: string; kind: string; size: number; mime: string; expires_at: number }>;
  };
  /** Gọi commands[name] trong backend của chính plugin (runtime local/remote). */
  backend: { call<T = any>(name: string, params?: any): Promise<T> };
  ui: {
    context(): ChatContext | null;
    theme(): ThemeInfo | null;
    onContext(cb: (ctx: ChatContext | null) => void): () => void;
    onTheme(cb: (theme: ThemeInfo) => void): () => void;
    onCommand(cb: (command: { id: string; context: any }) => void): () => void;
    openConversation(accountId: string, threadId: string): Promise<{ ok: true }>;
    insertComposerText(text: string): Promise<{ ok: true }>;
    toast(message: string, kind?: 'info' | 'success' | 'warning' | 'error'): Promise<{ ok: true }>;
    navigate(pageId: string): Promise<{ ok: true }>;
    openExternal(url: string): Promise<{ ok: true }>;
    /** Hộp thoại chọn thư mục của hệ điều hành (chỉ ứng dụng runtime local); trả null khi người dùng bấm Huỷ. */
    pickFolder(opts?: { title?: string }): Promise<{ path: string } | null>;
  };
  ready(cb: (init: { pluginId: string; kind: 'page' | 'panel'; context: ChatContext | null; theme: ThemeInfo; settings: Record<string, any> }) => void): () => void;
}

/**
 * Worker + D1 trên tài khoản Cloudflare đã kết nối trong Deplao (chỉ backend, quyền manifest "cloudflare:workers").
 * Token Cloudflare không bao giờ đưa cho ứng dụng. Tên Worker / D1 phải ĐÚNG BẰNG tiền tố của ứng dụng (phần cuối id,
 * vd "io.github.acme.fintrack" → "fintrack") hoặc bắt đầu bằng "<tiền tố>-" (1–63 ký tự a-z, 0-9, "-").
 * Lỗi: DeplaoApiError với code PLUGIN_PERMISSION | CF_NOT_CONNECTED | CF_PERMISSION | CF_NAME_FORBIDDEN |
 * CF_BUNDLE_INVALID | CF_API | CF_DECLINED (+ VALIDATION_ERROR, NOT_FOUND, CONFLICT, TIMEOUT).
 * Mỗi lời gọi tốn request trong ngân sách 100 request / 5 phút dùng chung của Deplao — đừng gọi theo vòng lặp.
 */
export interface DeplaoCloudflare {
  /** Không gọi Cloudflare nếu chưa kết nối; kết quả nhớ ~60 giây. */
  status(): Promise<{
    connected: boolean;
    accountId: string | null;
    accountName: string | null;
    /** <subdomain>.workers.dev của tài khoản; null nếu chưa bật / chưa đọc được. */
    workersSubdomain: string | null;
    /** Tiền tố tên tài nguyên của ứng dụng, vd "fintrack". */
    prefix: string;
    /** Quyền token còn thiếu, vd ["Account · D1 · Edit"]; rỗng = đủ. */
    missing: string[];
  }>;
  /** Tên miền đang hoạt động trong tài khoản Cloudflare (để người dùng chọn khi gắn tên miền riêng), nhớ ~5 phút. */
  zones(): Promise<Array<{ id: string; name: string }>>;
  d1: {
    /** Tìm theo tên, chưa có thì tạo (location hint 'apac'). */
    ensure(name: string): Promise<{ uuid: string; name: string; created: boolean }>;
    /**
     * Áp migration như `wrangler d1 migrations apply`: bảng d1_migrations(id, name, applied_at), file *.sql sắp theo
     * tên, bỏ file đã áp. `dir` là thư mục tương đối trong thư mục ứng dụng đã cài. Lỗi → dừng, message nêu tên file.
     */
    migrate(name: string, dir: string): Promise<{ applied: string[]; skipped: string[] }>;
    /** Một câu lệnh (đọc kiểm tra). */
    query<T = any>(name: string, sql: string, params?: Array<string | number | null>): Promise<{ results: T[] }>;
  };
  workers: {
    /** Worker đã có chưa (để hỏi người dùng trước khi ghi đè). */
    get(name: string): Promise<{ exists: boolean; modifiedOn: string | null; url: string | null }>;
    /**
     * Triển khai gói dựng sẵn trong thư mục ứng dụng (main tự đọc file, không gửi qua IPC). Có thể mất vài phút:
     * gọi từ commands thì trả kết quả sớm cho UI và ghi tiến độ bằng storage / log thay vì chờ.
     */
    deployBundle(input: {
      /** Tên Worker (theo quy tắc tiền tố). */
      name: string;
      /** Thư mục tương đối trong ứng dụng, có bundle.json, worker/, assets/ (tuỳ chọn). */
      bundleDir: string;
      bindings?: {
        /** Tên binding → tên D1 (theo quy tắc tiền tố; tạo trước bằng d1.ensure), vd { DB: "fintrack" }. */
        d1?: Record<string, string>;
        /** Tên binding Workers AI, vd "AI". */
        ai?: string;
        /** Biến thường (mỗi biến ≤ 5 KB). */
        vars?: Record<string, string>;
      };
      /** Ghi bằng API secrets của Worker (mỗi secret ≤ 5 KB), không log. Secret cũ được giữ khi triển khai lại. */
      secrets?: Record<string, string>;
      /** Bật route <tên>.<subdomain>.workers.dev (mặc định true). */
      workersDev?: boolean;
    }): Promise<{ name: string; url: string | null; deployedAt: number }>;
    /**
     * Tên miền riêng (Workers Custom Domain) của Worker: Cloudflare tự tạo bản ghi DNS + chứng chỉ, vài phút sau tên mới
     * trả lời được (HTTPS). Chỉ tên con mới của một tên miền trong tài khoản: không gắn tên miền gốc, không đè bản ghi DNS
     * đang có (CONFLICT), không lấy tên đang gắn cho Worker khác. Trước khi ghi, Deplao hỏi người dùng bằng hộp thoại của
     * Deplao: bấm "Không" → CF_DECLINED (60 giây sau mới hỏi lại được). Thiếu quyền Zone / DNS của token → CF_PERMISSION.
     */
    domains: {
      /** Tên miền đang gắn cho Worker `name` (nhớ ~1 phút, gắn / gỡ thì đọc lại). */
      list(name: string): Promise<Array<{ id: string; hostname: string; zoneId: string; zoneName: string }>>;
      /** created = false: tên đã gắn sẵn cho Worker này (không hỏi, không đổi gì). */
      attach(name: string, hostname: string): Promise<{ id: string; hostname: string; zoneId: string; zoneName: string; created: boolean }>;
      /** removed = false: tên không gắn cho Worker này (tên của Worker khác không bao giờ bị gỡ). */
      detach(name: string, hostname: string): Promise<{ removed: boolean }>;
    };
  };
}

/** SDK ở backend. */
export interface DeplaoBackend extends DeplaoCommon {
  media: ApiGroup & {
    upload(name: string, data: Buffer | string, mime?: string): Promise<{ upload_id: string; name: string; kind: string; size: number; mime: string; expires_at: number }>;
    /**
     * Tách khung hình JPEG từ video bằng ffmpeg có sẵn trong Deplao. `path` phải là đường dẫn tuyệt đối của file nằm trong thư mục dữ liệu
     * của ứng dụng (`ctx.dataDir`) hoặc thư mục media của Deplao (cần scope media:read và tài khoản được cấp); đường dẫn khác bị từ chối.
     * Mỗi `everySec` giây một khung (từ 1, mặc định 5), tối đa `max` khung (1 đến 24, mặc định 12): video dài thì lấy đều để không vượt `max`.
     * Ảnh nằm ở `<dataDir>/frames/<id>/` và Deplao tự xoá sau 24 giờ.
     */
    extractFrames(opts: { path: string; everySec?: number; max?: number }): Promise<{ frames: Array<{ path: string; atSec: number }>; durationSec: number }>;
  };
  /**
   * Bí mật của ứng dụng (cần quyền storage), vd token đăng nhập: mã hoá trên máy, không đọc được qua storage.get / storage.list và không hiện
   * trên giao diện. key gồm A-Z a-z 0-9 _ . : - (tối đa 64 ký tự), giá trị là chuỗi 1 byte đến 16 KB. get trả null nếu chưa có.
   */
  secrets: {
    get(key: string): Promise<string | null>;
    set(key: string, value: string): Promise<{ ok: true }>;
    delete(key: string): Promise<{ deleted: boolean }>;
  };
  ui: ApiGroup & {
    /**
     * Thông báo trong Deplao, hiện kèm tên ứng dụng. title tối đa 80 ký tự, body tối đa 300; mỗi ứng dụng tối đa 1 thông báo / 5 giây,
     * gọi dày hơn thì bị bỏ và trả { sent: false }.
     */
    notify(opts: { title: string; body?: string; level?: 'info' | 'warning' | 'error' }): Promise<{ sent: boolean }>;
  };
  http: {
    /**
     * Cần quyền network; chặn mạng nội bộ; body tối đa 5 MB. Kết quả có `text` (chữ) hoặc `base64` (nhị phân):
     * mặc định đoán theo Content-Type (thiếu thì xem nội dung); `responseType` ép một kiểu.
     */
    fetch(url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number; responseType?: 'auto' | 'text' | 'base64' }): Promise<{ status: number; url: string; headers: Record<string, any>; truncated: boolean; text?: string; base64?: string }>;
  };
  /** Cần quyền cloudflare:workers (runtime local). */
  cloudflare: DeplaoCloudflare;
}

export interface BackendContext {
  deplao: DeplaoBackend;
  pluginId: string;
  dataDir: string;
  dev: boolean;
  settings: Record<string, any>;
}

export interface NodeRun {
  trigger: any;
  variables: Record<string, any>;
  pageId: string;
  workflowId: string;
  workflowName: string;
  nodeId: string;
  nodeLabel: string;
}

export interface RouteRequest {
  path: string;
  params: Record<string, string>;
  query: Record<string, any>;
  body: any;
  principal: { kind: string; id: string; name: string; scopes: string[]; account_ids: string[] | null };
  requestId: string;
}

/** Tính năng nào của Deplao gửi yêu cầu AI, để ứng dụng ghi nhật ký hoạt động. */
export interface AiRequestOrigin {
  feature: 'suggestions' | 'chat' | 'workflow' | 'plugin' | 'employee' | 'api' | 'test';
  assistantId?: string;
  assistantName?: string;
  workflowId?: string;
  runId?: string;
  /** Ứng dụng đã gọi API aiChat (khi feature = 'plugin'). */
  callerPluginId?: string;
  accountId?: string;
  threadId?: string;
}

/** Yêu cầu Deplao gửi tới aiProviders[id].complete. */
export interface AiCompleteRequest {
  requestId: string;
  /** Mô hình chọn trong trợ lý; rỗng = mô hình mặc định của nguồn. */
  model?: string;
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
  maxTokens: number;
  temperature?: number;
  origin: AiRequestOrigin;
  /** Mốc (epoch ms) Deplao thôi chờ, tối đa 180 giây sau khi gửi. */
  deadlineMs: number;
}

export interface AiCompleteResult {
  text: string;
  model?: string;
  /** Số token (ước lượng cũng được) cho thống kê sử dụng. */
  usage?: { input?: number; output?: number };
}

/** Yêu cầu Deplao gửi tới aiProviders[id].transcribe (chép lời tin nhắn thoại / bản ghi cuộc gọi). */
export interface AiTranscribeRequest {
  requestId: string;
  /** Mô hình chọn trong trợ lý; rỗng = mô hình chép lời mặc định của nguồn. */
  model?: string;
  /** Đường dẫn tuyệt đối tới tệp âm thanh trên máy này; nguồn chỉ đọc để chép lời. */
  filePath: string;
  /** audio/webm, audio/ogg, audio/wav, audio/mpeg... */
  mimeType: string;
  origin: AiRequestOrigin;
  /** Mốc (epoch ms) Deplao thôi chờ, tối đa 180 giây sau khi gửi. */
  deadlineMs: number;
}

export interface AiTranscribeResult {
  text: string;
  model?: string;
  usage?: { input?: number; output?: number };
}

/** Kết quả "Kiểm tra kết nối" của trợ lý. */
export interface AiProviderStatus {
  ready: boolean;
  account?: string;
  plan?: string;
  message?: string;
}

export interface AiModelOption {
  value: string;
  label: string;
}

/**
 * Lỗi của nguồn AI: ném Error có `code` là một mã dưới đây (mã khác được coi là AI_UNAVAILABLE), tuỳ chọn thêm
 * `retryAfterMs` khi biết bao lâu nữa hết giới hạn. Mọi mã trừ AI_BAD_REQUEST cho phép Deplao chuyển sang trợ lý dự phòng.
 */
export type AiErrorCode = 'AI_LIMIT' | 'AI_AUTH' | 'AI_NOT_ELIGIBLE' | 'AI_UNAVAILABLE' | 'AI_TIMEOUT' | 'AI_BAD_REQUEST' | 'AI_UNSUPPORTED';

export type AiProviderContext = BackendContext & { providerId: string };

/** Nguồn AI khai báo trong contributes.aiProviders (quyền ai:provide, runtime local). */
export interface AiProvider {
  complete(req: AiCompleteRequest, ctx: AiProviderContext): Promise<AiCompleteResult> | AiCompleteResult;
  /**
   * Không bắt buộc: chép lời tin nhắn thoại / bản ghi cuộc gọi. Thiếu hàm này thì Deplao báo
   * "chưa hỗ trợ chép lời" (AI_UNSUPPORTED). Tệp âm thanh là tệp cục bộ trên cùng máy với ứng dụng.
   */
  transcribe?(req: AiTranscribeRequest, ctx: AiProviderContext): Promise<AiTranscribeResult> | AiTranscribeResult;
  /** Không khai báo = luôn sẵn sàng. Tối đa 15 giây. */
  status?(ctx: AiProviderContext): Promise<AiProviderStatus> | AiProviderStatus;
  /** Không khai báo hoặc mảng rỗng = trợ lý dùng mô hình mặc định của nguồn. Tối đa 15 giây. */
  models?(ctx: AiProviderContext): Promise<AiModelOption[]> | AiModelOption[];
}

/** module.exports của backend.entry. */
export interface PluginBackend {
  activate?(ctx: BackendContext): Promise<void> | void;
  deactivate?(ctx: BackendContext): Promise<void> | void;
  onUpgrade?(prevVersion: string, ctx: BackendContext): Promise<void> | void;
  onSettingsChanged?(settings: Record<string, any>, ctx: BackendContext): Promise<void> | void;
  nodes?: Record<string, (cfg: Record<string, any>, run: NodeRun, ctx: BackendContext) => Promise<Record<string, any>> | Record<string, any>>;
  routes?: Record<string, (req: RouteRequest, ctx: BackendContext) => Promise<{ status?: number; body?: any } | any>>;
  handlers?: Record<string, (ctx: BackendContext & { scheduleId: string }) => Promise<void> | void>;
  commands?: Record<string, (params: any, ctx: BackendContext) => Promise<any> | any>;
  /** Khoá = id trong contributes.aiProviders. complete chờ tới deadlineMs (tối đa 180 giây). */
  aiProviders?: Record<string, AiProvider>;
}

declare global {
  interface Window {
    deplao: DeplaoWeb;
  }
  const deplao: DeplaoWeb;
}
