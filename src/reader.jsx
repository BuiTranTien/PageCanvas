import React, { useLayoutEffect, useRef, useState } from 'react';
import { loadPdf, TextLayer } from './pdf.js';

function Illustration({ path, number, request, unavailable }) {
  const [state, setState] = useState({ status: 'assessing' });
  const [action, setAction] = useState({ body: '' });
  useLayoutEffect(() => {
    const controller = new AbortController();
    let timer;
    async function load(body) {
      try {
        const result = await (await request(path, body, { signal: controller.signal })).json();
        if (controller.signal.aborted) return;
        setState({ ...result, imageVersion: Date.now() });
        if (result.status === 'assessing' || result.status === 'generating') {
          timer = setTimeout(() => void load(), 1000);
        }
      } catch (failure) {
        if (controller.signal.aborted || failure.name === 'AbortError') return;
        if (failure.code === 'document_unavailable') unavailable();
        else setState((previous) => ({ ...previous, status: 'error' }));
      }
    }
    queueMicrotask(() => {
      if (!controller.signal.aborted) void load(action.body);
    });
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [path, action, request]);

  const [image, setImage] = useState('');
  const [imageError, setImageError] = useState(false);
  const imageUrl = useRef('');
  useLayoutEffect(() => () => {
    URL.revokeObjectURL(imageUrl.current);
  }, []);
  const imageVersion = state.hasImage ? state.imageVersion : undefined;
  useLayoutEffect(() => {
    if (imageVersion === undefined) return;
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
  }, [imageVersion, path, request]);

  const messages = {
    assessing: 'Đang kiểm tra nội dung trang…',
    generating: 'Đang tạo minh họa…',
    skipped: 'Trang này không có đủ văn bản để tạo minh họa',
    failed: 'Không thể tạo minh họa. Vui lòng thử lại.',
    error: 'Không thể tải minh họa.',
  };
  const actions = { failed: 'Thử lại', ready: 'Tạo lại', error: 'Tải lại trạng thái' };

  return <aside id="illustration" role="region" aria-label="Minh họa" aria-live="polite">
    {state.hasImage && image && <img src={image} alt={'Minh họa cho trang ' + number} />}
    {(imageError || messages[state.status]) && <p>{imageError ? messages.error : messages[state.status]}</p>}
    {(imageError || actions[state.status]) && <button onClick={() => {
      setAction({ body: imageError || state.status === 'error' ? undefined : 'retry' });
      setImageError(false);
      setState({ ...state, status: 'assessing' });
    }}>{imageError ? actions.error : actions[state.status]}</button>}
  </aside>;
}

export function Reader({ id, request, unavailable, showLibrary, signOut }) {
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

  useLayoutEffect(() => {
    const controller = new AbortController();
    let task;
    async function open() {
      try {
        const response = await request(path, undefined, { signal: controller.signal });
        const data = await response.arrayBuffer();
        if (controller.signal.aborted) return;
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

  useLayoutEffect(() => {
    if (!openedPdf || !target) return;
    let active = true;
    let renderTask;
    let textLayer;
    const { number } = target;
    async function render() {
      try {
        const page = await openedPdf.pdf.getPage(number);
        if (!active) return;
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
        textLayer = new TextLayer({ textContentSource: page.streamTextContent(), container: text, viewport });
        renderTask = page.render({ canvas, viewport });
        await Promise.all([renderTask.promise, textLayer.render()]);
        if (!active) return;
        paper.current.replaceChildren(wrapper);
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
  }, [openedPdf, target, path, renderAttempt]);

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
    setTarget({ number, movedAt: Date.now() });
  }

  const busy = shown !== target && !error;
  return <section id="reader" aria-label="Trình đọc PDF">
    <h1 tabIndex={-1}>Trình đọc PDF</h1>
    <div className="flex flex-wrap gap-2">
      <button onClick={showLibrary}>Thư viện</button>
      <button onClick={signOut}>Đăng xuất</button>
    </div>
    {error && <p role="alert">{error}</p>}
    {error && (!shown || shown !== target) && <button onClick={() => {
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
      <button disabled={busy || !shown || shown.number === openedPdf?.pdf.numPages} onClick={() => move(shown.number + 1)}>Trang sau</button>
    </nav>
    <div className="reading-layout">
      <div ref={paper} id="paper" />
      {shown && shown === target && <Illustration key={shown.number} path={path + '/pages/' + shown.number + '/illustration'}
        number={shown.number} request={request} unavailable={unavailable} />}
    </div>
  </section>;
}
