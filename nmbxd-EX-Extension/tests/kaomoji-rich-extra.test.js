// 富文本颜文字「超大肥」：引号配平 + 三处登记一致
// 历史问题：内容里同时含 " 与 '，若照抄进双引号字面量会破坏语法（node --check 直接失败）；
// 且只写 EXTRA_RICH 而不登记 ORDERED_RICH / NEED_LF 时，实际不会注入到列表。
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const src = fs.readFileSync(path.join(root, 'src/content/nmbxd-EX-for-edit.user.js'), 'utf8');

function assert(cond, msg) { if (!cond) throw new Error(msg); }
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

function sliceBetween(a, b, from = 0) {
  const i = src.indexOf(a, from);
  assert(i >= 0, 'missing anchor: ' + a.slice(0, 60));
  const j = src.indexOf(b, i);
  assert(j > i, 'missing end anchor: ' + b.slice(0, 60));
  return src.slice(i + a.length, j);
}

const extraObj = (() => {
  const body = sliceBetween('const EXTRA_RICH = {', '          };');
  return vm.runInNewContext('({' + body + '})');
})();

const orderedRich = (() => {
  const body = sliceBetween('const ORDERED_RICH = [', '          ];');
  return vm.runInNewContext('[' + body + ']');
})();

const needLf = (() => {
  const body = sliceBetween('const NEED_LF = new Set([', '          ]);');
  return vm.runInNewContext('[' + body + ']');
})();

test('字面量可被解析（引号已配平）', () => {
  assert(extraObj && typeof extraObj === 'object', 'EXTRA_RICH must parse');
});

test('「超大肥」保留 11 行且关键字符完整', () => {
  const v = extraObj['超大肥'];
  assert(typeof v === 'string', 'missing 超大肥');
  const lines = v.split('\n');
  assert(lines.length === 11, 'expected 11 lines, got ' + lines.length);
  assert(lines[0].includes('_,,,,..,,_'), 'first line broken');
  assert(lines[1].includes('-'), 'second line broken');
  assert(lines[5].includes('｀･ω･'), 'face line broken');
  assert(lines[10].includes('｀ﾞ'), 'last line broken');
  // 内容里应保留真实的双引号字符（写入 option.value 时不能丢）
  assert(v.split('"').length - 1 === 3, 'expected 3 double quotes preserved, got ' + (v.split('"').length - 1));
});

test('ORDERED_RICH 与 NEED_LF 均已登记（否则不会注入）', () => {
  assert(orderedRich.includes('超大肥'), 'ORDERED_RICH must include 超大肥');
  assert(needLf.includes('超大肥'), 'NEED_LF must include 超大肥');
  // 排在「全角空格」之前，避免把功能型/空项挤到中间
  assert(orderedRich.indexOf('超大肥') < orderedRich.indexOf('全角空格'), 'order: before full-width space');
});

let pass = 0;
for (const [name, fn] of tests) {
  try { fn(); pass++; console.log('  ok  ' + name); }
  catch (e) { console.error('  FAIL ' + name + ' -> ' + e.message); process.exitCode = 1; }
}
console.log('\n' + pass + '/' + tests.length + ' passed');
if (process.exitCode) throw new Error('kaomoji rich extra contract failed');
console.log('kaomoji rich extra contract ok');
