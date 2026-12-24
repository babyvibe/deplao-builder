// Updates a real Deplao the way a person does, on a clean Mac (.github/workflows/test-mac-update.yml): puts the old build in
// /Applications, opens it, presses the two buttons of the update popup, then waits until macOS has put the new build in
// place and opened it. It replaces the Deplao of the machine, so it refuses to run anywhere but on GitHub.
//
// usage: node run.mjs <folder> [--refused]        what it saw goes to ./result
//   <folder>/old   the .zip of the version a person has
//   <folder>/new   the .zip of the next version and latest-mac.yml, served at the address the old version was packed with
//   --refused      signs the old version the usual ad-hoc way, without the rule of scripts/after-pack.js: macOS has to
//                  refuse the update, the popup has to say so, and the old version has to keep running
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const APP = '/Applications/Deplao.app';
const RULE = 'designated => identifier "com.Deplao.app"';
const USER_DATA = path.join(os.homedir(), 'Library/Application Support/Deplao');
const PORT_FILE = path.join(USER_DATA, 'DevToolsActivePort');
/** What the macOS installer (ShipIt) did. */
const INSTALLER_LOG = path.join(os.homedir(), 'Library/Caches/com.Deplao.app.ShipIt/ShipIt_stderr.log');
const RESULT = path.resolve('result');

// The popup: src/ui/components/common/notifications/UpdateNotification.tsx
const TITLE = 'Bản cập nhật mới';
const UPDATE_NOW = 'Cập nhật ngay';
const RESTART = 'Khởi động lại & cài đặt';
const FAILED = 'Chưa cập nhật được';

if (!process.env.GITHUB_ACTIONS) throw new Error('Chỉ chạy trên GitHub Actions: kịch bản này thay Deplao trong /Applications');
const folder = path.resolve(process.argv[2]);
const refused = process.argv.includes('--refused');
const startedAt = Date.now();
const seconds = (since) => Math.round((Date.now() - since) / 1000);
const say = (text) => console.log(`[${String(seconds(startedAt)).padStart(3)} giây] ${text}`);
const sleep = (ms) => new Promise((done) => { setTimeout(done, ms); });
const oneLine = (text) => text.trim().replace(/\s*\n\s*/g, ' | ');
/** Lines of the report shown on the page of the run. */
const report = [];

/** Runs a command and returns all it printed; throws when it fails. */
function run(command, ...args) {
  const { status, stdout, stderr, error } = spawnSync(command, args, { encoding: 'utf8' });
  const output = `${stdout ?? ''}${stderr ?? ''}`.trim();
  if (error || status !== 0) throw new Error(`${command} ${args[0]}: ${error?.message ?? output}`);
  return output;
}
/** The same, '' when it fails. */
const attempt = (...call) => { try { return run(...call); } catch { return ''; } };

const installedVersion = () => attempt('plutil', '-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', `${APP}/Contents/Info.plist`);
const asksForPassword = () => attempt('pgrep', '-x', 'SecurityAgent') !== '';
/** Processes started from the app file, the oldest first: the app itself, then what it may have started. */
const running = () => attempt('pgrep', '-f', `^${APP}/Contents/MacOS/Deplao`).split('\n').filter(Boolean);

/** Asks twice a second until there is an answer. An error means "not yet": the app is starting, closing or being swapped. */
async function until(what, limit, ask) {
  const since = Date.now();
  while (seconds(since) <= limit) {
    const answer = await Promise.resolve().then(ask).catch(() => null);
    if (answer) return answer;
    await sleep(500);
  }
  throw new Error(`Chờ ${limit} giây mà chưa thấy: ${what}`);
}

// ── The app's window, over the debugging port asked for when opening the app ──

