import { useEffect, useState } from 'react';
import { DEFAULT_PREFS, currentSubscription, isIOS, isStandalone, pushSupported, savePrefs, sendTest, serverPrefs, subscribe, unsubscribe } from '../lib/push.js';
import { StationChip } from './Giveaways.jsx';

/** Estado dos avisos neste aparelho: 'unsupported' | 'ios-install' | 'denied' | 'off' | 'on'. */
export function usePush() {
  const [st, setSt] = useState({ status: 'loading', sub: null, prefs: null });
  async function refresh() {
    if (!pushSupported()) return setSt({ status: isIOS() && !isStandalone() ? 'ios-install' : 'unsupported', sub: null, prefs: null });
    if (Notification.permission === 'denied') return setSt({ status: 'denied', sub: null, prefs: null });
    try {
      const sub = await currentSubscription();
      const prefs = sub && Notification.permission === 'granted' ? await serverPrefs(sub) : null;
      setSt({ status: sub && prefs ? 'on' : 'off', sub, prefs });
    } catch {
      setSt({ status: 'off', sub: null, prefs: null });
    }
  }
  useEffect(() => { refresh(); }, []);
  return { ...st, refresh, setSt };
}

function Toggle({ on, onChange, label, hint }) {
  return (
    <label className="flex cursor-pointer items-start gap-3 py-1.5">
      <input type="checkbox" className="mt-0.5 size-4 accent-sun" checked={on} onChange={(e) => onChange(e.target.checked)} />
      <span>
        <span className="text-sm text-ink-100">{label}</span>
        {hint && <span className="block text-xs text-ink-500">{hint}</span>}
      </span>
    </label>
  );
}

export function Avisos({ push, stations, onClose }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const active = Object.values(stations ?? {}).filter((s) => s.active).sort((a, b) => a.name.localeCompare(b.name));
  const prefs = { ...DEFAULT_PREFS, ...(push.prefs ?? {}) };
  const chosen = prefs.stations ?? active.map((s) => s.id);

  async function run(fn, ok) {
    setBusy(true); setMsg(null);
    try { await fn(); if (ok) setMsg({ tone: 'ok', text: ok }); } catch (e) { setMsg({ tone: 'error', text: e.message }); }
    setBusy(false);
  }
  const update = (patch) => run(async () => {
    const next = { ...prefs, ...patch };
    await savePrefs(push.sub, next);
    push.setSt((s) => ({ ...s, prefs: next }));
  });
  const toggleStation = (id) => {
    const set = new Set(chosen);
    set.has(id) ? set.delete(id) : set.add(id);
    update({ stations: set.size === active.length ? null : [...set] });
  };

  return (
    <section className="card mb-6 p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="font-semibold">Avisos no celular</h2>
          <p className="text-sm text-ink-400">Quando uma rádio anunciar um sorteio, o Radar avisa. Se vierem vários juntos, chegam num aviso só (no máximo um a cada 10 min). Sorteio com horário ganha lembrete 5 min antes.</p>
        </div>
        {onClose && <button className="text-ink-400 hover:text-ink-100" aria-label="Fechar" onClick={onClose}>✕</button>}
      </div>

      {push.status === 'loading' && <p className="mt-3 text-sm text-ink-500">Verificando…</p>}
      {push.status === 'ios-install' && (
        <p className="mt-3 rounded-xl bg-ink-950/60 p-3 text-sm text-ink-200">
          No iPhone, os avisos só funcionam com o Radar instalado: toque em <b>Compartilhar</b> → <b>Adicionar à Tela de Início</b>, abra o Radar pelo ícone e ative aqui.
        </p>
      )}
      {push.status === 'unsupported' && <p className="mt-3 text-sm text-ink-400">Este navegador não recebe avisos. Use o Chrome, Edge, Firefox ou o Safari do iPhone (com o Radar instalado).</p>}
      {push.status === 'denied' && <p className="mt-3 text-sm text-rose">Os avisos estão bloqueados para este site. Libere em Configurações do site → Notificações e recarregue a página.</p>}
      {push.status === 'off' && (
        <button className="btn-primary mt-4 w-full sm:w-auto" disabled={busy}
          onClick={() => run(async () => { await subscribe(prefs); await push.refresh(); }, 'Pronto! Avisos ligados neste aparelho.')}>
          {busy ? 'Ativando…' : '🔔 Ativar avisos neste aparelho'}
        </button>
      )}

      {push.status === 'on' && (
        <div className="mt-4 space-y-4">
          <p className="flex items-center gap-2 text-sm text-emerald-300"><span className="size-2 rounded-full bg-emerald-400" /> Avisos ligados neste aparelho</p>
          <div>
            <p className="mb-2 text-xs font-medium uppercase tracking-wide text-ink-500">Rádios</p>
            <div className="flex flex-wrap gap-2">
              {active.map((s) => (
                <button key={s.id} disabled={busy} onClick={() => toggleStation(s.id)} className={`rounded-full transition ${chosen.includes(s.id) ? '' : 'opacity-35 grayscale'}`}>
                  <StationChip station={s} id={s.id} />
                </button>
              ))}
            </div>
          </div>
          <div className="border-t border-ink-800 pt-2">
            <Toggle on={prefs.reminders !== false} onChange={(v) => update({ reminders: v })} label="Lembrete 5 min antes" hint="Quando a rádio disse o horário (ou a parte do dia)." />
            <Toggle on={prefs.ads === true} onChange={(v) => update({ ads: v })} label="Comerciais com sorteio" hint="Lojas e marcas (“comprou, concorreu”). Desligado por padrão." />
          </div>
          <div className="flex flex-wrap gap-2">
            <button className="btn-ghost" disabled={busy} onClick={() => run(async () => {
              const r = await sendTest();
              if (!r.sent) throw new Error('O aviso de teste não chegou ao serviço de push. Tente desligar e ligar de novo.');
            }, 'Aviso de teste enviado. Deve aparecer em segundos.')}>Enviar aviso de teste</button>
            <button className="btn-ghost text-ink-300" disabled={busy} onClick={() => run(async () => { await unsubscribe(push.sub); await push.refresh(); }, 'Avisos desligados neste aparelho.')}>Desligar</button>
          </div>
        </div>
      )}
      {msg && <p className={`mt-3 text-sm ${msg.tone === 'error' ? 'text-rose' : 'text-emerald-300'}`}>{msg.text}</p>}
    </section>
  );
}
