import { useEffect, useRef, useState } from 'react';
import { StationChip } from './Giveaways.jsx';
import { relative } from '../lib/time.js';

/** Toca o stream oficial direto no navegador (HLS via hls.js onde não há suporte nativo). */
function Player({ stream, onStop }) {
  const audio = useRef(null);
  const [err, setErr] = useState(null);
  useEffect(() => {
    const el = audio.current;
    let hls;
    (async () => {
      try {
        if (stream.format === 'hls' && !el.canPlayType('application/vnd.apple.mpegurl')) {
          const { default: Hls } = await import('hls.js');
          hls = new Hls();
          hls.loadSource(stream.url);
          hls.attachMedia(el);
        } else {
          el.src = stream.url;
        }
        await el.play();
      } catch (e) { setErr('Não foi possível tocar agora.'); }
    })();
    return () => { hls?.destroy(); el.pause(); el.removeAttribute('src'); el.load(); };
  }, [stream]);
  return (
    <div className="mt-3 flex items-center gap-3 rounded-xl bg-ink-950/60 p-2">
      <audio ref={audio} controls className="h-9 w-full" />
      <button className="btn-ghost px-3 py-1.5" onClick={onStop}>Parar</button>
      {err && <span className="text-xs text-rose">{err}</span>}
    </div>
  );
}

export function Radios({ stations, chunks, now }) {
  const [playing, setPlaying] = useState(null);
  const list = Object.values(stations ?? {}).sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name));
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {list.map((s) => {
        const mine = (chunks ?? []).filter((c) => c.station_id === s.id);
        const last = mine[0];
        const hourAgo = now - 3_600_000;
        const covered = mine.filter((c) => c.status === 'analyzed' && Date.parse(c.round_start) >= hourAgo).reduce((a, c) => a + Math.min(c.audio_s ?? 0, 120), 0);
        const pct = Math.min(100, Math.round((covered / 3600) * 100));
        const stream = (s.station_streams ?? []).sort((a, b) => a.priority - b.priority)[0];
        const state = !s.active ? ['Desativada', 'bg-ink-800 text-ink-400'] : s.capture_enabled ? ['Monitorando', 'bg-emerald-400/15 text-emerald-300'] : ['Pausada', 'bg-ink-800 text-ink-300'];
        return (
          <div key={s.id} className="card p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-2">
                <StationChip station={s} id={s.id} />
                {s.frequency && <span className="text-xs tabular-nums text-ink-500">FM {s.frequency.replace('.', ',')}</span>}
              </span>
              <span className={`chip ${state[1]}`}>
                {state[0] === 'Monitorando' && <span className="live-dot size-1.5 rounded-full bg-emerald-300" />}
                {state[0]}
              </span>
            </div>
            {!s.active && s.inactive_reason && <p className="mt-2 text-xs text-ink-500">{s.inactive_reason}</p>}
            {s.capture_enabled && (
              <div className="mt-3 space-y-1 text-xs text-ink-400">
                <div className="flex justify-between"><span>Cobertura na última hora</span><span className="text-ink-200">{pct}%</span></div>
                <div className="h-1.5 overflow-hidden rounded-full bg-ink-800"><div className="h-full rounded-full bg-emerald-400" style={{ width: `${pct}%` }} /></div>
                {last && <p>Último trecho {relative(last.round_start, now)} · {last.status === 'failed' ? <span className="text-rose">falhou</span> : last.status}</p>}
              </div>
            )}
            {stream && s.active && (playing === s.id
              ? <Player stream={stream} onStop={() => setPlaying(null)} />
              : <button className="btn-ghost mt-3 w-full" onClick={() => setPlaying(s.id)}>▶ Ouvir ao vivo</button>)}
          </div>
        );
      })}
    </div>
  );
}
