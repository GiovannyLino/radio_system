// "Quando" de um sorteio em texto, no fuso de São Paulo (avisos e chat). Mesma regra da tela do site.

export const TZ = 'America/Sao_Paulo';
const DAY = 86_400_000;

const timeFmt = new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, hour: '2-digit', minute: '2-digit' });
const keyFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const longFmt = new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, weekday: 'long', day: '2-digit', month: '2-digit' });
const nowFmt = new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });

export const fmtTime = (d) => timeFmt.format(new Date(d));
export const fmtNow = (d) => nowFmt.format(new Date(d));
const dayKey = (d) => keyFmt.format(new Date(d));

export function dayLabel(d, now = Date.now()) {
  const k = dayKey(d);
  if (k === dayKey(now)) return 'hoje';
  if (k === dayKey(now + DAY)) return 'amanhã';
  if (k === dayKey(now - DAY)) return 'ontem';
  return longFmt.format(new Date(d)).replace(',', '');
}

/** "Valendo agora" que não foi ouvido de novo nesse tempo pode já ter acabado. */
export const STALE_MS = 6 * 3_600_000;

/**
 * Fase de um sorteio: 'agora' | 'proximo' | 'sem_horario' | 'antigo' | 'encerrado'.
 * Mesma regra da aba Agora do site (apps/web/src/lib/time.js → phase).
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

/** "amanhã por volta das 17:02", "hoje entre 18:00 e 23:59", "valendo agora", "horário não informado". */
export function describeWhen(g, now = Date.now()) {
  const s = g.start_at ? Date.parse(g.start_at) : null;
  const e = g.end_at ? Date.parse(g.end_at) : null;
  if (phase(g, now) === 'antigo') {
    return `estava valendo quando foi ouvido (${dayLabel(g.last_seen_at, now)} ${fmtTime(g.last_seen_at)}); pode já ter acabado`;
  }
  switch (g.precision) {
    case 'exata': {
      const mid = s !== null && e !== null ? (s + e) / 2 : s;
      return `${dayLabel(mid, now)} por volta das ${fmtTime(mid)}`;
    }
    case 'aproximada':
      return e !== null && dayKey(s) === dayKey(e)
        ? `${dayLabel(s, now)} entre ${fmtTime(s)} e ${fmtTime(e)}`
        : `${dayLabel(s, now)} a partir das ${fmtTime(s)}`;
    case 'em_andamento':
      return 'valendo agora';
    case 'condicional':
      return g.condition ? `quando ${g.condition}` : 'quando a rádio der o sinal';
    default:
      return 'horário não informado';
  }
}

export const CANAL = {
  telefone: 'ligue', whatsapp: 'WhatsApp', site: 'site', app: 'app', redes_sociais: 'redes sociais', presencial: 'presencial', outro: 'outro',
};

/** "WhatsApp 11 99999-0000 · palavra-chave MIX". */
export function describeHow(cp) {
  if (!cp) return '';
  const parts = [];
  if (cp.canal || cp.contato) parts.push([CANAL[cp.canal] ?? cp.canal, cp.contato].filter(Boolean).join(' '));
  if (cp.palavra_chave) parts.push(`palavra-chave ${cp.palavra_chave}`);
  if (!parts.length && cp.instrucao) parts.push(cp.instrucao);
  return parts.join(' · ');
}
