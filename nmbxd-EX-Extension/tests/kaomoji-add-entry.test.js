// 颜文字面板：普通模式末尾「＋」添加入口 + 新增即计一次使用
// 契约：
//  1. 不进入编辑模式时，列表末尾也有一个「＋」，点击打开添加弹窗；
//  2. 编辑模式仍把「＋」放在第一格（原行为不变）；
//  3. 新增自定义颜文字后，以添加时间为 lastUsed、count 至少为 1，
//     且写入与点击记录同款主 key（sk:custom:<id>），保证「最近」排序置顶。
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

// ─────────── ① 入口位置 ───────────
test('普通模式在列表末尾追加「＋」添加格', () => {
  assert(src.includes('if (!kaomojiEditMode) panel.appendChild(createKaomojiAddCell());'),
    'normal mode must append add cell after the item loop');
  const loopEnd = src.indexOf('if (!kaomojiEditMode) panel.appendChild(createKaomojiAddCell());');
  const itemAppend = src.lastIndexOf('panel.appendChild(item);', loopEnd);
  assert(itemAppend >= 0 && itemAppend < loopEnd, 'add cell must come after the items');
});

test('编辑模式仍把「＋」放在第一格（不回归）', () => {
  const block = src.indexOf('if (kaomojiEditMode) {');
  const add = src.indexOf('panel.appendChild(createKaomojiAddCell());', block);
  const loop = src.indexOf('options.forEach(opt => {', block);
  assert(block >= 0 && add > block && loop > add, 'edit mode add cell must precede the item loop');
});

test('添加格复用同一个打开弹窗的函数', () => {
  const fnStart = src.indexOf('function createKaomojiAddCell()');
  const fnEnd = src.indexOf('return add;', fnStart);
  assert(fnStart >= 0 && fnEnd > fnStart, 'createKaomojiAddCell must exist');
  const body = src.slice(fnStart, fnEnd);
  assert(body.includes('openKaomojiAddDialog()'), 'add cell must open the add dialog');
  assert(body.includes("add.className = 'kaomoji-item kaomoji-item-add';"), 'must reuse existing add cell style');
});

test('添加格底色不得写死浅色（深色主题下会成白块）', () => {
  const i = src.indexOf('.kaomoji-item-add {');
  const j = src.indexOf('}', i);
  assert(i >= 0 && j > i, 'kaomoji-item-add base rule must exist');
  const rule = src.slice(i, j);
  const bg = (rule.match(/background\s*:\s*([^;]+);/) || [])[1] || '';
  assert(bg, 'add cell must declare a background');
  assert(!/#(?:fff|ffffff|fafafa|f0f0f0|f2f2f2|f5f5f5)\b/i.test(bg), 'background must not be a hardcoded light color: ' + bg.trim());
  assert(/rgba?\(|transparent|var\(--/i.test(bg), 'background must be theme-agnostic (rgba/transparent/var): ' + bg.trim());
});

// ─────────── ② 新增即视为使用一次 ───────────
test('添加流程用同一个时间戳作为 createdAt 与使用时间', () => {
  const i = src.indexOf('const now = Date.now();', src.indexOf("addBtn.addEventListener('click'"));
  assert(i >= 0, 'add handler must capture a single now');
  const seg = src.slice(i, i + 1200);
  assert(seg.includes('createdAt: now'), 'createdAt must use the same now');
  assert(seg.includes('recordKaomojiAddedUsage(added, now)'), 'must record added usage with the same now');
});

const readSrc = sliceBetween('        function readKaomojiStatEntry(', '        function mergeKaomojiStatEntries(');
const recSrc = sliceBetween('        // 新增自定义颜文字 → 视作已使用一次：', '        function getSortedKaomojiOptions(select) {');

function makeSandbox(initialStats) {
  const box = {
    stats: JSON.parse(JSON.stringify(initialStats || {})),
    saved: null,
    Date
  };
  box.loadKaomojiStats = () => box.stats;
  box.saveKaomojiStats = (s) => { box.saved = s; box.stats = s; };
  const ctx = vm.createContext(box);
  vm.runInContext(readSrc + '\n' + recSrc + '\nthis.record = recordKaomojiAddedUsage;', ctx);
  return box;
}

test('新增项写入主 key、count=1、lastUsed=添加时间', () => {
  const at = 1797400000000;
  const box = makeSandbox({});
  box.record({ id: 'kc-abc-1' }, at);
  const entry = box.saved['sk:custom:kc-abc-1'];
  assert(entry, 'must write sk:custom:<id> key');
  assert(entry.count === 1, 'count must start at 1, got ' + entry.count);
  assert(entry.lastUsed === at, 'lastUsed must equal add time');
});

test('同一项重复新增记录累加而不是覆盖为 0', () => {
  const box = makeSandbox({ 'sk:custom:kc-1': { count: 4, lastUsed: 100 } });
  box.record({ id: 'kc-1' }, 200);
  const entry = box.saved['sk:custom:kc-1'];
  assert(entry.count === 5, 'count must increment, got ' + entry.count);
  assert(entry.lastUsed === 200, 'lastUsed must update to add time');
});

test('缺 id 时不写统计（避免脏 key）', () => {
  const box = makeSandbox({});
  box.record({}, 123);
  box.record(null, 123);
  assert(box.saved === null, 'must not write stats without an id');
});

test('lastUsed 非法时回退当前时间（保证「最近」可排序）', () => {
  const box = makeSandbox({});
  const before = Date.now();
  box.record({ id: 'kc-t' }, 'not-a-number');
  assert(box.saved['sk:custom:kc-t'].lastUsed >= before, 'must fall back to Date.now()');
});

let pass = 0;
for (const [name, fn] of tests) {
  try { fn(); pass++; console.log('  ok  ' + name); }
  catch (e) { console.error('  FAIL ' + name + ' -> ' + e.message); process.exitCode = 1; }
}
console.log('\n' + pass + '/' + tests.length + ' passed');
if (process.exitCode) throw new Error('kaomoji add entry contract failed');
console.log('kaomoji add entry contract ok');
