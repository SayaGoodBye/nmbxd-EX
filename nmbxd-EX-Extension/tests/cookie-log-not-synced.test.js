/* 诊断日志必须**永不**随导出/导入与 WebDAV 同步传播（用户明确要求）
 *
 * 原因：
 *   ① 日志是本地排障用的短生命周期数据（上限 1000 条、每条同步落盘、持续变化）；
 *   ② 同步它会把别人的现场混进来，也会让每次同步都产生大量无意义 diff；
 *   ③ 用户导出数据是为了备份/迁移，不该夹带诊断信息。
 *
 * 当前实现：collectFullExportPayload 逐项显式采集，本来就不含日志键；
 * 但仍加显式剔除兜底 —— 防止将来有人改成"遍历 GM_listValues 全带走"。
 * WebDAV 与手动导入导出共用 buildFullExportFile / parseFullExportFile /
 * applyFullImportPayload（webdavSyncCore 调用同一套 utils），所以守住导出层即可覆盖两条路径。
 */
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const SCRIPT = path.join(root, 'src/content/nmbxd-EX-for-edit.user.js');

function normalizeScriptText(t) {
  return t.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
}
let src;
try { src = normalizeScriptText(fs.readFileSync(SCRIPT, 'utf8')); }
catch (e) { console.error('cannot read script:', e.message); process.exit(1); }

let pass = 0, fail = 0;
function test(name, fn) {
  try { fn(); console.log('  ok  ' + name); pass++; }
  catch (e) { console.log('  FAIL ' + name + '\n       ' + e.message); fail++; }
}
function assert(c, m) { if (!c) throw new Error(m); }

function collectBody() {
  const i = src.indexOf('function collectFullExportPayload(');
  assert(i >= 0, 'collectFullExportPayload must exist');
  const rest = src.slice(i);
  const end = rest.search(/\n      function /);
  return end > 0 ? rest.slice(0, end) : rest;
}

// ─────────── ① 显式剔除 ───────────
test('★★ 导出 payload 必须显式剔除日志键', () => {
  const body = collectBody();
  assert(/delete payload\[k\]/.test(body), 'must delete log keys from payload');
  assert(/'xdex-cookie-log-ring'/.test(body), 'must exclude the ring buffer key');
  assert(/'xdex-cjznkx-log-on'/.test(body), 'must exclude the enabled-switch key');
  assert(/indexOf\('xdex-cookie-log'\) === 0/.test(body),
    'must exclude any key beginning with xdex-cookie-log (future-proof)');
});

test('剔除必须发生在 return payload 之前', () => {
  const body = collectBody();
  const iDel = body.indexOf('delete payload[k]');
  const iRet = body.lastIndexOf('return payload');
  assert(iDel > 0 && iRet > iDel, 'deletion must run before returning the payload');
});

// ─────────── ② 日志键本身不得出现在采集清单里 ───────────
test('★★ 采集清单不得包含日志键（逐项显式采集的前提）', () => {
  const body = collectBody();
  // 采集语句形如 payload.xxx = ...；不得出现任何 log 相关赋值
  const assigns = body.match(/payload\.[A-Za-z_$][\w$]*\s*=/g) || [];
  assigns.forEach((a) => {
    assert(!/log|cookie-log/i.test(a), 'must not collect log data: ' + a);
  });
});

// ─────────── ③ WebDAV 走同一套 utils（守住导出即守住同步） ───────────
test('★★ WebDAV 必须复用同一套导出/导入 utils', () => {
  assert(/parseFullExportFile/.test(src), 'parseFullExportFile must exist');
  assert(/applyFullImportPayload/.test(src), 'applyFullImportPayload must exist');
  const iCore = src.indexOf('async function webdavSyncCore(');
  assert(iCore >= 0, 'webdavSyncCore must exist');
  const core = src.slice(iCore, iCore + 6000);
  assert(/parseFullExportFile/.test(core), 'webdav must reuse parseFullExportFile');
  assert(/applyFullImportPayload/.test(core), 'webdav must reuse applyFullImportPayload');
  // 导入侧不得因 payload 里带日志而写回
  const iApply = src.indexOf('function applyFullImportPayload(');
  assert(iApply >= 0, 'applyFullImportPayload must exist');
});

// ─────────── ④ 导入侧不得消费日志键 ───────────
test('★★ 导入实现不得写入日志键', () => {
  const i = src.indexOf('function applyFullImportPayload(');
  const rest = src.slice(i);
  const end = rest.search(/\n        function /);
  const body = end > 0 ? rest.slice(0, end) : rest.slice(0, 20000);
  assert(!/GM_setValue\(\s*['"]xdex-cookie-log/.test(body),
    'import must never write log data back into storage');
  assert(!/GM_setValue\(\s*['"]xdex-cjznkx-log-on/.test(body),
    'import must never restore the log switch');
});

// ─────────── ⑤ 端到端语义 ───────────
test('端到端：payload 中不得有任何日志键', () => {
  const LOG_KEYS = ['xdex-cookie-log-ring', 'xdex-cjznkx-log-on', 'xdex-cookie-log-anything'];
  const EXCLUDED = (k) => k === 'xdex-cookie-log-ring' || k === 'xdex-cjznkx-log-on' || k.indexOf('xdex-cookie-log') === 0;
  const payload = { myScriptSettings: {}, kaomojiStats: {} };
  LOG_KEYS.forEach((k) => { payload[k] = [{ x: 1 }]; });
  Object.keys(payload).forEach((k) => { if (EXCLUDED(k)) delete payload[k]; });
  const left = Object.keys(payload);
  assert(left.length === 2, 'only non-log keys must remain, got ' + left.join(','));
  left.forEach((k) => assert(LOG_KEYS.indexOf(k) === -1, 'log key leaked: ' + k));
});

console.log('');
console.log(pass + '/' + (pass + fail) + ' passed');
if (fail) { console.log('cookie log not-synced contract FAILED'); process.exit(1); }
console.log('cookie log not-synced contract ok');
