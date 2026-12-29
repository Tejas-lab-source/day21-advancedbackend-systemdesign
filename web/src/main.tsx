import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AnalyticsPage } from './AnalyticsPage.tsx';
import { post } from './api.ts';
import { JobsPage } from './JobsPage.tsx';
import { SystemPage } from './SystemPage.tsx';
import './styles.css';

const PAGES = { map: 'System map', jobs: 'Jobs', analytics: 'Analytics' } as const;
type Page = keyof typeof PAGES;

const pageFromUrl = (): Page => (location.hash.slice(1) in PAGES ? (location.hash.slice(1) as Page) : 'map');

function App() {
  const [page, setPage] = useState<Page>(pageFromUrl);
  const [user, setUser] = useState('alice');
  const [signedIn, setSignedIn] = useState('');
  const [dark, setDark] = useState(() =>
    (localStorage.getItem('theme') ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')) === 'dark');

  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    localStorage.setItem('theme', dark ? 'dark' : 'light');
  }, [dark]);

  useEffect(() => {
    const onHash = () => setPage(pageFromUrl());
    addEventListener('hashchange', onHash);
    return () => removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    void post('/api/session', { user }).then(() => setSignedIn(user), () => {});
  }, [user]);

  return (
    <>
      <header>
        <h1>Distributed AI Platform</h1>
        <nav>
          {(Object.keys(PAGES) as Page[]).map((key) => (
            <a key={key} href={`#${key}`} aria-current={page === key ? 'page' : undefined}>{PAGES[key]}</a>
          ))}
        </nav>
        <span className="note">Simulated users, texts and AI model</span>
        <label className="user">
          User{' '}
          <select value={user} onChange={(event) => setUser(event.target.value)}>
            <option>alice</option>
            <option>bob</option>
          </select>
        </label>
        <button onClick={() => setDark(!dark)}>{dark ? 'Light' : 'Dark'} mode</button>
      </header>
      <main>
        {page === 'map' && <SystemPage />}
        {page === 'jobs' && signedIn === user && <JobsPage key={user} user={user} />}
        {page === 'analytics' && signedIn && <AnalyticsPage />}
      </main>
    </>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
