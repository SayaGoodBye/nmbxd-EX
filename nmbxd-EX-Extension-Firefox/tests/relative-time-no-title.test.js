// 相对时间格式化：无 title 属性的节点（无缝插入内容）也必须能格式化
// 站点文本形如 2026-12-12(六)14:44:32，直接 new Date 会得到 NaN
const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..', '..');
const candidates = [
  path.join(root, 'nmbxd-EX-for-edit.user.js'),
  path.join(root, 'src', 'content', 'nmbxd-EX-for-edit.user.js')
];
let source = '';
for (const p of candidates) {
  try {
    source = fs.readFileSync(p, 'utf8');
    break;
  } catch (e) {}
}
if (!source) {
  console.error('FAIL: 找不到用户脚本源');
  process.exit(1);
}
let pass = 0;
let fail = 0;
const ok = (cond, msg) => {
  if (cond) pass++;
  else {
    fail++;
    console.error('  FAIL: ' + msg);
  }
};

ok(/function parseXdexDateTime\(str\)/.test(source), '必须提供 parseXdexDateTime');
ok(/replace\(\/\\\(\[\^\)）\]\*\\\)\/g, ' '\)/.test(source), '解析失败时必须去掉括号段重试');
ok(
  /function getFriendlyTime\(machineReadableTime\) \{\s*\n\s*const date = parseXdexDateTime\(machineReadableTime\);/.test(source),
  'getFriendlyTime 必须使用 parseXdexDateTime'
);
ok(
  /const date = parseXdexDateTime\(timeStr\);\s*\n\s*if \(!date\) return;/.test(source),
  'formatDateStrOnPage 必须使用 parseXdexDateTime'
);
ok(
  /if \(!stripped \|\| stripped === str\) return null;/.test(source),
  '去掉括号后无变化时不得再次解析'
);

console.log('relative time: ' + pass + '/' + (pass + fail) + ' assertions ok');
if (fail) process.exit(1);
console.log('relative time contract ok');
