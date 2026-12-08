import { useMemo, useState } from 'react';
import { supabase } from '../lib/supabase.js';
import { dayKey, dayLabel, fmtTime, relative } from '../lib/time.js';
import { StationChip } from './Giveaways.jsx';

const norm = (s) => (s ?? '').normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase();

function Trophy() {
  return (
    <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0V4Z" />
      <path d="M17 6h2.5a1.5 1.5 0 0 1 0 3H17M7 6H4.5a1.5 1.5 0 0 0 0 3H7" />
    </svg>
  );
}

function WinnerCard({ w, station, giveaway, now, isAdmin, onChange }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  // "ganhou kit churrasco" no detalhe só repete o título
  const about = [w.local, /^ganh/.test(norm(w.detalhe)) ? null : w.detalhe].filter(Boolean).join(' · ');

  async function act(kind) {
    if (kind === 'delete' && !confirm(`Apagar o registro de ${w.nome ?? 'este ganhador'}? Não dá para desfazer.`)) return;
    setBusy(true);
    setErr(null);
    const q = supabase.from('winners');
    const { error } = kind === 'delete' ? await q.delete().eq('id', w.id) : await q.update({ hidden: !w.hidden }).eq('id', w.id);
    setBusy(false);
    if (error) setErr(error.message);
    else onChange?.();
  }

  return (
    <article className={`card p-4 ${w.hidden ? 'opacity-60' : ''}`}>
      <div className="flex items-start gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-full bg-sun/15 text-sun"><Trophy /></span>
        <div className="min-w-0 flex-1">
          <h3 className="text-lg font-bold leading-snug">
            <span className="text-ink-100">{w.nome}</span>
            <span className="mx-1.5 text-sm font-medium text-ink-400">ganhou</span>
            <span className="text-sun">{w.premio}</span>
          </h3>
          {about && <p className="mt-0.5 text-sm text-ink-400">{about}</p>}
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <StationChip station={station} id={w.station_id} />
        {w.programa && <span className="chip bg-ink-800 text-ink-300">{w.programa}</span>}
        {w.mentions > 1 && <span className="chip bg-ink-800 text-ink-400">citado {w.mentions}×</span>}
        {w.confidence != null && w.confidence < 0.6 && <span className="chip bg-amber-500/15 text-amber-300">Conferir</span>}
        {w.hidden && <span className="chip bg-ink-800 text-ink-300">Oculto</span>}
      </div>
      {giveaway && <p className="mt-2 text-xs text-ink-500">Resultado do sorteio “{giveaway.premio ?? 'sem prêmio citado'}” anunciado antes na rádio.</p>}

      {w.evidence && (
        <blockquote className="mt-3 border-l-2 border-ink-700 pl-3 text-sm italic text-ink-300">
          “{w.evidence}”
          <footer className="mt-1 text-xs not-italic text-ink-500">
            anunciado às {fmtTime(w.announced_at)} ({relative(w.announced_at, now)})
          </footer>
        </blockquote>
      )}
      {!w.evidence && <p className="mt-3 text-xs text-ink-500">anunciado às {fmtTime(w.announced_at)} ({relative(w.announced_at, now)})</p>}

      {isAdmin && (
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-ink-800 pt-3">
          <button className="btn-ghost px-3 py-1.5 text-xs" disabled={busy} onClick={() => act('hide')}>{w.hidden ? 'Mostrar de novo' : 'Ocultar'}</button>
          <button className="btn-ghost px-3 py-1.5 text-xs text-rose" disabled={busy} onClick={() => act('delete')}>Apagar</button>
          {err && <span className="text-xs text-rose">{err}</span>}
        </div>
      )}
    </article>
  );
}

export function Vencedores({ winners, error, giveaways, stations, now, isAdmin, onChange }) {
  const [q, setQ] = useState('');
  const [station, setStation] = useState('');
  const byId = useMemo(() => Object.fromEntries((giveaways ?? []).map((g) => [g.id, g])), [giveaways]);
  // só quem tem nome e prêmio (o banco já exige; aqui é a garantia da tela)
  const all = useMemo(() => (winners ?? []).filter((w) => w.nome && w.premio), [winners]);
  const withWinners = useMemo(() => [...new Set(all.map((w) => w.station_id))]
    .map((id) => ({ id, name: stations[id]?.name ?? id })).sort((a, b) => a.name.localeCompare(b.name)), [all, stations]);

  const days = useMemo(() => {
    const words = norm(q).split(/\s+/).filter(Boolean);
    const list = all.filter((w) => (!station || w.station_id === station) && (!words.length || words.every((t) =>
      norm([w.nome, w.local, w.detalhe, w.premio, w.programa, stations[w.station_id]?.name].join(' ')).includes(t))));
    const m = new Map();
    for (const w of list) {
      const k = dayKey(w.announced_at);
      if (!m.has(k)) m.set(k, []);
      m.get(k).push(w);
    }
    return [...m.entries()].sort(([a], [b]) => b.localeCompare(a))
      .map(([k, items]) => [k, items.sort((a, b) => Date.parse(b.announced_at) - Date.parse(a.announced_at))]);
  }, [all, q, station, stations]);

  if (error) return <p className="card p-4 text-sm text-rose">Erro ao carregar os vencedores: {error.message}</p>;
  if (!winners) return <p className="text-sm text-ink-500">Carregando…</p>;

  return (
    <div className="space-y-6">
      <p className="text-sm text-ink-400">
        Quem ganhou, com o prêmio e a rádio, como o locutor disse no ar. O nome e a cidade podem ter erro de audição.
      </p>

      {all.length > 0 && (
        <div className="flex gap-2">
          <input className="input flex-1" type="search" placeholder="Buscar nome, cidade ou prêmio" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar vencedor" />
          {withWinners.length > 1 && (
            <select className="input w-auto max-w-[40%]" value={station} onChange={(e) => setStation(e.target.value)} aria-label="Filtrar por rádio">
              <option value="">Todas as rádios</option>
              {withWinners.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          )}
        </div>
      )}

      {!all.length && (
        <p className="card p-6 text-sm text-ink-400">
          Nenhum ganhador anunciado ainda. Quando um locutor disser quem ganhou, ele aparece aqui com o nome, a cidade, o prêmio e a rádio.
        </p>
      )}
      {all.length > 0 && !days.length && (
        <p className="text-sm text-ink-500">
          Nenhum vencedor{q.trim() && ` com “${q.trim()}”`}{station && ` na ${stations[station]?.name ?? station}`} nos últimos 30 dias.
        </p>
      )}

      {days.map(([k, items]) => (
        <section key={k} className="space-y-3">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-ink-400">{dayLabel(items[0].announced_at, now)} <span className="text-ink-500">· {items.length}</span></h2>
          {items.map((w) => (
            <WinnerCard key={w.id} w={w} station={stations[w.station_id]} giveaway={w.giveaway_id ? byId[w.giveaway_id] : null} now={now} isAdmin={isAdmin} onChange={onChange} />
          ))}
        </section>
      ))}

      {all.length > 0 && <p className="text-xs text-ink-500">Os registros ficam 30 dias. Telefone, documento e endereço nunca são guardados.</p>}
    </div>
  );
}
