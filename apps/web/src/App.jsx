import { useEffect, useMemo, useState } from 'react';
import { supabase } from './lib/supabase.js';
import { must, useLive, useNow } from './lib/hooks.js';
import { unsubscribe } from './lib/push.js';
import { Login, Pending } from './components/Auth.jsx';
import { Logo } from './components/Logo.jsx';
import { Agenda, Feed } from './components/Giveaways.jsx';
import { Radios } from './components/Radios.jsx';
import { Sistema } from './components/Sistema.jsx';
import { Chat } from './components/Chat.jsx';
import { Avisos, usePush } from './components/Avisos.jsx';
import { Vencedores } from './components/Vencedores.jsx';

const TABS = [
  ['agora', 'Agora'],
  ['agenda', 'Agenda'],
  ['vencedores', 'Vencedores'],
  ['chat', 'Perguntar'],
  ['radios', 'Rádios'],
  ['sistema', 'Sistema', 'member'],
];

export default function App() {
  const [session, setSession] = useState(undefined);
  const [profile, setProfile] = useState(undefined);
  const [wantLogin, setWantLogin] = useState(false);
  const guest = Boolean(session?.user?.is_anonymous);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, []);

  const loadProfile = async () => {
    if (!session || guest) return setProfile(null);
    const { data } = await supabase.from('profiles').select('*').eq('id', session.user.id).maybeSingle();
    setProfile(data ?? null);
  };
  useEffect(() => { setWantLogin(false); loadProfile(); }, [session?.user?.id]);

  if (session === undefined) return <Splash />;
  if (!session || (guest && wantLogin)) return <Login onBack={guest ? () => setWantLogin(false) : null} />;
  if (!guest && profile === undefined) return <Splash />;
  if (!guest && !profile?.approved) return <Pending profile={profile} onApproved={loadProfile} />;
  return <Shell key={session.user.id} profile={profile} guest={guest} onLogin={() => setWantLogin(true)} />;
}

function Splash() {
  return <div className="grid min-h-dvh place-items-center"><Logo className="size-12 animate-pulse" /></div>;
}

function Bell({ on }) {
  return (
    <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
      <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
      {on && <circle cx="18.5" cy="5.5" r="3" fill="#34d399" stroke="none" />}
    </svg>
  );
}

