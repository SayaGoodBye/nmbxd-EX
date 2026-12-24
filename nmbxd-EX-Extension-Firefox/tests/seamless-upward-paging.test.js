// 串内向上无缝翻页契约测试
// 约束：仅串内页；顶部哨兵绑回复流顶部（OP 之后）；插入顺序“页码栏在回复之上”；
//       滚动锚定补偿；地址栏用 replaceState 跟随最上页并写最近查看页；到第 1 页停止。
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'src/content/nmbxd-EX-for-edit.user.js'), 'utf8');

let passed = 0;
function ok(cond, msg) {
  if (!cond) throw new Error('FAIL: ' + msg);
  passed += 1;
}

// 括号/字符串/注释感知的函数体提取
function skipQuoted(src, from, q) {
  for (let i = from + 1; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === '\\') { i += 1; continue; }
    if (ch === q) return i;
  }
  return src.length;
}
function regexAllowed(src, k) {
  let p = k - 1;
  while (p >= 0 && /\s/.test(src[p])) p -= 1;
  if (p < 0) return true;
  return ['=', '(', ',', ':', '?', '&', '|', '!', '[', '{', ';'].indexOf(src[p]) !== -1 ||
    /return$/.test(src.slice(Math.max(0, p - 6), p + 1));
}
function scanBalanced(src, open) {
  const opener = src[open];
  const closer = opener === '(' ? ')' : opener === '{' ? '}' : ']';
  let depth = 0;
  for (let k = open; k < src.length; k += 1) {
    const ch = src[k];
    const next = src[k + 1];
    if (ch === '/' && next === '/') { k = src.indexOf('\n', k); if (k === -1) return -1; continue; }
    if (ch === '/' && next === '*') { k = src.indexOf('*/', k); if (k === -1) return -1; continue; }
    if (ch === '"' || ch === "'" || ch === '`' || (ch === '/' && regexAllowed(src, k))) { k = skipQuoted(src, k, ch); continue; }
    if (ch === opener) depth += 1;
    else if (ch === closer) { depth -= 1; if (depth === 0) return k; }
  }
  return -1;
}
function fnBody(name) {
  const start = source.indexOf('function ' + name);
  ok(start !== -1, name + ' 必须存在');
  const closeParen = scanBalanced(source, source.indexOf('(', start));
  const bodyStart = source.indexOf('{', closeParen + 1);
  const bodyEnd = scanBalanced(source, bodyStart);
  return source.slice(start, bodyEnd + 1);
}

