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

test('★★ 必须只输出单行 JSON 字符串（不得再打印折叠对象）', () => {
  const body = cookieLogBody();
  // 单行字符串：导出/复制后仍可读
  assert(/console\.log\('\[xdex-cookie\] ' \+ tag \+ ' ' \+ json\)/.test(body),
    'must print a single-line string containing JSON (survives log export)');
  assert(/JSON\.stringify\(payload\)/.test(body), 'must serialize the payload with JSON.stringify');
  // 实测（www.nmbxd1.com-1797305947150.log）：第二条 console.log(前缀, payload) 导出后被
  // 折叠成 `{t: '...', host: '...', …}`（不可解析的 JSON），与单行 JSON 重复，形成噪声。
  assert(!/console\.log\('\[xdex-cookie\] ' \+ tag, payload\)/.test(body),
    'must NOT print the expandable object (DevTools export folds it into bogus JSON noise)');
  assert(!/JSON\.stringify\(data\)/.test(body), 'must stringify the merged payload, not the raw arg');
});

test('★★ dump 文本模式必须逐条 console.log（单条消息 5000 字符截断会丢日志）', () => {
  const i = src.indexOf('dump: function (asText)');
  assert(i >= 0, 'dump must exist');
  const body = src.slice(i, i + 1100);
  // 实测 2026-12-15：105 条拼成一个字符串 console.log 后，DevTools 导出只剩前 8 条
  // （第 14 行正好断在 5000 字符处）。必须每条独立一条 console.log。
  assert(/for \(let i = 0; i < lines\.length; i\+\+\) console\.log\(lines\[i\]\)/.test(body),
    'text mode must print each line in its own console.log call (avoid 5000-char truncation)');
  assert(!/console\.log\(out\)/.test(body), 'must NOT print the joined blob in one call');
  assert(!/lines\.join\('\\n'\)/.test(body), 'must not join into a single blob for console output');
  // 返回值仍必须是短摘要（DevTools 会回显返回值，全文会造成重复）
  assert(/if \(asText === false\) return ring;/.test(body), 'array mode must return the ring array for copy()');
  assert(/return '\[xdex-cookie\] ' \+ ring\.length \+ ' entries';/.test(body),
    'text mode must return a short summary, not the full text');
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
test('★★ 指纹函数只返回 len/sha8/head8/head16/tail4，不返回完整值', () => {
  const i = src.indexOf('function xdexCookieFp(');
  assert(i >= 0, 'xdexCookieFp must exist');
  const body = src.slice(i, src.indexOf('\n}', i) + 2);
  assert(/len:/.test(body) && /sha8:/.test(body), 'must expose len + sha8');
  assert(/head8:/.test(body) && /tail4:/.test(body), 'must expose head8 + tail4 only');
  // 新增 head16：用于对照不同环节的原值前 16 位（识别 1/3 饼干 +/%2B 转义差异），
  // 但短值必须退回 head8，避免把短 cookie 整体导出。
  assert(/head16:/.test(body), 'must expose head16 for cross-stage prefix comparison');
  assert(/s\.length > 20 \? s\.slice\(0, 16\) : s\.slice\(0, 8\)/.test(body),
    'head16 must fall back to head8 for short values (never leak a full short cookie)');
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

// ─────────── 发送链路：**只在异常时记录**（避免噪声淹没偶发 bug） ───────────
test('★★ dropdown 只在回落时记录（正常渲染不刷日志）', () => {
  assert(/xdexCookieLog\('dropdown:FALLBACK'/.test(src), 'must log the fallback case');
  // 反例守卫：不得每次渲染都打（旧写法是 xdexCookieLog('dropdown:SET') 无条件调用）
  assert(!/xdexCookieLog\('dropdown:SET'/.test(src),
    'must NOT log on every render — normal path must stay silent');
  const i = src.indexOf("xdexCookieLog('dropdown:FALLBACK'");
  const before = src.slice(Math.max(0, i - 400), i);
  assert(/if\s*\(isFallback\)/.test(before), 'the log must be gated by isFallback');
});

test('★★ send:ANOMALY 只在"无身份"或"UI 与身份不符"时记录', () => {
  const i = src.indexOf("xdexCookieLog('send:ANOMALY'");
  assert(i >= 0, 'send:ANOMALY must exist');
  const before = src.slice(Math.max(0, i - 900), i);
  assert(/_mismatch/.test(before) && /_noIdentity/.test(before), 'must compute the two anomaly conditions');
  assert(/if\s*\(_mismatch \|\| _noIdentity\)/.test(before), 'must be gated (normal sends stay silent)');
  const seg = src.slice(i, i + 800);
  assert(/why:/.test(seg), 'must state which anomaly');
  assert(/dropdownShown:/.test(seg), 'must record what the UI shows');
  assert(/storedNow:/.test(seg), 'must record the actual stored identity');
});

test('★★ send:NO-VALUE 只在没解析出显式身份时记录', () => {
  const i = src.indexOf("xdexCookieLog('send:NO-VALUE'");
  assert(i >= 0, 'send:NO-VALUE must exist');
  const before = src.slice(Math.max(0, i - 300), i);
  assert(/if\s*\(!cookieValue\)/.test(before), 'must be gated by missing value');
  // 站点饼干走"站点 switchTo 写入的会话身份"属设计内（不注入导出值），
  // 不得被当成"没解析出身份"而刷出这条日志。
  const seg = src.slice(i, i + 600);
  assert(/source:/.test(seg), 'must report why no value was resolved');
  assert(/sessionUh:/.test(seg), 'must record session fingerprint');
});

test('★★ send:FALLBACK-SESSION 必须记录（真正的空身份发送入口）', () => {
  const i = src.indexOf("xdexCookieLog('send:FALLBACK-SESSION'");
  assert(i >= 0, 'must log before falling back to browser session identity');
  const seg = src.slice(i, i + 600);
  assert(/willEnforceSwitch:/.test(seg), 'must report whether a switch will be attempted');
  assert(/sessionUhBefore:/.test(seg), 'must record session identity before sending');
  assert(/send:FALLBACK-SENT/.test(src), 'must also log after the fallback request completes');
});

test('★ 正常发送路径必须保持静默（send:USE 不得进持久化日志）', () => {
  const hits = (src.match(/xdexCookieLog\('send:USE'/g) || []).length;
  assert(hits === 0, 'send:USE must NOT be persisted — it fires on every successful send (noise)');
  // xdexDbg 版本保留（控制台即时诊断用），只是不进环形日志
  assert(/xdexDbg\('send:USE'/.test(src), 'the console-only variant should remain');
});

test('★★ 发送被拒（send:FAIL）必须持久化到 ring，并带发送前身份快照', () => {
  // 原先 send:FAIL 只走 xdexDbg（console.log，不落盘）→ 用户导出日志拿不到服务器回话。
  const i = src.indexOf("xdexCookieLog('send:FAIL'");
  assert(i >= 0, 'send:FAIL must be persisted to the ring log');
  const seg = src.slice(i, i + 900);
  assert(/serverMsg:/.test(seg), 'must record the server reply');
  assert(/looksNotApplied:/.test(seg), 'must classify the 未应用 cookie receipt');
  assert(/looksLoginWall:/.test(seg), 'must classify the login-wall receipt');
  assert(/pre:\s*lastSendIdentitySnapshot/.test(seg), 'must attach the pre-send identity snapshot');
  // 同时必须保留控制台版本（现场调试用）
  assert(/xdexDbg\('send:FAIL'/.test(src), 'console-only variant must remain');
});

test('★★ 发送前身份快照只存内存、不进 ring；异常路径才落盘', () => {
  const i = src.indexOf('let lastSendIdentitySnapshot');
  assert(i >= 0, 'must keep a last-send identity snapshot in memory');
  // 快照赋值处不得调用 xdexCookieLog（否则每次发送都被持久化 → 噪声）
  const j = src.indexOf('lastSendIdentitySnapshot = {');
  const seg = src.slice(j, j + 700);
  assert(!/xdexCookieLog\(/.test(seg), 'snapshot assignment must not write to the ring log');
  // send:ERROR（网络/超时/切换失败抛错）也必须落盘并带快照
  assert(/xdexCookieLog\('send:ERROR'/.test(src), 'send:ERROR must be persisted');
  const k = src.indexOf("xdexCookieLog('send:ERROR'");
  const seg2 = src.slice(k, k + 700);
  assert(/pre:\s*lastSendIdentitySnapshot/.test(seg2), 'send:ERROR must attach the pre-send snapshot');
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
  assert(/GM_getValue\(XDEX_COOKIE_LOG_ENABLED_KEY, false\)/.test(body),
    'must read the persisted switch with default OFF');
  assert(/__xdexCookieLogEnabledCache = v === true/.test(body),
    'only explicit true enables logging');
});

test('★ 启动时必须自动清理一次旧日志（默认关闭时）', () => {
  assert(/XDEX_COOKIE_LOG_PURGED_KEY/.test(src), 'must have a one-time purge marker key');
  const i = src.indexOf('XDEX_COOKIE_LOG_PURGED_KEY');
  const body = src.slice(i, i + 600);
  assert(/GM_setValue\(XDEX_COOKIE_LOG_KEY, \[\]\)/.test(body), 'must clear stored logs on first start');
});

test('★ 关闭后 persist 必须直接返回（不再写盘）', () => {
  const i = src.indexOf('function __xdexPersistCookieLog(');
  const body = src.slice(i, i + 700);
  assert(/if \(!__xdexCookieLogEnabled\(\)\)/.test(body), 'persist must bail out when disabled');
});

test('导出文本必须是单行 JSON（可直接复制）', () => {
  const i = src.indexOf('dump: function (asText)');
  assert(i >= 0, 'dump command must exist');
  const body = src.slice(i, i + 1100);
  assert(/JSON\.stringify\(x\)/.test(body), 'each line must be JSON-serialized');
  assert(/ring\.map\(/.test(body), 'must build one line per entry');
  assert(/console\.log\(lines\[i\]\)/.test(body), 'must print each line');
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


// ═══════ 2026-12 日志补全修复 ═══════
test('★★ switchTo:RESP 的 jar 必须传真实比较值（不得传空串）', () => {
  const i = src.indexOf('const switchRequest = () => new Promise');
  assert(i >= 0, 'switchRequest must exist');
  const seg = src.slice(i, i + 5200);
  assert(!/xdexDbgJarBrief\(await jarGetAllCookies\(location\.href\), ''\)/.test(seg),
    'must not pass empty string (sameAsWant would be always null)');
  assert(/xdexDbgJarBrief\(await jarGetAllCookies\(location\.href\), _wantRaw \|\| _after\)/.test(seg),
    'success path must use want cache or the post-switch session');
  assert(/xdexDbgJarBrief\(await jarGetAllCookies\(location\.href\), _wantRaw \|\| _before\)/.test(seg),
    'fail path must use want cache or the pre-switch session');
});

test('★★ switchTo:RESP 必须给出 afterMatchesWant / wantFp / wantKnown', () => {
  const i = src.indexOf("xdexCookieLog('switchTo:RESP'");
  assert(i >= 0, 'switchTo:RESP must exist');
  const seg = src.slice(i, i + 1400);
  assert(/wantKnown:/.test(seg), 'must report whether the target userhash is known');
  assert(/wantFp:/.test(seg), 'must report the target fingerprint');
  assert(/afterMatchesWant:/.test(seg), 'must report whether the post-switch session equals the target');
  assert(/ok-already-want/.test(seg), 'verdict must distinguish "unchanged because already target"');
});

test('★★ 手动站点切换必须补取导出页目标值（否则 wantFp 恒 null）', () => {
  // 实测 2026-12-15 日志（www.nmbxd1.com-1797323130744.log）：4 次下拉站点切换全部
  // wantKnown:false / wantFp:null / afterMatchesWant:null，因为 siteCookieValueCache
  // 只在 P0 对齐/发送路径填充。修复：switchRequest 发起 switchTo 时并行 fetch 导出页目标值。
  const i = src.indexOf('const switchRequest = () => new Promise');
  assert(i >= 0, 'switchRequest must exist');
  const seg = src.slice(i, i + 1800);
  assert(/fetchSiteCookieUserhashValue\(cookie\)/.test(seg),
    'manual switch must fetch the export-page target value');
  assert(/_wantPromise/.test(seg), 'must start the want fetch in parallel (do not block switchTo)');
  const doneIdx = src.indexOf('const res = parseThinkPhpResult(text);', i);
  assert(doneIdx > i, 'done handler must still parse the response');
  const doneSeg = src.slice(doneIdx, doneIdx + 900);
  assert(/await _wantPromise/.test(doneSeg), 'done handler must await the want fetch before logging');
});

test('★★ switch:STATE.compare 必须含 sessionVsWant', () => {
  const i = src.indexOf('base.compare = {');
  assert(i >= 0, 'compare must exist');
  const seg = src.slice(i, i + 1100);
  assert(/sessionVsWant:/.test(seg), 'must compare session userhash vs target');
  assert(/wantFp:/.test(seg), 'must record the target fingerprint');
});

test('★★ 自定义饼干切换必须有 after 的 switch:STATE', () => {
  const i = src.indexOf('if (isCustomCookie(cookie)) {', src.indexOf('function switch_cookie'));
  assert(i >= 0, 'custom branch must exist');
  const seg = src.slice(i, i + 3200);
  assert(/_logSwitchState\('after'/.test(seg), 'custom branch must log the after snapshot');
  assert(/custom-value-missing/.test(seg), 'missing custom value fail path must log after too');
});

test('★★ alignSessionToCookie 结果必须持久化（jar 与 document 两条路径）', () => {
  const hits = (src.match(/'align-session:RESULT'/g) || []).length;
  assert(hits >= 3, 'must log on jar ok, jar catch and document path; got ' + hits);
  assert(/via:\s*result\.via \|\| 'jar'/.test(src), 'jar path must report via');
  assert(/via:\s*'document'/.test(src), 'document path must report via');
});

test('★★ align:IN.expect 不得包含 cookie:WRITE（jar/QwQNT 路径不会出现）', () => {
  const i = src.indexOf("xdexCookieLog('align:IN'");
  const seg = src.slice(i, i + 900);
  assert(!/'cookie:WRITE'/.test(seg), 'expect must not list cookie:WRITE (jar path never emits it)');
  assert(/'switchTo:RESP'/.test(seg) && /'switch:STATE'/.test(seg), 'expect must list the new nodes');
});

test('★★ isNotAppliedCookiePage / page:TYPE 必须排除 script/style 文本', () => {
  const i = src.indexOf('function isNotAppliedCookiePage(');
  const body = src.slice(i, i + 4600);
  assert(/script, style, noscript, template/.test(body),
    'must strip script/style before scanning body text (logout page false positive)');
  assert(/matched:/.test(body), 'must record which phrase matched');
  const j = src.indexOf("xdexCookieLog('page:TYPE'");
  const seg = src.slice(Math.max(0, j - 1200), j);
  assert(/script, style, noscript, template/.test(seg), 'page:TYPE bodyHead must also use visible text');
});

test('★★ logout.html 的「登出成功」成功页不得被 isNotAppliedCookiePage 判成拒绝页', () => {
  // 实测 2026-12-15：logout.html 的 matched:"未应用饼干" 而 bodyHead 是 ":) 登出成功 …"。
  // 来源是脚本注入的隐藏更新日志弹窗（#sp_update_log，changelog 含「未应用饼干」）
  // 在 cloneNode 时仍是 DOM 节点。判据必须：① 成功跳转页早退 ② 剔除隐藏元素。
  const i = src.indexOf('function isNotAppliedCookiePage(');
  const body = src.slice(i, i + 4600);
  assert(/p\.success/.test(body), 'must early-return false for ThinkPHP success jump pages');
  assert(/#sp_update_log/.test(body), 'must strip the hidden changelog modal before scanning body text');
  assert(/display\s*:\s*none|visibility\s*:\s*hidden/.test(body),
    'must exclude hidden elements (display:none / visibility:hidden) from visible text');
  const j = src.indexOf("xdexCookieLog('page:TYPE'");
  const seg = src.slice(Math.max(0, j - 1200), j);
  assert(/#sp_update_log/.test(seg), 'page:TYPE bodyHead must also strip the hidden changelog modal');
});

// ═══════ 2026-12-15 跨标签 ring 覆盖修复 ═══════
test('★★ 落盘前必须合并远端 ring（多标签互覆盖会丢日志）', () => {
  assert(/function __xdexMergeLogRing\(local, remote\)/.test(src), 'must define a merge helper');
  const i = src.indexOf('function __xdexFlushLogRing(');
  assert(i >= 0, 'flush helper must exist');
  const body = src.slice(i, i + 700);
  assert(/__xdexMergeLogRing\(local, GM_getValue\(XDEX_COOKIE_LOG_KEY/.test(body),
    'flush must read the global ring and merge before writing (not overwrite with local copy)');
  assert(/GM_setValue\(XDEX_COOKIE_LOG_KEY, merged\)/.test(body), 'must persist the merged ring');
});

test('★★ 必须监听远端 ring 变化并刷新本地副本（否则下次 flush 又冲掉）', () => {
  const i = src.indexOf('GM_addValueChangeListener(XDEX_COOKIE_LOG_KEY');
  assert(i >= 0, 'must listen for remote ring updates');
  const seg = src.slice(i, i + 500);
  assert(/if \(!remote\) return;/.test(seg), 'only react to remote changes');
  assert(/__xdexMergeLogRing\(/.test(seg), 'remote update must merge into local ring');
  assert(/next\.length === 0\) \{ __xdexCookieLogRing = \[\];/.test(seg),
    'remote clear (empty array) must be adopted, not merged back');
});

test('★★ ring 合并必须去重、排序并裁剪到上限', () => {
  const i = src.indexOf('function __xdexMergeLogRing(');
  assert(i >= 0, 'merge helper must exist');
  const body = src.slice(i, i + 1800);
  assert(/seen\[k\]/.test(body), 'must dedupe by ts|tag|path|host');
  assert(/out\.sort\(/.test(body), 'must keep chronological order');
  assert(/XDEX_COOKIE_LOG_MAX/.test(body), 'must enforce the 1000-entry cap');
});

console.log('');
console.log(pass + '/' + (pass + fail) + ' passed');
if (fail) { console.log('cookie chain logging contract FAILED'); process.exit(1); }
console.log('cookie chain logging contract ok');