function Shell({ profile, guest, onLogin }) {
  const member = !guest && profile?.approved;
  const tabs = TABS.filter(([, , who]) => who !== 'member' || member);
  const [tab, setTab] = useState(() => {
    const h = location.hash.slice(1);
    return tabs.some(([id]) => id === h) ? h : 'agora';
  });
  const [avisos, setAvisos] = useState(false);
  useEffect(() => { location.hash = tab; }, [tab]);
  const now = useNow(30_000);
  const isAdmin = profile?.role === 'admin';
  const push = usePush();

  const stations = useLive(async () => {
    const rows = await must(supabase.from('stations').select('id,name,city,frequency,active,inactive_reason,capture_enabled,station_streams(url,format,priority)'));
    return Object.fromEntries(rows.map((s) => [s.id, s]));
  }, ['stations']);
  const giveaways = useLive(() => must(supabase.from('giveaways').select('*')
    .gte('last_seen_at', new Date(Date.now() - 7 * 86_400_000).toISOString()).order('last_seen_at', { ascending: false }).limit(300)), ['giveaways']);
  const winners = useLive(() => must(supabase.from('winners').select('*')
    .gte('announced_at', new Date(Date.now() - 30 * 86_400_000).toISOString()).order('announced_at', { ascending: false }).limit(300)), ['winners']);
  const chunks = useLive(() => must(supabase.from('capture_chunks')
    .select('id,station_id,round_start,status,audio_s,burst_s,wall_ms,reconnects,error')
    .gte('round_start', new Date(Date.now() - 3 * 3_600_000).toISOString()).order('round_start', { ascending: false }).limit(500)), ['capture_chunks']);
  const settings = useLive(async () => (member
    ? Object.fromEntries((await must(supabase.from('settings').select('key,value'))).map((r) => [r.key, r.value]))
    : {}), ['settings']);

  const monitoring = useMemo(() => Object.values(stations.data ?? {}).filter((s) => s.capture_enabled).length, [stations.data]);
  const live = (chunks.data ?? []).some((c) => Date.parse(c.round_start) > Date.now() - 5 * 60_000);
  const s = stations.data ?? {};

  async function signOut() {
    // ao sair, este aparelho deixa de receber avisos
    if (push.sub) await unsubscribe(push.sub).catch(() => {});
    await supabase.auth.signOut();
  }

  return (
    <div className="mx-auto min-h-dvh max-w-3xl px-4 pb-28 pt-5 sm:pb-10">
      <header className="mb-6 flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <Logo className="size-9 shrink-0" />
          <div className="min-w-0">
            <h1 className="font-bold leading-tight">Radar de Sorteios</h1>
            <p className="flex items-center gap-1.5 text-xs text-ink-400">
              <span className={`size-1.5 shrink-0 rounded-full ${live ? 'live-dot bg-emerald-400' : 'bg-ink-500'}`} />
              {live ? `ouvindo ${monitoring} rádio${monitoring === 1 ? '' : 's'} agora` : 'monitoramento parado'}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1 sm:gap-3">
          <button onClick={() => setAvisos((v) => !v)} aria-label="Avisos no celular" aria-expanded={avisos}
            className={`flex items-center gap-1.5 rounded-xl px-2.5 py-2 text-xs font-medium ${avisos ? 'bg-ink-800 text-ink-100' : 'text-ink-300 hover:text-ink-100'}`}>
            <Bell on={push.status === 'on'} /><span className="hidden sm:inline">Avisos</span>
          </button>
          {guest
            ? <div className="text-right text-xs leading-tight">
                <p className="text-ink-500">Convidado</p>
                <button className="text-ink-300 hover:text-ink-100" onClick={onLogin}>Entrar com conta</button>
              </div>
            : <button className="text-xs text-ink-400 hover:text-ink-100" onClick={signOut}>Sair</button>}
        </div>
      </header>

      <nav className="fixed inset-x-0 bottom-0 z-10 border-t border-ink-800 bg-ink-950/95 px-2 pb-[env(safe-area-inset-bottom)] backdrop-blur sm:static sm:mb-6 sm:border-0 sm:bg-transparent sm:px-0">
        <ul className="mx-auto flex max-w-3xl gap-0.5 sm:gap-1 sm:rounded-2xl sm:bg-ink-900 sm:p-1">
          {tabs.map(([id, label]) => (
            <li key={id} className="flex-auto">
              <button onClick={() => setTab(id)}
                className={`w-full whitespace-nowrap rounded-xl px-0.5 py-3 text-[12px] font-medium tracking-tight sm:px-1 sm:py-2 sm:text-sm sm:tracking-normal ${tab === id ? 'text-sun sm:bg-ink-800 sm:text-ink-100' : 'text-ink-400 hover:text-ink-100'}`}>{label}</button>
            </li>
          ))}
        </ul>
      </nav>

      {avisos && <Avisos push={push} stations={s} onClose={() => setAvisos(false)} />}
      {!avisos && push.status === 'off' && tab === 'agora' && (
        <button onClick={() => setAvisos(true)} className="card mb-4 flex w-full items-center gap-3 p-3 text-left text-sm hover:bg-ink-850">
          <span className="text-sun"><Bell /></span>
          <span className="flex-1 text-ink-200">Quer ser avisado quando anunciarem um sorteio? <span className="text-sun">Ativar avisos</span></span>
        </button>
      )}

      {(giveaways.error || stations.error) && <p className="card mb-4 p-3 text-sm text-rose">Erro ao carregar: {(giveaways.error ?? stations.error).message}</p>}
      {tab === 'agora' && <Feed giveaways={giveaways.data} stations={s} now={now} />}
      {tab === 'agenda' && <Agenda giveaways={giveaways.data} stations={s} now={now} />}
      {tab === 'vencedores' && <Vencedores winners={winners.data} error={winners.error} giveaways={giveaways.data} stations={s} now={now} isAdmin={isAdmin} onChange={winners.reload} />}
      {tab === 'chat' && <Chat />}
      {tab === 'radios' && <Radios stations={s} chunks={chunks.data} now={now} />}
      {tab === 'sistema' && member && <Sistema stations={s} chunks={chunks.data} settings={settings.data} isAdmin={isAdmin} now={now} reloadSettings={settings.reload} />}
    </div>
  );
}
