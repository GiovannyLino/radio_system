import { useMemo, useState } from 'react';
import { CANAL, stationColor } from '../lib/supabase.js';
import { dayKey, dayLabel, fmtTime, phase, relative, whenText } from '../lib/time.js';

const TONE = {
  now: 'bg-emerald-400/15 text-emerald-300 ring-emerald-400/30',
  soon: 'bg-sun/15 text-sun ring-sun/30',
  future: 'bg-sky-400/10 text-sky-300 ring-sky-400/20',
  past: 'bg-ink-800 text-ink-400 ring-ink-700',
  unknown: 'bg-ink-800 text-ink-300 ring-ink-700',
};

export function StationChip({ station, id }) {
  const color = stationColor(id);
  return (
    <span className="chip ring-1 ring-inset" style={{ color, backgroundColor: `${color}1a`, '--tw-ring-color': `${color}40` }}>
      <span className="size-1.5 rounded-full" style={{ backgroundColor: color }} />
      {station?.name ?? id}
    </span>
  );
}

export function GiveawayCard({ g, station, now }) {
  const w = whenText(g, now);
  const cp = g.como_participar ?? {};
  const closed = g.status === 'encerrado';
  return (
    <article className={`card p-4 ${closed ? 'opacity-60' : ''}`}>
      <div className="flex flex-wrap items-center gap-2">
        <StationChip station={station} id={g.station_id} />
        {g.kind === 'publicidade' && <span className="chip bg-ink-800 text-ink-300">Comercial</span>}
        {g.status === 'revisar' && <span className="chip bg-amber-500/15 text-amber-300">Conferir</span>}
        {closed && <span className="chip bg-ink-800 text-ink-300">Encerrado</span>}
        {g.time_changed_at && !closed && <span className="chip bg-rose/15 text-rose">Horário mudou</span>}
        {g.mentions > 1 && <span className="chip bg-ink-800 text-ink-400">citado {g.mentions}×</span>}
      </div>

      <h3 className="mt-3 text-base font-semibold leading-snug text-ink-100">{g.premio ?? 'Sorteio anunciado (prêmio não citado)'}</h3>
      {g.programa && <p className="text-sm text-ink-400">{g.programa}</p>}

      <div className={`mt-3 inline-flex flex-wrap items-center gap-x-2 rounded-xl px-3 py-1.5 text-sm ring-1 ring-inset ${TONE[w.tone]}`}>
        <span className="font-medium">{w.label}</span>
        <span className="opacity-80">· {w.hint}</span>
      </div>

      {(cp.canal || cp.contato || cp.palavra_chave || cp.instrucao) && (
        <div className="mt-3 rounded-xl bg-ink-950/60 p-3 text-sm">
          <p className="text-xs font-medium uppercase tracking-wide text-ink-500">Como participar</p>
          <p className="mt-1 text-ink-200">
            {cp.canal && <span className="font-semibold">{CANAL[cp.canal] ?? cp.canal}</span>}
            {cp.contato && <span> · {cp.contato}</span>}
            {cp.palavra_chave && <span> · palavra-chave <b className="text-sun">{cp.palavra_chave}</b></span>}
          </p>
          {cp.instrucao && <p className="mt-1 text-ink-300">{cp.instrucao}</p>}
        </div>
      )}
      {(g.prazo_inscricao || g.regras_citadas) && (
        <p className="mt-2 text-xs text-ink-400">
          {g.prazo_inscricao && <>Prazo: {g.prazo_inscricao}. </>}
          {g.regras_citadas && <>Regras: {g.regras_citadas}</>}
        </p>
      )}

      {g.evidence && (
        <blockquote className="mt-3 border-l-2 border-ink-700 pl-3 text-sm italic text-ink-300">
          “{g.evidence}”
          <footer className="mt-1 text-xs not-italic text-ink-500">
            ouvido às {fmtTime(g.evidence_at ?? g.last_seen_at)} ({relative(g.evidence_at ?? g.last_seen_at, now)})
            {g.confidence != null && <> · confiança {Math.round(g.confidence * 100)}%</>}
          </footer>
        </blockquote>
      )}
    </article>
  );
}

