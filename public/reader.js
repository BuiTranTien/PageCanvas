import { getDocument, GlobalWorkerOptions, TextLayer } from '/pdf.mjs';

GlobalWorkerOptions.workerSrc = '/pdf.worker.mjs';

const byId = (id) => document.getElementById(id);
const auth = byId('auth');
const library = byId('library');
const upload = byId('upload');
const reader = byId('reader');
const paper = byId('paper');
const previous = byId('previous');
const next = byId('next');
const alert = document.querySelector('[role="alert"]');
const pendingSaves = new Set();
let libraryCopies = [];
let saveRevision = 0;
let uploadLimit;
let loadingTask;
let pdf;
let pageNumber;
let readingCopy;
let viewVersion = 0;
let renderVersion = 0;
let illustrationTimer;

function showError(message = '') {
  alert.textContent = message;
  alert.hidden = !message;
}

async function request(path, body) {
  const response = await fetch(path, body === undefined ? undefined : {
    method: 'POST',
    keepalive: path.endsWith('/activity'),
    headers: { 'X-PageCanvas': '1' },
    body,
  });
  if (!response.ok) {
    const { error } = await response.json();
    throw Object.assign(new Error(error), { status: response.status });
  }
  return response;
}

function loadPdf(data) {
  return getDocument({
    data,
    isEvalSupported: false,
    wasmUrl: '/pdf-resources/wasm/',
    iccUrl: '/pdf-resources/iccs/',
    cMapUrl: '/pdf-resources/cmaps/',
    standardFontDataUrl: '/pdf-resources/standard_fonts/',
  });
}

function closePdf() {
  viewVersion++;
  clearTimeout(illustrationTimer);
  byId('illustration').replaceChildren();
  if (loadingTask) void loadingTask.destroy().catch(() => {});
  loadingTask = undefined;
  pdf = undefined;
  pageNumber = undefined;
  paper.replaceChildren();
  reader.hidden = true;
}

async function renderPage(number, opened = false) {
  const { id, activityPath } = readingCopy;
  const movedAt = Date.now();
  const documentVersion = viewVersion;
  const render = ++renderVersion;
  clearTimeout(illustrationTimer);
  byId('illustration').replaceChildren();
  const current = pdf;
  previous.disabled = true;
  next.disabled = true;
  try {
    const page = await current.getPage(number);
    const viewport = page.getViewport({ scale: 1.25 });
    const wrapper = document.createElement('div');
    wrapper.className = 'pdf-page';
    wrapper.style.setProperty('--total-scale-factor', viewport.scale * viewport.userUnit);
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const text = document.createElement('div');
    text.className = 'textLayer';
    wrapper.append(canvas, text);
    const textLayer = new TextLayer({ textContentSource: page.streamTextContent(), container: text, viewport });
    await Promise.all([page.render({ canvas, viewport }).promise, textLayer.render()]);
    if (documentVersion !== viewVersion || render !== renderVersion) return;
    pageNumber = number;
    showError();
    paper.replaceChildren(wrapper);
    byId('position').textContent = `${number} / ${current.numPages}`;
    reader.hidden = false;
    previous.disabled = number === 1;
    next.disabled = number === current.numPages;
    const activity = opened ? { opened: true } : { page: number, movedAt };
    void syncActivity(id, activityPath, activity, documentVersion, render);
    void showIllustration(id, number, documentVersion, render, true);
  } catch (error) {
    if (documentVersion === viewVersion && render === renderVersion) {
      showError('Không thể hiển thị trang PDF.');
      previous.disabled = pageNumber === 1;
      next.disabled = pageNumber === current.numPages;
    }
  }
}

