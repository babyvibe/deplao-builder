# @deplao/plugin-sdk

SDK cho plugin Deplao.

- **UI plugin (iframe):** không cần cài gì. Thêm `<script src="/__deplao/sdk.js"></script>` vào trang của plugin; Deplao phục vụ đúng phiên bản khớp với app. File `web.js` ở đây là bản sao cho bundler hoặc UI chạy trên server ngoài (plugin remote).
- **Giao diện:** tự do — HTML/CSS/JS thuần, Tailwind, React, Vue, Svelte… (build ra file tĩnh trong thư mục UI của plugin), CSS hoàn toàn của bạn. Muốn hợp theme sáng/tối của Deplao thì đọc `deplao.ui.theme()` / `onTheme()` hoặc dùng các biến CSS `--dp-*` mà SDK gắn sẵn lên trang (tuỳ chọn). `--dp-font-size` là cỡ chữ gốc của Deplao: đặt `html { font-size: var(--dp-font-size, 16px) }` và ghi kích thước bằng rem để trang theo Cài đặt → Cỡ chữ.
- **Backend (runtime `local`):** nhận `ctx.deplao` trong `activate`, `nodes`, `routes`, `handlers`, `commands`, `aiProviders`. Kiểu xem `index.d.ts` (`PluginBackend`, `BackendContext`).

```js
/** @type {import('@deplao/plugin-sdk').PluginBackend} */
module.exports = {
  async activate({ deplao, settings }) {
    deplao.events.on('message.received', (ev) => console.log(ev.data.message.text));
  },
  nodes: {
    'shop.hello': async (cfg, run, { deplao }) => {
      await deplao.chat.sendMessage({ accountId: run.pageId, threadId: cfg.threadId, text: 'Xin chào!' });
      return { ok: true };
    },
  },
};
```

## Quy tắc

- Tên hàm API = `operationId` trong `/api/v1/openapi.json` (xem `/docs`). Nhóm (`chat`, `crm`…) chỉ để dễ đọc.
- Mọi lời gọi đi qua API v1 với principal `plugin:<id>`: chỉ làm được trong phạm vi quyền đã duyệt khi cài, chỉ trên tài khoản được cấp.
- Hàm riêng của plugin: `storage`, `settings`, `log`, `events`, `workflow.trigger`, `media.upload`, `system.info`, `backend.call` (UI), `http.fetch` (backend, cần quyền `network`; trả `text` hoặc `base64`, ép bằng `init.responseType`), `cloudflare` (backend, cần quyền `cloudflare:workers`), `secrets`, `ui.notify`, `media.extractFrames` (backend) và `ui.pickFolder` (UI), xem mục "Bí mật, thông báo, khung hình video và chọn thư mục".
- Hàm API trả file (`downloadMessageMedia`, `downloadLibraryItem`, `downloadLibraryThumb`) trả `{ name, mime, size, base64 }` (tối đa 25 MB, cần quyền `media:read`). Ghi âm Zalo chưa có trên máy thì Deplao tự tải bằng phiên của tài khoản.

## Cung cấp trợ lý AI (`aiProviders`)

Ứng dụng runtime `local` có quyền `ai:provide` làm được nguồn AI cho mọi tính năng AI của Deplao (gợi ý trả lời, khung AI, node AI trong workflow, `aiChat` của ứng dụng khác, API cho nhân viên). Trợ lý dùng nguồn này lưu `plugin://<id ứng dụng>/<id nguồn>`; ứng dụng tắt thì trợ lý báo lỗi và chuyển sang trợ lý dự phòng nếu có.

