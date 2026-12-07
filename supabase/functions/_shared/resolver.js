// Resolvedor de tempo: converte a expressão de tempo extraída pelo Gemini em janela real
// (início, fim, precisão), no fuso America/Sao_Paulo, usando o tzdata IANA do runtime (Intl).
// Função pura: toda a lógica de calendário fica aqui e é testada em test/resolver.test.js.

export const TZ = 'America/Sao_Paulo';
const MIN = 60_000;
const HOUR = 60 * MIN;

// ------------------------------------------------------------------ fuso
const dtf = new Map();
function parts(ts, tz) {
  let f = dtf.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short' });
    dtf.set(tz, f);
  }
  const o = {};
  for (const p of f.formatToParts(new Date(ts))) o[p.type] = p.value;
  const wd = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[o.weekday];
  return { y: +o.year, m: +o.month, d: +o.day, hh: +o.hour, mm: +o.minute, ss: +o.second, wd };
}

const offsetMs = (ts, tz) => {
  const p = parts(ts, tz);
  return Date.UTC(p.y, p.m - 1, p.d, p.hh, p.mm, p.ss) - Math.floor(ts / 1000) * 1000;
};

/** Hora local (calendário do fuso) → instante UTC. Trata mudança de regra de fuso (horário de verão). */
export function zonedToUtc(y, m, d, hh = 0, mm = 0, tz = TZ) {
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  let ts = guess - offsetMs(guess, tz);
  const again = guess - offsetMs(ts, tz);
  if (again !== ts) ts = again;
  return ts;
}

/** Data local + n dias (calendário, não 24 h fixas). */
function addDays({ y, m, d }, n) {
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}

