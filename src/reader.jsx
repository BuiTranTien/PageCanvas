import React, { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { DocumentActions } from './document-actions.jsx';
import { loadPdf, TextLayer } from './pdf.js';

// Keep in step with the 900px media query in style.css.
const wideQuery = '(min-width: 900px)';
function subscribeToLayout(change) {
  const query = matchMedia(wideQuery);
  query.addEventListener('change', change);
  return () => query.removeEventListener('change', change);
}
const isWideLayout = () => matchMedia(wideQuery).matches;
function useWideLayout() {
  return useSyncExternalStore(subscribeToLayout, isWideLayout);
}

// The wide-layout panel choice is a per-browser convenience shared by every document.
const panelKey = 'pagecanvas.illustrationPanel';
function readPanelOpen() {
  try {
    return localStorage.getItem(panelKey) !== 'collapsed';
  } catch {
    return true;
  }
}
function writePanelOpen(open) {
  try {
    localStorage.setItem(panelKey, open ? 'open' : 'collapsed');
  } catch {
    // Without storage the choice lasts only for this reader.
  }
}

// 100% shows one PDF point as 96/72 CSS px, matching the PDF.js viewer.
const pointScale = 96 / 72;
const minZoom = 50;
const maxZoom = 300;
const zoomStep = 25;
// Keeps canvases within the pixel budget mobile browsers allow.
const maxCanvasPixels = 16e6;

const tabs = [['pdf', 'PDF'], ['illustration', 'Minh họa']];
function ReaderTabs({ tab, select, indicator }) {
  const buttons = useRef({});
  function key(event) {
    const index = tabs.findIndex(([value]) => value === event.target.dataset.tab);
    const moves = {
      ArrowRight: (index + 1) % tabs.length,
      ArrowLeft: (index - 1 + tabs.length) % tabs.length,
      Home: 0,
      End: tabs.length - 1,
    };
    if (index < 0 || !(event.key in moves)) return;
    event.preventDefault();
    const [next] = tabs[moves[event.key]];
    select(next);
    buttons.current[next].focus();
  }
  return <div role="tablist" aria-label="Chế độ xem" className="reader-tabs" onKeyDown={key}>
    {tabs.map(([value, label]) => <button key={value} ref={(button) => { buttons.current[value] = button; }}
      type="button" role="tab" id={'tab-' + value} data-tab={value} aria-selected={tab === value}
      aria-controls={value === 'pdf' ? 'paper' : 'illustration'} tabIndex={tab === value ? 0 : -1}
      onClick={() => select(value)}>
      {label}
      {value === 'illustration' && tab !== value && indicator && <span className="indicator"> · {indicator}</span>}
    </button>)}
  </div>;
}

// Every state the illustration panel shows: its message, its single action and the hidden-panel indicator.
// `checking` precedes any response; `statusError` and `imageError` are failed reads, not failed generation.
const illustrationStates = {
  checking: { message: 'Đang kiểm tra trạng thái minh họa…', indicator: 'đang kiểm tra' },
  assessing: { message: 'Đang kiểm tra nội dung trang…', indicator: 'đang kiểm tra' },
  generating: {
    message: 'Đang tạo minh họa…', kept: 'Ảnh hiện tại vẫn được giữ cho đến khi có ảnh mới.', indicator: 'đang tạo',
  },
  ready: { message: 'Minh họa đã sẵn sàng.', action: 'regenerate', indicator: 'đã có' },
  failed: {
    message: 'Không thể tạo minh họa. Vui lòng thử lại.', kept: 'Ảnh trước đó vẫn được giữ.',
    action: 'retry', indicator: 'lỗi',
  },
  skipped: { message: 'Trang này không có đủ văn bản để tạo minh họa' },
  statusError: { message: 'Không thể tải trạng thái minh họa.', action: 'reloadStatus', indicator: 'lỗi tải' },
  imageError: { message: 'Không thể tải ảnh minh họa.', action: 'reloadImage', indicator: 'lỗi tải' },
};
const actionLabels = {
  regenerate: 'Tạo lại',
  retry: 'Thử lại',
  reloadStatus: 'Tải lại trạng thái',
  reloadImage: 'Tải lại ảnh',
};

// Request bodies for the illustration endpoint: `open` claims a job only when the page has none,
// `retry` regenerates a ready or failed page, and `read` only fetches the status.
const intents = { open: '', retry: 'retry', read: undefined };

// An image is downloaded when it first appears or a job finishes with a new one, never on each poll.
// `settled` is the last status the server reported, which local checking states do not replace.
function nextImageVersion(previous, result) {
  const replaced = result.status === 'ready' && previous.settled !== 'ready';
  return result.hasImage && (!previous.hasImage || replaced) ? previous.imageVersion + 1 : previous.imageVersion;
}

function Illustration({ path, number, request, unavailable, hidden, tabbed, report }) {
  const [state, setState] = useState({ status: 'checking', settled: undefined, hasImage: false, imageVersion: 0 });
  const [call, setCall] = useState({ body: intents.open });
  const [pending, setPending] = useState(false);
  // The request that repeats a failed read safely.
  const recovery = useRef(intents.open);
  useLayoutEffect(() => {
    const controller = new AbortController();
    let timer;
    async function load(body) {
      try {
        const result = await (await request(path, body, { signal: controller.signal })).json();
        if (controller.signal.aborted) return;
        setPending(false);
        setState((previous) => ({
          status: result.status,
          settled: result.status,
          hasImage: result.hasImage,
          imageVersion: nextImageVersion(previous, result),
        }));
        if (result.status === 'assessing' || result.status === 'generating') {
          timer = setTimeout(() => void load(), 1000);
        }
      } catch (failure) {
        if (controller.signal.aborted || failure.name === 'AbortError') return;
        if (failure.code === 'document_unavailable') {
          unavailable();
          return;
        }
        // A failed retry may still have reached the server, so recovering from it only reads the status.
        recovery.current = body === intents.retry ? intents.read : body;
        setPending(false);
        setState((previous) => ({ ...previous, status: 'statusError' }));
      }
    }
    queueMicrotask(() => {
      if (!controller.signal.aborted) void load(call.body);
    });
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [path, call, request]);

  const [image, setImage] = useState('');
  const [imageError, setImageError] = useState(false);
  const [imageAttempt, setImageAttempt] = useState(0);
  const imageUrl = useRef('');
  useLayoutEffect(() => () => {
    URL.revokeObjectURL(imageUrl.current);
  }, []);
  const imageVersion = state.hasImage ? state.imageVersion : 0;
  useLayoutEffect(() => {
    if (!imageVersion) return;
    const controller = new AbortController();
    async function loadImage() {
      try {
        const response = await request(path + '/image', undefined, { signal: controller.signal });
        const blob = await response.blob();
        if (controller.signal.aborted) return;
        URL.revokeObjectURL(imageUrl.current);
        imageUrl.current = URL.createObjectURL(blob);
        setImage(imageUrl.current);
        setImageError(false);
      } catch (failure) {
        if (controller.signal.aborted || failure.name === 'AbortError') return;
        if (failure.code === 'document_unavailable') unavailable();
        else setImageError(true);
      }
    }
    void loadImage();
    return () => controller.abort();
  }, [imageVersion, imageAttempt, path, request]);

  function act(action) {
    if (action === 'reloadImage') {
      setImageError(false);
      setImageAttempt((attempt) => attempt + 1);
      return;
    }
    setPending(true);
    if (action === 'reloadStatus') {
      setState((previous) => ({ ...previous, status: 'checking' }));
      setCall({ body: recovery.current });
    } else setCall({ body: intents.retry });
  }

  // A failed image download adds its own reload but never hides the generation state. Only a ready
  // page gives way to it entirely: an image the reader cannot see is not offered for regeneration.
  const imageOnly = imageError && state.status === 'ready';
  const view = imageOnly ? {} : illustrationStates[state.status] ?? {};
  const imageView = imageError ? illustrationStates.imageError : {};
  const showImage = state.hasImage && image && !imageError;
  const message = [view.message, showImage && view.kept, imageView.message].filter(Boolean).join(' ');
  const actions = [view.action, imageView.action].filter(Boolean);
  const indicatorState = imageOnly ? 'imageError' : state.status;
  useLayoutEffect(() => {
    report(number, indicatorState);
  }, [number, indicatorState, report]);

  return <aside id="illustration" role={tabbed ? 'tabpanel' : 'region'} aria-label={tabbed ? undefined : 'Minh họa'}
    aria-labelledby={tabbed ? 'tab-illustration' : undefined} hidden={hidden}>
    {showImage && <img src={image} alt={'Minh họa cho trang ' + number} />}
    <p role="status">{message}</p>
    {actions.map((action) => <button key={action} type="button" disabled={pending} onClick={() => act(action)}>
      {actionLabels[action]}
    </button>)}
  </aside>;
}

// The server percent-encodes the filename because header values cannot carry arbitrary Unicode.
function readName(header) {
  try {
    return decodeURIComponent(header);
  } catch {
    return header;
  }
}

export function Reader({ id, request, unavailable, showLibrary, replaceWithLibrary, signOut }) {
  // Known once the PDF downloads; destructive actions wait for it so confirmations can name the file.
  const [name, setName] = useState(null);
  const path = '/api/pdfs/' + id;
  const paper = useRef(null);
  const [openedPdf, setOpenedPdf] = useState(null);
  const [target, setTarget] = useState(null);
  const [shown, setShown] = useState(null);
  const [error, setError] = useState('');
  const [attempt, retry] = useState(0);
  const [renderAttempt, retryRender] = useState(0);
  const [activityAttempt, retryActivity] = useState(0);
  const [activityError, setActivityError] = useState(false);
  const [draft, setDraft] = useState(undefined);
  const [entryError, setEntryError] = useState(false);
  const wide = useWideLayout();
  const [panelOpen, setPanelOpen] = useState(readPanelOpen);
  const [tab, setTab] = useState('pdf');
  // 'fit' follows the PDF region's width; a number is a manual percentage.
  const [zoom, setZoom] = useState('fit');
  const [regionWidth, setRegionWidth] = useState(0);
  const [fitLevel, setFitLevel] = useState(null);
  const [illustration, setIllustration] = useState({});
  const reportIllustration = useCallback((number, status) => setIllustration({ number, status }), []);
  // Scroll offsets as fractions of the displayed page, which survive hiding and zoom re-renders.
  const scroll = useRef({ number: 0, x: 0, y: 0 });

  const pdfVisible = wide || tab === 'pdf';
  const illustrationVisible = wide ? panelOpen : tab === 'illustration';

  function restoreScroll() {
    const element = paper.current;
    if (!element.clientHeight) return;
    element.scrollLeft = Math.round(scroll.current.x * element.scrollWidth);
    element.scrollTop = Math.round(scroll.current.y * element.scrollHeight);
  }

  function recordScroll() {
    const element = paper.current;
    if (!element.clientHeight || !element.scrollHeight) return;
    scroll.current = {
      number: scroll.current.number,
      x: element.scrollLeft / element.scrollWidth,
      y: element.scrollTop / element.scrollHeight,
    };
  }

  // Entering the narrow layout always shows the PDF tab first.
  useLayoutEffect(() => {
    if (!wide) setTab('pdf');
  }, [wide]);

  useLayoutEffect(() => {
    if (pdfVisible) restoreScroll();
  }, [pdfVisible]);

  useLayoutEffect(() => {
    const element = paper.current;
    let frame;
    // Coalesces a live resize into at most one fit-to-width render per frame.
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        // A hidden region reports no width; keep the last one so fit-to-width does not collapse.
        if (element.clientWidth) setRegionWidth(element.clientWidth);
      });
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, []);

  useLayoutEffect(() => {
    const controller = new AbortController();
    let task;
    async function open() {
      try {
        const response = await request(path, undefined, { signal: controller.signal });
        const data = await response.arrayBuffer();
        if (controller.signal.aborted) return;
        const header = response.headers.get('X-PDF-Name');
        if (header) setName(readName(header));
        task = loadPdf(data);
        const pdf = await task.promise;
        if (controller.signal.aborted) return;
        const saved = Number(response.headers.get('X-Reading-Page'));
        const number = Number.isSafeInteger(saved) && saved >= 1 && saved <= pdf.numPages ? saved : 1;
        setOpenedPdf({ pdf, historyVersion: Number(response.headers.get('X-History-Version')) });
        setTarget({ number, opened: true });
      } catch (failure) {
        if (controller.signal.aborted || failure.name === 'AbortError') return;
        if (failure.status === 404) unavailable();
        else setError(failure.status ? failure.message : 'Không thể đọc tệp PDF. Vui lòng thử lại.');
      }
    }
    void open();
    return () => {
      controller.abort();
      if (task) void task.destroy().catch(() => {});
    };
  }, [path, attempt, request]);

  // Manual zoom ignores the region's width, so resizing re-renders only in fit-to-width mode.
  const fitWidth = zoom === 'fit' ? regionWidth : 0;
  useLayoutEffect(() => {
    if (!openedPdf || !target || (zoom === 'fit' && !fitWidth)) return;
    let active = true;
    let renderTask;
    let textLayer;
    const { number } = target;
    async function render() {
      try {
        const page = await openedPdf.pdf.getPage(number);
        if (!active) return;
        // A small margin keeps a fitted page from rounding into horizontal overflow.
        const fitScale = Math.max(fitWidth - 2, 1) / page.getViewport({ scale: 1 }).width;
        const viewport = page.getViewport({ scale: zoom === 'fit' ? fitScale : (zoom / 100) * pointScale });
        const wrapper = document.createElement('div');
        wrapper.className = 'pdf-page';
        wrapper.style.setProperty('--total-scale-factor', viewport.scale * viewport.userUnit);
        const canvas = document.createElement('canvas');
        const density = Math.min(devicePixelRatio || 1,
          Math.sqrt(maxCanvasPixels / (viewport.width * viewport.height)));
        canvas.width = Math.floor(viewport.width * density);
        canvas.height = Math.floor(viewport.height * density);
        canvas.style.width = Math.floor(viewport.width) + 'px';
        canvas.style.height = Math.floor(viewport.height) + 'px';
        const text = document.createElement('div');
        text.className = 'textLayer';
        wrapper.append(canvas, text);
        textLayer = new TextLayer({ textContentSource: page.streamTextContent(), container: text, viewport });
        renderTask = page.render({
          canvas,
          viewport,
          transform: density === 1 ? undefined : [density, 0, 0, density, 0, 0],
        });
        await Promise.all([renderTask.promise, textLayer.render()]);
        if (!active) return;
        // A different page starts at its top; the same page keeps its relative scroll position.
        if (scroll.current.number !== number) scroll.current = { number, x: 0, y: 0 };
        paper.current.replaceChildren(wrapper);
        restoreScroll();
        if (zoom === 'fit') setFitLevel((fitScale / pointScale) * 100);
        // A later successful render of the same page supersedes an earlier failure.
        setError('');
        setShown(target);
      } catch {
        if (active) setError('Không thể hiển thị trang PDF.');
      }
    }
    void render();
    return () => {
      active = false;
      renderTask?.cancel();
      textLayer?.cancel();
    };
  }, [openedPdf, target, path, renderAttempt, zoom, fitWidth]);

  useLayoutEffect(() => {
    if (!shown || shown !== target) return;
    let active = true;
    const { number, opened, movedAt } = shown;
    const activity = opened ? { opened: true } : { page: number, movedAt };
    async function sync() {
      try {
        // A rendered page's progress can finish saving after navigation or tab close.
        await request(path + '/activity', JSON.stringify({
          ...activity,
          historyVersion: openedPdf.historyVersion,
        }), { keepalive: true });
      } catch (failure) {
        if (!active || failure.name === 'AbortError') return;
        if (failure.status === 404) unavailable();
        else setActivityError(true);
      }
    }
    queueMicrotask(() => {
      if (active) void sync();
    });
    return () => { active = false; };
  }, [shown, target, path, openedPdf, activityAttempt, request]);

  function move(number) {
    setActivityError(false);
    setError('');
    setDraft(undefined);
    setEntryError(false);
    setTarget({ number, movedAt: Date.now() });
  }

  const total = openedPdf?.pdf.numPages;
  function submitEntry(event) {
    event.preventDefault();
    const text = (draft ?? String(shown.number)).trim();
    const number = /^\d{1,9}$/.test(text) ? Number(text) : 0;
    if (number < 1 || number > total) {
      setEntryError(true);
      return;
    }
    if (number === shown.number) {
      setDraft(undefined);
      setEntryError(false);
    } else move(number);
  }

  // Leaving fit-to-width moves to the neighbouring 25-point step of the fitted size.
  const level = zoom === 'fit' ? fitLevel : zoom;
  const canZoom = Boolean(shown) && level !== null;
  function zoomBy(direction) {
    const next = zoom !== 'fit' ? zoom + direction * zoomStep
      : direction > 0 ? Math.floor(level / zoomStep) * zoomStep + zoomStep
        : Math.ceil(level / zoomStep) * zoomStep - zoomStep;
    setZoom(Math.min(maxZoom, Math.max(minZoom, next)));
  }

  function togglePanel() {
    writePanelOpen(!panelOpen);
    setPanelOpen(!panelOpen);
  }

  const current = shown && shown === target && illustration.number === shown.number ? illustration.status : undefined;
  const indicator = !illustrationVisible && current ? illustrationStates[current]?.indicator : undefined;

  const busy = shown !== target && !error;
  const entryMessage = `Nhập số nguyên từ 1 đến ${total}.`;
  return <section id="reader" aria-label="Trình đọc PDF">
    <h1 tabIndex={-1}>Trình đọc PDF</h1>
    <div className="flex flex-wrap gap-2">
      <button onClick={showLibrary}>Thư viện</button>
      <button onClick={signOut}>Đăng xuất</button>
      {/* Destructive actions stay in this secondary menu, away from page navigation. Leaving at once
          after either one keeps the open reader from recording new activity. */}
      <DocumentActions id={id} name={name} request={request} disabled={!name} onCleared={replaceWithLibrary}
        onDeleted={replaceWithLibrary} onUnavailable={unavailable} />
    </div>
    {error && <p role="alert">{error}</p>}
    {error && <button onClick={() => {
      setError('');
      if (openedPdf) retryRender((value) => value + 1);
      else retry((value) => value + 1);
    }}>Thử lại</button>}
    {activityError && <>
      <p role="alert">Không thể đồng bộ hoạt động đọc.</p>
      <button onClick={() => {
        setActivityError(false);
        retryActivity((value) => value + 1);
      }}>Thử đồng bộ lại</button>
    </>}
    {!shown && !error && <p role="status">Đang tải PDF…</p>}
    <nav aria-label="Chuyển trang PDF" hidden={!shown}>
      <button disabled={busy || !shown || shown.number === 1} onClick={() => move(shown.number - 1)}>Trang trước</button>
      <output id="position" aria-live="polite">{shown && `${shown.number} / ${openedPdf.pdf.numPages}`}</output>
      <form className="page-entry" onSubmit={submitEntry} noValidate>
        <label htmlFor="page-entry">Đến trang</label>
        <input id="page-entry" type="text" inputMode="numeric" autoComplete="off" disabled={!shown}
          value={draft ?? (shown ? String(shown.number) : '')} aria-invalid={entryError || undefined}
          aria-describedby={entryError ? 'page-entry-error' : undefined}
          onChange={(event) => setDraft(event.target.value)} />
        <button type="submit" disabled={!shown}>Đi</button>
        {entryError && <p id="page-entry-error">{entryMessage}</p>}
      </form>
      <button disabled={busy || !shown || shown.number === openedPdf?.pdf.numPages} onClick={() => move(shown.number + 1)}>Trang sau</button>
    </nav>
    <div className="reader-tools" hidden={!shown}>
      <div role="group" aria-label="Thu phóng" className="zoom">
        <button type="button" aria-label="Thu nhỏ" disabled={!canZoom || level <= minZoom}
          onClick={() => zoomBy(-1)}>−</button>
        <output id="zoom-level" aria-live="polite">{level === null ? '' : Math.round(level) + '%'}</output>
        <button type="button" aria-label="Phóng to" disabled={!canZoom || level >= maxZoom}
          onClick={() => zoomBy(1)}>+</button>
        <button type="button" aria-pressed={zoom === 'fit'} disabled={!shown}
          onClick={() => setZoom('fit')}>Vừa chiều rộng</button>
      </div>
      {wide && <button type="button" aria-expanded={panelOpen} aria-controls="illustration" onClick={togglePanel}>
        {panelOpen ? 'Ẩn minh họa' : 'Hiện minh họa'}
        {indicator && <span className="indicator"> · {indicator}</span>}
      </button>}
    </div>
    {!wide && <ReaderTabs tab={tab} select={setTab} indicator={indicator} />}
    {/* While the panel is hidden its own status cannot be heard, so the indicator is announced politely. */}
    <p className="sr-only" role="status">{indicator ? 'Minh họa: ' + indicator : ''}</p>
    <div className={'reading-layout' + (wide && !panelOpen ? ' collapsed' : '')}>
      <div ref={paper} id="paper" hidden={!pdfVisible} onScroll={recordScroll}
        role={wide ? 'region' : 'tabpanel'} aria-labelledby={wide ? undefined : 'tab-pdf'}
        aria-label={wide ? 'Trang PDF' : undefined} tabIndex={0} />
      {shown && shown === target && <Illustration key={shown.number} path={path + '/pages/' + shown.number + '/illustration'}
        number={shown.number} request={request} unavailable={unavailable} hidden={!illustrationVisible} tabbed={!wide}
        report={reportIllustration} />}
    </div>
  </section>;
}
