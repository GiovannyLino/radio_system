// Grava um trecho de um stream de rádio (AAC/MP3 contínuo) por N segundos, sem decodificar.
// Devolve o áudio em quadros inteiros, a duração exata e a hora real (borda ao vivo) de início e fim.
// Se o servidor derrubar a conexão antes do fim, reconecta e emenda; o pedaço repetido pela rajada
// da reconexão é cortado pela hora real de cada quadro.

import { FrameCounter, LiveClock, MIME, adtsHeader, guessFormat, mp3Header } from './audio.js';

export const USER_AGENT = 'RadarDeSorteios/0.1 (uso pessoal; monitoramento de anuncios)';

/** Só aceita https e hosts que não sejam de rede interna. */
export function assertPublicHttps(url) {
  const u = new URL(url);
  if (u.protocol !== 'https:') throw new Error('stream precisa ser https');
  const h = u.hostname.toLowerCase();
  if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) throw new Error('host interno');
  if (/^(10|127|0)\./.test(h) || /^192\.168\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) || /^169\.254\./.test(h) || h.includes(':')) {
    throw new Error('IP privado/literal não permitido');
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Uma conexão: lê até o prazo, até o servidor encerrar ou até travar. */
async function readSegment({ url, format, deadline, stallMs, now, fetchImpl }) {
  const ctrl = new AbortController();
  const tc = now();
  let res;
  try {
    res = await fetchImpl(url, { signal: ctrl.signal, redirect: 'follow', headers: { 'user-agent': USER_AGENT, accept: '*/*' } });
  } catch (err) {
    throw new Error(`falha ao conectar: ${err?.message ?? err}`);
  }
  const connectMs = now() - tc;
  if (!res.ok || !res.body) throw new Error(`stream HTTP ${res.status}`);
  const contentType = res.headers.get('content-type') ?? '';
  const fmt = format ?? guessFormat(contentType, res.url || url);
  if (!fmt) throw new Error(`formato desconhecido (content-type: ${contentType})`);
  if (res.url) assertPublicHttps(res.url); // destino final do redirecionamento

  const counter = new FrameCounter(fmt);
  const clock = new LiveClock();
  const reader = res.body.getReader();
  let stalled = false;
  let ended = false;
  let stallTimer;
  const armStall = () => {
    clearTimeout(stallTimer);
    stallTimer = setTimeout(() => { stalled = true; ctrl.abort(); }, stallMs);
  };
  const endTimer = setTimeout(() => ctrl.abort(), Math.max(0, deadline - now()) + 100);
  let reads = 0;
  armStall();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) { ended = now() < deadline; break; }
      const at = now();
      reads++;
      counter.push(value);
      clock.observe(at, counter.durationS);
      armStall();
      if (at >= deadline) break;
    }
  } catch (err) {
    if (!ctrl.signal.aborted) ended = true; // conexão caiu no meio
  } finally {
    clearTimeout(stallTimer);
    clearTimeout(endTimer);
    ctrl.abort();
    try { await reader.cancel(); } catch { /* já encerrado */ }
  }
  return { fmt, contentType, finalUrl: res.url || url, connectMs, counter, clock, reads, stalled, ended };
}

/** Corta do começo os quadros que somam `seconds` (o trecho que a reconexão repetiu). */
export function trimStart(bytes, fmt, seconds) {
  const header = fmt === 'aac' ? adtsHeader : mp3Header;
  let i = 0;
  let cut = 0;
  let frames = 0;
  while (i < bytes.length && cut < seconds) {
    const h = header(bytes, i);
    if (!h) break;
    cut += h.samples / h.rate;
    i += h.len;
    frames++;
  }
  return { bytes: bytes.subarray(i), cutS: cut, cutFrames: frames };
}

/**
 * @param {object} o
 * @param {string} o.url
 * @param {'aac'|'mp3'} [o.format]       se omitido, deduz pelo Content-Type
 * @param {number} o.seconds            tempo de relógio lendo o stream
 * @param {number} [o.stallMs=20000]    sem dados por esse tempo → encerra a conexão
 * @param {number} [o.maxReconnects=3]
 * @param {number} [o.minRemainingMs=3000]  só reconecta se ainda faltar pelo menos isso
 */
export async function captureStream({ url, format, seconds, stallMs = 20_000, maxReconnects = 3, minRemainingMs = 3000, now = Date.now, fetchImpl = fetch }) {
  assertPublicHttps(url);
  const t0 = now();
  const deadline = t0 + seconds * 1000;
  const segs = [];
  let fmt = format;
  for (;;) {
    let seg;
    try {
      seg = await readSegment({ url, format: fmt, deadline, stallMs, now, fetchImpl });
    } catch (err) {
      if (!segs.length) throw err; // a primeira conexão precisa funcionar
      break;
    }
    fmt = seg.fmt;
    if (seg.counter.durationS > 0) segs.push(seg);
    const retry = (seg.ended || seg.stalled) && segs.length <= maxReconnects && deadline - now() > minRemainingMs;
    if (!retry) break;
    await sleep(300);
  }
  if (!segs.length) throw new Error('stream travado (sem dados)');

  // emenda as conexões pela hora real: o que a rajada da reconexão repetiu sai; buraco fica registrado
  const first = segs[0];
  const startMs = first.clock.startMs();
  const pieces = [first.counter.bytes()];
  let durationS = first.counter.durationS;
  let frames = first.counter.frames;
  let endMs = startMs + first.counter.durationS * 1000;
  let gapS = 0;
  let overlapS = 0;
  for (const seg of segs.slice(1)) {
    const s = seg.clock.startMs();
    const overlap = (endMs - s) / 1000;
    let bytes = seg.counter.bytes();
    let dur = seg.counter.durationS;
    let fr = seg.counter.frames;
    if (overlap > 0) {
      const t = trimStart(bytes, fmt, overlap);
      bytes = t.bytes;
      dur -= t.cutS;
      fr -= t.cutFrames;
      overlapS += t.cutS;
    } else {
      gapS += -overlap;
    }
    if (dur <= 0.05) continue;
    pieces.push(bytes);
    durationS += dur;
    frames += fr;
    endMs = Math.max(endMs, s + seg.counter.durationS * 1000);
  }
  const out = new Uint8Array(pieces.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of pieces) { out.set(p, o); o += p.length; }

  return {
    format: fmt,
    mime: MIME[fmt],
    bytes: out,
    frames,
    sampleRate: first.counter.sampleRate,
    durationS,
    audioStart: startMs === null ? null : new Date(startMs),
    audioEnd: startMs === null ? null : new Date(startMs + Math.round((durationS + gapS) * 1000)),
    burstS: +first.clock.burstS.toFixed(2),
    connectMs: first.connectMs,
    wallMs: now() - t0,
    reads: segs.reduce((n, s) => n + s.reads, 0),
    skippedBytes: segs.reduce((n, s) => n + s.counter.skippedBytes, 0),
    stalled: segs.some((s) => s.stalled),
    reconnects: segs.length - 1,
    gapS: +gapS.toFixed(2),
    overlapS: +overlapS.toFixed(2),
    finalUrl: first.finalUrl,
    contentType: first.contentType,
  };
}
