import { useState } from 'react';
import { must, useLive } from '../lib/hooks.js';
import { supabase } from '../lib/supabase.js';
import { fmtTime, pacificMidnight, relative, saoPauloMidnight } from '../lib/time.js';
import { StationChip } from './Giveaways.jsx';

const QUOTA = 1000; // 2 modelos Flash Lite × 500 chamadas/dia (cota grátis do seu projeto)

const fmtBytes = (b) => (b >= 1e9 ? `${(b / 1e9).toLocaleString('pt-BR', { maximumFractionDigits: 2 })} GB` : `${Math.round(b / 1e6).toLocaleString('pt-BR')} MB`);
const fmtHours = (s) => `${(s / 3600).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} h`;

function Stat({ label, value, hint }) {
  return (
    <div className="card p-4">
      <p className="text-xs text-ink-400">{label}</p>
      <p className="mt-1 text-2xl font-bold tabular-nums">{value}</p>
      {hint && <p className="mt-1 text-xs text-ink-500">{hint}</p>}
    </div>
  );
}

export function Sistema({ stations, chunks, settings, isAdmin, now, reloadSettings }) {
  const llm = useLive(() => must(supabase.from('llm_calls').select('model,status,latency_ms,audio_tokens,created_at,error,purpose,retries,requests,exhausted')
    .gte('created_at', new Date(pacificMidnight(now)).toISOString()).order('created_at', { ascending: false }).limit(2000)), ['llm_calls']);
  const all = llm.data ?? [];
  const calls = all.filter((c) => c.purpose !== 'chat');
  const chats = all.filter((c) => c.purpose === 'chat');
  const ok = calls.filter((c) => c.status === 'ok');
  // a cota grátis é por modelo e o Google conta todo pedido (novas tentativas e erros 503 também): mesma conta do banco (llm_calls_today)
  const lite = (m) => /flash-lite/.test(m ?? '');
  const quotaUsed = all.reduce((a, c) => a + (c.requests
    ? Object.entries(c.requests).reduce((s, [m, n]) => s + (lite(m) ? n : 0), 0)
    : (c.status === 'ok' && lite(c.model) ? 1 + (c.retries ?? 0) : 0)), 0);
  const exhausted = [...new Set(all.flatMap((c) => c.exhausted ?? []).filter(lite))];
  const tokens = ok.reduce((a, c) => a + (c.audio_tokens ?? 0), 0);
  const lat = ok.length ? Math.round(ok.reduce((a, c) => a + c.latency_ms, 0) / ok.length / 100) / 10 : null;
  const recent = (chunks ?? []).slice(0, 40);
  const last2h = (chunks ?? []).filter((c) => Date.parse(c.round_start) >= now - 2 * 3_600_000);
  const failed = last2h.filter((c) => c.status === 'failed').length;
  const cfg = settings?.capture ?? {};

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Cota Flash Lite hoje" value={`${quotaUsed} / ${QUOTA}`}
          hint={`${quotaUsed} pedidos (com novas tentativas) · ${ok.length} análises · ${chats.length} perguntas no chat; zera às 4h/5h de Brasília${exhausted.length ? ` · sem cota hoje: ${exhausted.map((m) => m.replace('gemini-', '')).join(', ')}` : ''}`} />
        <Stat label="Tokens de áudio hoje" value={tokens.toLocaleString('pt-BR')} hint="~25 tokens por segundo de áudio" />
        <Stat label="Latência média" value={lat === null ? '—' : `${lat} s`} hint="da chamada ao Gemini" />
        <Stat label="Falhas (2 h)" value={`${failed} / ${last2h.length}`} hint="trechos que não foram analisados" />
      </div>

      <Monitor cfg={cfg} isAdmin={isAdmin} now={now} onChange={reloadSettings} />
      <Uso stations={stations} now={now} />
      <Armazenamento cfg={settings?.retention} last={settings?.retention_last} now={now} />
      {isAdmin && <Usuarios />}

      <section className="card overflow-hidden">
        <h2 className="border-b border-ink-800 px-4 py-3 text-sm font-semibold">Últimos trechos</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="text-ink-500">
              <tr>{['Rodada', 'Rádio', 'Situação', 'Áudio', 'Rajada', 'Tempo', 'Erro'].map((h) => <th key={h} className="px-4 py-2 font-medium">{h}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-ink-800">
              {recent.map((c) => (
                <tr key={c.id} className="text-ink-300">
                  <td className="px-4 py-2 tabular-nums">{fmtTime(c.round_start)}</td>
                  <td className="px-4 py-2"><StationChip station={stations?.[c.station_id]} id={c.station_id} /></td>
                  <td className={`px-4 py-2 ${c.status === 'failed' ? 'text-rose' : c.status === 'analyzed' ? 'text-emerald-300' : 'text-sun'}`}>{c.status}</td>
                  <td className="px-4 py-2 tabular-nums">{c.audio_s ? `${Math.round(c.audio_s)} s` : '—'}</td>
                  <td className="px-4 py-2 tabular-nums">{c.burst_s ? `${Math.round(c.burst_s)} s` : '—'}</td>
                  <td className="px-4 py-2 tabular-nums">{c.wall_ms ? `${Math.round(c.wall_ms / 1000)} s` : '—'}</td>
                  <td className="max-w-64 truncate px-4 py-2 text-ink-500" title={c.error ?? ''}>{c.error ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

function Monitor({ cfg, isAdmin, now, onChange }) {
  const [busy, setBusy] = useState(false);
  const on = cfg.enabled && (!cfg.until || Date.parse(cfg.until) > now);
  async function set(value) {
    setBusy(true);
    await supabase.from('settings').update({ value: { ...cfg, ...value }, updated_at: new Date().toISOString() }).eq('key', 'capture');
    setBusy(false);
    onChange?.();
  }
  return (
    <section className="card flex flex-wrap items-center justify-between gap-3 p-4">
      <div>
        <h2 className="text-sm font-semibold">Monitoramento</h2>
        <p className="text-xs text-ink-400">
          {on ? <>Ligado{cfg.until ? <> até {fmtTime(cfg.until)} ({relative(cfg.until, now)})</> : ' 24 h'}{cfg.phase ? ` · ${cfg.phase}` : ''}</> : 'Desligado'}
        </p>
      </div>
      {isAdmin && (
        <div className="flex gap-2">
          {on ? <button className="btn-ghost" disabled={busy} onClick={() => set({ enabled: false })}>Pausar</button>
            : <button className="btn-primary" disabled={busy} onClick={() => set({ enabled: true, until: null, phase: 'contínuo' })}>Ligar 24 h</button>}
        </div>
      )}
    </section>
  );
}

/** Tamanho do banco e a limpeza automática do que é antigo (função retention, todo dia às 04:10). */
function Armazenamento({ cfg, last, now }) {
  const usage = useLive(() => must(supabase.rpc('storage_usage')), [], []);
  const db = usage.data?.db_mb ?? last?.db_mb ?? null;
  const limit = usage.data?.limit_mb ?? 500;
  const pct = db === null ? 0 : Math.min(100, Math.round((db / limit) * 100));
  const days = cfg?.days ?? 30;
  const n = last?.normal ?? {};
  const total = (x) => (x ? ['sorteios', 'vencedores', 'trechos', 'deteccoes', 'chamadas', 'avisos'].reduce((a, k) => a + (x[k] ?? 0), 0) : 0);
  const fmt = (v) => Number(v).toLocaleString('pt-BR');
  return (
    <section className="card p-4">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-sm font-semibold">Banco de dados</h2>
        <span className="text-sm tabular-nums text-ink-300">{db === null ? '—' : `${fmt(db)} MB`} <span className="text-ink-500">de {limit} MB</span></span>
      </div>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-ink-800">
        <div className={`h-full rounded-full ${pct >= 60 ? 'bg-rose' : 'bg-emerald-400'}`} style={{ width: `${Math.max(pct, 1)}%` }} />
      </div>
      <p className="mt-2 text-xs text-ink-400">
        Limpeza automática todo dia às 04:10: apaga o que tem mais de {days} dias
        (ou mais de {cfg?.days_when_full ?? 7} dias, se o banco passar de {cfg?.max_mb ?? 300} MB).
      </p>
      {last?.at && (
        <p className="mt-1 text-xs text-ink-500">
          Última: {relative(last.at, now)} · {total(n) + total(last.cheio) ? `${fmt(total(n) + total(last.cheio))} registros apagados` : 'nada antigo para apagar'}
          {n.trechos ? ` (${fmt(n.trechos)} trechos, ${fmt(n.sorteios ?? 0)} sorteios)` : ''}
          {last.cheio && ' · banco cheio: guardou só a última semana'}
        </p>
      )}
    </section>
  );
}

/** Áudio capturado e enviado ao Gemini hoje (desde 0h em São Paulo), por rádio. */
function Uso({ stations, now }) {
  const since = saoPauloMidnight(now);
  // recarrega a cada minuto (sem Realtime: cada trecho novo dispararia outra consulta)
  const usage = useLive(() => must(supabase.rpc('capture_usage', { p_since: new Date(since).toISOString() })), [], [since]);
  const rows = (usage.data ?? []).slice().sort((a, b) => b.bytes - a.bytes);
  const bytes = rows.reduce((a, r) => a + Number(r.bytes ?? 0), 0);
  const audio = rows.reduce((a, r) => a + Number(r.audio_s ?? 0), 0);
  const elapsed = Math.max(1, now - since);
  const perDay = bytes * (86_400_000 / elapsed);
  return (
    <section className="card overflow-hidden">
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-ink-800 px-4 py-3">
        <h2 className="text-sm font-semibold">Áudio enviado hoje</h2>
        <p className="text-xs text-ink-400">
          {fmtBytes(bytes)} · {fmtHours(audio)} de áudio{bytes > 0 && elapsed > 3_600_000 ? ` · ritmo ≈ ${fmtBytes(perDay)}/dia` : ''}
        </p>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="text-ink-500">
            <tr>{['Rádio', 'Trechos', 'Analisados', 'Falhas', 'Áudio', 'Enviado'].map((h) => <th key={h} className="px-4 py-2 font-medium">{h}</th>)}</tr>
          </thead>
          <tbody className="divide-y divide-ink-800">
            {rows.map((r) => (
              <tr key={r.station_id} className="tabular-nums text-ink-300">
                <td className="px-4 py-2"><StationChip station={stations?.[r.station_id]} id={r.station_id} /></td>
                <td className="px-4 py-2">{r.chunks}</td>
                <td className="px-4 py-2 text-emerald-300">{r.analyzed}</td>
                <td className={`px-4 py-2 ${Number(r.failed) ? 'text-rose' : ''}`}>{r.failed}</td>
                <td className="px-4 py-2">{fmtHours(Number(r.audio_s ?? 0))}</td>
                <td className="px-4 py-2">{fmtBytes(Number(r.bytes ?? 0))}</td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={6} className="px-4 py-3 text-ink-500">{usage.loading ? 'Carregando…' : 'Nada capturado hoje ainda.'}</td></tr>}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Usuarios() {
  const users = useLive(() => must(supabase.from('profiles').select('id,display_name,role,approved,is_guest,created_at').eq('is_guest', false).order('created_at')), ['profiles']);
  const pending = (users.data ?? []).filter((u) => !u.approved);
  if (!pending.length) return null;
  return (
    <section className="card p-4">
      <h2 className="mb-3 text-sm font-semibold">Pedidos de acesso</h2>
      <ul className="space-y-2">
        {pending.map((u) => (
          <li key={u.id} className="flex items-center justify-between gap-2 text-sm">
            <span>{u.display_name}</span>
            <button className="btn-primary px-3 py-1" onClick={async () => { await supabase.from('profiles').update({ approved: true }).eq('id', u.id); users.reload(); }}>Aprovar</button>
          </li>
        ))}
      </ul>
    </section>
  );
}
