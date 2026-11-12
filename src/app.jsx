import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { request } from './api.js';
import { Library } from './library.jsx';
import { Reader } from './reader.jsx';
import './style.css';

function currentRoute() {
  const { pathname, search } = location;
  const params = new URLSearchParams(search);
  if (pathname === '/' && params.has('pdf')) {
    const target = '/read/' + encodeURIComponent(params.get('pdf'));
    history.replaceState(null, '', target);
    return target;
  }
  return pathname;
}

function Welcome({ authenticate }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    try {
      const response = await request('/api/' + event.nativeEvent.submitter.value, JSON.stringify(fields));
      authenticate(await response.json());
    } catch (failure) {
      setError(failure.message);
      setBusy(false);
    }
  }

  return <section className="mx-auto w-full max-w-[440px]">
    <h1 tabIndex={-1}>PageCanvas</h1>
    <p>Đọc PDF trong thư viện riêng, tiếp tục từ trang đã đọc và xem minh họa bên cạnh nội dung.</p>
    <form id="auth" onSubmit={submit}>
      <label>Email <input type="email" name="email" autoComplete="username" required /></label>
      <label>Mật khẩu <input type="password" name="password" autoComplete="current-password" minLength={8} maxLength={256} required /></label>
      <div className="flex flex-wrap gap-2">
        <button disabled={busy} value="login">Đăng nhập</button>
        <button disabled={busy} value="register">Tạo tài khoản</button>
      </div>
      {error && <p role="alert">{error}</p>}
    </form>
  </section>;
}

function App() {
  const [path, setPath] = useState(currentRoute);
  const [account, setAccount] = useState(undefined);
  const [sessionError, setSessionError] = useState('');
  const [notice, setNotice] = useState('');
  const [signingOut, setSigningOut] = useState(false);
  const [sessionAttempt, retrySession] = useState(0);
  const main = useRef(null);

  function navigate(destination, replace = false, message = '') {
    history[replace ? 'replaceState' : 'pushState'](null, '', destination);
    setNotice(message);
    setPath(destination);
  }

  useEffect(() => {
    const update = () => {
      setPath(currentRoute());
      setNotice('');
    };
    const restore = (event) => { if (event.persisted) location.reload(); };
    window.addEventListener('popstate', update);
    window.addEventListener('pageshow', restore);
    return () => {
      window.removeEventListener('popstate', update);
      window.removeEventListener('pageshow', restore);
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const session = await (await request('/api/session', undefined, { signal: controller.signal })).json();
        if (!controller.signal.aborted) setAccount(session);
      } catch (failure) {
        if (controller.signal.aborted) return;
        if (failure.status === 401) setAccount(null);
        else setSessionError(failure.message);
      }
    }
    void load();
    return () => controller.abort();
  }, [sessionAttempt]);

  const readRoute = path === '/read' || path.startsWith('/read/');
  const id = /^\/read\/([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})$/i.exec(path)?.[1]?.toLowerCase();
  const unavailable = () => navigate('/library', true, 'Tài liệu này không khả dụng');

  useEffect(() => {
    if (!account) return;
    if (readRoute && !id) unavailable();
    else if (!readRoute && path !== '/library') navigate('/library', true);
  }, [account, id, path, readRoute]);

  const screen = account === undefined ? 'loading' : !account ? 'welcome' : id ? 'reader' : 'library';
  useEffect(() => {
    main.current.querySelector('h1')?.focus();
  }, [screen, id]);

  function expire() {
    setAccount(null);
    setNotice('Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.');
  }

  async function signOut() {
    setAccount(undefined);
    setSigningOut(true);
    setSessionError('');
    navigate('/', true);
    try {
      await request('/api/logout', '');
      setAccount(null);
      setSigningOut(false);
    } catch (failure) {
      if (failure.status === 401) {
        setAccount(null);
        setSigningOut(false);
      } else setSessionError(failure.message);
    }
  }

  return <main ref={main} className={screen === 'reader' ? 'reader-shell' : ''}>
    {notice && <p role="alert">{notice}</p>}
    {screen === 'loading' && (sessionError ? <>
      <h1 tabIndex={-1}>PageCanvas</h1>
      <p role="alert">{sessionError}</p>
      <button onClick={() => {
        if (signingOut) {
          void signOut();
          return;
        }
        setSessionError('');
        retrySession((attempt) => attempt + 1);
      }}>Thử lại</button>
    </> : <p role="status">Đang tải…</p>)}
    {screen === 'welcome' && <Welcome authenticate={(session) => {
      setNotice('');
      setAccount(session);
    }} />}
    {screen === 'library' && <Library account={account} navigate={navigate} expire={expire} signOut={signOut} />}
    {screen === 'reader' && <Reader key={id} id={id} expire={expire} unavailable={unavailable}
      showLibrary={() => navigate('/library')} signOut={signOut} />}
  </main>;
}

createRoot(document.getElementById('root')).render(<React.StrictMode><App /></React.StrictMode>);
