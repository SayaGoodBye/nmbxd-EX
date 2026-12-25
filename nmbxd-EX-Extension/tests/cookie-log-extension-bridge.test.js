/* 扩展环境下 [xdex-cookie] 命令必须经桥接暴露到页面世界
 *
 * 用户实测：在浏览器扩展环境中控制台执行 __xdexCookieLog() 报
 *   Uncaught ReferenceError: __xdexCookieLog is not defined
 *
 * 原因：Manifest V3 内容脚本运行在**隔离世界（isolated world）**，它有自己的 window，
 *   与页面世界的 window **不是同一个对象**。用户在控制台访问的是页面 window，
 *   因此脚本里 `window.__xdexCookieLog = ...` 只挂在隔离世界的 window 上，看不到。
 *   （QwQNT 是 Electron 注入，没有隔离世界，所以那边本来就能直接用。）
 *
 * 解决：复用既有的 debug 桥接通道 ——
 *   page-bridge.js（MAIN world，window 就是页面 window）注册代理，
 *   通过 CustomEvent 'xdex:update-debug-request' 请求，
 *   userscript-bridge.js（隔离世界）收到后在那边执行并把结果回传
 *   'xdex:update-debug-response'。
 *
 * 本测试守卫两端名单必须**成对**，否则命令在其中一个世界缺失。
 */
const fs = require('fs');
const path = require('path');

let pass = 0, fail = 0;
function test(name, fn) {
  try { fn(); console.log('  ok  ' + name); pass++; }
  catch (e) { console.log('  FAIL ' + name + '\n       ' + e.message); fail++; }
}
function assert(c, m) { if (!c) throw new Error(m); }

const BUILD_DIRS = ['nmbxd-EX-Extension', 'nmbxd-EX-Extension-Firefox'];
const COMMANDS = [
  '__xdexCookieLog',
  '__xdexCookieLogClear',
  '__xdexCookieLogCount',
  '__xdexCookieLogDisable',
  '__xdexCookieLogEnable',
    '__xdexCookieLogStatus'
];

// __dirname 已经是某个构建的 tests/，所以同级构建要从 repo 根解析
function read(build, file) {
  const p = path.resolve(__dirname, '..', '..', build, 'src/content', file);
  try { return fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n'); }
  catch (e) { return null; }
}

BUILD_DIRS.forEach((build) => {
  test('[' + build + '] page-bridge 必须为每个命令注册代理', () => {
    const src = read(build, 'page-bridge.js');
    assert(src, 'page-bridge.js must exist for ' + build);
    COMMANDS.forEach((cmd) => {
      assert(new RegExp(cmd + ": '" + cmd + "'").test(src),
        build + ': page-bridge must proxy ' + cmd);
    });
  });

  test('[' + build + '] userscript-bridge 必须接收每个命令', () => {
    const src = read(build, 'userscript-bridge.js');
    assert(src, 'userscript-bridge.js must exist for ' + build);
    COMMANDS.forEach((cmd) => {
      assert(new RegExp("'" + cmd + "'").test(src),
        build + ': userscript-bridge must accept ' + cmd);
    });
  });

  test('[' + build + '] 两端的命令名单必须完全相同（成对）', () => {
    const pb = read(build, 'page-bridge.js');
    const ub = read(build, 'userscript-bridge.js');
    const inPage = COMMANDS.filter((c) => new RegExp(c + ": '" + c + "'").test(pb));
    const inUser = COMMANDS.filter((c) => new RegExp("'" + c + "'").test(ub));
    assert(inPage.length === inUser.length,
      build + ': page-bridge has ' + inPage.length + ' but userscript-bridge has ' + inUser.length);
    inPage.forEach((c) => assert(inUser.includes(c), build + ': ' + c + ' missing on userscript side'));
  });
});

// ── 用户脚本本身仍需暴露这些命令（供 QwQNT 直接使用）──
test('用户脚本必须定义全部命令', () => {
  const p = path.resolve(__dirname, '..', 'src/content/nmbxd-EX-for-edit.user.js');
  const src = fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
  assert(/t\.__xdexCookieLog = __xdexLogApi\.dump/.test(src), 'must expose dump');
  assert(/t\.__xdexCookieLogDisable = __xdexLogApi\.disable/.test(src), 'must expose disable');
  assert(/t\.__xdexCookieLogEnable = __xdexLogApi\.enable/.test(src), 'must expose enable');
  assert(/t\.__xdexCookieLogStatus = __xdexLogApi\.status/.test(src), 'must expose status');
});

// ── 桥接通道本身必须存在（不能凭空假设） ──
test('桥接通道常量必须与既有 debug 通道一致', () => {
  const pb = read('nmbxd-EX-Extension', 'page-bridge.js');
  assert(/xdex:update-debug-request/.test(pb), 'page-bridge must use the existing request channel');
  assert(/xdex:update-debug-response/.test(pb), 'page-bridge must use the existing response channel');
  const ub = read('nmbxd-EX-Extension', 'userscript-bridge.js');
  assert(/xdex:update-debug-request/.test(ub), 'userscript-bridge must listen on the same channel');
  assert(/xdex:update-debug-response/.test(ub), 'userscript-bridge must reply on the same channel');
});

test('桥接必须序列化返回值（跨世界只能传可结构化克隆的数据）', () => {
  const ub = read('nmbxd-EX-Extension', 'userscript-bridge.js');
  assert(/serializeDebugValue/.test(ub), 'must serialize values crossing worlds');
});

console.log('');
console.log(pass + '/' + (pass + fail) + ' passed');
if (fail) { console.log('cookie log extension bridge contract FAILED'); process.exit(1); }
console.log('cookie log extension bridge contract ok');