async function showIllustration(id, number, documentVersion, render, start = false, retry = false) {
  const panel = byId('illustration');
  const current = () => documentVersion === viewVersion && render === renderVersion;
  if (!current()) return;
  const path = '/api/pdfs/' + id + '/pages/' + number + '/illustration';
  if (start && !retry) panel.textContent = 'Đang kiểm tra nội dung trang…';
  try {
    const response = await request(path, retry ? 'retry' : start ? '' : undefined);
    const { status, hasImage } = await response.json();
    if (!current()) return;
    let image = panel.querySelector('img');
    if (hasImage && !image) {
      image = document.createElement('img');
      image.src = path + '/image';
      image.alt = 'Minh họa cho trang ' + number;
    }
    if (status === 'ready' && image) image.src = path + '/image?v=' + Date.now();
    panel.replaceChildren(...(image ? [image] : []));
    const message = document.createElement('p');
    message.textContent = status === 'skipped' ? 'Trang này không có đủ văn bản để tạo minh họa'
      : status === 'failed' ? 'Không thể tạo minh họa. Vui lòng thử lại.'
      : status === 'ready' ? '' : status === 'generating' ? 'Đang tạo minh họa…' : 'Đang kiểm tra nội dung trang…';
    panel.append(message);
    if (status === 'failed' || status === 'ready') {
      const button = document.createElement('button');
      button.textContent = status === 'failed' ? 'Retry' : 'Tạo lại';
      button.addEventListener('click', () => {
        button.disabled = true;
        void showIllustration(id, number, documentVersion, render, true, true);
      });
      panel.append(button);
    } else if (status !== 'skipped') {
      illustrationTimer = setTimeout(() => void showIllustration(id, number, documentVersion, render), 1000);
    }
  } catch {
    if (current()) {
      const image = panel.querySelector('img');
      panel.replaceChildren(...(image ? [image] : []), 'Không thể tải minh họa. Vui lòng mở lại trang.');
    }
  }
}

async function syncActivity(id, path, activity, documentVersion, render) {
  try {
    const response = await request(path, JSON.stringify({ ...activity, historyVersion: readingCopy.historyVersion }));
    if (activity.opened) {
      const { lastOpened } = await response.json();
      if (documentVersion === viewVersion) showLastOpened(byId('copy-' + id), lastOpened);
    }
  } catch {
    if (documentVersion === viewVersion && render === renderVersion) {
      showError('Không thể đồng bộ hoạt động đọc.');
    }
  }
}

async function openFromUrl() {
  closePdf();
  showError();
  const version = viewVersion;
  const id = new URL(location.href).searchParams.get('pdf');
  if (!id || library.hidden) return;
  try {
    const path = '/api/pdfs/' + encodeURIComponent(id);
    const response = await request(path);
    const savedPage = Number(response.headers.get('X-Reading-Page'));
    const historyVersion = Number(response.headers.get('X-History-Version'));
    const data = await response.arrayBuffer();
    if (version !== viewVersion) return;
    loadingTask = loadPdf(data);
    const opened = await loadingTask.promise;
    if (version !== viewVersion) return;
    pdf = opened;
    readingCopy = { id, activityPath: path + '/activity', historyVersion };
    const resumePage = Number.isSafeInteger(savedPage) && savedPage >= 1 && savedPage <= opened.numPages
      ? savedPage : 1;
    await renderPage(resumePage, true);
  } catch (error) {
    if (version === viewVersion) showError(error.status ? error.message : 'Không thể đọc tệp PDF.');
  }
}

function showLastOpened(item, lastOpened) {
  if (!item || lastOpened == null) return;
  const time = item.querySelector('time') ?? document.createElement('time');
  const date = new Date(lastOpened);
  if (time.dateTime && Date.parse(time.dateTime) > lastOpened) return;
  time.dateTime = date.toISOString();
  time.textContent = 'Mở lần cuối: ' + date.toLocaleString('vi-VN');
  if (!time.parentNode) item.append(' ', time);
}

function copyLink({ id, name }) {
  const link = document.createElement('a');
  link.href = '/?pdf=' + id;
  link.textContent = name;
  return link;
}

function renderSavedCopies() {
  const savedCopies = libraryCopies.filter((copy) => copy.saved);
  byId('saved-copies').replaceChildren(...savedCopies.map((copy) => {
    const item = document.createElement('li');
    item.append(copyLink(copy));
    return item;
  }));
  byId('saved-empty').hidden = savedCopies.length > 0;
}

function saveLabel(saved) {
  return saved ? 'Bỏ lưu PDF' : 'Lưu PDF';
}

async function resetCopyView(id) {
  if (new URL(location.href).searchParams.get('pdf') === id) {
    closePdf();
    history.replaceState(null, '', '/');
  }
  saveRevision++;
  await refreshCopies();
}

