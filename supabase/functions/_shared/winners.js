// Ganhadores anunciados no ar: limpeza dos dados pessoais e junção de repetições.
// Fica só o que o locutor disse e que identifica o anúncio (nome, bairro/cidade, detalhe, prêmio).
// Telefone, CPF e e-mail nunca são guardados, mesmo que o modelo os devolva. Função pura; a gravação fica no analyze-task.

import { normalize } from './text.js';

const H = 3_600_000;
const REDACTED = '[dado pessoal]';
// a frase do locutor precisa dizer que alguém ganhou (sem acento, minúsculas). "ficou para", "saiu para",
// "tá levando", "vai faturar" eram descartados (Kiss, 89 FM, Nativa e Top FM, 08 a 10/12); "vou levar" não entra.
const WIN = /\b(ganh\w*|vencedor\w*|venceu|levou|levando|vai levar|leva(?:r)? (?:pra|para) casa|premiad\w*|contemplad\w*|sortead\w*|fatur\w*|parabens|(?:saiu|ficou) (?:pra|para|com))\b/;

// (11) 98765-4321 · 11 98765-4321 · +55 11 3333-3333 · 987654321 — não pega valores como 3.500.000,00
const PHONE = /(?<![\d.,])(?:\+?55[\s.-]?)?(?:\(?\d{2}\)?[\s.-]?)?9?\d{4}[\s.-]?\d{4}(?!\d|[.,]\d)/g;
const CPF = /(?<!\d)\d{3}\.?\d{3}\.?\d{3}-?\d{2}(?!\d)/g;
const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;
const PLACEHOLDER = /^(?:o |a )?(?:ouvinte|ganhador|ganhadora|vencedor|vencedora|voce|nome|dado pessoal|nao (?:dito|informado|citado))$/;

/** Apaga telefone, CPF e e-mail de um texto. */
export function scrubPersonal(s) {
  if (typeof s !== 'string') return s;
  return s.replace(EMAIL, REDACTED).replace(CPF, REDACTED).replace(PHONE, REDACTED);
}

function cleanText(v, max) {
  if (typeof v !== 'string') return null;
  const t = scrubPersonal(v).replace(/\s+/g, ' ').trim().slice(0, max).trim();
  return t ? t : null;
}

/** Nome como foi dito; "[ouvinte]", "ganhador" etc. viram null. */
export function cleanName(v) {
  const t = cleanText(v, 80);
  if (!t) return null;
  const bare = normalize(t.replace(/[[\]().]/g, ' ')).replace(/\s+/g, ' ').trim();
  if (!bare || PLACEHOLDER.test(bare) || t.includes(REDACTED)) return null;
  return t;
}

/** Lista de ganhadores vinda do modelo → até 10 entradas limpas, sem repetir a mesma pessoa. */
export function cleanWinners(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const w of list.slice(0, 10)) {
    if (!w || typeof w !== 'object') continue;
    const row = { nome: cleanName(w.nome), local: cleanText(w.local, 80), detalhe: cleanText(w.detalhe, 160) };
    if (row.local && PLACEHOLDER.test(normalize(row.local.replace(/[[\]]/g, '')))) row.local = null;
    const dup = out.find((o) => (row.nome ? o.nome && sameName(o.nome, row.nome) : !o.nome));
    if (dup) { for (const k of ['local', 'detalhe']) dup[k] ??= row[k]; continue; }
    out.push(row);
  }
  return out;
}

const nameTokens = (s) => normalize(s).replace(/[^\p{L}\p{N} ]/gu, ' ').split(' ').filter((w) => w.length > 1 && !['de', 'da', 'do', 'dos', 'das', 'e'].includes(w));

/** "Carlos" = "Carlos Henrique"; "Carlos Henrique" ≠ "Carlos Alberto". */
export function sameName(a, b) {
  const A = nameTokens(a ?? '');
  const B = nameTokens(b ?? '');
  if (!A.length || !B.length || A[0] !== B[0]) return false;
  if (A.length === 1 || B.length === 1) return true;
  return A.slice(1).some((t) => B.slice(1).includes(t));
}

/** A frase ouvida diz que alguém ganhou? ("ganhou", "a ganhadora é", "parabéns", "foi sorteado"...) */
export const saysWin = (s) => WIN.test(normalize(s ?? ''));

/**
 * Decide o que fazer com cada ganhador de uma detecção de resultado: criar, juntar a um já gravado
 * (mesma rádio, mesmo nome em até 3 h) ou pular.
 * Só vira vencedor quem tem NOME e PRÊMIO, e quando o resultado encerra um sorteio anunciado antes ou a frase
 * do locutor diz que a pessoa ganhou. Corta notícia, depoimento de comercial e história de ouvinte (vistos em 08/12).
 * @param {object} det  detecção gravada (id, station_id, premio, programa, ganhadores, evidencia, spoken_at, confianca)
 * @param {Array<object>} recent  ganhadores recentes das mesmas rádios (inclui os ocultos)
 * @param {{giveawayId?:number|null, giveawayPremio?:string|null}} o  sorteio que este resultado encerrou, se houver
 * @returns {Array<{action:'insert'|'update'|'skip', row?:object, id?:number, patch?:object, reason:string}>}
 */
export function planWinners(det, recent, { giveawayId = null, giveawayPremio = null, now = Date.now() } = {}) {
  const list = cleanWinners(det.ganhadores);
  if (det.categoria !== 'resultado_ou_passado' || !list.length) return [];
  if ((det.confianca ?? 1) < 0.3) return [{ action: 'skip', reason: 'confiança baixa' }];
  const premio = cleanText(det.premio, 200) ?? cleanText(giveawayPremio, 200);
  if (!premio) return [{ action: 'skip', reason: 'sem prêmio' }];
  if (!giveawayId && !saysWin(det.evidencia)) return [{ action: 'skip', reason: 'a frase não diz que alguém ganhou' }];
  const at = det.spoken_at ? Date.parse(det.spoken_at) : now;
  const actions = [];
  for (const p of list) {
    if (!p.nome) { actions.push({ action: 'skip', reason: 'nome não dito' }); continue; }
    const match = recent.find((w) => w.station_id === det.station_id && Math.abs(Date.parse(w.last_seen_at) - at) <= 3 * H
      && w.nome && sameName(w.nome, p.nome));
    if (!match) {
      actions.push({
        action: 'insert', reason: 'novo',
        row: {
          station_id: det.station_id, detection_id: det.id ?? null, giveaway_id: giveawayId,
          nome: p.nome, local: p.local, detalhe: p.detalhe, premio, programa: cleanText(det.programa, 120),
          announced_at: new Date(at).toISOString(), last_seen_at: new Date(at).toISOString(), mentions: 1,
          evidence: cleanText(det.evidencia, 300), confidence: det.confianca ?? null,
        },
      });
      continue;
    }
    const patch = {
      last_seen_at: new Date(Math.max(Date.parse(match.last_seen_at), at)).toISOString(),
      mentions: (match.mentions ?? 1) + 1,
      confidence: Math.min(1, Math.max(match.confidence ?? 0, det.confianca ?? 0) + 0.05),
    };
    for (const k of ['local', 'detalhe']) if (!match[k] && p[k]) patch[k] = p[k];
    if (!match.giveaway_id && giveawayId) patch.giveaway_id = giveawayId;
    actions.push({ action: 'update', id: match.id, patch, reason: 'repetição (mesmo nome)' });
  }
  return actions;
}

