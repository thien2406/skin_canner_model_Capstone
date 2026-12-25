'use strict';

const $ = (id) => document.getElementById(id);
const appPath = (path) => new URL(path, window.location.href).pathname;
const icons = (name, cls = '') => `<svg class="icon ${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const escapeHTML = (value) => String(value).replace(/[&<>"']/g, (char) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[char]));
const formatNumber = (value, digits = 2) => Number(value).toLocaleString('vi-VN', {minimumFractionDigits: digits, maximumFractionDigits: digits});
const state = {file: null, objectURL: null, model: null, connected: false, busy: false, result: null, history: [], page: 'analysis'};
let toastTimeout;
let modelRetryTimeout;

function toast(message) {
  $('toast').textContent = message;
  $('toast').hidden = false;
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => { $('toast').hidden = true; }, 3500);
}

function closeMenu() {
  $('sidebar').classList.remove('open');
  $('sidebar-shade').classList.remove('open');
  $('menu-button').setAttribute('aria-expanded', 'false');
}

function navigate() {
  const hash = location.hash.slice(1);
  const page = ['analysis', 'history', 'model'].includes(hash) ? hash : 'analysis';
  state.page = page;
  ['analysis', 'history', 'model'].forEach((key) => { $(`page-${key}`).hidden = key !== page; });
  document.querySelectorAll('[data-page]').forEach((link) => {
    const active = link.dataset.page === page;
    link.classList.toggle('active', active);
    if (active) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  $('breadcrumb-page').textContent = {analysis: 'Phân tích hình ảnh', history: 'Lịch sử phiên', model: 'Thông tin mô hình'}[page];
  document.title = `DermaLens — ${$('breadcrumb-page').textContent}`;
  closeMenu();
}

function updateButton() {
  $('analyze-button').disabled = !state.file || !state.model?.ready || !state.connected || state.busy;
  $('analyze-button').querySelector('span').textContent = state.busy ? 'Đang phân tích…' : 'Phân tích hình ảnh';
  ['file-input', 'remove-image', 'change-image', 'analysis-mode', 'dropzone'].forEach((id) => { $(id).disabled = state.busy; });
}

function setConnection(ready) {
  state.connected = ready;
  $('connection-status').className = `connection-pill ${ready ? 'online' : 'offline'}`;
  $('connection-status').replaceChildren();
  const dot = document.createElement('span');
  dot.className = 'status-dot';
  $('connection-status').append(dot, document.createTextNode(ready ? 'Mô hình sẵn sàng' : 'Mô hình chưa sẵn sàng'));
  updateButton();
}

async function loadModel() {
  clearTimeout(modelRetryTimeout);
  try {
    const response = await fetch(appPath('api/model'), {cache: 'no-store', signal: AbortSignal.timeout(15000)});
    if (!response.ok) throw new Error('Không lấy được thông tin model.');
    state.model = await response.json();
    setConnection(Boolean(state.model.ready));
    if (!state.model.ready && !state.model.error) {
      $('load-error').textContent = 'Mô hình đang khởi động, vui lòng chờ…';
      $('load-error').hidden = false;
      modelRetryTimeout = setTimeout(loadModel, 3000);
      return;
    }
    if (!state.model.ready) throw new Error(state.model.error || 'Model chưa được nạp. Hãy kiểm tra thư mục artifacts và môi trường Python.');
    $('load-error').hidden = true;
    $('accuracy-value').innerHTML = `${formatNumber(state.model.metrics.multiclass.accuracy * 100, 1)}%<small> accuracy</small>`;
    $('accuracy-description').textContent = `Đánh giá 7 lớp trên ${formatNumber(state.model.metrics.multiclass.sample_count, 0)} ảnh. Không phải độ tin cậy của từng ảnh.`;
    const binaryOption = $('analysis-mode').querySelector('[value="binary"]');
    binaryOption.disabled = !state.model.binary_interpretation_verified;
    binaryOption.textContent = state.model.binary_interpretation_verified ? 'Phân loại B / M' : 'B / M · cần gói model mới';
    $('analysis-mode').title = state.model.binary_interpretation_verified ? 'Chọn chế độ phân tích' : 'Nhãn nhị phân của ZIP và notebook khác nhau. Xem Thông tin mô hình.';
    renderModel();
  } catch (error) {
    setConnection(false);
    $('load-error').hidden = false;
    $('load-error').replaceChildren(document.createTextNode(`Chưa thể kết nối mô hình. ${error.message} `));
    const retry = document.createElement('button');
    retry.className = 'text-button';
    retry.textContent = 'Thử lại';
    retry.addEventListener('click', loadModel);
    $('load-error').append(retry);
    $('model-content').innerHTML = `<div class="notice error-notice">${escapeHTML(error.message)}</div>`;
  }
}

function resetResult() {
  state.result = null;
  $('result-empty').hidden = false;
  $('result-loading').hidden = true;
  $('result-content').hidden = true;
  $('result-status').textContent = state.file ? 'Sẵn sàng phân tích' : 'Chờ hình ảnh';
  $('result-status').className = 'small-tag';
  $('step-analyze').classList.remove('current');
  $('step-result').classList.remove('current');
}

function clearFile({keepResult = false} = {}) {
  if (state.busy) return;
  if (state.objectURL) URL.revokeObjectURL(state.objectURL);
  state.objectURL = null;
  state.file = null;
  $('file-input').value = '';
  $('preview-image').removeAttribute('src');
  $('image-preview').hidden = true;
  $('file-info').hidden = true;
  $('dropzone').hidden = false;
  $('file-error').hidden = true;
  if (!keepResult) resetResult();
  updateButton();
}

async function selectFile(file) {
  if (!file || state.busy) return;
  $('file-error').hidden = true;
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
    $('file-error').textContent = 'Hãy chọn ảnh JPG, PNG hoặc WebP.';
    $('file-error').hidden = false;
    return;
  }
  if (file.size > 10 * 1024 * 1024 || file.size === 0) {
    $('file-error').textContent = file.size === 0 ? 'Tệp ảnh đang trống. Hãy chọn ảnh khác.' : 'Ảnh quá lớn. Hãy chọn tệp không quá 10 MB.';
    $('file-error').hidden = false;
    return;
  }
  const objectURL = URL.createObjectURL(file);
  const image = new Image();
  image.src = objectURL;
  try {
    await image.decode();
    if (Math.min(image.naturalWidth, image.naturalHeight) < 32) throw new Error('Ảnh cần có mỗi chiều ít nhất 32 px.');
    if (image.naturalWidth * image.naturalHeight > 20000000) throw new Error('Ảnh vượt quá 20 triệu điểm ảnh. Hãy giảm kích thước trước khi tải lên.');
    clearFile();
    state.file = file;
    state.objectURL = objectURL;
    $('preview-image').src = objectURL;
    $('file-name').textContent = file.name;
    $('file-size').textContent = `${formatNumber(file.size / 1024, 0)} KB · ${image.naturalWidth} × ${image.naturalHeight} px`;
    $('image-preview').hidden = false;
    $('file-info').hidden = false;
    $('dropzone').hidden = true;
    resetResult();
    updateButton();
  } catch (error) {
    URL.revokeObjectURL(objectURL);
    $('file-error').textContent = error.message.startsWith('Ảnh') ? error.message : 'Không đọc được ảnh. Hãy chọn một tệp ảnh hợp lệ.';
    $('file-error').hidden = false;
  }
}

function downloadResult(result) {
  const blob = new Blob([JSON.stringify(result, null, 2)], {type: 'application/json'});
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `dermalens-${result.prediction.code}-${new Date(result.analyzed_at).getTime()}.json`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast('Đã xuất báo cáo JSON. Báo cáo không chứa ảnh.');
}

function renderResult(result) {
  state.result = result;
  const mode = result.analysis_mode || 'multiclass';
  const binaryMode = mode === 'binary' && result.binary.interpretation_verified;
  const max = Math.max(...result.scores.map((item) => item.score));
  const min = Math.min(0, ...result.scores.map((item) => item.score));
  const range = max - min || 1;
  const scoresHTML = result.scores.map((item) => `<div class="score-row ${item.code === result.prediction.code ? 'predicted' : ''}"><div class="score-row-header"><span>${escapeHTML(item.code.toUpperCase())} <span aria-hidden="true">·</span> ${escapeHTML(item.name)}</span><span class="score-number">${formatNumber(item.score)}</span></div><div class="score-track" aria-hidden="true"><div class="score-fill" style="width:${Math.max(2, Math.min(100, (item.score - min) / range * 100))}%"></div></div></div>`).join('');
  const label = binaryMode ? (result.binary.label === 'B' ? 'Nhóm lành tính (B)' : 'Nhóm ác tính / tiền ung thư (M)') : result.prediction.name;
  const english = binaryMode ? `Mã lớp: ${result.binary.class_id} · Nhãn theo metadata của gói model` : result.prediction.english;
  const code = binaryMode ? result.binary.label : result.prediction.code.toUpperCase();
  $('result-content').innerHTML = `<div class="prediction-box"><div class="prediction-top"><span>NHÃN MÔ HÌNH DỰ ĐOÁN</span><span class="prediction-code">${escapeHTML(code)}</span></div><h3>${escapeHTML(label)}</h3><p>${escapeHTML(english)}</p></div>
    <div class="score-heading"><strong>${binaryMode ? 'Điểm quyết định nhị phân' : 'Điểm phân loại theo nhóm'}</strong><span>SVM SCORE</span></div>
    ${binaryMode ? `<div class="prediction-box"><p>Điểm quyết định: <strong>${formatNumber(result.binary.decision_score, 4)}</strong></p></div>` : scoresHTML}
    <p class="score-explanation">Điểm SVM không phải xác suất mắc bệnh. ${binaryMode ? 'Điểm dương hướng về lớp 1, điểm âm hướng về lớp 0.' : 'Thanh biểu diễn mức điểm tương đối giữa các lớp trong ảnh này; nhãn dự đoán lấy trực tiếp từ SVM.'}</p>
    ${!result.binary.interpretation_verified ? '<div class="result-binary-note">Đang dùng kết quả 7 lớp. Nhãn nhị phân trong ZIP khác notebook mới; cần xuất lại model để diễn giải B/M.</div>' : ''}
    <div class="result-actions"><span class="elapsed-label">${icons('bolt')}${formatNumber(result.elapsed_ms / 1000, 2)} giây · ${result.image.width} × ${result.image.height} px</span><button id="download-result" class="text-button">${icons('download')}Xuất kết quả</button></div><p class="score-explanation">Ảnh: ${escapeHTML(result.filename || 'Không có tên')} · ${escapeHTML(new Date(result.analyzed_at).toLocaleString('vi-VN'))}</p>`;
  $('download-result').addEventListener('click', () => downloadResult(result));
  $('result-content').hidden = false;
  $('result-empty').hidden = true;
  $('result-loading').hidden = true;
  $('result-status').textContent = 'Đã phân tích';
  $('result-status').className = 'small-tag complete';
  $('step-analyze').classList.add('current');
  $('step-result').classList.add('current');
}

async function analyze() {
  if (!state.file || state.busy) return;
  state.busy = true;
  const file = state.file;
  const mode = $('analysis-mode').value;
  updateButton();
  $('file-error').hidden = true;
  $('result-empty').hidden = true;
  $('result-content').hidden = true;
  $('result-loading').hidden = false;
  $('preview-scan').hidden = false;
  $('result-card').setAttribute('aria-busy', 'true');
  $('result-status').textContent = 'Đang phân tích';
  $('result-status').className = 'small-tag';
  $('step-analyze').classList.add('current');
  $('step-result').classList.remove('current');
  const data = new FormData();
  data.append('file', file);
  try {
    const response = await fetch(appPath('api/predict'), {method: 'POST', body: data, signal: AbortSignal.timeout(60000)});
    const result = await response.json();
    if (!response.ok) throw new Error(typeof result.detail === 'string' ? result.detail : 'Không thể phân tích ảnh. Hãy kiểm tra kết nối và thử lại.');
    result.filename = file.name;
    result.analyzed_at = new Date().toISOString();
    result.analysis_mode = mode;
    renderResult(result);
    state.history.unshift(result);
    if (state.history.length > 20) state.history.pop();
    renderHistory();
    toast('Đã phân tích xong. Kết quả sẵn sàng để khám phá.');
  } catch (error) {
    resetResult();
    $('file-error').textContent = error.name === 'TimeoutError' ? 'Phân tích quá 60 giây. Hãy thử lại hoặc kiểm tra máy chủ.' : error.message;
    $('file-error').hidden = false;
  } finally {
    state.busy = false;
    $('preview-scan').hidden = true;
    $('result-card').setAttribute('aria-busy', 'false');
    updateButton();
  }
}

function renderHistory() {
  $('history-count').textContent = state.history.length;
  $('clear-history').disabled = state.history.length === 0;
  if (!state.history.length) {
    $('history-content').innerHTML = `<div class="history-empty">${icons('clock')}<h3>Một khởi đầu mới</h3><p>Chưa có phân tích nào trong phiên này.<br>Kết quả của bạn sẽ xuất hiện ở đây.</p><a href="#analysis" class="text-button">Phân tích hình ảnh đầu tiên ${icons('arrow')}</a></div>`;
    return;
  }
  $('history-content').innerHTML = state.history.map((result, index) => `<article class="history-item"><span class="history-index">${String(state.history.length - index).padStart(2, '0')}</span><div class="history-detail"><h3>${escapeHTML(result.filename)}</h3><p>${escapeHTML(result.prediction.name)} · ${escapeHTML(result.prediction.code.toUpperCase())}</p></div><time class="history-time">${escapeHTML(new Date(result.analyzed_at).toLocaleTimeString('vi-VN'))}</time><button class="text-button" data-view-result="${index}">Xem kết quả ${icons('arrow')}</button><button class="text-button" data-download="${index}" aria-label="Xuất kết quả ${escapeHTML(result.filename)}">${icons('download')}</button></article>`).join('');
  $('history-content').querySelectorAll('[data-view-result]').forEach((button) => button.addEventListener('click', () => {
    if (state.busy) { toast('Hãy đợi phân tích hiện tại hoàn tất.'); return; }
    const result = state.history[Number(button.dataset.viewResult)];
    clearFile();
    renderResult(result);
    location.hash = 'analysis';
    requestAnimationFrame(() => $('result-card').scrollIntoView({behavior: 'smooth', block: 'center'}));
  }));
  $('history-content').querySelectorAll('[data-download]').forEach((button) => button.addEventListener('click', () => downloadResult(state.history[Number(button.dataset.download)])));
}

function renderModel() {
  const model = state.model;
  const metric = model.metrics.multiclass;
  const binary = model.metrics.binary;
  const metricCards = (m) => `<div class="model-metric-grid"><div><strong>${formatNumber(m.accuracy * 100, 1)}%</strong><span>ACCURACY</span></div><div><strong>${formatNumber(m.macro_f1, 3)}</strong><span>MACRO F1</span></div><div><strong>${formatNumber(m.sample_count, 0)}</strong><span>ẢNH ĐÁNH GIÁ</span></div></div>`;
  const rows = (entries) => `<dl>${entries.map(([label, value]) => `<div class="data-row"><dt>${escapeHTML(label)}</dt><dd>${escapeHTML(value)}</dd></div>`).join('')}</dl>`;
  $('model-content').innerHTML = `${model.binary_warning ? `<div class="notice"><strong>Lưu ý phiên bản model.</strong> ${escapeHTML(model.binary_warning)} Notebook mới cũng bật probability=True, còn gói ZIP này chưa bật. Ứng dụng dùng điểm SVM từ model hiện tại.</div>` : ''}
    <div class="model-grid"><article class="card"><h2>Kiến trúc phân tích</h2><div class="pipeline"><span>Ảnh RGB</span><b>→</b><span>ResNet18</span><b>→</b><span>Normalizer</span><b>→</b><span>SVM</span></div>${rows([['Đặc trưng ảnh','512 chiều'], ['Bộ phân loại','SVM · RBF kernel'], ['Thiết bị suy luận','CPU · xử lý tại máy chủ'], ['PyTorch',model.versions.torch], ['scikit-learn',model.versions['scikit-learn']], ['Xác suất đã hiệu chỉnh',model.has_probabilities ? 'Có trong model' : 'Chưa có · hiển thị điểm SVM']])}</article>
    <article class="card"><h2>Tiền xử lý theo notebook</h2>${rows([['Nguồn','Skin_Cancer_Detection_fixed.ipynb · ô 11–12'], ['Preset','IMAGENET1K_V1.transforms()'], ['Hệ màu','RGB'], ['Resize','Cạnh ngắn 256 px · bilinear'], ['Crop','Chính giữa 224 × 224 px'], ['Mean','0.485 / 0.456 / 0.406'], ['Std','0.229 / 0.224 / 0.225']])}<p class="model-footnote">Nạp trọng số ResNet18 từ artifacts/resnet18.pth. Không tải thêm trọng số khi chạy.</p></article>
    <article class="card"><h2>Đánh giá phân loại 7 lớp</h2>${metricCards(metric)}<p class="model-footnote">Số liệu đọc từ artifacts/metrics.json, không được tính lại bởi ứng dụng. Accuracy đánh giá trên cả tập ảnh, không thể dùng làm độ tin cậy của một dự đoán.</p></article>
    <article class="card"><h2>Đánh giá nhị phân trong ZIP</h2>${metricCards(binary)}<p class="model-footnote">Nhãn trong báo cáo gốc: ${escapeHTML(binary.class_names.join(' / '))}. ${model.binary_interpretation_verified ? 'Quy ước B/M được xác nhận từ metadata của gói model.' : 'Chưa diễn giải thành lành/ác tính vì quy ước nhãn khác notebook mới. Không tự đảo nhãn hoặc sửa số liệu đánh giá.'}</p></article></div>
    <article class="card model-classes"><h2>Bảy nhóm trong bộ nhãn</h2><div class="table-scroll"><table class="class-table"><thead><tr><th>MÃ</th><th>NHÓM TỔN THƯƠNG</th><th>F1</th><th>SỐ ẢNH</th></tr></thead><tbody>${model.classes.map((item) => `<tr><td>${escapeHTML(item.code)}</td><td>${escapeHTML(item.name)}<small>${escapeHTML(item.english)}</small></td><td>${formatNumber(metric.report[item.code]['f1-score'], 3)}</td><td>${formatNumber(metric.report[item.code].support, 0)}</td></tr>`).join('')}</tbody></table></div><p class="model-footnote">Mô hình luôn chọn một trong các nhãn này, kể cả với ảnh ngoài phân bố huấn luyện. Ứng dụng chưa có bước phát hiện ảnh ngoài phân bố hoặc đánh giá tính phù hợp lâm sàng.</p></article>
    <div class="bottom-note">${icons('info')}<p>API cục bộ và tài liệu tương tác dành cho phát triển.</p><a href="${appPath('docs')}" target="_blank" rel="noopener" class="text-button">Mở tài liệu API ↗</a></div>`;
}

$('file-input').addEventListener('change', (event) => selectFile(event.target.files[0]));
['dropzone', 'change-image'].forEach((id) => $(id).addEventListener('click', () => $('file-input').click()));
$('remove-image').addEventListener('click', () => clearFile());
$('analyze-button').addEventListener('click', analyze);
$('analysis-mode').addEventListener('change', resetResult);
const dropzone = $('dropzone');
['dragenter', 'dragover'].forEach((eventName) => dropzone.addEventListener(eventName, (event) => { event.preventDefault(); if (!state.busy) dropzone.classList.add('drag-over'); }));
['dragleave', 'drop'].forEach((eventName) => dropzone.addEventListener(eventName, (event) => { event.preventDefault(); dropzone.classList.remove('drag-over'); }));
dropzone.addEventListener('drop', (event) => selectFile(event.dataTransfer.files[0]));
window.addEventListener('dragover', (event) => event.preventDefault());
window.addEventListener('drop', (event) => event.preventDefault());
$('clear-history').addEventListener('click', () => { state.history = []; renderHistory(); toast('Đã xóa lịch sử của phiên này.'); });
$('menu-button').addEventListener('click', () => { const open = !$('sidebar').classList.contains('open'); $('sidebar').classList.toggle('open', open); $('sidebar-shade').classList.toggle('open', open); $('menu-button').setAttribute('aria-expanded', String(open)); });
$('sidebar-shade').addEventListener('click', closeMenu);
document.querySelectorAll('[data-open-guide]').forEach((button) => button.addEventListener('click', () => $('guide-dialog').showModal()));
['close-guide', 'guide-done'].forEach((id) => $(id).addEventListener('click', () => $('guide-dialog').close()));
$('guide-dialog').addEventListener('click', (event) => { if (event.target === $('guide-dialog')) { const rect = $('guide-dialog').getBoundingClientRect(); if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) $('guide-dialog').close(); } });
window.addEventListener('hashchange', navigate);
window.addEventListener('keydown', (event) => { if (event.key === 'Escape') closeMenu(); });
window.addEventListener('beforeunload', () => { if (state.objectURL) URL.revokeObjectURL(state.objectURL); });
navigate();
renderHistory();
loadModel();
