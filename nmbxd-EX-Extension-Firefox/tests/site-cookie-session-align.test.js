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
  // 现在走带日志版本（getCurrentCookieLogged），语义仍是"读用户选择的那枚"
  assert(/getCurrentCookie(?:Logged\([^)]*\))?\(\)/.test(body) || /getCurrentCookieLogged\(/.test(body),
    'must read the user-selected cookie (getCurrentCookie / getCurrentCookieLogged)');
  assert(!/ids\[0\]/.test(body), 'must NOT fall back to the first cookie (that is autoApply behavior)');
  assert(/switch_cookie\(sel/.test(body), 'must switch back to sel (the user choice)');
});

test('自定义饼干必须排除（走另一套对齐）', () => {
  const body = fnBody('function ensureSiteCookieSessionOnLoad(');
  assert(/isCustomCookie\(sel\)/.test(body), 'must skip custom cookies');
});

test('已从列表删除的饼干必须交给 refreshCookies 处理', () => {
  const body = fnBody('function ensureSiteCookieSessionOnLoad(');
  // 同样允许带日志版本（getCookiesListLogged）
  assert(/getCookiesList(?:Logged\([^)]*\))?\(\)/.test(body) || /getCookiesListLogged\(/.test(body),
    'must consult the cached cookie list');
  assert(/list\[id\]/.test(body), 'must bail out when the cookie is no longer in the list');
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
  // 现在分支体是 { 记 align:skip; return null; }（加了诊断日志），不能只匹配单行写法
  const m = body.match(/if\s*\(\s*raw === null\s*\)\s*\{([\s\S]*?)\n\s{4}\}/);
  assert(m, 'must have a dedicated `raw === null` branch');
  assert(/return null/.test(m[1]), 'that branch must return without switching');
  assert(!/switch_cookie/.test(m[1]),
    'must NOT switch when the session value is unreadable (cannot tell missing from HttpOnly)');
});

