// 站点 userhash 表示兼容（"+" ↔ "%20"）
// 契约：
//  1. 导出页解析出的值必须归一化（+ → %20）后再缓存/发送；
//  2. 对齐判定与 switchTo 回验必须用「语义相等」，不能只比字符串；
//  3. 归一化只作用于站点导出值，且不在源码里写入任何真实饼干标识。
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const src = fs.readFileSync(path.join(root, 'src/content/nmbxd-EX-for-edit.user.js'), 'utf8');

function assert(cond, msg) { if (!cond) throw new Error(msg); }
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

function sliceBetween(a, b) {
  const i = src.indexOf(a);
  assert(i >= 0, 'missing anchor: ' + a.slice(0, 60));
  const j = src.indexOf(b, i);
  assert(j > i, 'missing end anchor: ' + b.slice(0, 60));
  return src.slice(i, j);
}

function makeHelpers() {
  const code = sliceBetween('function xdexNormalizeSiteUserhashValue', 'function xdexCookieFp');
  const box = {};
  vm.createContext(box);
  vm.runInContext(code + '\nthis.normalize = xdexNormalizeSiteUserhashValue; this.equivalent = xdexUserhashEquivalent; this.probe = xdexUserhashCompatProbe;', box);
  return box;
}

// ─────────── ① 归一化语义 ───────────
test('归一化：+ 改写为 %20', () => {
  const h = makeHelpers();
  assert(h.normalize('abc+def') === 'abc%20def', 'plus must become %20');
  assert(h.normalize('a+b+c') === 'a%20b%20c', 'every plus must be replaced');
});

test('归一化：无 + 时原样返回（非保留字符编码除外）', () => {
  const h = makeHelpers();
  const v = '%9D%F1%20%19%95';
  assert(h.normalize(v) === v, 'value without plus/unreserved must stay untouched');
  assert(h.normalize('') === '', 'empty string stays empty');
  assert(h.normalize(null) === '', 'null becomes empty string');
  assert(h.normalize(undefined) === '', 'undefined becomes empty string');
});

test('归一化：%7E 等 RFC 3986 非保留字符还原为字面', () => {
  const h = makeHelpers();
  assert(h.normalize('%7E') === '~', '%7E must become ~');
  assert(h.normalize('%7e') === '~', 'lowercase %7e must become ~');
  assert(h.normalize('%41') === 'A', '%41 must become A');
  assert(h.normalize('%2E') === '.', '%2E must become .');
  assert(h.normalize('%2D') === '-', '%2D must become -');
  assert(h.normalize('%5F') === '_', '%5F must become _');
  assert(h.normalize('%9D%F1%20%7E%19') === '%9D%F1%20~%19', 'only unreserved decoded');
});

test('归一化：保留字符/空格/百分号本身不得还原', () => {
  const h = makeHelpers();
  assert(h.normalize('%2B') === '%2B', '%2B (plus) must stay encoded');
  assert(h.normalize('%20') === '%20', '%20 (space) must stay encoded');
  assert(h.normalize('%25') === '%25', '%25 (%) must stay encoded');
  assert(h.normalize('%2F') === '%2F', '%2F (slash) must stay encoded');
});

test('归一化：%XX 十六进制统一大写', () => {
  const h = makeHelpers();
  assert(h.normalize('%cf%03') === '%CF%03', 'lowercase hex must be uppercased');
  assert(h.normalize('%9d%f1') === '%9D%F1', 'all hex uppercase');
});

// ─────────── ② 语义相等 ───────────
test('语义相等：+ 与 %20 视为同一值', () => {
  const h = makeHelpers();
  assert(h.equivalent('a+b', 'a%20b') === true, 'plus form must equal %20 form');
  assert(h.equivalent('same', 'same') === true, 'identical strings are equal');
});

test('语义相等：不同字节不得混为一谈', () => {
  const h = makeHelpers();
  assert(h.equivalent('a%2Bb', 'a%20b') === false, '%2B (literal plus) must not equal %20 (space)');
  assert(h.equivalent('abc', 'abd') === false, 'different values must differ');
});

