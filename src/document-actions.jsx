import React, { useId, useLayoutEffect, useRef, useState } from 'react';

const menuLabel = 'Tùy chọn khác';

// The two destructive operations on a private copy, each confirmed before any request is sent.
// `missing` says what a 404 means: a delete whose earlier response was lost already succeeded,
// while a copy that vanished before its history was cleared is simply unavailable.
const operations = {
  'clear-history': {
    label: 'Xóa lịch sử đọc',
    title: 'Xóa lịch sử đọc?',
    describe: (name) => `Lần mở gần nhất và vị trí đọc của “${name}” sẽ bị xóa. `
      + 'PDF, trạng thái lưu và ảnh minh họa vẫn được giữ lại. Lần mở tiếp theo sẽ bắt đầu từ trang 1.',
    done: 'onCleared',
    missing: 'onUnavailable',
  },
  delete: {
    label: 'Xóa PDF',
    title: 'Xóa PDF?',
    describe: (name) => `“${name}” sẽ bị xóa cùng trạng thái lưu, lịch sử đọc và tất cả ảnh minh họa `
      + 'của bản PDF này. Không thể hoàn tác.',
    done: 'onDeleted',
    missing: 'onDeleted',
  },
};

// A modal confirmation: focus starts on Cancel and stays inside, Escape cancels unless a request is
// running, and a failed request stays open with its error and focus on the action to try again.
function ConfirmDialog({ operation, name, confirm, cancel }) {
  const dialog = useRef(null);
  const cancelButton = useRef(null);
  const confirmButton = useRef(null);
  const id = useId();
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const { label, title, describe } = operations[operation];

  useLayoutEffect(() => {
    const element = dialog.current;
    element.showModal();
    cancelButton.current.focus();
    return () => element.close();
  }, []);

  useLayoutEffect(() => {
    if (error) confirmButton.current.focus();
  }, [error]);

  function keepFocusInside(event) {
    if (event.key !== 'Tab') return;
    const controls = [...dialog.current.querySelectorAll('button:not(:disabled)')];
    if (!controls.length) {
      event.preventDefault();
      return;
    }
    const edge = event.shiftKey ? controls[0] : controls.at(-1);
    if (document.activeElement !== edge && controls.includes(document.activeElement)) return;
    event.preventDefault();
    (event.shiftKey ? controls.at(-1) : controls[0]).focus();
  }

  async function run() {
    setRunning(true);
    setError('');
    try {
      await confirm();
    } catch (failure) {
      // An abort means the session ended; the whole screen is being replaced.
      if (failure.name === 'AbortError' || !dialog.current) return;
      setError(failure.message);
      setRunning(false);
    }
  }

  return <dialog ref={dialog} aria-labelledby={id + '-title'} aria-describedby={id + '-description'}
    className="confirm-dialog" onKeyDown={keepFocusInside}
    onCancel={(event) => {
      event.preventDefault();
      if (!running) cancel();
    }}
    onClose={() => {
      // Browsers may close a dialog on a repeated Escape despite preventDefault. A running request
      // keeps it open; otherwise the close counts as a cancellation.
      if (!dialog.current) return;
      if (running) dialog.current.showModal();
      else cancel();
    }}>
    <h2 id={id + '-title'}>{title}</h2>
    <p id={id + '-description'}>{describe(name)}</p>
    {error && <p role="alert">{error}</p>}
    <div className="flex flex-wrap justify-end gap-2">
      <button ref={cancelButton} type="button" disabled={running} onClick={cancel}>Hủy</button>
      <button ref={confirmButton} type="button" className="danger" disabled={running} onClick={run}>{label}</button>
    </div>
  </dialog>;
}

// A secondary menu holding Clear reading history and Delete PDF for one copy. Outcomes are reported
// to the owning screen through onCleared, onDeleted and onUnavailable, and that screen decides where
// to go next; focus returns to the menu button while it still exists.
export function DocumentActions({ id, name, request, label = menuLabel, disabled = false, ...outcomes }) {
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(null);
  const toggle = useRef(null);
  const container = useRef(null);
  const mounted = useRef(false);
  const menuId = useId();

  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const focusToggle = () => {
    if (toggle.current?.isConnected) toggle.current.focus();
  };
  // Focus can return only after the modal dialog has closed and the page is no longer inert.
  const [returns, setReturns] = useState(0);
  useLayoutEffect(() => {
    if (returns) focusToggle();
  }, [returns]);
  function finish() {
    setConfirming(null);
    setReturns((count) => count + 1);
  }

  // The menu opens towards the end of the line, and flips to end under the button's right edge when
  // that would push it past the viewport on narrow screens.
  const menu = useRef(null);
  const [alignEnd, setAlignEnd] = useState(false);
  useLayoutEffect(() => {
    if (!open) {
      setAlignEnd(false);
      return;
    }
    const { left, width } = menu.current.getBoundingClientRect();
    // The same 1rem margin the menu's max-width keeps from the viewport edge.
    setAlignEnd(left + width > document.documentElement.clientWidth - 16);
  }, [open]);

  useLayoutEffect(() => {
    if (!open) return;
    const closeOutside = (event) => {
      if (!container.current.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, [open]);

  function choose(operation) {
    setOpen(false);
    setConfirming(operation);
  }

  async function confirm() {
    const operation = operations[confirming];
    let outcome = operation.done;
    try {
      await request(`/api/pdfs/${id}/${confirming}`, '');
    } catch (failure) {
      if (failure.status !== 404) throw failure;
      outcome = operation.missing;
    }
    // The screen may have been replaced while the request ran.
    if (!mounted.current) return;
    finish();
    outcomes[outcome]();
  }

  return <div ref={container} className="document-actions"
    onKeyDown={(event) => {
      if (event.key !== 'Escape' || !open) return;
      event.stopPropagation();
      setOpen(false);
      focusToggle();
    }}
    onBlur={(event) => {
      if (open && !container.current.contains(event.relatedTarget)) setOpen(false);
    }}>
    <button ref={toggle} type="button" aria-expanded={open} aria-controls={menuId} aria-label={label}
      disabled={disabled} onClick={() => setOpen(!open)}>{menuLabel}</button>
    {open && <ul ref={menu} id={menuId} className={'document-actions-menu' + (alignEnd ? ' align-end' : '')}>
      {Object.entries(operations).map(([operation, { label: action }]) => <li key={operation}>
        <button type="button" className="danger" onClick={() => choose(operation)}>{action}</button>
      </li>)}
    </ul>}
    {confirming && <ConfirmDialog operation={confirming} name={name} confirm={confirm} cancel={finish} />}
  </div>;
}
