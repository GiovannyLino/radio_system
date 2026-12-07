// Consolidador: decide se uma detecção é um sorteio novo, uma nova menção de um sorteio já
// conhecido (mesma rádio + prêmio parecido + janela compatível) ou o encerramento de um.
// Função pura; a gravação fica no analyze-task.

import { normalize } from './text.js';
import { resolveTime } from './resolver.js';

const STOP = new Set(['um', 'uma', 'uns', 'umas', 'o', 'a', 'os', 'as', 'de', 'do', 'da', 'dos', 'das', 'para', 'pra', 'pro', 'no', 'na', 'nos', 'nas', 'e', 'com', 'em', 'ao', 'sorteio', 'sorteios', 'premio', 'promocao']);
const RANK = { exata: 4, aproximada: 3, em_andamento: 2, condicional: 2, desconhecida: 1 };
const H = 3_600_000;

export function prizeTokens(s) {
  return new Set(normalize(s ?? '').replace(/[^\p{L}\p{N} ]/gu, ' ').split(' ').filter((w) => w.length > 1 && !STOP.has(w))
    .map((w) => w.replace(/s$/, '')));
}

export function prizeSimilarity(a, b) {
  const A = prizeTokens(a);
  const B = prizeTokens(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const t of A) if (B.has(t)) inter++;
  return inter / (A.size + B.size - inter);
}

function windowsCompatible(g, start, end) {
  const gs = g.start_at ? Date.parse(g.start_at) : null;
  if (gs === null || !start) return true;
  const ge = g.end_at ? Date.parse(g.end_at) : gs;
  const s = start.getTime();
  const e = end ? end.getTime() : s;
  if (s <= ge && e >= gs) return true; // sobrepõem
  return Math.abs(s - gs) <= 3 * H;
}

/**
 * @param {object} det       linha de detecção (categoria, premio, programa, tempo, como_participar, evidencia, spoken_at, confianca, station_id)
 * @param {Array<object>} recent   giveaways ativos da mesma rádio vistos nas últimas 12 h
 * @returns {{ action: 'insert'|'update'|'close'|'skip', giveawayId?: number, row?: object, patch?: object, reason: string }}
 */
export function consolidate(det, recent, { programs = [], now = Date.now() } = {}) {
  const spokenAt = det.spoken_at ? new Date(det.spoken_at) : new Date(now);
  const kind = det.categoria === 'publicidade_com_sorteio' ? 'publicidade' : 'radio';
  const same = recent.filter((g) => g.station_id === det.station_id && g.status !== 'encerrado' && Date.parse(g.last_seen_at) >= spokenAt.getTime() - 12 * H);

  if (det.categoria === 'resultado_ou_passado') {
    const target = same.filter((g) => g.kind === 'radio')
      .map((g) => ({ g, sim: prizeSimilarity(g.premio, det.premio) }))
      .filter((x) => x.sim >= 0.4)
      .sort((a, b) => b.sim - a.sim)[0];
    if (!target) return { action: 'skip', reason: 'resultado sem sorteio ativo correspondente' };
    return {
      action: 'close', giveawayId: target.g.id, reason: `resultado (prêmio ${target.sim.toFixed(2)})`,
      patch: { status: 'encerrado', last_seen_at: spokenAt.toISOString(), expires_at: new Date(now + 30 * 24 * H).toISOString() },
    };
  }

  const t = resolveTime(det.tempo, spokenAt, { programs });
  const match = same.filter((g) => g.kind === kind)
    .map((g) => ({ g, sim: prizeSimilarity(g.premio, det.premio) }))
    .filter(({ g, sim }) => (sim >= 0.4 || (!g.premio && !det.premio && g.programa && g.programa === det.programa)) && windowsCompatible(g, t.start, t.end))
    .sort((a, b) => b.sim - a.sim)[0];

  const timeFields = {
    start_at: t.start?.toISOString() ?? null, end_at: t.end?.toISOString() ?? null,
    precision: t.precision, condition: t.condition, time_rule: t.rule, tempo: det.tempo ?? null,
  };

  if (!match) {
    return {
      action: 'insert', reason: 'novo',
      row: {
        station_id: det.station_id, kind, status: (det.confianca ?? 1) < 0.6 ? 'revisar' : 'ativo',
        premio: det.premio ?? null, programa: det.programa ?? null, como_participar: det.como_participar ?? null,
        prazo_inscricao: det.prazo_inscricao ?? null, regras_citadas: det.regras_citadas ?? null,
        ...timeFields, alert_now: t.alertNow,
        first_seen_at: spokenAt.toISOString(), last_seen_at: spokenAt.toISOString(), mentions: 1,
        confidence: det.confianca ?? null, evidence: det.evidencia, evidence_at: spokenAt.toISOString(),
      },
    };
  }

  const g = match.g;
  const patch = {
    last_seen_at: new Date(Math.max(Date.parse(g.last_seen_at), spokenAt.getTime())).toISOString(),
    mentions: (g.mentions ?? 1) + 1,
    confidence: Math.min(1, Math.max(g.confidence ?? 0, det.confianca ?? 0) + 0.05),
    evidence: det.evidencia, evidence_at: spokenAt.toISOString(),
  };
  if (g.status === 'revisar' && (det.confianca ?? 0) >= 0.6) patch.status = 'ativo';
  // completa campos que estavam vazios
  for (const k of ['premio', 'programa', 'prazo_inscricao', 'regras_citadas']) if (!g[k] && det[k]) patch[k] = det[k];
  if (det.como_participar && (!g.como_participar || !g.como_participar.canal)) patch.como_participar = det.como_participar;
  // horário: fica o mais preciso; se um horário exato mudou mais de 15 min, avisa
  const oldRank = RANK[g.precision] ?? 0;
  const newRank = RANK[t.precision] ?? 0;
  const moved = g.start_at && t.start && Math.abs(Date.parse(g.start_at) - t.start.getTime()) > 15 * 60_000;
  if (newRank > oldRank || (newRank === oldRank && newRank === RANK.exata && moved)) {
    Object.assign(patch, timeFields);
    if (moved && oldRank === RANK.exata) patch.time_changed_at = new Date(now).toISOString();
  }
  return { action: 'update', giveawayId: g.id, patch, reason: `menção (prêmio ${match.sim.toFixed(2)})` };
}
