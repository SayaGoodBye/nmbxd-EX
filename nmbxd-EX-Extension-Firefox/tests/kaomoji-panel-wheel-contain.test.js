/* 颜文字面板滚轮遏制契约测试
 *
 * 背景：回复面板(.qp-quote)与引用浮窗(.qp-stack > .qp-quote)都已装 installWheelScrollContainment，
 * 颜文字面板是 position:fixed 直挂 body 的独立浮层，此前漏装 → 浏览颜文字列表时面板滚到
 * 顶/底后滚轮穿透，把后方网页一起滚走。
 *
 * 关键设计约束（全部实测踩过）：
 *  ① rootEl 必须是面板的**祖先**，不能用面板自身。
 *     installWheelScrollContainment 的祖先链循环写的是 `while (el && el !== rootEl)`，
 *     传面板自身时 el 一走到面板就退出 → 面板自身的 overflow 从不被检查 → 每次滚轮都被吞
 *     → 面板彻底无法滚动（比穿透更糟）。所以本测试断言传的是 document.body。
 *  ② 选择器必须是 .kaomoji-panel（回收站面板 class 为 "kaomoji-panel kaomoji-trash-panel"，
 *     同一选择器一并覆盖，无需在 ensureTrashPanel 里重复调用）。
 *  ③ 挂载点必须在面板创建之后且无条件执行（不能塞进某个分支/回调里）。
 */
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const SCRIPT = path.join(root, 'src/content/nmbxd-EX-for-edit.user.js');

function normalizeScriptText(t) {
  return t.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
}

let src;
try {
  src = normalizeScriptText(fs.readFileSync(SCRIPT, 'utf8'));
} catch (e) {
  console.error('cannot read script:', e.message);
  process.exit(1);
}

let pass = 0;
let fail = 0;
function test(name, fn) {
  try { fn(); console.log('  ok  ' + name); pass++; }
  catch (e) { console.log('  FAIL ' + name + '\n       ' + e.message); fail++; }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }

// ─────────── ① 必须存在调用 ───────────
test('颜文字面板必须安装滚轮遏制', () => {
  const re = /installWheelScrollContainment\(\s*document\.body\s*,\s*['"]\.kaomoji-panel['"]\s*\)/;
  assert(re.test(src), 'legacy wheel containment call for .kaomoji-panel must exist');
});

test('→ 必须挂在 body 而非面板自身（否则面板无法滚动）', () => {
  // 反例守卫：不能出现 installWheelScrollContainment(panel, ...) / (trashPanel, ...)
  const bad = /installWheelScrollContainment\(\s*(?:panel|trashPanel)\s*,/;
  assert(!bad.test(src), 'must not pass the panel itself as rootEl (would make it unscrollable)');
});

// ─────────── ② 选择器覆盖面 ───────────
test('回收站面板必须是 .kaomoji-panel（共享同一遏制）', () => {
  assert(/trashPanel\.className\s*=\s*['"]kaomoji-panel kaomoji-trash-panel['"]/.test(src),
    'trash panel must keep the .kaomoji-panel class');
});

test('主面板必须是 .kaomoji-panel 且自身可滚（overflow-y:auto）', () => {
  assert(/panel\.className\s*=\s*['"]kaomoji-panel['"]/.test(src), 'main panel class must be .kaomoji-panel');
  // 关掉「深色模式覆盖」那条单行规则，只取主样式块；
  // 且块内含有 ${ITEM_W}px 之类的模板插值，不能按第一个 '}' 截断。
  const re = /\.kaomoji-panel \{\n([^]*?)\n\s*\}/;
  const m = src.match(re);
  assert(m, '.kaomoji-panel style block must exist');
  const block = m[1];
  assert(/overflow-y:\s*auto/.test(block), 'panel must be its own scroll container');
  assert(/position:\s*fixed/.test(block), 'panel must be fixed-positioned');
  assert(/max-height/.test(block), 'panel must cap its height (otherwise nothing to scroll)');
});

// ─────────── ③ 挂载点位置 ───────────
test('遏制必须在面板挂到 body 之后立即安装', () => {
  const iAppend = src.indexOf('document.body.appendChild(panel);');
  assert(iAppend >= 0, 'panel append must exist');
  const iWheel = src.search(/installWheelScrollContainment\(\s*document\.body\s*,\s*['"]\.kaomoji-panel['"]\s*\)/);
  assert(iWheel > iAppend, 'must install after the panel is appended');
  // 两者之间不得超过 40 行（避免被挪到很远的分支里）
  const between = src.slice(iAppend, iWheel).split('\n').length;
  assert(between < 40, 'must be installed right next to the append (got ' + between + ' lines)');
});

test('– 安装不得受开关/分支条件限制', () => {
  const iWheel = src.search(/installWheelScrollContainment\(\s*document\.body\s*,\s*['"]\.kaomoji-panel['"]\s*\)/);
  const line = src.slice(src.lastIndexOf('\n', iWheel) + 1, src.indexOf('\n', iWheel));
  assert(!/^\s*(?:\/\/|\/\*)/.test(line), 'call must not be commented out');
  assert(!/\bif\s*\(/.test(line), 'call must be unconditional');
});

// ─────────── ④ 遏制语义（函数本身） ───────────
test('遏制只吞「面板内无处可滚」的滚轮', () => {
  const i = src.indexOf('function installWheelScrollContainment(');
  assert(i >= 0, 'helper must exist');
  const block = src.slice(i, src.indexOf('\n  }', i));
  assert(/e\.ctrlKey \|\| e\.metaKey \|\| !e\.deltaY/.test(block), 'must let ctrl/meta/horizontal wheel through');
  assert(/overflowY/.test(block) && /scrollHeight - el\.clientHeight > 1/.test(block), 'must check real scrollability');
  assert(/atTop/.test(block) && /atBottom/.test(block), 'must respect scroll boundaries');
  assert(/e\.preventDefault\(\)/.test(block), 'must block at the boundary to stop page scroll');
});

test('祖先链循环以 el !== rootEl 终止（因此 rootEl 必须是祖先）', () => {
  const i = src.indexOf('function installWheelScrollContainment(');
  const block = src.slice(i, src.indexOf('\n  }', i));
  assert(/while\s*\(\s*el\s*&&\s*el\s*!==\s*rootEl\s*\)/.test(block),
    'loop must terminate at rootEl — this is why passing the panel itself breaks scrolling');
});

// ─────────── ⑤ 幂等 ───────────
test('安装必须幂等（避免重复绑轮次监听）', () => {
  const i = src.indexOf('function installWheelScrollContainment(');
  const block = src.slice(i, src.indexOf('\n  }', i));
  assert(/__xdexWheelContained/.test(block), 'must guard with a marker flag');
  assert(/if\s*\([^)]*__xdexWheelContained\)\s*return/.test(block), 'must early-return when already installed');
});

console.log('');
console.log(pass + '/' + (pass + fail) + ' passed');
if (fail) { console.log('kaomoji panel wheel containment contract FAILED'); process.exit(1); }
console.log('kaomoji panel wheel containment contract ok');
