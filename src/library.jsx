import React, { useLayoutEffect, useRef, useState } from 'react';
import { DocumentActions } from './document-actions.jsx';
import { loadPdf } from './pdf.js';

const metadataStatus = {
  processing: 'Đang tạo ảnh xem trước và đếm trang…',
  failed: 'Không thể tạo ảnh xem trước hoặc đếm trang.',
  missing: 'Chưa có ảnh xem trước và số trang.',
};

// Unknown values are left out rather than shown as zero.
function pageSummary(position, pages) {
  if (position != null) {
    return <span>{pages > 0 ? `Trang ${position}/${pages} (${Math.min(100, Math.round(position / pages * 100))}%)` : `Trang ${position}`}</span>;
  }
  return pages != null ? <span>{pages} trang</span> : null;
}

// Filename search ignores case and Vietnamese diacritics, so "bao cao" finds "Báo cáo".
const fold = (text) => text.normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/g, 'd').toLocaleLowerCase('vi');
const byName = (a, b) => a.name.localeCompare(b.name, 'vi') || a.id.localeCompare(b.id);
// Most recently opened first; documents never opened follow, ordered by name.
const byRecentlyOpened = (a, b) => (b.lastOpened ?? -1) - (a.lastOpened ?? -1) || byName(a, b);

