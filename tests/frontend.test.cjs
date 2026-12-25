const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {JSDOM} = require('jsdom');

const html = readFileSync('app/static/index.html', 'utf8');
const code = readFileSync('app/static/app.js', 'utf8');
const metrics = JSON.parse(readFileSync('artifacts/metrics.json', 'utf8'));
const classes = metrics.multiclass.class_names.map((code) => ({code, name: `Tên ${code}`, english: `Name ${code}`}));
const metadata = {
  ready: true, metrics, classes,
  versions: {torch: '2.16.0', 'scikit-learn': '1.6.1'},
  has_probabilities: false,
  binary_interpretation_verified: false,
  binary_warning: 'Nhãn binary trong gói cũ khác notebook.',
};
const result = {
  prediction: {class_id: 4, code: 'nv', name: 'Nốt ruồi tế bào hắc tố', english: 'Melanocytic nevus'},
  scores: classes.map((item, index) => ({...item, class_id: index, score: 6.1 - index})),
  binary: {class_id: 0, label: null, interpretation_verified: false, decision_score: -1.2},
  score_type: 'svm_decision_function', has_probabilities: false,
  elapsed_ms: 350, image: {width: 320, height: 256},
};

async function until(condition) {
  for (let i = 0; i < 100; i++) {
    if (condition()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.fail('Timed out waiting for DOM state');
}

function setup({model = metadata, predict = result, unavailable = false, pending, basePath = '/'} = {}) {
  const dom = new JSDOM(html, {url: `http://127.0.0.1:8000${basePath}`, runScripts: 'outside-only', pretendToBeVisual: true});
  const window = dom.window;
  const document = window.document;
  const requests = [];
  const revoked = [];
  let urlID = 0;
  let offline = unavailable;
  window.URL.createObjectURL = () => `blob:test-${++urlID}`;
  window.URL.revokeObjectURL = (url) => revoked.push(url);
  window.Image = class { naturalWidth = 320; naturalHeight = 256; async decode() {} };
  window.Element.prototype.scrollIntoView = () => {};
  window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  window.HTMLDialogElement.prototype.close = function () { this.open = false; };
  window.AbortSignal.timeout = () => new window.AbortController().signal;
  window.fetch = async (url, options) => {
    requests.push({url, options});
    if (offline) throw new Error('Máy chủ đang tắt');
    if (url === `${basePath}api/model`) return new Response(JSON.stringify(model));
    if (pending) await pending;
    if (predict instanceof Error) return new Response(JSON.stringify({detail: predict.message}), {status: 503});
    return new Response(JSON.stringify(predict));
  };
  window.eval(code);
  const get = (id) => document.getElementById(id);
  async function choose({name = 'lesion.png', type = 'image/png', size = 20} = {}) {
    const file = new window.File([new Uint8Array(size)], name, {type});
    Object.defineProperty(get('file-input'), 'files', {value: [file], configurable: true});
    get('file-input').dispatchEvent(new window.Event('change'));
    await new Promise((resolve) => setImmediate(resolve));
    return file;
  }
  return {dom, window, document, get, choose, requests, revoked, setOffline: (value) => { offline = value; }};
}

test('metadata and predictions work when hosted below a path prefix', async (t) => {
  const ui = setup({basePath: '/dermalens/'}); t.after(() => ui.dom.window.close());
  await until(() => ui.get('connection-status').classList.contains('online'));
  await ui.choose();
  ui.get('analyze-button').click();
  await until(() => !ui.get('result-content').hidden);
  assert.ok(ui.requests.some((r) => r.url === '/dermalens/api/model'));
  assert.ok(ui.requests.some((r) => r.url === '/dermalens/api/predict'));
});

test('initial interface loads metadata and blocks unverified B/M interpretation', async (t) => {
  const ui = setup(); t.after(() => ui.dom.window.close());
  await until(() => ui.get('connection-status').classList.contains('online'));
  assert.equal(ui.get('analyze-button').disabled, true);
  assert.equal(ui.document.querySelector('[value="binary"]').disabled, true);
  assert.match(ui.get('accuracy-value').textContent, /72,6%/);
  assert.match(ui.get('model-content').textContent, /Nhãn binary/);
  assert.equal(ui.document.querySelectorAll('.class-table tbody tr').length, 7);
});

test('select, analyze, display seven real response scores and add session history', async (t) => {
  const ui = setup(); t.after(() => ui.dom.window.close());
  await until(() => ui.get('connection-status').classList.contains('online'));
  await ui.choose();
  assert.equal(ui.get('image-preview').hidden, false);
  assert.equal(ui.get('dropzone').hidden, true);
  assert.equal(ui.get('analyze-button').disabled, false);
  ui.get('analyze-button').click();
  await until(() => !ui.get('result-content').hidden);
  assert.match(ui.get('result-content').textContent, /Nốt ruồi tế bào hắc tố/);
  assert.equal(ui.document.querySelectorAll('.score-row').length, 7);
  assert.match(ui.get('result-content').textContent, /không phải xác suất/);
  assert.equal(ui.get('history-count').textContent, '1');
  assert.equal(ui.requests.filter((r) => r.url === '/api/predict').length, 1);
  assert.equal(ui.get('result-card').getAttribute('aria-busy'), 'false');
  ui.get('remove-image').click();
  assert.equal(ui.get('image-preview').hidden, true);
  assert.equal(ui.get('analyze-button').disabled, true);
  assert.equal(ui.revoked.length, 1);
});

test('invalid formats, empty files, and oversized files never reach prediction API', async (t) => {
  const ui = setup(); t.after(() => ui.dom.window.close());
  await until(() => ui.get('connection-status').classList.contains('online'));
  await ui.choose({type: 'text/plain'});
  assert.match(ui.get('file-error').textContent, /JPG, PNG hoặc WebP/);
  await ui.choose({size: 0});
  assert.match(ui.get('file-error').textContent, /trống/);
  await ui.choose({size: 10 * 1024 * 1024 + 1});
  assert.match(ui.get('file-error').textContent, /quá lớn/);
  assert.equal(ui.get('analyze-button').disabled, true);
  assert.equal(ui.requests.filter((r) => r.url === '/api/predict').length, 0);
});

test('server errors recover the controls without adding false history', async (t) => {
  const ui = setup({predict: new Error('Model chưa sẵn sàng.')}); t.after(() => ui.dom.window.close());
  await until(() => ui.get('connection-status').classList.contains('online'));
  await ui.choose();
  ui.get('analyze-button').click();
  await until(() => !ui.get('file-error').hidden);
  assert.match(ui.get('file-error').textContent, /Model chưa sẵn sàng/);
  assert.equal(ui.get('analyze-button').disabled, false);
  assert.equal(ui.get('history-count').textContent, '0');
  assert.equal(ui.get('preview-scan').hidden, true);
  assert.equal(ui.get('result-empty').hidden, false);
});

test('a pending analysis disables duplicate submissions and image changes', async (t) => {
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  const ui = setup({pending}); t.after(() => ui.dom.window.close());
  await until(() => ui.get('connection-status').classList.contains('online'));
  await ui.choose();
  ui.get('analyze-button').click();
  ui.get('analyze-button').click();
  assert.equal(ui.get('file-input').disabled, true);
  assert.equal(ui.get('remove-image').disabled, true);
  assert.equal(ui.get('analysis-mode').disabled, true);
  assert.equal(ui.get('result-loading').hidden, false);
  release();
  await until(() => !ui.get('result-content').hidden);
  assert.equal(ui.requests.filter((r) => r.url === '/api/predict').length, 1);
  assert.equal(ui.get('file-input').disabled, false);
});

test('history restores a result without pairing it with a different image and clears on reload', async (t) => {
  const ui = setup(); t.after(() => ui.dom.window.close());
  await until(() => ui.get('connection-status').classList.contains('online'));
  await ui.choose(); ui.get('analyze-button').click();
  await until(() => ui.get('history-count').textContent === '1');
  await ui.choose({name: 'another.png'});
  ui.document.querySelector('[data-view-result="0"]').click();
  assert.equal(ui.get('image-preview').hidden, true);
  assert.match(ui.get('result-content').textContent, /lesion\.png/);
  assert.equal(ui.get('result-content').hidden, false);
  assert.equal(ui.window.localStorage.length, 0);
  ui.get('clear-history').click();
  assert.equal(ui.get('history-count').textContent, '0');
  assert.match(ui.get('history-content').textContent, /Chưa có phân tích/);
});

test('uploaded filenames remain text when rendered in results and history', async (t) => {
  const ui = setup(); t.after(() => ui.dom.window.close());
  await until(() => ui.get('connection-status').classList.contains('online'));
  const name = '<img src=x onerror="alert(1)">.png';
  await ui.choose({name}); ui.get('analyze-button').click();
  await until(() => ui.get('history-count').textContent === '1');
  assert.match(ui.get('result-content').textContent, /<img src=x/);
  assert.equal(ui.get('result-content').querySelector('img'), null);
  assert.equal(ui.get('history-content').querySelector('img'), null);
});

test('unavailable model can reconnect using retry', async (t) => {
  const ui = setup({unavailable: true}); t.after(() => ui.dom.window.close());
  await until(() => !ui.get('load-error').hidden);
  assert.equal(ui.get('analyze-button').disabled, true);
  ui.setOffline(false);
  ui.get('load-error').querySelector('button').click();
  await until(() => ui.get('connection-status').classList.contains('online'));
  assert.equal(ui.get('load-error').hidden, true);
});

test('navigation, mobile menu, and guide controls update accessible state', async (t) => {
  const ui = setup(); t.after(() => ui.dom.window.close());
  await until(() => ui.get('connection-status').classList.contains('online'));
  ui.window.location.hash = 'model';
  ui.window.dispatchEvent(new ui.window.HashChangeEvent('hashchange'));
  assert.equal(ui.get('page-model').hidden, false);
  assert.equal(ui.get('page-analysis').hidden, true);
  assert.equal(ui.document.querySelector('[data-page="model"]').getAttribute('aria-current'), 'page');
  ui.get('menu-button').click();
  assert.equal(ui.get('menu-button').getAttribute('aria-expanded'), 'true');
  ui.get('sidebar-shade').click();
  assert.equal(ui.get('menu-button').getAttribute('aria-expanded'), 'false');
  ui.document.querySelector('[data-open-guide]').click();
  assert.equal(ui.get('guide-dialog').open, true);
  ui.get('guide-done').click();
  assert.equal(ui.get('guide-dialog').open, false);
});
