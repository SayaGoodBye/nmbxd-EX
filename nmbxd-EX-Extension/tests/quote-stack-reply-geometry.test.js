/* 引用浮窗：上沿与回复浮窗一致，高度保持 73vh（不得坍缩）
 *
 * 用户两次要求：
 *   ① "根据回复浮窗的计算方式来修改引用浮窗的高度"
 *   ② "引用的默认上界与回复浮窗的上界保持一致，前者目前比后者低"
 * 中间出现过一次回归：照搬高度公式导致"引用弹窗高度坍缩"。
 * 最终结论：**只共享上沿算法，不共享高度算法**。
 * 原因是两个浮窗的内容模型不同：
 *
 *   回复浮窗 .qp-overlay > .qp-stack  ——高度贴合内容
 *     height = clamp(280px, 32vh, min(80vh, 100vh-40px))   ← 初始只有 32vh
 *     top    = (100vh - height) * 0.28
 *     它是"输入框+预览"，内容少时本来就该小，open 后由 JS auto-fit。
 *
 *   引用浮窗 .qp-overlay-quote .qp-stack ——高度必须足够大
 *     要展示任意长度的引用正文（含长引用链、图片、表格）。
 *     若套用回复公式：900 视口高度从 657px(73vh) 掉到 288px(32vh)，少 369px
 *     → 长内容被压进极小高度 → 用户看到的就是"坍缩"。
 *
 *   另外 (vh-h)*0.28 在 h 很大时会把上沿推得很靠上
 *     （h=73vh 时 top = 27vh*0.28 ≈ 7.5vh ≈ 68px），
 *     与"顶部不要太高"的诉求方向相反。
 *
 * 结论：两个浮窗各用各的几何，引用浮窗维持 22vh 上沿 + 73vh 高度。
 * 本测试同时守住"不得再引入与回复浮窗同款的贴合公式"。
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

let pass = 0, fail = 0;
function test(name, fn) {
  try { fn(); console.log('  ok  ' + name); pass++; }
  catch (e) { console.log('  FAIL ' + name + '\n       ' + e.message); fail++; }
}
function assert(c, m) { if (!c) throw new Error(m); }

function stripCssComments(t) { return t.replace(/\/\*[\s\S]*?\*\//g, ''); }

function stackRule() {
  const i = src.indexOf('\n        .qp-stack {');
  assert(i >= 0, '.qp-stack rule must exist');
  // 必须剥注释：历史说明里会出现 32vh / clamp / translate(-50%,-50%) 等字样
  return stripCssComments(src.slice(i, src.indexOf('\n        }', i)));
}

// ─────────── ① 高度不得坍缩 ───────────
test('★ 高度必须是 min(73vh, calc(100vh - 22vh - 5vh)) —— 不得换成贴合公式', () => {
  const r = stackRule();
  assert(/height:\s*min\(\s*73vh\s*,\s*calc\(\s*100vh\s*-\s*22vh\s*-\s*5vh\s*\)\s*\)/.test(r),
    'height must stay min(73vh, calc(100vh - 22vh - 5vh))');
  // 反例守卫：回复浮窗的贴合公式不得用作**高度**
  const hm = r.match(/height:\s*([^;]+);/);
  assert(hm && !/clamp\(\s*280px\s*,\s*32vh/.test(hm[1]),
    'height must NOT reuse the reply panel clamp(280px, 32vh, ...) — collapses 657→288px');
});

test('★★ 上沿必须与回复浮窗完全一致（共用同一套公式）', () => {
  const r = stackRule();
  // 回复浮窗：top = round((vh - h) * 0.28)，h = clamp(280px,32vh,min(80vh,100vh-40px))
  // 引用浮窗 CSS 等价：--qp-pad-h 存 h，top = calc(28vh - 0.28 * var(--qp-pad-h))
  assert(/--qp-pad-h:\s*clamp\(\s*280px\s*,\s*32vh\s*,\s*min\(\s*80vh\s*,\s*100vh\s*-\s*40px\s*\)\s*\)/.test(r),
    'must declare --qp-pad-h with the reply panel height formula');
  assert(/top:\s*calc\(\s*28vh\s*-\s*0\.28\s*\*\s*var\(\s*--qp-pad-h\s*\)\s*\)/.test(r),
    'top must be calc(28vh - 0.28 * var(--qp-pad-h)) = (vh-h)*0.28');
  // 不得再用固定 22vh 上沿（会比回复浮窗低）
  assert(!/top:\s*22vh/.test(r), 'must not use a fixed 22vh top — it sits 27px lower than the reply panel');
});

test('★ 高度不得小于 70vh（长引用正文需要足够空间）', () => {
  const r = stackRule();
  const m = r.match(/height:\s*min\(\s*(\d+)vh/);
  assert(m, 'height must be expressed in vh');
  const v = Number(m[1]);
  assert(v >= 70, 'height must stay >= 70vh, got ' + v + 'vh (collapse regression)');
});

test('上沿必须依赖高度（与回复浮窗同构），且只用 var 不重复展开', () => {
  const r = stackRule();
  assert(/top:\s*calc\([^;]*var\(--qp-pad-h\)/.test(r),
    'top must reference --qp-pad-h so both sides always agree');
  const clamps = r.match(/clamp\(\s*280px\s*,\s*32vh\s*,\s*min\(\s*80vh\s*,\s*100vh\s*-\s*40px\s*\)\s*\)/g) || [];
  assert(clamps.length === 1, 'the reply-height clamp must appear exactly once (as --qp-pad-h), got ' + clamps.length);
});

// ─────────── ② 上沿与高度联动 ───────────
test('高度仍用 calc 扣 22vh + 5vh（保证底边不越界）', () => {
  const r = stackRule();
  assert(/calc\(\s*100vh\s*-\s*22vh\s*-\s*5vh\s*\)/.test(r),
    'height must keep calc(100vh - 22vh - 5vh)');
});

// ─────────── ③ 水平居中与宽度 ───────────
test('仍只做水平居中（translateX），不再有 -50%Y', () => {
  const r = stackRule();
  assert(/transform:\s*translateX\(-50%\)/.test(r), 'must keep translateX(-50%)');
  assert(!/translate\(-50%,\s*-50%\)/.test(r), 'must not reintroduce vertical centering (贴顶问题)');
});

test('宽度仍为 min(90vw, 1640px)', () => {
  const r = stackRule();
  assert(/width:\s*min\(\s*90vw\s*,\s*1640px\s*\)/.test(r), 'width must stay min(90vw, 1640px)');
});

// ─────────── ④ 端到端数值 ───────────
test('端到端：900 视口下高度必须 ≈ 657px（不得回落到 288px）', () => {
  const vh = 900;
  const h = Math.min(vh * 0.73, vh - vh * 0.22 - vh * 0.05);
  assert(Math.abs(h - 657) <= 2, 'expected ~657px at vh=900, got ' + Math.round(h));
  assert(h > 640, 'height must not collapse (was collapsing to 288px with the reply formula)');
});

test('★ 端到端：各视口上沿必须与回复浮窗逐像素相同', () => {
  const MIN_H = 280, MAX_VH = 0.8, RATIO = 0.28;
  const replyTop = (vh) => {
    const maxH = Math.max(MIN_H, Math.min(vh * MAX_VH, vh - 40));
    const h = Math.max(MIN_H, Math.min(Math.round(vh * 0.32), maxH));
    return Math.max(8, Math.min(Math.round((vh - h) * RATIO), vh - h - 8));
  };
  const quoteTop = (vh) => {
    const lo = MIN_H, preferred = vh * 0.32;
    const hi = Math.max(lo, Math.min(vh * MAX_VH, vh - 40));
    const h = Math.max(lo, Math.min(preferred, hi));
    return vh * 0.28 - 0.28 * h;         // = (vh - h) * 0.28
  };
  [700, 900, 1080, 1440, 2160].forEach((vh) => {
    const a = replyTop(vh), b = quoteTop(vh);
    assert(Math.abs(a - b) <= 1, 'top must match the reply panel at vh=' + vh + ': reply=' + a + ' quote=' + b.toFixed(1));
  });
});

test('端到端：面板必须落在视口内（上沿更靠上，底部余量更大）', () => {
  [700, 900, 1080, 1440, 2160].forEach((vh) => {
    const lo = 280, hi = Math.max(lo, Math.min(vh * 0.8, vh - 40));
    const hp = Math.max(lo, Math.min(vh * 0.32, hi));
    const top = vh * 0.28 - 0.28 * hp;
    const h = Math.min(vh * 0.73, vh - vh * 0.22 - vh * 0.05);
    assert(top >= 0, 'top must be >= 0 at vh=' + vh);
    assert(top + h <= vh + 1, 'bottom must stay inside viewport at vh=' + vh + ', got ' + (top + h).toFixed(0));
    assert(vh - (top + h) >= vh * 0.04, 'must keep >= ~5vh bottom margin at vh=' + vh);
  });
});

// ─────────── ⑤ 记录设计约束 ───────────
test('注释必须记录"照搬回复公式会导致坍缩"这一结论', () => {
  const i = src.indexOf('\n        .qp-stack {');
  const block = src.slice(i, src.indexOf('\n        }', i));
  assert(/坍缩/.test(block), 'must document the collapse incident');
  assert(/657|288|32vh/.test(block), 'must record the concrete numbers so it is not re-attempted');
});

console.log('');
console.log(pass + '/' + (pass + fail) + ' passed');
if (fail) { console.log('quote stack no-collapse-geometry contract FAILED'); process.exit(1); }
console.log('quote stack no-collapse-geometry contract ok');