test('语义相等：空值成对相等，单边为空不相等', () => {
  const h = makeHelpers();
  assert(h.equivalent(null, null) === true, 'both null are equivalent');
  assert(h.equivalent(undefined, null) === true, 'undefined/null treated alike');
  assert(h.equivalent(null, 'x') === false, 'null vs value must differ');
  assert(h.equivalent('x', undefined) === false, 'value vs undefined must differ');
});

// ─────────── ③ 源码接线 ───────────
test('导出页解析结果必须归一化后再使用', () => {
  assert(src.includes('const rawCandidate = extractUserhashValue(raw);'),
    'parse must keep the raw candidate for diagnostics');
  assert(src.includes('const candidate = xdexNormalizeSiteUserhashValue(rawCandidate);'),
    'candidate must be normalized before caching/sending');
  assert(/uh: xdexCookieFp\(candidate\)[\s\S]{0,200}rawUh: xdexCookieFp\(rawCandidate\)/.test(src),
    'export:PARSE must log both normalized and raw fingerprints');
  assert(src.includes('plusFixed:'), 'export:PARSE must expose how many plus signs were rewritten');
});

test('对齐判定与回验必须使用语义相等', () => {
  assert(src.includes('const equal = xdexUserhashEquivalent(raw, want);'),
    'align:VERDICT must compare semantically');
  assert(src.includes('const ok = after !== null && xdexUserhashEquivalent(after, want);'),
    'align:AFTER must compare semantically');
});

test('switchTo 回验与 verdict 必须使用语义相等', () => {
  assert(src.includes('afterMatchesWant: _wantRaw ? xdexUserhashEquivalent(_after, _wantRaw) : null,'),
    'afterMatchesWant must compare semantically');
  assert(src.includes('if (xdexUserhashEquivalent(_after, _before)) {'),
    'unchanged detection must compare semantically');
  assert(src.includes("if (_wantRaw && xdexUserhashEquivalent(_after, _wantRaw)) return 'ok-already-want';"),
    'ok-already-want must compare semantically');
});

// ─────────── ④ 兼容性探针 ───────────
test('探针：区分严格相等与归一化救回', () => {
  const h = makeHelpers();
  const strict = h.probe('a%20b', 'a%20b');
  assert(strict.strict === true && strict.equal === true && strict.rescued === false, 'identical values are strict-equal');
  const rescued = h.probe('a+b', 'a%20b');
  assert(rescued.strict === false && rescued.equal === true && rescued.rescued === true, 'plus vs %20 must be rescued');
  assert(rescued.plusA === 1 && rescued.plusB === 0, 'plus counts must reflect each side');
  assert(rescued.lenA === 3 && rescued.lenB === 5, 'lengths must be raw lengths');
  const mismatch = h.probe('a%2Bb', 'a%20b');
  assert(mismatch.equal === false && mismatch.rescued === false, 'literal plus must not be rescued');
});

test('uh:COMPAT：仅在归一化起作用或值含 + 时记录', () => {
  assert(src.includes("xdexCookieLog('uh:COMPAT'"), 'uh:COMPAT must be logged');
  assert(src.includes('if (!p.rescued && !p.plusA && !p.plusB) return;'),
    'quiet path must stay silent');
});

test('uh:COMPAT：四个比较点都必须接线', () => {
  assert(src.includes("xdexLogUserhashCompat('export:PARSE', rawCandidate, candidate, { id: id });"),
    'export parse must probe');
  assert(src.includes("xdexLogUserhashCompat('align:VERDICT', raw, want, { id: id });"),
    'align verdict must probe');
  assert(src.includes("xdexLogUserhashCompat('align:AFTER', after, want, { id: id, ok: ok });"),
    'align after must probe');
  assert(src.includes("xdexLogUserhashCompat('switchTo:RESP', _after, _wantRaw, { id: cookie.id });"),
    'switchTo response must probe');
});

let pass = 0;
for (const [name, fn] of tests) {
  try { fn(); pass++; console.log('  ok  ' + name); }
  catch (e) { console.error('  FAIL ' + name + ' -> ' + e.message); process.exitCode = 1; }
}
console.log('\n' + pass + '/' + tests.length + ' passed');
if (process.exitCode) throw new Error('userhash representation compatibility contract failed');
console.log('userhash representation compatibility contract ok');