function askPage(method, params, socketUrl) {
  return new Promise((done, fail) => {
    const socket = new WebSocket(socketUrl);
    const timer = setTimeout(() => { socket.close(); fail(new Error('Cửa sổ Deplao không trả lời')); }, 10_000);
    socket.onopen = () => socket.send(JSON.stringify({ id: 1, method, params }));
    socket.onerror = () => { clearTimeout(timer); fail(new Error('Không nối được vào cửa sổ Deplao')); };
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      if (message.id !== 1) return;
      clearTimeout(timer);
      socket.close();
      done(message.result);
    };
  });
}

async function inWindow(method, params) {
  const port = fs.readFileSync(PORT_FILE, 'utf8').split('\n')[0];
  const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const main = pages.find((page) => page.type === 'page' && page.url.includes('.html'));
  return askPage(method, params, main.webSocketDebuggerUrl);
}

const evaluate = async (expression) => (await inWindow('Runtime.evaluate', { expression, returnByValue: true })).result.value;
const POPUP = `[...document.querySelectorAll('[role=dialog]')].find((d) => d.innerText.includes(${JSON.stringify(TITLE)}))`;
const popupText = () => evaluate(`${POPUP}?.innerText ?? ''`);

async function press(label) {
  const found = await evaluate(`(() => {
    const button = [...(${POPUP}?.querySelectorAll('button') ?? [])].find((b) => b.innerText.trim() === ${JSON.stringify(label)});
    button?.click();
    return Boolean(button);
  })()`);
  if (!found) throw new Error(`Không thấy nút "${label}" trong cửa sổ cập nhật`);
  say(`Bấm "${label}"`);
}

/** Waits for a text of the popup and returns all of it; the popup reporting a failure instead ends the wait at once. */
async function popupShows(text, limit) {
  const shown = await until(`cửa sổ cập nhật hiện "${text}"`, limit, async () => {
    const now = await popupText();
    return (now.includes(text) || now.includes(FAILED)) && now;
  });
  if (!shown.includes(text)) throw new Error('Cửa sổ cập nhật báo lỗi');
  say(`Cửa sổ cập nhật hiện "${text}"`);
  return shown;
}

// ── The next version, as GitHub would serve it ──

/** Answers at the address written in the old app (Contents/Resources/app-update.yml). */
function serve(files) {
  const address = new URL(/url:\s*(\S+)/.exec(fs.readFileSync(`${APP}/Contents/Resources/app-update.yml`, 'utf8'))[1]);
  http.createServer((request, response) => {
    const name = path.basename(new URL(request.url, address).pathname);
    const file = path.join(files, name);
    const found = fs.existsSync(file);
    say(`Deplao hỏi ${name}${found ? '' : ' (không có)'}`);
    if (!found) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'Content-Length': fs.statSync(file).size });
    fs.createReadStream(file).pipe(response);
  }).listen(Number(address.port), address.hostname);
}

const zipIn = (name) => {
  const zips = fs.readdirSync(path.join(folder, name)).filter((file) => file.endsWith('.zip'));
  if (zips.length !== 1) throw new Error(`Cần đúng 1 tệp .zip trong ${folder}/${name}, đang có ${zips.length}`);
  return path.join(folder, name, zips[0]);
};

function saveEvidence() {
  attempt('screencapture', '-x', path.join(RESULT, 'man-hinh.png'));
  for (const file of [INSTALLER_LOG, path.join(folder, 'new/latest-mac.yml')]) {
    if (fs.existsSync(file)) fs.copyFileSync(file, path.join(RESULT, path.basename(file)));
  }
  if (fs.existsSync(INSTALLER_LOG)) console.log(`\nNhật ký bộ cài của macOS:\n${fs.readFileSync(INSTALLER_LOG, 'utf8')}`);
}