- Manifest: `contributes.aiProviders` tối đa 5 nguồn `{ id, label, description, sharedUse }`. `sharedUse` mặc định `false`: nhân viên và phần mềm ngoài không dùng được (hợp với gói AI cá nhân của chủ máy).
- Backend: `aiProviders[id].complete(req, ctx)` trả `{ text, model, usage: { input, output } }`, chờ tới `req.deadlineMs` (tối đa 180 giây). `status(ctx)` và `models(ctx)` không bắt buộc (15 giây).
- Lỗi: ném `Error` có `code` = `AI_LIMIT`, `AI_AUTH`, `AI_NOT_ELIGIBLE`, `AI_UNAVAILABLE`, `AI_TIMEOUT` hoặc `AI_BAD_REQUEST` (mã khác coi như `AI_UNAVAILABLE`), thêm `retryAfterMs` nếu biết lúc hết giới hạn. Trừ `AI_BAD_REQUEST`, Deplao chuyển sang trợ lý dự phòng (nếu trợ lý có đặt).
- Chạy chương trình đã cài trên máy (vd Claude Code) thì khai báo thêm quyền `system:programs` để người dùng thấy khi duyệt.

```js
/** @type {import('@deplao/plugin-sdk').PluginBackend} */
module.exports = {
  aiProviders: {
    echo: {
      async complete(req) {
        const last = [...req.messages].reverse().find((m) => m.role === 'user');
        if (!last) throw Object.assign(new Error('Thiếu tin nhắn'), { code: 'AI_BAD_REQUEST' });
        return { text: `Echo: ${last.content}`, model: req.model || 'echo-1' };
      },
      async status() { return { ready: true }; },
      async models() { return [{ value: 'echo-1', label: 'Echo 1' }]; },
    },
  },
};
```

Ví dụ đầy đủ: `examples/plugins/ai-provider-echo`.

Ứng dụng có quyền `ai:provide` tự tạo trợ lý của chính nó bằng API: `POST /ai/assistants` (`platform: 'plugin'`, `base_url: 'plugin://<id ứng dụng>/<id nguồn>'`) và `PATCH /ai/assistants/:id`. Ứng dụng chỉ tạo và sửa được trợ lý của chính nó, không đặt được API key, nền tảng khác, trợ lý mặc định hay trợ lý dự phòng. Kết quả của `POST` có `id` của trợ lý: lưu vào `storage` để `PATCH` về sau, đừng tạo mới mỗi lần chạy. Ứng dụng cũng không gọi được `aiChat` bằng trợ lý do chính nó cung cấp (HTTP 409).

## Bí mật, thông báo, khung hình video và chọn thư mục

- `deplao.secrets.get(key)`, `set(key, value)`, `delete(key)` (backend, cần quyền `storage`): chỗ cất token đăng nhập. Giá trị được mã hoá trên máy (cùng cơ chế với API key của Deplao), không đọc được bằng `storage.get` / `storage.list` và không hiện trên giao diện. `key` gồm `A-Z a-z 0-9 _ . : -` (tối đa 64 ký tự), giá trị là chuỗi từ 1 byte đến 16 KB; `get` trả `null` nếu chưa có.
- `deplao.ui.notify({ title, body, level })` (backend): thông báo trong Deplao kèm tên ứng dụng, `level` là `info`, `warning` hoặc `error`. `title` tối đa 80 ký tự, `body` tối đa 300. Mỗi ứng dụng tối đa 1 thông báo mỗi 5 giây, gọi dày hơn thì bị bỏ và trả `{ sent: false }`.
- `deplao.media.extractFrames({ path, everySec, max })` (backend): tách khung hình JPEG bằng ffmpeg có sẵn trong Deplao. `path` là đường dẫn tuyệt đối của file trong thư mục dữ liệu của ứng dụng (`ctx.dataDir`) hoặc thư mục media của Deplao (cần scope `media:read` và tài khoản được cấp), nơi khác bị từ chối. `everySec` từ 1 (mặc định 5), `max` từ 1 đến 24 (mặc định 12); video dài thì lấy đều, không bao giờ vượt `max`. Trả `{ frames: [{ path, atSec }], durationSec }`, ảnh nằm ở `<dataDir>/frames/<id>/` và Deplao tự xoá sau 24 giờ.
- `deplao.ui.pickFolder({ title })` (chỉ trang giao diện của ứng dụng runtime `local`): mở hộp thoại chọn thư mục của hệ điều hành, trả `{ path }` hoặc `null` khi người dùng bấm Huỷ.