function Section({ title, items, stations, now, empty }) {
  if (!items.length && !empty) return null;
  return (
    <section className="space-y-3">
      <h2 className="text-sm font-semibold uppercase tracking-wide text-ink-400">{title} <span className="text-ink-500">· {items.length}</span></h2>
      {items.length ? items.map((g) => <GiveawayCard key={g.id} g={g} station={stations[g.station_id]} now={now} />)
        : <p className="text-sm text-ink-500">{empty}</p>}
    </section>
  );
}

export function Feed({ giveaways, stations, now }) {
  const [kind, setKind] = useState('radio');
  const groups = useMemo(() => {
    const list = (giveaways ?? []).filter((g) => g.kind === kind);
    const live = [];
    const next = [];
    const open = [];
    const done = [];
    const bucket = { agora: live, proximo: next, sem_horario: open, antigo: open, encerrado: done };
    for (const g of list) bucket[phase(g, now)].push(g);
    next.sort((a, b) => Date.parse(a.start_at) - Date.parse(b.start_at));
    const byRecent = (a, b) => Date.parse(b.last_seen_at) - Date.parse(a.last_seen_at);
    return { live: live.sort(byRecent), next, open: open.sort(byRecent), done: done.sort(byRecent).slice(0, 20) };
  }, [giveaways, kind, now]);

  return (
    <div className="space-y-8">
      <div className="flex gap-2">
        {[['radio', 'Sorteios das rádios'], ['publicidade', 'Comerciais com sorteio']].map(([k, label]) => (
          <button key={k} onClick={() => setKind(k)} className={`chip px-3 py-1.5 text-sm ${kind === k ? 'bg-ink-100 text-ink-950' : 'bg-ink-850 text-ink-300'}`}>{label}</button>
        ))}
      </div>
      <Section title="Acontecendo agora" items={groups.live} stations={stations} now={now} empty="Nada valendo neste momento." />
      <Section title="Próximos" items={groups.next} stations={stations} now={now} empty="Nenhum sorteio com horário marcado ainda." />
      <Section title="Anunciados sem horário" items={groups.open} stations={stations} now={now} />
      <Section title="Encerrados recentemente" items={groups.done} stations={stations} now={now} />
    </div>
  );
}

export function Agenda({ giveaways, stations, now }) {
  const days = useMemo(() => {
    const m = new Map();
    for (const g of giveaways ?? []) {
      if (g.status === 'encerrado' || !g.start_at || g.precision === 'desconhecida') continue;
      const end = g.end_at ? Date.parse(g.end_at) : Date.parse(g.start_at);
      if (end < now - 3_600_000) continue;
      const k = dayKey(g.start_at);
      if (!m.has(k)) m.set(k, []);
      m.get(k).push(g);
    }
    return [...m.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, items]) => [k, items.sort((a, b) => Date.parse(a.start_at) - Date.parse(b.start_at))]);
  }, [giveaways, now]);

  if (!days.length) return <p className="card p-6 text-sm text-ink-400">Nenhum sorteio com horário na agenda. Os anúncios aparecem aqui assim que uma rádio disser quando vai sortear.</p>;
  return (
    <div className="space-y-8">
      {days.map(([k, items]) => (
        <section key={k}>
          <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-ink-400">{dayLabel(items[0].start_at, now)}</h2>
          <ol className="relative space-y-3 border-l border-ink-800 pl-5">
            {items.map((g) => (
              <li key={g.id} className="relative">
                <span className="absolute -left-[25px] top-4 size-2.5 rounded-full ring-4 ring-ink-950" style={{ backgroundColor: stationColor(g.station_id) }} />
                <div className="mb-1 text-xs font-medium text-ink-400">
                  {fmtTime(g.start_at)}{g.end_at && ` – ${fmtTime(g.end_at)}`} · {relative(g.start_at, now)}
                </div>
                <GiveawayCard g={g} station={stations[g.station_id]} now={now} />
              </li>
            ))}
          </ol>
        </section>
      ))}
    </div>
  );
}
