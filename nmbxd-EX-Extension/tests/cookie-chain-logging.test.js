/* 饼干链路诊断日志契约测试
 *
 * 用户反馈「第一枚饼干」的「未应用饼干」问题在修复后仍复现，且无法稳定复现 →
 * 没有现场日志就无法定位。因此给整条饼干链路加统一的控制台日志。
 *
 * 设计约束（本测试逐条守住）：
 *   ① 统一前缀 [xdex-cookie]，便于在控制台按前缀过滤整条链路
 *   ② **只输出到控制台**，不落任何存储（不污染站点/扩展存储）
 *   ③ userhash 是账号凭据，**绝不打印完整值**，只打 {len, sha8, head8, tail4} 指纹
 *   ④ 每条都带 host + path（跨域 nmbxd1.com / nmbxd.com 各一套 cookie，是已知坑）
 *   ⑤ 日志本身绝不能影响主流程（全部 try/catch）
 *   ⑥ 前缀必须用字面量调用，不能只靠顶层 const（writeUserhashCookie 定义在前，有 TDZ 风险）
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

// 取 xdexCookieLog 的完整函数体。
// ⚠ 不能用 indexOf('\n}') 截取：函数内部有 try/catch，会先命中内层 '} catch (e) {}' 的收尾，
//   导致 body 被截断、后半段断言（如 JSON 兜底）误报失败。
function cookieLogBody() {
  const i = src.indexOf('function xdexCookieLog(');
  assert(i >= 0, 'xdexCookieLog must exist');
  const rest = src.slice(i);
  // 终点只认「紧随其后的下一个顶层 function/const 声明」。
  // 不能把 '// ' 当终点：函数内部 catch 之后还有注释，会提前截断。
  const end = rest.search(/\n(?:function |const )/);
  return end > 0 ? rest.slice(0, end) : rest;
}

// ─────────── ① 统一前缀 ───────────
test('★ 必须有统一的 [xdex-cookie] 前缀', () => {
  assert(/\[xdex-cookie\]/.test(src), 'prefix [xdex-cookie] must exist');
});

test('★ xdexCookieLog 必须用字面量前缀（避开 TDZ）', () => {
  const i = src.indexOf('function xdexCookieLog(');
  assert(i >= 0, 'xdexCookieLog must exist');
  const body = src.slice(i, src.indexOf('\n}', i) + 2);
  assert(/console\.log\('\[xdex-cookie\] '/.test(body),
    'console.log must use the literal prefix, not only the top-level const (TDZ)');
  assert(/try\s*\{/.test(body) && /\}\s*catch/.test(body), 'must be wrapped in try/catch');
});

test('★★ 必须双输出：单行 JSON 字符串 + 可展开对象', () => {
  const body = cookieLogBody();
  // ① 单行字符串：导出/复制后仍可读（浏览器导出时对象会被折叠成 "Object"）
  assert(/console\.log\('\[xdex-cookie\] ' \+ tag \+ ' ' \+ json\)/.test(body),
    'must print a single-line string containing JSON (survives log export)');
  assert(/JSON\.stringify\(payload\)/.test(body), 'must serialize the payload with JSON.stringify');
  // ② 对象：控制台可展开
  assert(/console\.log\('\[xdex-cookie\] ' \+ tag, payload\)/.test(body),
    'must also print the object separately (expandable in DevTools)');
  // 两次输出必须共用同一 payload，避免内容不一致
  assert(!/JSON\.stringify\(data\)/.test(body), 'must stringify the merged payload, not the raw arg');
});

test('JSON 序列化失败必须兜底', () => {
  const body = cookieLogBody();
  // 源码是 `catch (e) { json = '(unserializable)'; }`（含尾分号），正则必须容忍它
  assert(/catch \(e\) \{ json = '\(unserializable\)';? \}/.test(body),
    'circular structures must not break logging');
});

test('日志必须带 host 与 path', () => {
  const body = cookieLogBody();
  assert(/host:\s*location\.hostname/.test(body), 'must include host');
  assert(/path:\s*\(location\.pathname/.test(body), 'must include path');
});

// ─────────── ② 绝不泄露完整 userhash ───────────
test('★★ 指纹函数只返回 len/sha8/head8/tail4，不返回完整值', () => {
  const i = src.indexOf('function xdexCookieFp(');
  assert(i >= 0, 'xdexCookieFp must exist');
  const body = src.slice(i, src.indexOf('\n}', i) + 2);
  assert(/len:/.test(body) && /sha8:/.test(body), 'must expose len + sha8');
  assert(/head8:/.test(body) && /tail4:/.test(body), 'must expose head8 + tail4 only');
  // 不得返回完整原始值
  assert(!/\bvalue:\s*s\b/.test(body), 'must NOT return the full raw value');
  assert(!/\bfull:/.test(body), 'must NOT expose a full field');
});

test('★★ 所有日志调用都不得直接打印 userhash 原值', () => {
  const calls = src.match(/xdexCookieLog\([\s\S]{0,400}?\);/g) || [];
  assert(calls.length > 20, 'expected many logging calls, got ' + calls.length);
  calls.forEach((c, idx) => {
    // 允许出现 xdexCookieFp(...)，但不得出现裸的 userhash 变量直传
    assert(!/:\s*(raw|want|after|cookieValue|value)\s*[,}]/.test(c),
      'call #' + idx + ' must not log a raw userhash variable directly');
  });
});

// ─────────── ③ 关键节点必须都有日志 ───────────
const REQUIRED = [
  ['page:TYPE',               '启动时页面类型（能否判断是拒绝页）'],
  ['align:IN',                'P0 对齐入口'],
  ['align:VERDICT',           'P0 比对结论（是否一致 / 动作）'],
  ['align:AFTER',             'P0 切换后校验'],
  ['align:skip',              'P0 各跳过分支'],
  ['align:RELOAD',            'P3 自动刷新'],
  ['align:FAIL-COUNT',        '熔断计数'],
  ['align:SWITCH-ERROR',      'switchTo 被拒'],
  ['align:EXPORT-ERROR',      '导出页异常'],
  ['notApplied:CHECK',        '未应用页判定输入'],
  ['export:FETCH',            '导出页请求（含 hasImg / pageHead）'],
  ['export:PARSE',            '导出页解析结果'],
  ['export:CACHE-HIT',        '导出页缓存命中'],
  ['cookie:WRITE',            'cookie 写入（含 before/after/domain）'],
  ['now-cookie:WRITE',        'now-cookie 写入来源'],
  ['now-cookie:SYNC-IN',      '跨标签同步'],
  ['loginWall:HIT',           '登录墙判定原因'],
];
REQUIRED.forEach(([tag, desc]) => {
  test('必须有 ' + tag + ' 日志（' + desc + '）', () => {
    assert(src.indexOf("'" + tag + "'") >= 0, 'missing log tag: ' + tag);
  });
});

// ─────────── 新增 L1-L5 日志 ───────────
test('★ cookies 缓存必须有写入时刻戳', () => {
  assert(/COOKIES_CACHE_AT_KEY/.test(src), 'cache timestamp key must exist');
  const i = src.indexOf("GM_setValue('cookies',list)");
  assert(i >= 0, 'cache write must exist');
  assert(/GM_setValue\(COOKIES_CACHE_AT_KEY, Date\.now\(\)\)/.test(src),
    'must stamp the cache time on every write');
});

test('★ cookies:CACHE-READ 必须报告 ageMin（判断缓存是否陈旧）', () => {
  const i = src.indexOf("xdexCookieLog('cookies:CACHE-READ'");
  assert(i >= 0, 'cookies:CACHE-READ must exist');
  const seg = src.slice(i, i + 500);
  assert(/ageMin:/.test(seg), 'must report cache age so staleness is visible');
  assert(/count:/.test(seg) && /ids:/.test(seg), 'must report count and ids');
  assert(/by:/.test(seg), 'must report the caller');
});

test('★ cookies:CACHE-SET 必须报告写入内容', () => {
  const i = src.indexOf("xdexCookieLog('cookies:CACHE-SET'");
  assert(i >= 0, 'cookies:CACHE-SET must exist');
  const seg = src.slice(i, i + 400);
  assert(/count:/.test(seg) && /ids:/.test(seg), 'must report count and ids');
  assert(/rowCount:/.test(seg), 'must report the parsed row count');
});

test('★ refresh:FETCH 必须报告 HTTP 结果', () => {
  const i = src.indexOf("xdexCookieLog('refresh:FETCH'");
  assert(i >= 0, 'refresh:FETCH must exist');
  const seg = src.slice(i, i + 400);
  assert(/status:/.test(seg), 'must report HTTP status');
  assert(/ok:/.test(seg), 'must report success/failure');
});

test('★ list:UNAVAILABLE-CHECK 必须报告两侧计数与结论', () => {
  const i = src.indexOf("xdexCookieLog('list:UNAVAILABLE-CHECK'");
  assert(i >= 0, 'list:UNAVAILABLE-CHECK must exist');
  const seg = src.slice(i, i + 500);
  assert(/siteCookieCount:/.test(seg), 'must report site cookie count');
  assert(/customCookieCount:/.test(seg), 'must report custom cookie count');
  assert(/verdict:/.test(seg), 'must report the verdict');
});

test('★ now-cookie:READ 必须存在且报告来源', () => {
  const i = src.indexOf("xdexCookieLog('now-cookie:READ'");
  assert(i >= 0, 'now-cookie:READ must exist');
  const seg = src.slice(i, i + 500);
  assert(/by:/.test(seg), 'must report who read it');
  assert(/isCustom:/.test(seg) && /empty:/.test(seg), 'must report kind and emptiness');
});

test('★ switch_cookie:IN 必须带 caller 与 listHasIt', () => {
  const i = src.indexOf("xdexCookieLog('switch_cookie:IN'");
  assert(i >= 0, 'switch_cookie:IN log must exist');
  const seg = src.slice(i, i + 500);
  assert(/caller:/.test(seg), 'must report the caller');
  assert(/listHasIt:/.test(seg), 'must report whether the target is in the cached list');
  assert(/silent:/.test(seg), 'must report silence');
});

test('caller 必须在各调用点显式传入', () => {
  const callers = src.match(/caller:\s*'[a-zA-Z0-9:-]+'/g) || [];
  assert(callers.length >= 4, 'expected explicit callers at >= 4 sites, got ' + callers.length);
  ['P0-align', 'autoApply', 'dropdown:site'].forEach(c => {
    assert(callers.some(x => x.includes(c)), 'missing explicit caller: ' + c);
  });
});

// ─────────── ④ 关键诊断信息必须齐全 ───────────
test('★ page:TYPE 必须包含 isNotAppliedPage 与 bodyHead', () => {
  const i = src.indexOf("xdexCookieLog('page:TYPE'");
  assert(i >= 0, 'page:TYPE must exist');
  const seg = src.slice(i, i + 700);
  assert(/isNotAppliedPage:/.test(seg), 'must report whether this page is the reject page');
  assert(/hasPostForm:/.test(seg), 'must report whether the reply form exists');
  assert(/bodyHead:/.test(seg), 'must include the page body head for context');
  assert(/sessionUh:/.test(seg), 'must include the session userhash fingerprint');
});

test('★ align:IN 必须包含 sessionUhCount（影子 cookie 线索）', () => {
  const i = src.indexOf("xdexCookieLog('align:IN'");
  assert(i >= 0, 'align:IN must exist');
  const seg = src.slice(i, i + 600);
  assert(/sessionUhCount:/.test(seg), 'must report the userhash cookie count (>1 means shadow cookie)');
  assert(/sessionUh:\s*rawFp/.test(seg), 'must include the session fingerprint');
});

test('★ export:FETCH 必须包含 hasImg 与 pageHead（区分鉴权被拒与解析失败）', () => {
  const i = src.indexOf("xdexCookieLog('export:FETCH'");
  assert(i >= 0, 'export:FETCH must exist');
  const seg = src.slice(i, i + 700);
  assert(/hasImg:/.test(seg), 'must report whether the export image was found');
  assert(/pageHead:/.test(seg), 'must include the page head when the image is missing');
});

test('★ cookie:WRITE 必须包含 domain 与 before/after', () => {
  const i = src.indexOf("xdexCookieLog('cookie:WRITE'");
  assert(i >= 0, 'cookie:WRITE must exist');
  const seg = src.slice(i, i + 700);
  assert(/domain:/.test(seg), 'must report the cookie domain (host-only vs apex)');
  assert(/before:/.test(seg) && /after:/.test(seg), 'must report before/after fingerprints');
  assert(/changed:/.test(seg), 'must report whether the write actually took effect');
});

test('★ loginWall:HIT 必须包含命中的判据名', () => {
  const i = src.indexOf('function looksLikeLoginWall(');
  const body = src.slice(i, src.indexOf('\n}', i) + 2);
  assert(/return 'status:'/.test(body), 'must return the matched rule name instead of bare true');
  assert(/return 'body:thinkphp-error'/.test(body), 'must name the thinkphp rule');
  const j = src.indexOf("xdexCookieLog('loginWall:HIT'");
  assert(j >= 0, 'loginWall:HIT log must exist');
  assert(/rule:\s*wall/.test(src.slice(j, j + 300)), 'must log which rule matched');
});

// ─────────── ⑤ 持久化（用户要求：全部同步落盘） ───────────
test('★★ 日志必须持久化（跳转/刷新后仍可导出）', () => {
  assert(/XDEX_COOKIE_LOG_KEY/.test(src), 'must define a storage key');
  assert(/XDEX_COOKIE_LOG_MAX\s*=\s*1000/.test(src), 'ring capacity must be 1000');
  assert(/__xdexPersistCookieLog/.test(src), 'must have a persist helper');
  const body = cookieLogBody();
  // 本次改动：从"禁止落盘"改为"必须落盘"
  assert(/__xdexPersistCookieLog\(tag, payload\)/.test(body), 'every log must be persisted');
});

test('★ 持久化必须同步写入（不能只靠批量定时器）', () => {
  const i = src.indexOf('function __xdexPersistCookieLog(');
  assert(i >= 0, 'persist helper must exist');
  const body = src.slice(i, i + 800);
  assert(/__xdexFlushLogRing\(\)/.test(body), 'must flush inside the persist path (synchronous)');
  assert(!/setTimeout/.test(body), 'must NOT defer via setTimeout (jump can happen before it fires)');
});

test('★ 必须监听 pagehide / beforeunload 兜底', () => {
  assert(/addEventListener\('pagehide'/.test(src), 'must flush on pagehide');
  assert(/addEventListener\('beforeunload'/.test(src), 'must flush on beforeunload');
});

test('★★ 挂载必须去重（扩展里 window===unsafeWindow 不能重复挂）', () => {
  const i = src.indexOf('const __pushTarget = ');
  assert(i >= 0, 'pushTarget dedupe helper must exist');
  const body = src.slice(i, i + 400);
  assert(/__targets\.indexOf\(t\) !== -1/.test(body), 'must skip already-pushed targets');
});

test('★ 必须记录挂载诊断（便于排查"命令看不到"）', () => {
  assert(/commands mounted on/.test(src), 'must log how many targets were mounted');
  assert(/same object: isolated world/.test(src), 'must reveal the isolated-world case');
});

test('★★ 控制台命令必须同时挂到 window 与 unsafeWindow', () => {
  // 有 @grant 时油猴把脚本放进沙箱，沙箱 window ≠ 页面 window，
  // 用户在控制台访问的是页面 window，只挂沙箱 window 会看不到命令。
  // 现在经 __pushTarget() 去重后挂载（扩展里 window===unsafeWindow 不能重复挂）
  assert(/__pushTarget\(window\)/.test(src), 'must attach to window');
  assert(/unsafeWindow/.test(src) && /__pushTarget\(unsafeWindow\)/.test(src),
    'must also attach to unsafeWindow (sandboxed userscripts)');
  assert(/t\.__xdexCookieLog = __xdexLogApi\.dump/.test(src), 'must expose the dump command');
  assert(/t\.__xdexCookieLogClear = __xdexLogApi\.clear/.test(src), 'must expose the clear command');
});

test('★ 环形缓冲必须裁剪到上限', () => {
  const i = src.indexOf('function __xdexPersistCookieLog(');
  const body = src.slice(i, i + 800);
  assert(/splice\(0,\s*ring\.length\s*-\s*XDEX_COOKIE_LOG_MAX\)/.test(body),
    'must drop oldest entries beyond the cap');
});

test('★★ 必须提供 __xdexCookieLogDisable（关闭并清空）', () => {
  assert(/__xdexCookieLogDisable/.test(src), 'disable command must be exposed');
  assert(/__xdexCookieLogEnable/.test(src), 'enable command must be exposed');
  assert(/__xdexCookieLogStatus/.test(src), 'status command must be exposed');
  const i = src.indexOf('disable: function ()');
  assert(i >= 0, 'disable implementation must exist');
  const body = src.slice(i, i + 700);
  // 必须同时做到：写关闭标记 + 清空内存 + 清空存储
  assert(/XDEX_COOKIE_LOG_ENABLED_KEY, false/.test(body), 'must persist the off switch');
  assert(/__xdexCookieLogRing = \[\]/.test(body), 'must clear in-memory ring');
  assert(/GM_setValue\(XDEX_COOKIE_LOG_KEY, \[\]\)/.test(body), 'must clear stored logs');
});

test('★ 关闭状态必须跨页面保持（读取开关，而非仅内存标志）', () => {
  const i = src.indexOf('function __xdexCookieLogEnabled(');
  assert(i >= 0, 'enabled() helper must exist');
  const body = src.slice(i, i + 400);
  assert(/GM_getValue\(XDEX_COOKIE_LOG_ENABLED_KEY, true\)/.test(body),
    'must read the persisted switch (otherwise a refresh re-enables logging)');
});

test('★ 关闭后 persist 必须直接返回（不再写盘）', () => {
  const i = src.indexOf('function __xdexPersistCookieLog(');
  const body = src.slice(i, i + 700);
  assert(/if \(!__xdexCookieLogEnabled\(\)\)/.test(body), 'persist must bail out when disabled');
});

test('导出文本必须是单行 JSON（可直接复制）', () => {
  const i = src.indexOf('dump: function (asText)');
  assert(i >= 0, 'dump command must exist');
  const body = src.slice(i, i + 700);
  assert(/JSON\.stringify\(x\)/.test(body), 'each line must be JSON-serialized');
  assert(/lines\.join/.test(body), 'must join lines for copy-friendly output');
});

// ─────────── ⑥ now-cookie 写入必须标来源 ───────────
test('★ now-cookie 的每处写入都要记来源', () => {
  const writes = src.match(/GM_setValue\(\s*'now-cookie'/g) || [];
  const logged = src.match(/xdexCookieLog\('now-cookie:WRITE'/g) || [];
  assert(writes.length >= 6, 'expected >= 6 now-cookie writes, got ' + writes.length);
  assert(logged.length === writes.length,
    'every now-cookie write must be logged: writes=' + writes.length + ' logs=' + logged.length);
});

test('now-cookie:WRITE 必须带 by 字段说明来源', () => {
  const calls = src.match(/xdexCookieLog\('now-cookie:WRITE',\s*\{[^}]*\}/g) || [];
  assert(calls.length >= 6, 'expected >= 6 logged writes, got ' + calls.length);
  calls.forEach((c) => assert(/\bby:/.test(c), 'each must declare its origin via by: — got: ' + c.slice(0, 80)));
});

console.log('');
console.log(pass + '/' + (pass + fail) + ' passed');
if (fail) { console.log('cookie chain logging contract FAILED'); process.exit(1); }
console.log('cookie chain logging contract ok');
