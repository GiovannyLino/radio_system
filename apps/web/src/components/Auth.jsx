import { useState } from 'react';
import { supabase } from '../lib/supabase.js';
import { Logo } from './Logo.jsx';

/** Entra sem cadastro (usuário anônimo do Supabase). A sessão fica salva neste aparelho. */
function GuestButton({ onError }) {
  const [busy, setBusy] = useState(false);
  async function go() {
    setBusy(true);
    const { error } = await supabase.auth.signInAnonymously();
    setBusy(false);
    if (error) onError(traduz(error.message));
  }
  return (
    <div>
      <button type="button" className="btn-ghost w-full" disabled={busy} onClick={go}>{busy ? 'Entrando…' : 'Entrar como convidado'}</button>
      <p className="mt-1.5 text-center text-xs text-ink-500">Sem cadastro. Fica salvo neste aparelho.</p>
    </div>
  );
}

export function Login({ onBack }) {
  const [mode, setMode] = useState('entrar');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    const fn = mode === 'entrar'
      ? supabase.auth.signInWithPassword({ email, password })
      : supabase.auth.signUp({ email, password, options: { emailRedirectTo: window.location.origin } });
    const { data, error } = await fn;
    setBusy(false);
    if (error) return setMsg({ tone: 'error', text: traduz(error.message) });
    if (mode === 'criar' && !data.session) setMsg({ tone: 'ok', text: 'Conta criada. Confirme pelo link que enviamos ao seu e-mail e depois entre.' });
  }

  return (
    <div className="mx-auto flex min-h-dvh max-w-sm flex-col justify-center px-6">
      <div className="mb-8 flex items-center gap-3">
        <Logo className="size-11" />
        <div>
          <h1 className="text-xl font-bold">Radar de Sorteios</h1>
          <p className="text-sm text-ink-400">Rádios de São Paulo, ouvidas por você.</p>
        </div>
      </div>
      <form onSubmit={submit} className="card space-y-3 p-5">
        <div className="mb-1 flex rounded-xl bg-ink-950 p-1 text-sm">
          {['entrar', 'criar'].map((m) => (
            <button key={m} type="button" onClick={() => setMode(m)}
              className={`flex-1 rounded-lg py-1.5 font-medium ${mode === m ? 'bg-ink-800 text-ink-100' : 'text-ink-400'}`}>
              {m === 'entrar' ? 'Entrar' : 'Criar conta'}
            </button>
          ))}
        </div>
        <input className="input" type="email" required autoComplete="email" placeholder="seu@email.com" value={email} onChange={(e) => setEmail(e.target.value)} />
        <input className="input" type="password" required minLength={8} autoComplete={mode === 'entrar' ? 'current-password' : 'new-password'}
          placeholder="Senha (mín. 8 caracteres)" value={password} onChange={(e) => setPassword(e.target.value)} />
        <button className="btn-primary w-full" disabled={busy}>{busy ? 'Aguarde…' : mode === 'entrar' ? 'Entrar' : 'Criar conta'}</button>
        {msg && <p className={`text-sm ${msg.tone === 'error' ? 'text-rose' : 'text-emerald-300'}`}>{msg.text}</p>}
      </form>
      <div className="mt-4">
        {onBack
          ? <button className="btn-ghost w-full" onClick={onBack}>Voltar como convidado</button>
          : <><div className="mb-4 flex items-center gap-3 text-xs text-ink-500"><span className="h-px flex-1 bg-ink-800" />ou<span className="h-px flex-1 bg-ink-800" /></div>
            <GuestButton onError={(text) => setMsg({ tone: 'error', text })} /></>}
      </div>
      <p className="mt-6 text-center text-xs text-ink-500">Uso pessoal. O Radar só avisa: nunca participa, liga ou manda mensagem para as rádios.</p>
    </div>
  );
}

export function Pending({ profile, onApproved }) {
  const [code, setCode] = useState('');
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);

  async function claim(e) {
    e.preventDefault();
    setBusy(true);
    const { data, error } = await supabase.rpc('claim_admin', { p_code: code.trim().toUpperCase() });
    setBusy(false);
    if (error || !data) return setMsg('Código inválido ou já usado.');
    onApproved();
  }

  return (
    <div className="mx-auto flex min-h-dvh max-w-sm flex-col justify-center px-6">
      <div className="card space-y-4 p-6">
        <Logo className="size-10" />
        <h1 className="text-lg font-bold">Aguardando aprovação</h1>
        <p className="text-sm text-ink-300">Olá, {profile?.display_name}. Sua conta foi criada e precisa ser aprovada pelo administrador.</p>
        <form onSubmit={claim} className="space-y-2 border-t border-ink-800 pt-4">
          <label className="text-xs text-ink-400">É o dono do Radar? Use o código de administrador:</label>
          <input className="input font-mono tracking-widest" placeholder="XXXX-XXXX-XXXX" value={code} onChange={(e) => setCode(e.target.value)} />
          <button className="btn-primary w-full" disabled={busy || code.length < 10}>Ativar como administrador</button>
          {msg && <p className="text-sm text-rose">{msg}</p>}
        </form>
        <div className="space-y-2 border-t border-ink-800 pt-4">
          <p className="text-xs text-ink-400">Enquanto isso, dá para usar como convidado:</p>
          <button className="btn-ghost w-full" onClick={async () => { await supabase.auth.signOut(); await supabase.auth.signInAnonymously(); }}>Continuar como convidado</button>
          <button className="w-full py-2 text-sm text-ink-400 hover:text-ink-100" onClick={() => supabase.auth.signOut()}>Sair</button>
        </div>
      </div>
    </div>
  );
}

function traduz(m) {
  if (/Invalid login credentials/i.test(m)) return 'E-mail ou senha incorretos.';
  if (/Email not confirmed/i.test(m)) return 'Confirme seu e-mail pelo link enviado antes de entrar.';
  if (/already registered/i.test(m)) return 'Este e-mail já tem conta. Use "Entrar".';
  if (/rate limit/i.test(m)) return 'Muitas tentativas. Aguarde alguns minutos.';
  if (/anonymous sign-ins are disabled/i.test(m)) return 'A entrada como convidado está desligada no momento.';
  if (/captcha/i.test(m)) return 'Verificação de segurança falhou. Recarregue a página.';
  return m;
}