async function updateLikeAPerson() {
  const system = `macOS ${attempt('sw_vers', '-productVersion')}, ${attempt('uname', '-m')}`;
  say(`${system}, ${attempt('csrutil', 'status')}`);
  report.push(system);

  run('rm', '-rf', APP);
  run('ditto', '-x', '-k', zipIn('old'), '/Applications');
  if (refused) run('codesign', '--force', '--sign', '-', '--preserve-metadata=entitlements,flags', APP);
  run('codesign', '--verify', '--deep', '--strict', APP);
  const hasRule = () => run('codesign', '--display', '--requirements', '-', APP).includes(RULE);
  if (hasRule() === refused) throw new Error(refused ? 'Bản cũ vẫn còn luật ký, không thử được trường hợp bị từ chối' : 'Bản cũ không có luật ký theo mã ứng dụng');
  const oldVersion = installedVersion();
  const newVersion = /^version:\s*(\S+)/m.exec(fs.readFileSync(path.join(folder, 'new/latest-mac.yml'), 'utf8'))[1];
  zipIn('new');
  say(`Đã cài ${oldVersion} vào Ứng dụng, bản mới là ${newVersion}`);
  serve(path.join(folder, 'new'));

  fs.rmSync(PORT_FILE, { force: true });
  const [out, err] = ['deplao-out.log', 'deplao-err.log'].map((name) => path.join(RESULT, name));
  for (const file of [out, err]) fs.writeFileSync(file, '');
  run('open', '--stdout', out, '--stderr', err, APP, '--args', '--remote-debugging-port=0');
  await until('Deplao chạy', 60, () => running()[0]);
  say('Deplao đang chạy');
  await popupShows(UPDATE_NOW, 120);
  await press(UPDATE_NOW);
  await popupShows(RESTART, 180);
  const before = running();
  const oldIsRunning = () => running().includes(before[0]);
  await press(RESTART);
  const pressedAt = Date.now();

  if (refused) {
    const shown = await popupShows(FAILED, 150);
    if (installedVersion() !== oldVersion || !oldIsRunning()) throw new Error('Bản cũ không còn nguyên sau khi bị từ chối');
    report.push(`macOS từ chối bản ${newVersion} như mong đợi, Deplao ${oldVersion} vẫn chạy`, `Cửa sổ cập nhật báo: ${oneLine(shown)}`);
    return;
  }

  await until('bản cũ đóng', 150, () => !oldIsRunning());
  const closedAfter = seconds(pressedAt);
  say('Bản cũ đã đóng');
  const newIsRunning = () => running().some((pid) => !before.includes(pid));
  await until(`bản ${newVersion} được cài và tự mở`, 240, () => installedVersion() === newVersion && newIsRunning());
  const openedAfter = seconds(pressedAt);
  say(`Bản ${newVersion} đã được cài và tự mở`);
  // Time to crash, or to ask for the password of the Mac before reading what the old version encrypted
  await sleep(15_000);
  if (!newIsRunning()) throw new Error(`Bản ${newVersion} mở lên rồi tắt`);
  run('codesign', '--verify', '--deep', '--strict', APP);
  if (!hasRule()) throw new Error('Bản mới không có luật ký theo mã ứng dụng, lần cập nhật sau sẽ bị từ chối');
  report.push(
    `Deplao ${oldVersion} tự cập nhật lên ${newVersion} và tự mở lại`,
    `Bấm nút xong ${closedAfter} giây thì bản cũ đóng, ${openedAfter} giây thì bản mới mở`,
    `macOS ${asksForPassword() ? 'có' : 'không'} hỏi mật khẩu khi bản mới mở (xem ảnh màn hình)`,
  );
}

fs.mkdirSync(RESULT, { recursive: true });
let failure = null;
try {
  await updateLikeAPerson();
} catch (error) {
  failure = error;
  report.push(oneLine(error.message));
  const shown = await popupText().catch(() => '');
  if (shown) report.push(`Cửa sổ cập nhật lúc đó: ${oneLine(shown)}`);
  if (asksForPassword()) report.push('macOS đang hỏi mật khẩu (xem ảnh màn hình)');
}
saveEvidence();
const summary = `### ${failure ? 'KHÔNG ĐẠT' : 'ĐẠT'}\n${report.map((line) => `- ${line}`).join('\n')}\n`;
console.log(`\n${summary}`);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
if (failure) console.log(`::error::${oneLine(failure.message)}`);
process.exit(failure ? 1 : 0);