// ------------------------------------------------------------------ texto
const strip = (s) => (s ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const NUM = { um: 1, uma: 1, dois: 2, duas: 2, tres: 3, quatro: 4, cinco: 5, seis: 6, sete: 7, oito: 8, nove: 9, dez: 10, onze: 11, doze: 12, quinze: 15, vinte: 20, trinta: 30, quarenta: 40, quarentaecinco: 45, cinquenta: 50 };
const WEEKDAYS = [['domingo'], ['segunda'], ['terca'], ['quarta'], ['quinta'], ['sexta'], ['sabado']];

/** "daqui a duas horas" / "em 30 minutos" / "daqui a meia hora" → minutos. */
export function relativeMinutes(expr) {
  const s = strip(expr);
  if (/meia hora/.test(s)) return 30;
  const m = s.match(/(\d+|um|uma|dois|duas|tres|quatro|cinco|seis|sete|oito|nove|dez|onze|doze|quinze|vinte|trinta|quarenta|cinquenta)\s*(hora|minuto|min\b|h\b)/);
  if (!m) return null;
  const n = /^\d+$/.test(m[1]) ? Number(m[1]) : NUM[m[1]];
  const unit = m[2].startsWith('h') ? 60 : 1;
  let total = n * unit;
  if (unit === 60 && /e meia/.test(s)) total += 30;
  return total;
}

/** "17h", "17:30", "às 5 da tarde", "meio-dia" → { hh, mm } ou null. */
export function parseClock(expr) {
  const s = strip(expr);
  if (/meio[- ]dia/.test(s)) return { hh: 12, mm: 0 };
  if (/meia[- ]noite/.test(s)) return { hh: 0, mm: 0 };
  let m = s.match(/(\d{1,2})\s*(?:h|:)\s*(\d{2})?/);
  if (!m) m = s.match(/\bas\s+(\d{1,2})(?!\d)/);
  if (!m) {
    const w = s.match(/\bas\s+(uma|duas|tres|quatro|cinco|seis|sete|oito|nove|dez|onze|doze)\b/);
    if (!w) return null;
    m = [null, String(NUM[w[1]])];
  }
  let hh = Number(m[1]);
  const mm = m[2] ? Number(m[2]) : 0;
  if (hh < 12 && /(da tarde|da noite)/.test(s)) hh += 12;
  if (hh > 23 || mm > 59) return null;
  return { hh, mm };
}

const PERIODS = {
  madrugada: [0, 0, 6, 0],
  manha: [6, 0, 12, 0],
  tarde: [12, 0, 18, 0],
  noite: [18, 0, 23, 59],
};
export function periodOf(text) {
  const s = strip(text);
  for (const k of Object.keys(PERIODS)) if (s.includes(k)) return k;
  return null;
}

function dayOffset(text) {
  const s = strip(text);
  if (/depois de amanha/.test(s)) return 2;
  if (/amanha/.test(s)) return 1;
  if (/semana que vem|proxima semana/.test(s) && !weekdayOf(s)) return 7;
  if (/hoje|hj/.test(s)) return 0;
  return null;
}

function weekdayOf(text) {
  const s = strip(text);
  for (let i = 0; i < 7; i++) if (WEEKDAYS[i].some((w) => s.includes(w))) return i;
  return null;
}

const hhmm = (str) => {
  const [h, m] = String(str).split(':').map(Number);
  return { hh: h, mm: m || 0 };
};

/** Programa citado (por nome, sem acento) na grade da rádio, se houver. */
function findProgram(programs, name, wd) {
  if (!programs?.length || !name) return null;
  const n = strip(name).replace(/^(no |do |da )?programa\s+/, '').trim();
  return programs.find((p) => (strip(p.name).includes(n) || n.includes(strip(p.name))) && (!p.days || p.days.includes(wd))) ?? null;
}

// ------------------------------------------------------------------ resolver
/**
 * @param {object} tempo     { tipo, expressao, minutos, dia, periodo, horario, gatilho }
 * @param {Date|number|string} spokenAt   hora em que a frase foi ao ar
 * @param {object} [o]
 * @param {Array<{name:string, days?:number[], start:string, end:string}>} [o.programs]  grade da rádio (dias 0=domingo)
 * @returns {{ start: Date|null, end: Date|null, precision: 'exata'|'aproximada'|'condicional'|'em_andamento'|'desconhecida', condition: string|null, alertNow: boolean, rule: string }}
 */
export function resolveTime(tempo, spokenAt, { programs = [], tz = TZ } = {}) {
  const t0 = new Date(spokenAt).getTime();
  const tipo = tempo?.tipo ?? 'nao_dito';
  const expr = [tempo?.expressao, tempo?.dia, tempo?.periodo, tempo?.horario].filter(Boolean).join(' ');
  const out = (start, end, precision, rule, extra = {}) => ({
    start: start === null ? null : new Date(start), end: end === null ? null : new Date(end), precision, rule,
    condition: extra.condition ?? null, alertNow: extra.alertNow ?? false,
  });
  const local = parts(t0, tz);
  const today = { y: local.y, m: local.m, d: local.d };
  const at = (day, { hh, mm }) => zonedToUtc(day.y, day.m, day.d, hh, mm, tz);

  switch (tipo) {
    case 'relativo': {
      const min = Number.isFinite(tempo?.minutos) ? tempo.minutos : relativeMinutes(expr);
      if (!min) return out(t0, null, 'desconhecida', 'relativo_sem_numero', { alertNow: true });
      const c = t0 + min * MIN;
      return out(c - 10 * MIN, c + 10 * MIN, 'exata', 'relativo±10');
    }
    case 'vago_proximo':
      return out(t0, t0 + 30 * MIN, 'aproximada', 'daqui_a_pouco', { alertNow: true });
    case 'em_andamento':
      return out(t0, null, 'em_andamento', 'em_andamento', { alertNow: true });
    case 'condicional':
      return out(t0, null, 'condicional', 'condicional', { condition: tempo?.gatilho ?? tempo?.expressao ?? null, alertNow: true });
    case 'mesmo_horario': {
      const n = dayOffset(expr) ?? 1;
      const day = addDays(today, n);
      const c = at(day, { hh: local.hh, mm: local.mm });
      return out(c - 15 * MIN, c + 15 * MIN, 'exata', `mesmo_horario+${n}d±15`);
    }
    case 'parte_do_dia': {
      const p = periodOf(expr) ?? 'noite';
      const n = dayOffset(expr) ?? 0;
      const day = addDays(today, n);
      const [h1, m1, h2, m2] = PERIODS[p];
      let s = at(day, { hh: h1, mm: m1 });
      const e = at(day, { hh: h2, mm: m2 });
      if (e <= t0) return out(t0, null, 'desconhecida', `parte_do_dia_passada:${p}`, { alertNow: true });
      s = Math.max(s, t0);
      return out(s, e, 'aproximada', `parte_do_dia:${p}+${n}d`);
    }
    case 'horario': {
      const clock = parseClock(tempo?.horario ?? '') ?? parseClock(expr);
      if (!clock) return out(t0, null, 'desconhecida', 'horario_ilegivel', { alertNow: true });
      const wd = weekdayOf(expr);
      let n = dayOffset(expr);
      if (n === null && wd !== null) n = (wd - local.wd + 7) % 7;
      if (n === null) n = 0;
      let c = at(addDays(today, n), clock);
      // "às 17h" dito às 18h, sem dia: entende como o próximo dia
      if (c < t0 - 30 * MIN) c = at(addDays(today, n + (wd !== null ? 7 : 1)), clock);
      return out(c - 10 * MIN, c + 10 * MIN, 'exata', `horario+${n}d±10`);
    }
    case 'dia_semana': {
      const wd = weekdayOf(expr);
      if (wd === null) return out(t0, null, 'desconhecida', 'dia_semana_ilegivel', { alertNow: true });
      const period = periodOf(expr);
      const clock = parseClock(tempo?.horario ?? '');
      // primeira ocorrência daquele dia da semana cuja janela ainda não terminou ("sexta" dito numa sexta de manhã = hoje)
      for (let k = 0; k <= 7; k++) {
        const day = addDays(today, (wd - local.wd + 7) % 7 + k * 7);
        if (k > 0 && (wd - local.wd + 7) % 7 + k * 7 > 7) break;
        let s;
        let e;
        let rule;
        const prog = findProgram(programs, tempo?.periodo ?? tempo?.expressao, wd);
        if (clock) {
          const c = at(day, clock);
          s = c - 10 * MIN; e = c + 10 * MIN; rule = 'dia_semana+horario';
        } else if (prog) {
          s = at(day, hhmm(prog.start)); e = at(day, hhmm(prog.end)); rule = `dia_semana+programa:${prog.name}`;
        } else if (period) {
          const [h1, m1, h2, m2] = PERIODS[period];
          s = at(day, { hh: h1, mm: m1 }); e = at(day, { hh: h2, mm: m2 }); rule = `dia_semana+${period}`;
        } else {
          s = at(day, { hh: 0, mm: 0 }); e = at(day, { hh: 23, mm: 59 }); rule = 'dia_semana_dia_todo';
        }
        if (e > t0) return out(Math.max(s, t0), e, clock ? 'exata' : 'aproximada', rule);
      }
      return out(t0, null, 'desconhecida', 'dia_semana_sem_janela', { alertNow: true });
    }
    default:
      return out(t0, null, 'desconhecida', 'nao_dito', { alertNow: true });
  }
}

export { parts as localParts, HOUR };
