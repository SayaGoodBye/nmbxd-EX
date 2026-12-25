/* 富文本图片粘贴 → 自动附带 契约测试
 *
 * 场景：右键「复制图片」复制动图（GIF/APNG）时，剪贴板里只有
 *   `web image/gif`（Chrome 自定义格式）+ text/html + text/plain，
 *   paste 事件的 clipboardData.files / items 里拿不到文件，
 *   原有 `注册粘贴图片` 只读 files，因此不会把图作为附件。
 *
 * 本测试钉住新增的兜底路径：
 *   ① 只在「HTML 恰好一张 <img>、无可见文字、text/plain 为空或等于 URL」时回取
 *   ② 取回后按魔数定 MIME/扩展名，构造 File 写入 input[name=image] 并刷新预览
 *   ③ 非图片响应 / 超大文件 / 重复事件 不得误附带
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const src = fs.readFileSync(path.join(root, 'src/content/nmbxd-EX-for-edit.user.js'), 'utf8');

function assert(cond, msg) { if (!cond) throw new Error(msg); }

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

// 与 cookie-session-align-document.test.js 相同的提取器：配对参数括号后取函数体
function extractFn(name) {
  const anchor = 'function ' + name + '(';
  let start = src.indexOf(anchor);
  assert(start !== -1, name + ' 必须存在');
  if (src.slice(Math.max(0, start - 6), start) === 'async ') start -= 6;
  const parenOpen = src.indexOf('(', start);
  let pd = 0, parenClose = -1;
  for (let i = parenOpen; i < src.length; i++) {
    if (src[i] === '(') pd++;
    else if (src[i] === ')') { pd--; if (pd === 0) { parenClose = i; break; } }
  }
  assert(parenClose !== -1, name + ' 参数列表配对失败');
  const braceOpen = src.indexOf('{', parenClose);
  let depth = 0;
  for (let i = braceOpen; i < src.length; i++) {
    const c = src[i];
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return src.slice(start, i + 1); }
  }
  throw new Error('unbalanced ' + name);
}

const sources = {
  __xdexRichPasteImageUrl: extractFn('__xdexRichPasteImageUrl'),
  __xdexRichPasteFileName: extractFn('__xdexRichPasteFileName'),
  __xdexPasteImageInput: extractFn('__xdexPasteImageInput'),
  __xdexAttachPastedFile: extractFn('__xdexAttachPastedFile'),
  tryAttachImageFromRichClipboard: extractFn('tryAttachImageFromRichClipboard')
};

const GIF_URL = 'https://image.nmb.best/image/2022-06-20/62b053095a2e5.gif';
const GIF_BYTES = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00]);

function makeDt(html, plain) {
  return {
    getData(type) {
      if (type === 'text/html') return html;
      if (type === 'text/plain') return plain;
      return '';
    },
    files: { length: 0 },
    items: []
  };
}

function makeSandbox(overrides) {
  const calls = { fetch: 0, preview: 0, toast: [], dispatched: [], fetchUrls: [], prevent: 0 };
  class FakeFile {
    constructor(parts, name, opts) {
      this.name = name;
      this.type = (opts && opts.type) || '';
      this.size = (parts[0] && parts[0].size) || 0;
    }
  }
  class FakeDataTransfer {
    constructor() { this._files = []; this.items = { add: (f) => { this._files.push(f); } }; }
    get files() { return this._files; }
  }
  const fileInput = {
    files: null,
    dispatchEvent(ev) { calls.dispatched.push(ev && ev.type); return true; }
  };
  const base = {
    console: { log() {}, warn() {}, info() {} },
    Promise, URL, Date,
    File: FakeFile,
    DataTransfer: FakeDataTransfer,
    Event: class { constructor(type) { this.type = type; } },
    __xdexRichPasteToken: 0,
    XDEX_RICH_PASTE_MAX_BYTES: 20 * 1024 * 1024,
    document: { querySelector: () => (overrides && overrides.noInput ? null : fileInput) },
    updatePreviewImageFromFile: (f) => { calls.preview++; calls.previewFile = f; },
    toast: (msg) => { calls.toast.push(msg); },
    gmRequestBlob: async (url) => {
      calls.fetch++;
      calls.fetchUrls.push(url);
      return overrides && overrides.blob ? overrides.blob(url) : new Blob([GIF_BYTES], { type: 'text/html' });
    },
    fetchImageBlobByBrowser: async (url) => {
      calls.fetch++;
      calls.fetchUrls.push(url);
      return overrides && overrides.blob ? overrides.blob(url) : new Blob([GIF_BYTES], { type: 'text/html' });
    },
    detectImageMimeTypeFromMagic: async (blob) => (overrides && overrides.magic ? overrides.magic(blob) : 'image/gif')
  };
  const sandbox = Object.assign(base, overrides && overrides.globals);
  const ctx = vm.createContext(sandbox);
  Object.keys(sources).forEach((name) => {
    vm.runInContext(sources[name] + '\nthis.' + name + ' = ' + name + ';', ctx);
  });
  return { ctx, sandbox, calls, fileInput };
}

test('解析：单张 <img> + text/plain 等于 URL 才识别', () => {
  const { sandbox } = makeSandbox();
  assert(sandbox.__xdexRichPasteImageUrl(makeDt('<img src="' + GIF_URL + '">', GIF_URL)) === GIF_URL,
    'exact rich copy shape must be recognized');
  assert(sandbox.__xdexRichPasteImageUrl(makeDt('<meta charset="utf-8"><!--StartFragment--><img src="' + GIF_URL + '">', '')) === GIF_URL,
    'wrapper/comments from clipboard sanitizer must still be recognized');
  assert(sandbox.__xdexRichPasteImageUrl(makeDt('<img src="' + GIF_URL + '">', 'some other text')) === '',
    'differing plain text must NOT be treated as rich-image copy');
  assert(sandbox.__xdexRichPasteImageUrl(makeDt('<p>look</p><img src="' + GIF_URL + '">', GIF_URL)) === '',
    'html with visible text must NOT be treated as rich-image copy');
  assert(sandbox.__xdexRichPasteImageUrl(makeDt('<img src="a.gif"><img src="b.gif">', '')) === '',
    'multiple images must NOT be guessed');
  assert(sandbox.__xdexRichPasteImageUrl(makeDt('<img src="javascript:alert(1)">', '')) === '',
    'non-http(s) src must be rejected');
  const ampUrl = 'https://image.nmb.best/image/a.png?x=1&y=2';
  assert(sandbox.__xdexRichPasteImageUrl(makeDt('<img src="https://image.nmb.best/image/a.png?x=1&amp;y=2">', ampUrl)) === ampUrl,
    'escaped attribute value must be unescaped before comparing with text/plain');
});

test('文件名：扩展名以魔数为准（原扩展名不符时替换）', () => {
  const { sandbox } = makeSandbox();
  assert(sandbox.__xdexRichPasteFileName(GIF_URL, 'image/gif') === '62b053095a2e5.gif', 'keep matching ext');
  assert(sandbox.__xdexRichPasteFileName('https://image.nmb.best/a/weird.bin', 'image/png') === 'weird.png',
    'replace wrong ext with magic-derived one');
  assert(/^pasted-\d+\.gif$/.test(sandbox.__xdexRichPasteFileName('https://image.nmb.best/a/', 'image/gif')),
    'empty basename falls back to timestamped name');
});

test('★★ 富文本粘贴近 GIF → 作为 GIF 文件写入 input[name=image] 并刷新预览', async () => {
  const { sandbox, calls, fileInput } = makeSandbox();
  const e = { clipboardData: makeDt('<img src="' + GIF_URL + '">', GIF_URL), preventDefault() { calls.prevent++; } };
  const ok = await sandbox.tryAttachImageFromRichClipboard(e);
  assert(ok === true, 'must attach');
  assert(calls.prevent === 1, 'must preventDefault so the URL text is not pasted into the reply body');
  assert(calls.fetch === 1, 'must fetch the image once');
  assert(fileInput.files && fileInput.files.length === 1, 'file must be written into input');
  const f = fileInput.files[0];
  assert(f.type === 'image/gif', 'file MIME must come from magic bytes');
  assert(/\.gif$/.test(f.name), 'file name must use .gif');
  assert(calls.preview === 1, 'preview must be refreshed');
  assert(calls.dispatched.indexOf('input') >= 0 && calls.dispatched.indexOf('change') >= 0,
    'input/change must be dispatched for the site upload pipeline');
});

test('同一 paste 事件重复调用只取图一次（两个监听器共存）', async () => {
  const { sandbox, calls } = makeSandbox();
  const e = { clipboardData: makeDt('<img src="' + GIF_URL + '">', GIF_URL) };
  const [a, b] = await Promise.all([
    sandbox.tryAttachImageFromRichClipboard(e),
    sandbox.tryAttachImageFromRichClipboard(e)
  ]);
  assert(calls.fetch === 1, 'must not fetch twice for one paste event');
  assert(a === true && b === false, 'second call must be a no-op');
});

test('非图片响应不附带', async () => {
  const { sandbox, calls, fileInput } = makeSandbox({
    magic: async () => '',
    blob: async () => new Blob(['<html>not an image</html>'], { type: 'text/html' })
  });
  const ok = await sandbox.tryAttachImageFromRichClipboard({ clipboardData: makeDt('<img src="' + GIF_URL + '">', GIF_URL) });
  assert(ok === false, 'non-image response must not attach');
  assert(fileInput.files === null, 'must leave file input untouched');
  assert(calls.preview === 0, 'must not refresh preview');
});

test('超过 20MB 不附带并提示', async () => {
  const big = { size: 21 * 1024 * 1024, type: 'image/gif' };
  const { sandbox, calls, fileInput } = makeSandbox({ blob: async () => big });
  const ok = await sandbox.tryAttachImageFromRichClipboard({ clipboardData: makeDt('<img src="' + GIF_URL + '">', GIF_URL) });
  assert(ok === false, 'oversized image must not attach');
  assert(fileInput.files === null, 'must leave file input untouched');
  assert(calls.toast.length === 1 && /20MB/.test(calls.toast[0]), 'must tell the user why');
});

test('没有上传输入框时不取图、也不吞掉默认粘贴', async () => {
  const { sandbox, calls } = makeSandbox({ noInput: true });
  const e = { clipboardData: makeDt('<img src="' + GIF_URL + '">', GIF_URL), preventDefault() { calls.prevent++; } };
  const ok = await sandbox.tryAttachImageFromRichClipboard(e);
  assert(ok === false, 'must not attach without an upload input');
  assert(calls.fetch === 0, 'must not fetch the image when there is nowhere to attach it');
  assert(calls.prevent === 0, 'must NOT preventDefault when the paste is left to the browser');
});

test('多图/纯文本粘贴不得触发取图，也不阻断默认粘贴', async () => {
  const { sandbox, calls } = makeSandbox();
  await sandbox.tryAttachImageFromRichClipboard({ clipboardData: makeDt('<img src="a"><img src="b">', ''), preventDefault() { calls.prevent++; } });
  await sandbox.tryAttachImageFromRichClipboard({ clipboardData: makeDt('', GIF_URL), preventDefault() { calls.prevent++; } });
  assert(calls.fetch === 0, 'must not fetch for non-rich-image shapes');
  assert(calls.prevent === 0, 'must not swallow ordinary text paste');
});

test('两个粘贴入口都必须接入兜底', () => {
  const previewIdx = src.indexOf('function bindPasteImagePreviewOnce()');
  assert(previewIdx >= 0, 'bindPasteImagePreviewOnce must exist');
  const previewSeg = src.slice(previewIdx, previewIdx + 2600);
  assert(previewSeg.indexOf('tryAttachImageFromRichClipboard(e)') >= 0,
    'preview paste binder must fall back to rich-image attach when no file item');
  assert(previewSeg.indexOf('e.preventDefault()') >= 0,
    'preview paste binder must prevent the default text/link paste when attaching an image file');
  const uploadIdx = src.indexOf('function 注册粘贴图片()');
  assert(uploadIdx >= 0, '注册粘贴图片 must exist');
  const uploadSeg = src.slice(uploadIdx, uploadIdx + 1200);
  assert(uploadSeg.indexOf('tryAttachImageFromRichClipboard(e)') >= 0,
    'image upload paste binder must fall back to rich-image attach when files is empty');
  assert(uploadSeg.indexOf('e.preventDefault()') >= 0,
    'image upload paste binder must prevent the default text/link paste when attaching a clipboard file');
});

let pass = 0, fail = 0;
(async () => {
  for (const [name, fn] of tests) {
    try { await fn(); console.log('  ok  ' + name); pass++; }
    catch (e) { console.log('  FAIL ' + name + '\n       ' + e.message); fail++; }
  }
  console.log('\n' + pass + '/' + (pass + fail) + ' passed');
  if (fail) process.exit(1);
  console.log('paste rich image upload contract ok');
})();
