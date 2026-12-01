import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { request } from './api.js';
import { Library } from './library.jsx';
import { Reader } from './reader.jsx';
import './style.css';

const documentId = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

function currentRoute() {
  const { pathname, search } = location;
  const params = new URLSearchParams(search);
  if (pathname === '/' && params.has('pdf')) {
    const id = params.get('pdf');
    const target = documentId.test(id) ? '/read/' + id : '/read';
    history.replaceState(null, '', target);
    return target;
  }
  return pathname;
}

function Welcome({ authenticate }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    try {
      const response = await request('/api/' + event.nativeEvent.submitter.value, JSON.stringify(fields));
      authenticate(await response.json());
    } catch (failure) {
      // A taken email concerns that field, rejected credentials both, and connection or server
      // failures neither.
      const fields = failure.status === 409 ? ['email'] : [400, 401].includes(failure.status) ? ['email', 'password'] : [];
      setError({ message: failure.message, fields });
      setBusy(false);
    }
  }

  const field = (name) => error?.fields.includes(name) ? { 'aria-invalid': true, 'aria-describedby': 'auth-error' } : {};
  return <section className="mx-auto w-full max-w-[440px]">
    <h1 tabIndex={-1}>PageCanvas</h1>
    <p>Đọc PDF trong thư viện riêng, tiếp tục từ trang đã đọc và xem minh họa bên cạnh nội dung.</p>
    {/* The server validates in Vietnamese; browser bubbles would follow the browser's language. */}
    <form id="auth" onSubmit={submit} noValidate>
      <label>Email <input type="email" name="email" autoComplete="username" required {...field('email')} /></label>
      <label>Mật khẩu <input type="password" name="password" autoComplete="current-password" minLength={8} maxLength={256} required {...field('password')} /></label>
      <div className="flex flex-wrap gap-2">
        <button disabled={busy} value="login">Đăng nhập</button>
        <button disabled={busy} value="register">Tạo tài khoản</button>
      </div>
      {error && <p id="auth-error" role="alert">{error.message}</p>}
    </form>
  </section>;
}

function App() {
  const [path, setPath] = useState(currentRoute);
  const [session, setSession] = useState(undefined);
  const [sessionError, setSessionError] = useState('');
  const [notice, setNotice] = useState('');
  const [signingOut, setSigningOut] = useState(false);
  const [sessionAttempt, retrySession] = useState(0);
  const main = useRef(null);

  function authenticate(account) {
    const controller = new AbortController();
    setNotice('');
    setSession({
      account,
      controller,
      request(path, body, options = {}) {
        const signal = options.signal
          ? AbortSignal.any([options.signal, controller.signal])
          : controller.signal;
        signal.throwIfAborted();
        return request(path, body, {
          ...options,
          signal,
          onUnauthorized() {
            controller.abort();
            setSession(null);
            setNotice('Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.');
          },
        });
      },
    });
  }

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
        if (!controller.signal.aborted) authenticate(session);
      } catch (failure) {
        if (controller.signal.aborted) return;
        if (failure.status === 401) setSession(null);
        else setSessionError(failure.message);
      }
    }
    void load();
    return () => controller.abort();
  }, [sessionAttempt]);

  const readRoute = path === '/read' || path.startsWith('/read/');
  const candidate = path.startsWith('/read/') ? path.slice('/read/'.length) : '';
  const id = documentId.test(candidate) ? candidate.toLowerCase() : undefined;
  const unavailable = () => navigate('/library', true, 'Tài liệu này không khả dụng');

  useEffect(() => {
    if (!session) return;
    if (readRoute && !id) unavailable();
    else if (!readRoute && path !== '/library') navigate('/library', true);
  }, [session, id, path, readRoute]);

  const screen = session === undefined ? 'loading' : !session ? 'welcome' : id ? 'reader' : 'library';
  useEffect(() => {
    main.current.querySelector('h1')?.focus();
  }, [screen, id, sessionError]);

  async function signOut() {
    session?.controller.abort();
    setSession(undefined);
    setSigningOut(true);
    setSessionError('');
    navigate('/', true);
    try {
      await request('/api/logout', '');
      setSession(null);
      setSigningOut(false);
    } catch (failure) {
      if (failure.status === 401) {
        setSession(null);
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
    {screen === 'welcome' && <Welcome authenticate={authenticate} />}
    {screen === 'library' && <Library account={session.account} request={session.request} navigate={navigate} signOut={signOut} />}
    {screen === 'reader' && <Reader key={id} id={id} request={session.request} unavailable={unavailable}
      showLibrary={() => navigate('/library')} replaceWithLibrary={() => navigate('/library', true)} signOut={signOut} />}
  </main>;
}

createRoot(document.getElementById('root')).render(<React.StrictMode><App /></React.StrictMode>);