export function Library({ account, request, navigate, signOut }) {
  const validation = useRef(null);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const task = validation.current;
      validation.current = null;
      if (task) void task.destroy().catch(() => {});
    };
  }, []);

  const [copies, setCopies] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [fileError, setFileError] = useState('');
  const [chosen, setChosen] = useState('');
  const [retry, setRetry] = useState(0);
  const [query, setQuery] = useState('');
  const [savedOnly, setSavedOnly] = useState(false);
  const [sortBy, setSortBy] = useState('recent');

  useLayoutEffect(() => {
    let active = true;
    const controller = new AbortController();
    async function refresh() {
      try {
        const entries = await (await request('/api/pdfs', undefined, { signal: controller.signal })).json();
        if (active) setCopies(entries);
      } catch (failure) {
        if (active && failure.name !== 'AbortError') setError(failure.message);
      } finally {
        if (active) setLoading(false);
      }
    }
    void refresh();
    return () => {
      active = false;
      controller.abort();
    };
  }, [request, retry]);

  // Metadata appears shortly after upload, so refresh only while some document is still being processed.
  const waiting = copies.some((copy) => copy.metadata === 'processing');
  useLayoutEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setRetry((value) => value + 1), 1000);
    return () => clearTimeout(timer);
  }, [waiting, copies]);

  async function upload(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const file = form.elements.pdf.files[0];
    setError('');
    setFileError('');
    setResult(null);
    if (!file) {
      setFileError('Hãy chọn một tệp PDF.');
      return;
    }
    setUploading(true);
    // Problems with the chosen file belong to the file field; connection and server failures go to
    // the library error, whose reload shows whether a lost upload was stored.
    const rejectFile = (message) => Object.assign(new Error(message), { file: true });
    try {
      if (file.size > account.maxPdfBytes) {
        throw rejectFile(`PDF phải có dung lượng tối đa ${account.maxPdfBytes / 1024 / 1024} MB.`);
      }
      const data = await file.arrayBuffer();
      if (!form.isConnected) return;
      const task = loadPdf(data);
      validation.current = task;
      try {
        await task.promise;
      } catch {
        throw rejectFile('Không thể đọc tệp PDF. Hãy chọn tệp hợp lệ không có mật khẩu.');
      } finally {
        if (validation.current === task) {
          validation.current = null;
          await task.destroy();
        }
      }
      if (!form.isConnected) return;
      const copy = await (await request('/api/pdfs?name=' + encodeURIComponent(file.name), file)).json();
      if (!form.isConnected) return;
      form.reset();
      setChosen('');
      setResult(copy);
      setRetry((value) => value + 1);
    } catch (failure) {
      if (!form.isConnected || failure.name === 'AbortError') return;
      if (failure.file || failure.status === 400 || failure.status === 413) setFileError(failure.message);
      else setError(failure.message);
    } finally {
      if (form.isConnected) setUploading(false);
    }
  }

  async function change(id, operation, body = '') {
    setBusy(true);
    setError('');
    try {
      await request('/api/pdfs/' + id + '/' + operation, body);
      if (mounted.current) setRetry((value) => value + 1);
      return true;
    } catch (failure) {
      if (mounted.current && failure.name !== 'AbortError') {
        if (failure.status === 404) unavailableCopy(id);
        else setError(failure.message);
      }
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  // A removed card takes its menu button with it, so focus moves to the library heading instead.
  const heading = useRef(null);
  const [headingFocus, setHeadingFocus] = useState(0);
  useLayoutEffect(() => {
    if (headingFocus) heading.current.focus();
  }, [headingFocus]);
  function removed(id) {
    setCopies((entries) => entries.filter((copy) => copy.id !== id));
    setResult((copy) => copy?.id === id ? null : copy);
    setRetry((value) => value + 1);
    setHeadingFocus((count) => count + 1);
  }
  function unavailableCopy(id) {
    removed(id);
    setError('Tài liệu này không khả dụng');
  }

  function readLink(id, label) {
    const destination = '/read/' + id;
    return <a href={destination} onClick={(event) => {
      if (event.button || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      event.preventDefault();
      navigate(destination);
    }}>{label}</a>;
  }

  const saved = copies.filter((copy) => copy.saved);
  const needle = fold(query.trim());
  const filtering = needle !== '' || savedOnly;
  const shown = copies
    .filter((copy) => (!savedOnly || copy.saved) && fold(copy.name).includes(needle))
    .sort(sortBy === 'name' ? byName : byRecentlyOpened);
  // Opening history plus a position qualifies, whether or not the document is saved; upload alone does not.
  const continuing = copies.filter((copy) => copy.lastOpened != null && copy.position != null)
    .sort((a, b) => b.lastOpened - a.lastOpened || byName(a, b));
  return <section id="library">
    <h1 ref={heading} tabIndex={-1}>Thư viện riêng</h1>
    <p id="account">{account.email}</p>
    <button onClick={signOut}>Đăng xuất</button>
    {/* The native file control shows its button and "no file" text in the browser's language, so it
        is visually hidden behind a Vietnamese label that still opens it and shows its focus. */}
    <form id="upload" onSubmit={upload} noValidate>
      <div className="file-picker">
        <input id="pdf-file" name="pdf" type="file" accept=".pdf,application/pdf" required className="sr-only"
          aria-invalid={fileError ? true : undefined}
          aria-describedby={fileError ? 'pdf-file-name upload-error' : 'pdf-file-name'}
          onChange={(event) => {
            setFileError('');
            setChosen(event.target.files[0]?.name ?? '');
          }} />
        <label htmlFor="pdf-file">Chọn PDF</label>
        <span id="pdf-file-name" className="file-name">{chosen || 'Chưa chọn tệp'}</span>
      </div>
      {fileError && <p id="upload-error" role="alert">{fileError}</p>}
      <button disabled={uploading}>Tải lên</button>
    </form>
    {result && <div role="status" aria-label="Kết quả tải lên">
      <span>{result.duplicate ? 'PDF này đã có trong thư viện.' : 'Đã tải PDF lên.'}</span>{' '}
      {readLink(result.id, 'Đọc')}
    </div>}
    {error && <>
      <p role="alert">{error}</p>
      <button onClick={() => {
        setError('');
        setRetry((value) => value + 1);
      }}>Tải lại thư viện</button>
    </>}
    {loading && <p role="status">Đang tải thư viện…</p>}
    <section aria-labelledby="continue-title">
      <h2 id="continue-title">Tiếp tục đọc</h2>
      {!loading && !error && !continuing.length && <p>Chưa có PDF nào để đọc tiếp.</p>}
      <ul id="continue-reading">{continuing.map(({ id, name, position, pages }) => <li key={id} className="flex flex-wrap items-center gap-2">
        {readLink(id, name)}
        {pageSummary(position, pages)}
      </li>)}</ul>
    </section>
    <section aria-labelledby="saved-title">
      <h2 id="saved-title">PDF đã lưu</h2>
      {!loading && !saved.length && <p>Chưa có PDF đã lưu.</p>}
      <ul id="saved-copies">{saved.map(({ id, name }) => <li key={id}>{readLink(id, name)}</li>)}</ul>
    </section>
    <h2>Tất cả PDF</h2>
    {!!copies.length && <div role="search" className="filters">
      <label>Tìm theo tên tệp <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
      <label>Sắp xếp <select value={sortBy} onChange={(event) => setSortBy(event.target.value)}>
        <option value="recent">Mở gần đây nhất</option>
        <option value="name">Tên (A–Z)</option>
      </select></label>
      <label className="check"><input type="checkbox" checked={savedOnly} onChange={(event) => setSavedOnly(event.target.checked)} /> Chỉ hiện PDF đã lưu</label>
    </div>}
    {!loading && !error && !copies.length && <p>Chưa có PDF trong thư viện. Hãy chọn tệp PDF ở phía trên để tải lên.</p>}
    {!!copies.length && !shown.length && <>
      <p role="status">Không có PDF nào khớp với bộ lọc hiện tại.</p>
      <button onClick={() => {
        setQuery('');
        setSavedOnly(false);
      }}>Xóa bộ lọc</button>
    </>}
    {!!copies.length && <p>{filtering ? `Hiển thị ${shown.length}/${copies.length} PDF` : `${copies.length} PDF`}</p>}
    <ul id="copies" className="m-0 grid list-none gap-4 p-0 min-[900px]:gap-6 grid-cols-[repeat(auto-fill,minmax(min(100%,240px),1fr))]">
      {shown.map(({ id, name, saved, lastOpened, position, pages, thumbnail, metadata }) => <li key={id}
        className="flex min-w-0 flex-col gap-2 rounded-lg border border-slate-300 bg-white p-3">
        {thumbnail
          ? <img src={thumbnail} alt={`Ảnh xem trước trang đầu của ${name}`} width="96" className="h-auto w-24 border border-slate-300 bg-white" />
          : <div role="img" aria-label={metadata === 'processing' ? 'Đang tạo ảnh xem trước' : 'Không có ảnh xem trước'}
              className="flex h-32 w-24 items-center justify-center border border-dashed border-slate-500 text-sm">PDF</div>}
        {readLink(id, name)}
        {pageSummary(position, pages)}
        <span role="status" tabIndex={-1}>{metadata !== 'ready' && metadataStatus[metadata]}</span>
        <div className="flex flex-wrap gap-2">
          {metadata === 'failed' && <button disabled={busy} aria-label={`Thử lại ảnh xem trước và số trang của ${name}`}
            onClick={async (event) => {
              const status = event.currentTarget.closest('li').querySelector('[role="status"]');
              // The button is replaced by progress feedback, so keep keyboard focus on that feedback.
              if (await change(id, 'retry-metadata') && mounted.current && status.isConnected) status.focus();
            }}>Thử lại ảnh xem trước và số trang</button>}
          <button disabled={busy} onClick={() => change(id, 'save', String(!saved))}>
            {saved ? 'Bỏ lưu PDF' : 'Lưu PDF'}
          </button>
          <DocumentActions id={id} name={name} request={request} label={`Tùy chọn khác cho ${name}`}
            disabled={busy} onCleared={() => setRetry((value) => value + 1)}
            onDeleted={() => removed(id)} onUnavailable={() => unavailableCopy(id)} />
        </div>
        {lastOpened != null && <time dateTime={new Date(lastOpened).toISOString()}>
          Mở lần cuối: {new Date(lastOpened).toLocaleString('vi-VN')}
        </time>}
      </li>)}
    </ul>
  </section>;
}
