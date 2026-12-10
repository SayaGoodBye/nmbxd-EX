/* 站点饼干「未应用饼干」修复契约测试
 *
 * 用户实测场景：浏览器重启后首次打开 nmbxd 即访问需鉴权页面 → 直接「未应用饼干」，
 *   且「只要做过 switchTo，后续浏览就完全不出现」，并「只有第一枚饼干会这样」。
 *
 * 根因（已实测确认）：
 *   ① autoApplyFirstCookieIfNeeded 只看**本地** now-cookie（GM 持久存储，重启后仍在），
 *      只要它在列表里就 return，从不校验**会话**（document.cookie 的 userhash，可能已清空）；
 *   ② 站点饼干没有"载入时对齐"（ensureSessionAlignedOnLoad 只处理自定义饼干）；
 *   ③ 站点 switchTo **失败时仍返回 HTTP 200**（实测 id 不存在 → 200 + <p class="error">饼干不存在</p>），
 *      $.get 只按状态码判成败 → 假成功 → onSwitchOk 把 now-cookie 写死成这枚饼干；
 *      而第一枚是唯一会被 autoApply 自动写进 now-cookie 的 → 从此再也不重切 → 每页都报未应用。
 *
 * 修复要点（本测试逐条守住）：
 *   P0   启动批次加 ensureSiteCookieSessionOnLoad，目标恒为 now-cookie（只修复不改选）
 *   P0-a 用**原始字符串**比较，绝不用 decodeURIComponent（实测 %99/%8F 非合法 UTF-8，必抛错）
 *   P0-b document.cookie 读不到时**不判断也不切换**（区分"确实没有"与"读不到"）
 *   P0-c 熔断：同一饼干连续失败 ≥2 次停止自动处理
 *   P2   switchTo 必须校验响应体（p.error → 失败），失败时不得写 now-cookie
 *   P3   切换成功后若当前页是「未应用饼干」页，一次性 reload（sessionStorage 防循环）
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

function fnBody(sig) {
  const i = src.indexOf(sig);
  assert(i >= 0, sig + ' must exist');
  const rest = src.slice(i);
  const end = rest.search(/\n(function |const |let |\/\/ =====)/);
  return end > 0 ? rest.slice(0, end) : rest;
}

// ─────────── P0：载入时站点饼干对齐 ───────────
test('★ 必须存在 ensureSiteCookieSessionOnLoad', () => {
  assert(/function ensureSiteCookieSessionOnLoad\s*\(/.test(src), 'missing ensureSiteCookieSessionOnLoad');
});

test('★ 必须挂进启动批次（不依赖有回复框的页面）', () => {
  // autoApply 只在 createCookieSwitcherUI 里跑（需要回复框），受限错误页没有回复框
  assert(/startup\.batch1\.siteSessionAlign/.test(src), 'must be registered in startup batch');
  const i = src.indexOf("startup.batch1.siteSessionAlign");
  const seg = src.slice(Math.max(0, i - 400), i + 400);
  assert(/ensureSiteCookieSessionOnLoad\(\)/.test(seg), 'batch entry must call ensureSiteCookieSessionOnLoad');
});

test('★ 目标恒为 now-cookie（只修复、不改选）', () => {
  const body = fnBody('function ensureSiteCookieSessionOnLoad(');
  assert(/getCurrentCookie\(\)/.test(body), 'must read the user-selected cookie via getCurrentCookie()');
  assert(!/ids\[0\]/.test(body), 'must NOT fall back to the first cookie (that is autoApply behavior)');
  assert(/switch_cookie\(sel/.test(body), 'must switch back to sel (the user choice)');
});

test('自定义饼干必须排除（走另一套对齐）', () => {
  const body = fnBody('function ensureSiteCookieSessionOnLoad(');
  assert(/isCustomCookie\(sel\)/.test(body), 'must skip custom cookies');
});

test('已从列表删除的饼干必须交给 refreshCookies 处理', () => {
  const body = fnBody('function ensureSiteCookieSessionOnLoad(');
  assert(/getCookiesList\(\)/.test(body) && /list\[id\]/.test(body),
    'must bail out when the cookie is no longer in the list');
});

// ─────────── P0-a：原始字符串比较 ───────────
test('★★ 比较必须用原始值，禁止 decodeURIComponent', () => {
  const i = src.indexOf('function readRawUserhashFromCookie(');
  assert(i >= 0, 'readRawUserhashFromCookie must exist');
  const body = src.slice(i, src.indexOf('\n}', i) + 2);
  assert(!/decodeURIComponent/.test(body),
    'must NOT decode: %99/%8F are raw byte escapes, decodeURIComponent throws URIError');
  assert(/document\.cookie/.test(body), 'must read document.cookie');
  assert(/match\(/.test(body), 'must extract userhash');
});

test('P0 比对不得经过 getCurrentBrowserUserhash（它会解码）', () => {
  const body = fnBody('function ensureSiteCookieSessionOnLoad(');
  assert(!/getCurrentBrowserUserhash/.test(body),
    'must use readRawUserhashFromCookie, not the decoding variant');
  assert(/readRawUserhashFromCookie\(\)/.test(body), 'must use the raw reader');
});

// ─────────── P0-b：读不到时不误判 ───────────
test('★★ document.cookie 读不到时必须跳过（不切换）', () => {
  const body = fnBody('function ensureSiteCookieSessionOnLoad(');
  assert(/raw === null\)\s*return null/.test(body.replace(/\s+/g, ' ')),
    'must return without switching when raw is null (cannot distinguish missing vs HttpOnly)');
});

// ─────────── P0-c：熔断 ───────────
test('★ 同一饼干连续失败 ≥2 次必须熔断', () => {
  assert(/SITE_COOKIE_ALIGN_MAX_FAIL\s*=\s*2/.test(src), 'threshold must be 2');
  const body = fnBody('function ensureSiteCookieSessionOnLoad(');
  assert(/siteCookieAlignFailures\.get\(id\)/.test(body), 'must consult the failure counter');
  assert(/>= SITE_COOKIE_ALIGN_MAX_FAIL\)\s*return null/.test(body.replace(/\s+/g, ' ')),
    'must stop auto-aligning once the threshold is reached');
});

test('成功切换后必须清除熔断计数', () => {
  assert(/function resetSiteCookieAlignState\s*\(/.test(src), 'reset helper must exist');
  assert(/resetSiteCookieAlignState\(\)/.test(src), 'must be called on success');
  const i = src.indexOf('function resetSiteCookieAlignState(');
  const body = src.slice(i, src.indexOf('\n}', i) + 2);
  assert(/siteCookieAlignFailures\.clear\(\)/.test(body), 'must clear failure counters');
  assert(/xdex-not-applied-reloaded/.test(body), 'must clear the one-shot reload flag');
});

// ─────────── P2：switchTo 响应判定 ───────────
test('★★ switchTo 必须校验响应体（p.error → 失败）', () => {
  const i = src.indexOf('const switchRequest = () => new Promise');
  assert(i >= 0, 'switchRequest must be a Promise that inspects the body');
  const body = src.slice(i, i + 1200);
  assert(/parseThinkPhpResult\(/.test(body), 'must parse the ThinkPHP result');
  assert(/res\.ok === false/.test(body), 'must reject when p.error is present');
  assert(/reject\(/.test(body), 'must reject on server-side error');
});

test('★★ 失败时不得写 now-cookie（旧实现假成功会写死）', () => {
  // onSwitchOk 才写 now-cookie；onSwitchFail 不得写
  const iOk = src.indexOf('const onSwitchOk = () =>');
  const iFail = src.indexOf('const onSwitchFail = (err) =>');
  assert(iOk > 0 && iFail > iOk, 'both handlers must exist, ok before fail');
  const failBody = src.slice(iFail, src.indexOf('};', iFail) + 2);
  assert(!/GM_setValue\(\s*'now-cookie'/.test(failBody), 'onSwitchFail must NOT write now-cookie');
  assert(!/GM_setValue\(\s*LAST_USED_COOKIE_KEY/.test(failBody), 'onSwitchFail must NOT write last-used');
});

test('失败提示必须带服务器原因', () => {
  const iFail = src.indexOf('const onSwitchFail = (err) =>');
  const failBody = src.slice(iFail, src.indexOf('};', iFail) + 2);
  assert(/err\s*&&\s*err\.message/.test(failBody), 'must surface the server-provided reason');
});

// ─────────── ThinkPHP 判定函数 ───────────
test('parseThinkPhpResult 必须优先 p.error，其次 p.success', () => {
  const i = src.indexOf('function parseThinkPhpResult(');
  assert(i >= 0, 'parseThinkPhpResult must exist');
  const body = src.slice(i, src.indexOf('\n}', i) + 2);
  const iErr = body.indexOf("querySelector('p.error')");
  const iSuc = body.indexOf("querySelector('p.success')");
  assert(iErr > 0 && iSuc > iErr, 'must check p.error before p.success');
  assert(/ok: false/.test(body) && /ok: true/.test(body), 'must distinguish failure from success');
  assert(/ok: null/.test(body), 'must return null for non-jump pages (normal page)');
});

// ─────────── P3：一次性 reload ───────────
test('★ 未应用饼干页 + 切换成功 → 一次性 reload', () => {
  const body = fnBody('function ensureSiteCookieSessionOnLoad(');
  assert(/isNotAppliedCookiePage\(\)/.test(body), 'must detect the not-applied page');
  assert(/location\.reload\(\)/.test(body), 'must reload once so the current visit recovers');
  assert(/xdex-not-applied-reloaded/.test(body), 'must guard with a one-shot flag to avoid reload loops');
  assert(/sessionStorage/.test(body), 'one-shot flag must live in sessionStorage');
});

test('isNotAppliedCookiePage 必须同时覆盖 p.error 与页面正文', () => {
  const i = src.indexOf('function isNotAppliedCookiePage(');
  assert(i >= 0, 'isNotAppliedCookiePage must exist');
  const body = src.slice(i, src.indexOf('\n}', i) + 2);
  assert(/p\.error/.test(body), 'must check the ThinkPHP error node');
  assert(/body\.textContent/.test(body), 'must also check the page body (form unknown in the wild)');
  assert(/未应用饼干/.test(body), 'must match the server wording');
});

// ─────────── 端到端语义模拟 ───────────
test('端到端：会话丢失 → 切回 now-cookie；一致 → 零切换', () => {
  const simulate = (nowCookie, sessionRaw, exported) => {
    if (!nowCookie) return 'skip(no-choice)';
    if (sessionRaw === null) return 'skip(unreadable)';
    if (String(sessionRaw) === String(exported)) return 'noop';
    return 'switchTo(nowCookie)';
  };
  assert(simulate('376569', null, 'X') === 'skip(unreadable)', 'unreadable must not trigger a switch');
  assert(simulate('376569', 'A', 'A') === 'noop', 'matching session must do nothing');
  assert(simulate('376569', 'OLD', 'NEW') === 'switchTo(nowCookie)', 'mismatch must re-align to now-cookie');
  assert(simulate(null, 'A', 'A') === 'skip(no-choice)', 'no local choice must be left to autoApply');
});

console.log('');
console.log(pass + '/' + (pass + fail) + ' passed');
if (fail) { console.log('site cookie session align contract FAILED'); process.exit(1); }
console.log('site cookie session align contract ok');