// 1. 设置项：默认关闭，且有面板入口
ok(/enableUpwardSeamlessPaging:\s*false/.test(source), '向上翻页默认关闭');
ok(!source.includes('enableAutoUpwardSeamlessPaging'), '不得保留自动向上开关与配置项');
ok(source.includes('id="sp_enableUpwardSeamlessPaging"'), '面板必须有向上翻页开关');
ok(!source.includes('sp_enableAutoUpwardSeamlessPaging'), '面板不得再有自动向上开关');
ok((source.match(/'enableUpwardSeamlessPaging',/g) || []).length >= 2, '两个设置键清单都要登记向上翻页');
ok(/sp_enableSeamlessPaging[^\n]*sp_enableAutoSeamlessPaging[^\n]*sp_enableUpwardSeamlessPaging/.test(source), '向上翻页必须与无缝翻页/自动翻页同处一行');
ok(/sp_enableUpwardSeamlessPaging:\s*'/.test(source), '设置说明必须有向上翻页条目');

// 2. 容器：必须同时暴露 firstReplies（向上插入点）
const container = fnBody('getRootRepliesContainer');
ok(/firstReplies:\s*replies\[0\]/.test(container), 'getRootRepliesContainer 必须返回 firstReplies');
ok(/lastReplies:\s*replies\[replies\.length - 1\]/.test(container), 'lastReplies 行为不得改变');

// 3. 顶部哨兵：独立 id，放在第一个回复区之前
const placeTop = fnBody('ensureTopSentinelPlaced');
ok(placeTop.includes('getUpwardTopAnchor'), '顶部哨兵必须用流顶部锚点（含已加载页码栏）');
ok(/insertBefore\(topSentinel,\s*anchor\)/.test(placeTop), '顶部哨兵必须插在流顶部之前');
ok(/function getUpwardTopAnchor/.test(source), '必须提供流顶部锚点解析');
ok(/TOP_SENTINEL_ID = 'hld_auto_page_sentinel_top'/.test(source), '顶部哨兵必须用独立 id');
ok(/topSentinel\.style\.pointerEvents = 'none'/.test(fnBody('ensureTopSentinelNode')), '顶部哨兵不得拦截鼠标');

// 4. loadPrev：串内限定 + 页码递减 + 插入顺序 + 滚动锚定
const prev = fnBody('loadPrev');
ok(/upwardTopAnchor = pagClone/.test(prev), '加载后必须把向上页码栏记为新的流顶部');
ok(/firstReplies\.setAttribute\('data-cloned-page'/.test(prev), '原生回复区需补当前页标记');
ok(/if \(!isThreadPage\) return;/.test(prev), '向上加载只在串内页生效');
ok(/firstLoadedPage - 1/.test(prev), '向上加载页码必须是 firstLoadedPage - 1');
ok(/if \(loadedPages\.has\(prevPageNum\)\) return;/.test(prev), '必须防重复加载同一页');
ok(/insertBefore\(repliesClone,\s*nativeBar \|\| anchor\)/.test(prev), '回复区必须插在锚点之前');
ok(/insertBefore\(pagClone,\s*repliesClone\)/.test(prev), '页码栏必须插在回复区之前（条在回复上方）');
ok(prev.indexOf('insertBefore(repliesClone, nativeBar || anchor)') < prev.indexOf('insertBefore(pagClone, repliesClone)'), '先插回复区再插页码栏');
// 原生页本身没有上方页码栏，首次向上加载必须补一条，否则该页交界处无分隔
ok(/getSeamlessBottomPagination\(\)/.test(prev), '必须用底部页码栏克隆原生页页码栏');
ok(/insertBefore\(nativeBar,\s*anchor\)/.test(prev), '原生页页码栏必须插在原生回复区之前');
ok(/setAttribute\('data-cloned-page', String\(firstLoadedPage\)\)/.test(prev), '原生页页码栏需标记原生页码');
// 浏览器滚动锚定会与手动补偿叠加：插入期间必须关闭，并在补偿后恢复
ok(/trackEl/.test(prev), '补偿基准取插入点之后的元素');
ok(!/overflowAnchor = 'none'/.test(prev), '不再关闭原生锚定，后续撑高交给浏览器');
ok(/applyAnchor/.test(prev), '需有基于插入点之后元素的补偿函数');
ok(/data-threads-id/.test(prev), '补偿基准按回复号查找，容器重建后仍有效');
ok(/trackId/.test(prev), '补偿基准必须记录回复号');
ok(!/anchorTimer/.test(prev), '不得保留定时器循环补正');
ok(!/setTimeout\(applyAnchor/.test(prev), '补偿只做一次，不得留定时器把用户拉回');
ok(!/upTimerIds/.test(prev), '补偿只做一次，不得留下定时器把用户拉回');
ok(/fallbackOffset/.test(prev), '需保存插入前的视口偏移作为基线');
ok(/getBoundingClientRect\(\)\.top/.test(prev), '必须记录锚点位置');
ok(/window\.scrollTo\(0, target\)/.test(prev), '按绝对目标位置滚动');
ok(/history\.replaceState\(null, '', prevUrl\)/.test(prev), '向上加载需用 replaceState 同步地址栏');
ok(!/history\.pushState/.test(prev), '向上加载不得 pushState 堆叠历史');
ok(/allowPageBack: true/.test(prev), '向上加载需允许最近查看页回退');
ok(/allowPageBack/.test(source) && /maxVisitedPage/.test(source), '回退只影响最近查看页，最远页保持单调');
ok(prev.includes('data-cloned-page'), '向上克隆必须带 data-cloned-page');
ok(prev.includes('rebuildPaginationPages'), '页码栏必须在插入前重建');
ok(prev.includes("setAttribute('hld-auto-page', 'ok')"), '向上页码栏需打自动页标记');

// 5. 严禁项：不改 URL、不写浏览历史、不动底部条、不做向下末页判定
ok(!prev.includes('history.pushState'), '向上加载不得改写 URL');
ok(prev.includes("reason: 'seamless-page-up'"), '向上加载需以独立 reason 写最近查看页');
ok(!prev.includes('prepareAndSyncBottomPagination'), '向上加载不得动底部分页条');
ok(!prev.includes('checkPaginationState'), '向上加载不得复用向下的末页判定');

// 6. 到第一页停止
ok(/firstLoadedPage <= 1/.test(prev), '到第 1 页必须停止');
ok(/firstLoadedPage = prevPageNum/.test(prev), '加载后必须更新 firstLoadedPage');

// 7. 仅手动触发：不得存在任何自动向上路径
const wheel = fnBody('onWheel');
ok(!/loadPrev/.test(wheel), '滚轮不得触发向上加载');
ok(!source.includes('bindUpwardAutoLoad'), '不得保留自动向上观察器');
ok(!/topSentinelVisible|armedPrev|UPWARD_INTENT_PX/.test(source), '不得保留自动向上的状态与阈值');

// 8. 页首页码栏隐藏：只隐藏被认领的标题条
const hideFn = fnBody('hideUpwardTitlePagination');
ok(hideFn.includes('[data-xdex-title-clone="1"]'), '隐藏页首页码栏必须只针对标题页码栏');
ok(hideFn.includes("display = 'none'"), '隐藏方式为 display:none');

// 9. 标题页码栏不得被无缝克隆再造一条
const earlyDup = fnBody('tryEnablePaginationDuplicationEarly');
ok(/document\.querySelector\('ul\.uk-pagination\[data-xdex-title-clone="1"\]'\)/.test(earlyDup), '早期页码栏增强必须检查文档级已有标题栏');

// 10. 按钮：复用工厂 + 向上方向 + 不吸顶 + 第 1 页隐藏
const placeBtn = fnBody('placeUpwardButton');
ok(placeBtn.includes('createSeamlessLoadMoreButton'), '必须复用现有加载按钮工厂');
ok(placeBtn.includes("direction: 'prev'"), '按钮方向必须是向上');
ok(!placeBtn.includes('sticky'), '顶部按钮不得吸顶（会遮挡串首图像）');
ok(placeBtn.includes("cfg.enableUpwardSeamlessPaging"), '按钮受向上开关控制');
const updateBtn = fnBody('updateUpwardButton');
ok(/firstLoadedPage <= 1/.test(updateBtn), '第 1 页必须隐藏按钮');
const factory = fnBody('createSeamlessLoadMoreButton');
ok(factory.includes('opts.label'), '按钮文案必须可参数化');
ok(!/rgb\(250, 250, 250\)/.test(factory), '按钮不得再写死浅色底（深色模式会变白块）');
ok(/rgba\(127, 127, 127/.test(factory), '按钮需用中性半透明色自适应主题');
ok(!/opts\.sticky/.test(factory), '不得保留吸顶样式分支');

// 11. 对外接口与启动分支
ok(/loadPrev: function\(\)/.test(source), 'window.SeamlessPaging 需暴露 loadPrev');
ok(/if \(isThreadPage && cfg\.enableUpwardSeamlessPaging\) \{/.test(source), '启动分支必须限定串内页');
ok(!source.includes('bindUpwardAutoLoad();'), '启动时不得绑定自动向上观察器');
// 12. 开关即时生效：按钮增删 + 页首页码栏隐藏/恢复 + 跨页同步
ok(/id="sp_enableUpwardSeamlessPaging"[^>]*><label for="sp_enableUpwardSeamlessPaging"> 向上<\/label>/.test(source), '向上开关文案为「向上」');
ok(source.includes('<label for="sp_enableAutoSeamlessPaging"> 自动</label>'), '自动翻页文案为「自动」');
const setterStart = source.indexOf('setUpwardEnabled: function');
ok(setterStart !== -1, '需暴露即时开关接口');
const setter = source.slice(setterStart, scanBalanced(source, source.indexOf('{', setterStart)) + 1);
ok(!setter.includes('hideUpwardTitlePagination()'), '开启时不得立即隐藏页首页码栏（此时还没有替代栏）');
ok(setter.indexOf('syncMirroredTitleBar()') !== -1, '关闭时复用页首栏镜像函数');
ok(/else \{\s*showUpwardTitlePagination\(\);/.test(setter), '未加载过上一页时关闭需恢复页首页码栏');
ok(!/querySelectorAll\('\[data-xdex-upward\]'\)\.forEach/.test(setter), '关闭不得删除已加载内容');
ok(source.indexOf('function syncMirroredTitleBar()') !== -1, '必须有页首栏镜像函数');
ok(source.indexOf('urlBehindLastPage') !== -1 && source.indexOf('Number(urlPageForF5) < Number(domLastForF5)') !== -1 && source.indexOf('if (!isSeamlessThreadLastPage() || urlBehindLastPage)') !== -1, 'F5 接管需地址栏页不落后于末页');
ok(source.indexOf('if (cfg.enableUpwardSeamlessPaging) hideUpwardTitlePagination(); else syncMirroredTitleBar();') !== -1, '向下加载后需同步页首栏');
ok(setter.includes('removeChild(btn)'), '关闭时移除按钮');
ok(setter.includes('topSentinel = null'), '关闭时移除顶部哨兵');
ok(/function showUpwardTitlePagination/.test(source), '必须有页码栏恢复函数');
ok(/\$\('#sp_enableUpwardSeamlessPaging'\)\.off\('change\.xdexImmediateToggle'\)/.test(source), '面板开关需绑定即时生效回调');
ok(source.includes('setUpwardEnabled(!!nextUp)'), '远端设置变更需同步到本页');

console.log(`seamless upward paging: ${passed} assertions ok`);
console.log('seamless upward paging contract ok');