```js
/** @type {import('@deplao/plugin-sdk').PluginBackend} */
module.exports = {
  commands: {
    async analyse({ videoPath }, { deplao }) {
      const token = await deplao.secrets.get('accessToken');       // cần quyền storage
      const { frames, durationSec } = await deplao.media.extractFrames({ path: videoPath, everySec: 5, max: 8 });
      await deplao.ui.notify({ title: 'Đã tách khung hình', body: `${frames.length} ảnh từ video ${durationSec} giây` });
      return { frames, signedIn: !!token };
    },
  },
};
```

## Triển khai lên Cloudflare (`deplao.cloudflare`)

Ứng dụng có quyền `cloudflare:workers` (runtime `local`) tạo được Worker và cơ sở dữ liệu D1 trên tài khoản Cloudflare mà người dùng đã kết nối trong Deplao (Cài đặt → Internet & Cloud). Token Cloudflare không bao giờ đưa cho ứng dụng: Deplao kiểm quyền và gọi Cloudflare thay.

- Tên Worker / D1 phải **đúng bằng tiền tố** của ứng dụng (phần cuối id: `io.github.acme.fintrack` → `fintrack`) hoặc **bắt đầu bằng `<tiền tố>-`** (`fintrack-dev`); tên khác → lỗi `CF_NAME_FORBIDDEN`.
- `bundleDir` / thư mục migration là đường dẫn tương đối trong thư mục ứng dụng đã cài; gói theo dạng `bundle.json` + `worker/` + `assets/` (tuỳ chọn). Tổng ≤ 50 MB, ≤ 5000 file asset, mỗi file ≤ 25 MiB.
- Token thiếu quyền → `CF_PERMISSION` (message nêu quyền cần thêm: Workers Scripts · Edit, D1 · Edit); chưa kết nối → `CF_NOT_CONNECTED`; Cloudflare báo lỗi → `CF_API`.
- Mỗi lời gọi tốn request trong ngân sách 100 request / 5 phút dùng chung của Deplao. Triển khai có thể mất vài phút: chạy ở nền và ghi tiến độ bằng `storage`, đừng để UI chờ `backend.call`.
- Tên miền riêng cho Worker: `deplao.cloudflare.zones()` liệt kê tên miền của tài khoản; `workers.domains.attach(name, 'app.tenmien.vn')` gắn tên con (Cloudflare tự tạo bản ghi DNS + chứng chỉ, vài phút sau tên mới trả lời được qua HTTPS); `workers.domains.list(name)`, `workers.domains.detach(name, hostname)`. Chỉ gắn tên con mới: không gắn tên miền gốc, không đè bản ghi DNS đang có hay tên đang gắn cho Worker khác (`CONFLICT`). Trước khi ghi, Deplao hỏi người dùng bằng hộp thoại của Deplao; bấm "Không" → `CF_DECLINED`.

```js
const crypto = require('crypto');

async function getOrCreateSecret(deplao) {        // cần thêm quyền storage
  let secret = await deplao.storage.get('integrationSecret');
  if (!secret) {
    secret = crypto.randomBytes(32).toString('base64url');
    await deplao.storage.set('integrationSecret', secret);
  }
  return secret;
}

/** @type {import('@deplao/plugin-sdk').PluginBackend} */
module.exports = {
  commands: {
    async deploy(_params, { deplao }) {
      const st = await deplao.cloudflare.status();
      if (!st.connected) return { error: 'Hãy kết nối Cloudflare trong Deplao trước' };
      if (st.missing.length) return { error: `Token thiếu quyền: ${st.missing.join(', ')}` };

      await deplao.cloudflare.d1.ensure(st.prefix);                                   // vd "fintrack"
      await deplao.cloudflare.d1.migrate(st.prefix, 'vendor/fintrack/migrations');
      const res = await deplao.cloudflare.workers.deployBundle({
        name: st.prefix,
        bundleDir: 'vendor/fintrack',
        bindings: { d1: { DB: st.prefix }, ai: 'AI', vars: { APP_ENV: 'production' } },
        secrets: { DEPLAO_INTEGRATION_SECRET: await getOrCreateSecret(deplao) },
      });
      return { url: res.url };
    },
  },
};
```

Đồng bộ `web.js` sau khi sửa SDK trong app: `node scripts/sync-plugin-sdk.js`.