// ─────────── P0-c：熔断 ───────────
test('★ 同一饼干连续失败 ≥2 次必须熔断', () => {
  assert(/SITE_COOKIE_ALIGN_MAX_FAIL\s*=\s*2/.test(src), 'threshold must be 2');
  const body = fnBody('function ensureSiteCookieSessionOnLoad(');
  assert(/siteCookieAlignFailures\.get\(id\)/.test(body), 'must consult the failure counter');
  // 现在把计数存进 failCount 再比较（并附 align:skip 日志），故按"比较 + return null"复合匹配
  assert(/if\s*\(\s*failCount\s*>=\s*SITE_COOKIE_ALIGN_MAX_FAIL\s*\)/.test(body),
    'must compare the counter against the threshold');
  const m = body.match(/if\s*\(\s*failCount\s*>=\s*SITE_COOKIE_ALIGN_MAX_FAIL\s*\)\s*\{([\s\S]*?)\n\s{4}\}/);
  assert(m && /return null/.test(m[1]), 'breaker branch must return without aligning');
  assert(m && !/switch_cookie/.test(m[1]), 'breaker must NOT switch');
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
  // 用函数边界而不是固定长度切片：switchRequest 内含大段诊断日志（响应正文/前后 cookie/
  // 网络时序/请求特征），固定长度会随日志增多而失效（已误报两次）。
  const endAt = src.indexOf('const runSwitch =', i);
  const body = endAt > i ? src.slice(i, endAt) : src.slice(i, i + 8000);
  assert(body.length > 300, 'switchRequest body must be found');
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

// ─────────── P3：自动刷新**暂时停用**（保留日志） ───────────
test('★★ 自动刷新必须处于停用状态（否则控制台日志会被清空）', () => {
  const body = fnBody('function ensureSiteCookieSessionOnLoad(');
  // 用户实测反馈：出现「必须领取饼干才能访问」/「未应用饼干」时若直接 reload，
  // 控制台被清空 → [xdex-cookie] 整套诊断日志留不下来，等于毁掉唯一现场。
  // 因此要求：代码里不得有活跃的 location.reload()；只保留注释形式的原逻辑。
  assert(/autoReloadDisabled:\s*true/.test(body), 'must mark the check as auto-reload-disabled');
  assert(/align:RELOAD-SKIPPED/.test(body), 'must log that the reload was skipped');
  assert(!/^\s*location\.reload\(\)/m.test(body), 'must NOT call location.reload() (would wipe console logs)');
});

test('停用后仍必须评估并记录「是否拒绝页」', () => {
  const body = fnBody('function ensureSiteCookieSessionOnLoad(');
  assert(/isNotAppliedCookiePage\(\)/.test(body), 'must still evaluate whether this is the reject page');
  assert(/align:RELOAD-CHECK/.test(body), 'must still log the reject-page check (key evidence)');
});

test('★★ isNotAppliedCookiePage 必须以「跳转提示」标题为前提（防正常页误判）', () => {
  const i = src.indexOf('function isNotAppliedCookiePage(');
  assert(i >= 0, 'isNotAppliedCookiePage must exist');
  const body = src.slice(i, i + 2400);
  // 实测日志（www.nmbxd1.com-1796973994473.log）：正常版块页全部被判成 true，
  // 原因是旧实现直接扫整页 textContent，侧边栏/菜单文案恰好含关键字。
  // 修复：必须先确认是站点的 ThinkPHP 跳转页（<title> 含「跳转提示」）。
  assert(/isJumpPage/.test(body), 'must compute isJumpPage');
  assert(/\/跳转提示\//.test(body), 'must match the ThinkPHP jump-page title');
  assert(/isJumpPage\s*&&\s*\/未应用饼干/.test(body) || /isJumpPage\s*&&/.test(body),
    'the wording check must be gated by isJumpPage');
  // 反例守卫：不得再出现"无前提直接扫正文"的写法
  assert(!/const hitByBody = !hitByError && \/未应用饼干/.test(body),
    'must not scan the whole body without the jump-page gate (that caused the false positives)');
});

test('isNotAppliedCookiePage 必须覆盖 p.error 与页面正文', () => {
  const i = src.indexOf('function isNotAppliedCookiePage(');
  const body = src.slice(i, i + 3000);
  assert(/p\.error/.test(body), 'must check the ThinkPHP error node');
  assert(/body\.textContent/.test(body), 'must also check the page body');
  assert(/未应用饼干/.test(body), 'must match the server wording');
  assert(/必须登入领取饼干后才可以访问/.test(body), 'must match the FULL login-cookie sentence');
});

test('★ 必须用完整句子而非关键词（防侧边栏文案误撞）', () => {
  const i = src.indexOf('function isNotAppliedCookiePage(');
  const body = src.slice(i, i + 3000);
  // 实测：正常页 side bar 含"应用饼干"字样曾被撞上。改用完整句子。
  assert(/LOGIN_WALL_SENTENCE/.test(body), 'must define the full-sentence constant');
  assert(/indexOf\(LOGIN_WALL_SENTENCE\)/.test(body), 'must use indexOf with the full sentence');
});

test('★ bodyHead 必须缩短到 80 字符（防浏览器导出截断）', () => {
  const i = src.indexOf("xdexCookieLog('notApplied:CHECK'");
  assert(i >= 0, 'notApplied:CHECK log must exist');
  const seg = src.slice(i, i + 700);
  assert(/bodyHead:\s*bodyFull\.slice\(0,\s*80\)/.test(seg),
    'bodyHead must be capped at 80 chars (DevTools truncates long values, breaking the JSON line)');
  assert(/errText:\s*errText\.slice\(0,\s*80\)/.test(seg), 'errText must also be capped');
});

test('★ 必须区分 login-wall 与 not-applied', () => {
  const i = src.indexOf("xdexCookieLog('notApplied:CHECK'");
  const seg = src.slice(i, i + 700);
  assert(/kind:/.test(seg), 'must classify the rejection kind');
  assert(/'login-wall'/.test(seg) && /'not-applied'/.test(seg),
    'must distinguish login-wall (no client remedy) from not-applied (switch may help)');
});

test('★ align:IN 必须记录预期后续节点（判断链路是否中断）', () => {
  const i = src.indexOf("xdexCookieLog('align:IN'");
  assert(i >= 0, 'align:IN must exist');
  const seg = src.slice(i, i + 900);
  assert(/expect:/.test(seg), 'must record the expected downstream nodes');
  ['export:FETCH', 'align:VERDICT', 'switch_cookie:IN', 'align:AFTER'].forEach((n) => {
    assert(seg.indexOf(n) !== -1, 'expect list must include ' + n);
  });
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


// ═══════ switch_cookie 必须返回 Promise（否则 P0 校验读到切换前的旧值） ═══════
test('★★ switch_cookie 必须 return 内部 Promise', () => {
  // 实测（4.6.1 用户日志）：align:VERDICT → align:AFTER 仅隔 2ms，
  // 而真正的 switchTo 网络往返约 1.2s（now-cookie:WRITE by switch-site 晚 1 秒多）。
  // 根因是 switch_cookie 末尾写成 `Promise.resolve(runSwitch).then(...)` 却没 return，
  // P0 的 `Promise.resolve(switch_cookie(...))` 实际在等 undefined → 立刻读回旧 cookie
  // → align:AFTER.ok 恒 false、熔断计数虚增。
  assert(/return Promise\.resolve\(runSwitch\)\.then\(onSwitchOk, onSwitchFail\);/.test(src),
    'switch_cookie must return the promise so callers can await the actual switch');
  assert(!/^\s{4}Promise\.resolve\(runSwitch\)\.then\(onSwitchOk, onSwitchFail\);\s*$/m.test(src),
    'must NOT leave the bare (non-returned) form');
});

test('★★ switchTo 的响应必须持久化记录（区分 ack 成功与会话真变）', () => {
  const hits = (src.match(/xdexCookieLog\('switchTo:RESP'/g) || []).length;
  assert(hits === 2, 'must log on both success and http-fail paths, got ' + hits);
  const i = src.indexOf("xdexCookieLog('switchTo:RESP'");
  const seg = src.slice(i, i + 700);
  assert(/ackOk:/.test(seg), 'must record whether the server acknowledged');
  assert(/changed:/.test(seg), 'must record whether the session cookie actually changed');
  assert(/sessionBefore:/.test(seg) && /sessionAfter:/.test(seg), 'must record both fingerprints');
  assert(/msg:/.test(seg), 'must record the server message');
});

test('★ switchTo:RESP 必须放在 readRawUserhash 之后（才能反映真实变化）', () => {
  const i = src.indexOf('const switchRequest = () => new Promise');
  const seg = src.slice(i, i + 3200);
  const iBefore = seg.indexOf('const _before = readRawUserhashFromCookie()');
  const iAfter = seg.indexOf('const _after = readRawUserhashFromCookie()');
  const iLog = seg.indexOf("xdexCookieLog('switchTo:RESP'");
  assert(iBefore > 0 && iAfter > iBefore && iLog > iAfter,
    'must read before/after fingerprints around the request, then log');
});


// ═══════ switchTo:RESP 必须自带调研结论字段 ═══════
test('★★ switchTo:RESP 必须含 verdict（一句话结论）', () => {
  const i = src.indexOf("xdexCookieLog('switchTo:RESP'");
  assert(i >= 0, 'switchTo:RESP must exist');
  const seg = src.slice(i, i + 1800);
  assert(/verdict:/.test(seg), 'must compute a one-line verdict');
  assert(/ack-ok-but-session-unchanged/.test(seg), 'must distinguish "ack ok but session unchanged"');
  assert(/server-rejected/.test(seg), 'must distinguish server rejection');
  assert(/ok-changed/.test(seg), 'must distinguish a real change');
});

test('★★ 必须含 docReadable（区分「读不到」与「真的没变」）', () => {
  const i = src.indexOf("xdexCookieLog('switchTo:RESP'");
  const seg = src.slice(i, i + 1600);
  assert(/docReadable:/.test(seg), 'must report whether document.cookie was readable');
  // 若 document 读不到，结论须是"可能 HttpOnly"，不能武断说"没变"
  assert(/doc-unreadable\(可能HttpOnly\)/.test(seg), 'must not claim unchanged when doc cookie is unreadable');
});

test('★★ 必须含 jar 全貌（domain/path/hit/sameAsWant）', () => {
  const i = src.indexOf("xdexCookieLog('switchTo:RESP'");
  const seg = src.slice(i, i + 1600);
  // jar 的读取在日志调用**之前**（先算 _jar 再打日志），所以要看前后两侧
  const around = src.slice(Math.max(0, i - 800), i + 1200);
  assert(/jar:/.test(seg), 'must include the full cookie-jar brief');
  assert(/jarGetAllCookies\(location\.href\)/.test(around), 'must read the real jar');
  assert(/xdexDbgJarBrief\(/.test(around), 'must reuse the jar brief helper (domain/path/hit/sameAsWant)');
});

test('★ 必须标注 setCookie 在 fetch 侧不可见', () => {
  const i = src.indexOf("xdexCookieLog('switchTo:RESP'");
  const seg = src.slice(i, i + 1600);
  assert(/setCookie:\s*'unknown\(fetch-forbidden\)'/.test(seg),
    'must mark Set-Cookie as unobservable from fetch (forbidden header)');
});

test('★ 必须判定响应体是否为 success 页', () => {
  const i = src.indexOf("xdexCookieLog('switchTo:RESP'");
  const seg = src.slice(i, i + 1600);
  assert(/successPage:/.test(seg), 'must record whether the response was a success page');
});

test('★ .done / .fail 必须改为 async（因为要 await jar）', () => {
  assert(/\.done\(async \(text\) => \{/.test(src), '.done must be async');
  assert(/\.fail\(async \(xhr\) => \{/.test(src), '.fail must be async');
});


// ═══════ switch:STATE 切换前后对比日志 ═══════
test('★★ switch:STATE 必须含 before / after 两个 phase', () => {
  assert(/xdexCookieLog\('switch:STATE'/.test(src), 'must log switch:STATE');
  assert(/_logSwitchState\('before'\)/.test(src), 'must log before phase');
  const afterHits = (src.match(/_logSwitchState\('after'/g) || []).length;
  assert(afterHits >= 2, 'must log after on both ok and fail paths, got ' + afterHits);
});

test('★★ switch:STATE 必须含切换器 / 存储 / 会话 三路对比', () => {
  const i = src.indexOf('const _logSwitchState =');
  const seg = src.slice(i - 1400, i + 3200);  // _switcherSnap 在 _logSwitchState 上方
  assert(/switcher:/.test(seg), 'must record the dropdown switcher display');
  assert(/#cookie-dropdown/.test(seg), 'must read the real dropdown');
  assert(/stored:/.test(seg), 'must record the stored now-cookie identity');
  assert(/session:\s*\{/.test(seg), 'must record the session userhash state');
  assert(/want:/.test(seg), 'must record the target identity');
});

test('★ switch:STATE 必须记录 docReadable（区分读不到与没变）', () => {
  const i = src.indexOf('const _logSwitchState =');
  const seg = src.slice(i, i + 2000);
  assert(/docReadable:/.test(seg), 'must distinguish unreadable document.cookie');
  assert(/docReadable: raw !== null/.test(seg), 'docReadable must be derived from raw !== null');
});

test('★★ switch:STATE 必须含 jar 全貌（切换前后对比）', () => {
  const i = src.indexOf('const _logSwitchState =');
  const seg = src.slice(i, i + 3200);
  assert(/base\.jar = xdexDbgJarBrief\(await jarGetAllCookies\(location\.href\), raw\)/.test(seg),
    'must await the real jar brief with the raw session value');
});

test('★ switch:STATE 必须含 pageCookies（页面饼干名列表）', () => {
  const i = src.indexOf('const _logSwitchState =');
  const seg = src.slice(i, i + 2000);
  assert(/pageCookies:/.test(seg), 'must record page cookie names');
  assert(/userhashCount/.test(seg), 'must record how many userhash entries document.cookie has');
});

test('★ switch:STATE 的 before 必须在自定义分支之前记录', () => {
  const iBefore = src.indexOf("_logSwitchState('before')");
  const iCustom = src.indexOf('if (isCustomCookie(cookie)) {', src.indexOf('function switch_cookie'));
  assert(iBefore > 0 && iCustom > iBefore, 'before snapshot must run before the custom branch');
});

test('★ after 必须在 now-cookie 写入与 UI 更新之后记录', () => {
  const iOk = src.indexOf('const onSwitchOk = () => {');
  const seg = src.slice(iOk, iOk + 1600);
  const iWrite = seg.indexOf('GM_setValue(\'now-cookie\',cookie)');
  const iUpd = seg.indexOf('updatePreviewCookieId()');
  const iAfter = seg.indexOf("_logSwitchState('after'");
  assert(iWrite > 0 && iUpd > iWrite && iAfter > iUpd,
    'after snapshot must follow now-cookie write and UI refresh');
});

test('★ 失败路径也必须记录 switch:STATE（否则无法对比）', () => {
  const iFail = src.indexOf('const onSwitchFail = (err) => {');
  const seg = src.slice(iFail, iFail + 600);
  assert(/_logSwitchState\('after', \{ ok: false/.test(seg), 'fail path must log the after state too');
});


// ═══════ switch:STATE 必须能直接对比「切换器 / 存储 / 实际作用 / 目标」 ═══════
test('★★ 切换器必须同时给 shown（原始 value）与 shownTag（统一 tag）', () => {
  const i = src.indexOf('const _switcherSnap = function');
  const seg = src.slice(i, i + 1400);
  assert(/shown:/.test(seg) && /shownTag:/.test(seg), 'must expose both raw value and unified tag');
  assert(/xdexDbgCookieTag\(/.test(seg), 'shownTag must use the same tag format as want/stored');
});

test('★★ switch:STATE 必须给 effective（页面实际会带出去的 userhash）', () => {
  const i = src.indexOf('const _logSwitchState =');
  const seg = src.slice(i, src.indexOf("xdexCookieLog('switch:STATE'", i) + 200);
  assert(/\.effective\s*=/.test(seg), 'must record effective identity');
  assert(/hit === true/.test(seg), 'must derive effective from jar hit:true entries');
  assert(/source:.*jar-hit/.test(seg), 'must state whether effective came from jar or document.cookie');
});

test('★★ switch:STATE 必须给 compare（四路一致性结论）', () => {
  const i = src.indexOf('const _logSwitchState =');
  const seg = src.slice(i, src.indexOf("xdexCookieLog('switch:STATE'", i) + 200);
  assert(/\.compare\s*=/.test(seg), 'must give a compare verdict object');
  assert(/switcherVsStored:/.test(seg), 'must compare switcher vs stored');
  assert(/storedVsWant:/.test(seg), 'must compare stored vs want');
  assert(/switcherVsWant:/.test(seg), 'must compare switcher vs want');
  assert(/docReadable:/.test(seg), 'must carry docReadable into the compare verdict');
});

test('★ jar 的 sameAsWant 必须传真实会话值（不是空串）', () => {
  const i = src.indexOf('const _logSwitchState =');
  const seg = src.slice(i, src.indexOf("xdexCookieLog('switch:STATE'", i) + 200);
  assert(/xdexDbgJarBrief\(await jarGetAllCookies\(location\.href\), raw\)/.test(seg),
    'jar brief must receive the raw session value so sameAsWant is meaningful');
  assert(!/xdexDbgJarBrief\(await jarGetAllCookies\(location\.href\), ''\)/.test(seg),
    'must not pass empty string (would make sameAsWant always null)');
});

console.log('');
console.log(pass + '/' + (pass + fail) + ' passed');
if (fail) { console.log('site cookie session align contract FAILED'); process.exit(1); }
console.log('site cookie session align contract ok');

// ═══════ 登录失效：站点列表为空 ≠ 饼干已删除（实测 4toUqbm 案例） ═══════
test('★★ 判据必须拆分：站点列表空 与 "站点+自定义都空" 是两件事', () => {
  assert(/const isSiteCookieListUnavailable = /.test(src), 'must have a site-only predicate');
  assert(/const isCookieListUnavailable = /.test(src), 'must keep the combined predicate');
  const i = src.indexOf('const isSiteCookieListUnavailable = ');
  const seg = src.slice(i, i + 400);
  // 站点判据不得掺入自定义饼干
  assert(!/getCustomCookies/.test(seg.split('\n')[0]), 'site predicate must NOT consider custom cookies');
});

test('★★ 列表读不到时不得清空 now-cookie（否则发送身份与 UI 错位）', () => {
  const i = src.indexOf('branch=actual-kept-unavailable');
  assert(i >= 0, 'must keep the identity when the site list is merely unreadable');
  const seg = src.slice(Math.max(0, i - 700), i + 400);
  assert(/isSiteCookieListUnavailable\(list\)/.test(seg), 'the keep-branch must be gated by the site-only predicate');
  assert(/cur = actualCookieBeforeSync/.test(seg), 'must retain the session identity');
  // 该分支内不得写 now-cookie = null
  const branchStart = seg.lastIndexOf('} else if (isSiteCookieListUnavailable(list))');
  const branchSeg = seg.slice(branchStart);
  assert(!/GM_setValue\('now-cookie', null\)/.test(branchSeg),
    'must NOT clear now-cookie when the list is unreadable');
});

test('★ 必须提示用户登录失效', () => {
  const i = src.indexOf('branch=actual-kept-unavailable');
  const seg = src.slice(i, i + 1600);
  assert(/登录已失效/.test(seg), 'must tell the user the login expired');
  assert(/toast\(/.test(seg), 'must surface it via toast');
  assert(/key: 'login-expired-cookie'/.test(seg), 'must use a stable key so repeated refreshes do not stack toasts');
});

test('★★ 下拉框必须显示真实身份（插入占位项，而非回落到自定义饼干）', () => {
  const i = src.indexOf('data-xdex-placeholder');
  assert(i >= 0, 'must insert a placeholder option for the real identity');
  const seg = src.slice(Math.max(0, i - 600), i + 400);
  assert(/!inValues && want/.test(seg), 'placeholder only when the real identity is missing from options');
  assert(/当前会话身份·列表不可用/.test(seg), 'placeholder label must explain why');
  // 选中值必须是真实身份
  assert(/\$dd\.val\(want\)/.test(src), 'must select the real identity');
});

test('★ 无身份时才允许回落（isFallback 判据收紧）', () => {
  const i = src.indexOf("xdexCookieLog('dropdown:FALLBACK'");
  const seg = src.slice(Math.max(0, i - 500), i);
  assert(/const isFallback = !want && !!finalVal/.test(seg),
    'fallback must mean "no identity at all", not "identity missing from list"');
});
