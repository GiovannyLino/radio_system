// Datas sempre exibidas no fuso de São Paulo, qualquer que seja o fuso do aparelho.
export const TZ = 'America/Sao_Paulo';

const timeFmt = new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, hour: '2-digit', minute: '2-digit' });
const dayFmt = new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, weekday: 'long', day: '2-digit', month: 'long' });
const keyFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });

export const fmtTime = (d) => timeFmt.format(new Date(d));
export const dayKey = (d) => keyFmt.format(new Date(d));

export function dayLabel(d, now = Date.now()) {
  const k = dayKey(d);
  if (k === dayKey(now)) return 'Hoje';
  if (k === dayKey(now + 86_400_000)) return 'Amanhã';
  if (k === dayKey(now - 86_400_000)) return 'Ontem';
  const s = dayFmt.format(new Date(d));
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** "em 1 h 20 min", "há 5 min", "agora". */
export function relative(d, now = Date.now()) {
  const diff = new Date(d).getTime() - now;
  const abs = Math.abs(diff);
  if (abs < 60_000) return 'agora';
  const min = Math.round(abs / 60_000);
  const h = Math.floor(min / 60);
  const m = min % 60;
  const txt = h >= 24 ? `${Math.round(h / 24)} d` : h ? `${h} h${m ? ` ${m} min` : ''}` : `${m} min`;
  return diff > 0 ? `em ${txt}` : `há ${txt}`;
}

/** "Valendo agora" que não foi ouvido de novo nesse tempo pode já ter acabado. */
const STALE_MS = 6 * 3_600_000;

/**
 * Fase de um sorteio: 'agora' | 'proximo' | 'sem_horario' | 'antigo' | 'encerrado'.
 * Mesma regra do chat (supabase/functions/_shared/when.js → phase).
 */
export function phase(g, now = Date.now()) {
  const s = g.start_at ? Date.parse(g.start_at) : null;
  const e = g.end_at ? Date.parse(g.end_at) : null;
  if (g.status === 'encerrado' || (e !== null && e < now)) return 'encerrado';
  if (g.precision === 'em_andamento' || g.precision === 'condicional') {
    return now - Date.parse(g.last_seen_at) <= STALE_MS ? 'agora' : 'antigo';
  }
  // sem horário dito: start_at é só a hora em que foi ouvido, não quando acontece
  if (g.precision === 'desconhecida' || s === null) return 'sem_horario';
  return s <= now ? 'agora' : 'proximo';
}

/** Texto de "quando" de um sorteio, conforme a precisão do resolvedor. */
export function whenText(g, now = Date.now()) {
  const s = g.start_at ? new Date(g.start_at).getTime() : null;
  const e = g.end_at ? new Date(g.end_at).getTime() : null;
  if (phase(g, now) === 'antigo') {
    return { label: 'Estava valendo', hint: `ouvido ${relative(g.last_seen_at, now)}; pode já ter acabado`, tone: 'unknown' };
  }
  switch (g.precision) {
    case 'exata': {
      const mid = s !== null && e !== null ? (s + e) / 2 : s;
      return { label: `${dayLabel(mid, now)}, por volta das ${fmtTime(mid)}`, hint: mid > now ? relative(mid, now) : (e && e > now ? 'acontecendo agora' : 'já passou'), tone: tone(s, e, now) };
    }
    case 'aproximada':
      return { label: `${dayLabel(s, now)}, entre ${fmtTime(s)} e ${fmtTime(e)}`, hint: s > now ? relative(s, now) : (e > now ? 'janela aberta' : 'janela encerrada'), tone: tone(s, e, now) };
    case 'em_andamento':
      return { label: 'Valendo agora', hint: `anunciado ${relative(g.first_seen_at, now)}`, tone: 'now' };
    case 'condicional':
      return { label: g.condition ? `Quando ${g.condition}` : 'Condicional', hint: 'fique ouvindo', tone: 'now' };
    default:
      return { label: 'Horário não informado', hint: `anunciado ${relative(g.first_seen_at, now)}`, tone: 'unknown' };
  }
}

function tone(s, e, now) {
  if (s === null) return 'unknown';
  if (e !== null && e < now) return 'past';
  if (s <= now) return 'now';
  return s - now < 30 * 60_000 ? 'soon' : 'future';
}

/** Meia-noite de hoje no fuso `tz`, em ms UTC. */
function midnightIn(tz, now) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const p = Object.fromEntries(f.formatToParts(new Date(now)).map((x) => [x.type, x.value]));
  return now - ((+p.hour * 60 + +p.minute) * 60 + +p.second) * 1000 - (now % 1000);
}

/** Início do "dia" da cota do Gemini (meia-noite do Pacífico). */
export const pacificMidnight = (now = Date.now()) => midnightIn('America/Los_Angeles', now);
/** Início do dia em São Paulo. */
export const saoPauloMidnight = (now = Date.now()) => midnightIn(TZ, now);