function makeCopyRow(copy) {
  const { id, lastOpened } = copy;
  const item = document.createElement('li');
  item.id = 'copy-' + id;
  const button = document.createElement('button');
  button.textContent = saveLabel(copy.saved);
  button.disabled = pendingSaves.has(id);
  button.addEventListener('click', async () => {
    const nextSaved = !copy.saved;
    pendingSaves.add(id);
    button.disabled = true;
    showError();
    try {
      await request('/api/pdfs/' + id + '/save', String(nextSaved));
      saveRevision++;
      const currentCopy = libraryCopies.find((entry) => entry.id === id);
      if (currentCopy) {
        currentCopy.saved = nextSaved;
        byId(item.id).querySelector('button').textContent = saveLabel(nextSaved);
        renderSavedCopies();
      }
    } catch (error) {
      showError(error.message);
    } finally {
      pendingSaves.delete(id);
      const currentButton = byId(item.id)?.querySelector('button');
      if (currentButton) currentButton.disabled = false;
    }
  });
  item.append(copyLink(copy), ' ', button);
  const clear = document.createElement('button');
  clear.textContent = 'Xóa lịch sử đọc';
  clear.addEventListener('click', () => void submit(item, async () => {
    await request('/api/pdfs/' + id + '/clear-history', '');
    await resetCopyView(id);
  }));
  item.append(' ', clear);
  const remove = document.createElement('button');
  remove.textContent = 'Xóa PDF';
  remove.addEventListener('click', () => {
    if (!confirm(`Xóa “${copy.name}”, trạng thái lưu, lịch sử đọc và tất cả ảnh minh họa của PDF này?`)) return;
    void submit(item, async () => {
      await request('/api/pdfs/' + id + '/delete', '');
      await resetCopyView(id);
    });
  });
  item.append(' ', remove);
  showLastOpened(item, lastOpened);
  return item;
}

async function refreshCopies() {
  let copies;
  let revision;
  do {
    revision = saveRevision;
    copies = await (await request('/api/pdfs')).json();
  } while (revision !== saveRevision);
  libraryCopies = copies;
  byId('copies').replaceChildren(...copies.map(makeCopyRow));
  renderSavedCopies();
}

async function showLibrary({ email, maxPdfBytes }) {
  uploadLimit = maxPdfBytes;
  await refreshCopies();
  byId('account').textContent = email;
  auth.hidden = true;
  library.hidden = false;
  await openFromUrl();
}

async function submit(form, action) {
  showError();
  const buttons = [...form.querySelectorAll('button')];
  buttons.forEach((button) => { button.disabled = true; });
  try {
    await action();
  } catch (error) {
    showError(error.message);
  } finally {
    buttons.forEach((button) => { button.disabled = false; });
  }
}

auth.addEventListener('submit', (event) => {
  event.preventDefault();
  const fields = Object.fromEntries(new FormData(auth));
  void submit(auth, async () => {
    const response = await request('/api/' + event.submitter.value, JSON.stringify(fields));
    auth.reset();
    await showLibrary(await response.json());
  });
});

upload.addEventListener('submit', (event) => {
  event.preventDefault();
  void submit(upload, async () => {
    const file = upload.elements.pdf.files[0];
    if (file.size > uploadLimit) {
      throw new Error(`PDF phải có dung lượng tối đa ${uploadLimit / 1024 / 1024} MB.`);
    }
    const task = loadPdf(await file.arrayBuffer());
    try {
      await task.promise;
    } catch {
      throw new Error('Không thể đọc tệp PDF. Hãy chọn tệp hợp lệ không có mật khẩu.');
    } finally {
      await task.destroy();
    }
    const response = await request('/api/pdfs?name=' + encodeURIComponent(file.name), file);
    const { id } = await response.json();
    upload.reset();
    await refreshCopies();
    history.pushState(null, '', '/?pdf=' + id);
    await openFromUrl();
  });
});

byId('logout').addEventListener('click', async () => {
  try {
    await request('/api/logout', '');
    location.replace('/');
  } catch (error) {
    showError(error.message);
  }
});
previous.addEventListener('click', () => void renderPage(pageNumber - 1));
next.addEventListener('click', () => void renderPage(pageNumber + 1));
window.addEventListener('popstate', () => void openFromUrl());
window.addEventListener('pageshow', (event) => {
  if (event.persisted) location.reload();
});

try {
  await showLibrary(await (await request('/api/session')).json());
} catch (error) {
  auth.hidden = false;
  if (error.status !== 401) showError(error.message);
}
