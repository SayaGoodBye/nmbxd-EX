/* 饼干名称展示：全零占位日期必须去掉
 *
 * 用户实测：饼干选择器显示 `4toUqbm - 0000-00-00 00:00:00`。
 *
 * 根因：站点列表页第 4 列是「有效时间」（tds[3]），被解析进 cookie.desc；
 *       "无过期"统一返回 0000-00-00 00:00:00，但早期实现把它当描述无条件拼接：
 *         const txt = abbreviateName(c.name) + (c.desc ? ' - ' + c.desc : '');
 *       于是每个站点饼干后面都挂着一串零日期。
 *
 * 修复：抽出共享判据 isPlaceholderDate()，在下拉框 / 当前饼干显示 / 确认对话框
 *       三处统一使用；真实有效期（非全零）仍然显示。
 *
 * 之所以抽共享函数：这三处原本各写各的（确认对话框早就有类似正则、另外两处没有），
 * 漏改一处就会重现。契约测试守住"只能有一份实现"。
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

// ─────────── ① 共享判据必须存在 ───────────
test('★ 必须存在共享判据 isPlaceholderDate', () => {
  assert(/const isPlaceholderDate = \(v\) =>/.test(src), 'isPlaceholderDate must exist');
  const i = src.indexOf('const isPlaceholderDate = ');
  const body = src.slice(i, src.indexOf('\n', i));
  assert(/0\{4\}-0\{2\}-0\{2\}/.test(body), 'must match all-zero date');
  assert(/\[ T\]0\{2\}:0\{2\}:0\{2\}/.test(body), 'must allow optional time part');
});

// ─────────── ② 三处展示必须都用它 ───────────
test('★★ 下拉框选项必须用 isPlaceholderDate（不得直接拼 desc）', () => {
  const i = src.indexOf("appendGroup('站点饼干'");
  assert(i >= 0, 'site cookie group must exist');
  const seg = src.slice(i, i + 900);
  assert(/isPlaceholderDate\(/.test(seg), 'dropdown must use the shared predicate');
  assert(!/\+ \(c\.desc \? ' - ' \+ c\.desc : ''\)/.test(seg),
    'must NOT append desc unconditionally (that produced "4toUqbm - 0000-00-00 00:00:00")');
});

test('★★ 当前饼干显示必须用 isPlaceholderDate', () => {
  const i = src.indexOf('current-cookie-display');
  assert(i >= 0, 'current-cookie-display must exist');
  const seg = src.slice(i, i + 1500);
  assert(/isPlaceholderDate\(/.test(seg), 'current-cookie display must use the shared predicate');
  assert(!/cur\.desc \? ' - ' \+ cur\.desc : ''/.test(seg),
    'must NOT append cur.desc unconditionally');
});

test('★★ 确认对话框必须用 isPlaceholderDate（原先是独立正则）', () => {
  const i = src.indexOf('const hasDesc = ');
  assert(i >= 0, 'hasDesc must exist');
  const line = src.slice(i, src.indexOf('\n', i));
  assert(/isPlaceholderDate\(rawDesc\)/.test(line), 'must use the shared predicate');
});

// ─────────── ③ 只许一份实现 ───────────
test('★ 不得残留三份重复的零日期正则', () => {
  const hits = (src.match(/\^0\{4\}-0\{2\}-0\{2\}/g) || []).length;
  assert(hits === 1, 'the zero-date regex must exist exactly once (in isPlaceholderDate), got ' + hits);
});

// ─────────── ④ 端到端 ───────────
test('端到端：全零日期不显示，真实有效期显示', () => {
  const isPlaceholderDate = (v) => /^0{4}-0{2}-0{2}([ T]0{2}:0{2}:0{2})?$/.test(String(v || '').trim());
  const abbreviateName = (n) => String(n || '').replace(/\s*-\s*\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}$/, '');
  const label = (name, desc) => {
    const d = String(desc || '').trim();
    return abbreviateName(name) + (!isPlaceholderDate(d) && d ? ' - ' + d : '');
  };

  assert(label('4toUqbm', '0000-00-00 00:00:00') === '4toUqbm', 'zero date must be dropped');
  assert(label('4toUqbm', '0000-00-00') === '4toUqbm', 'date-only zero must be dropped');
  assert(label('4toUqbm', '') === '4toUqbm', 'empty desc must not append');
  assert(label('4toUqbm', '2027-01-01 12:00:00') === '4toUqbm - 2027-01-01 12:00:00',
    'real expiry must still show');
  assert(label('X - 2026-01-01 10:00:00', '') === 'X', 'date embedded in name must be stripped');
});

console.log('');
console.log(pass + '/' + (pass + fail) + ' passed');
if (fail) { console.log('cookie name date strip contract FAILED'); process.exit(1); }
console.log('cookie name date strip contract ok');
