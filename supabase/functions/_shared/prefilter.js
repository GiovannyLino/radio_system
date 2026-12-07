// Pré-filtro barato: decide quais trechos transcritos vão para o LLM.
// Prioridade é NÃO PERDER anúncio de sorteio; quem descarta falso positivo é o analisador.
//
// Regras (sobre texto normalizado, sem acentos):
//  - termo FORTE (sorteio, promoção, concorra...) sozinho já dispara;
//  - termo FRACO (ganhar, prêmio, ingresso...) dispara se houver, na mesma janela,
//    uma pista de PARTICIPAÇÃO (ligue, WhatsApp, palavra-chave...) ou outro termo fraco.
// Termos fracos sozinhos aparecem demais em letra de música ("ganhar seu amor").

import { normalize } from './text.js';

const STRONG = [
  ['sorteio', /\bsorte(?:io|ios|ar|amos|ando|ado|ada|ados|adas|aremos|a|ia|ei|ou)\b/g],
  ['promocao', /\bpromoc(?:ao|oes)\b/g],
  ['concorra', /\bconcorr(?:a|am|er|endo|e|era|erao|ente|entes)\b/g],
  ['ganhador', /\bganhador(?:a|es|as)?\b/g],
  ['par_de_ingressos', /\bpar(?:es)? de ingressos?\b/g],
  ['vale_compras', /\bvale[- ]?compras?\b/g],
  ['premiacao', /\bpremiac(?:ao|oes)\b/g],
  ['quer_ganhar', /\bquer(?:em)? ganhar\b/g],
  ['ouvinte_numero', /\bouvinte numero\b/g],
  ['regulamento', /\bregulamento\b/g],
];

const WEAK = [
  ['ganhar', /\bganh(?:ar|e|a|ou|am|em|ara|ando|ou)\b/g],
  ['premio', /\bpremi(?:o|os|ado|ada|ados|adas|ar)\b/g],
  ['ingresso', /\bingressos?\b/g],
  ['camarote', /\bcamarotes?\b/g],
  ['viagem', /\bviage(?:m|ns)\b/g],
  ['kit', /\bkits?\b/g],
  ['show', /\bshows?\b/g],
  ['brinde', /\bbrindes?\b/g],
  ['meet', /\bmeet (?:and|&|e) greet\b/g],
];

const PARTICIPATION = [
  ['ligue', /\blig(?:ue|uem|ar|a|ando)\b/g],
  ['telefone', /\btelefone\b/g],
  ['whatsapp', /\b(?:whats ?app|zap|zapzap|uats)\b/g],
  ['mensagem', /\bmensage(?:m|ns)\b/g],
  ['palavra_chave', /\bpalavra[- ]chave\b/g],
  ['cadastro', /\bcadastr(?:o|e|ar|em|ado)\b/g],
  ['participe', /\bparticip(?:e|ar|em|ando|a)\b/g],
  ['inscricao', /\binscr(?:eva|icao|icoes|ever)\b/g],
  ['site', /\b(?:site|aplicativo|app|instagram|insta)\b/g],
  ['numero', /\bnumero\b/g],
];

function findAll(text, rules) {
  const hits = [];
  for (const [term, re] of rules) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text)) !== null) hits.push({ term, index: m.index, match: m[0] });
  }
  return hits.sort((a, b) => a.index - b.index);
}

/**
 * @param {string} text transcrição de uma janela (qualquer caixa/acentuação)
 * @returns {{ candidate: boolean, reason: string|null, strong: object[], weak: object[], participation: object[], normalized: string }}
 */
export function prefilter(text) {
  const normalized = normalize(text);
  const strong = findAll(normalized, STRONG);
  const weak = findAll(normalized, WEAK);
  const participation = findAll(normalized, PARTICIPATION);
  let reason = null;
  if (strong.length > 0) reason = 'forte';
  else if (weak.length > 0 && participation.length > 0) reason = 'fraco+participacao';
  else if (new Set(weak.map((w) => w.term)).size >= 2) reason = 'fracos_multiplos';
  return { candidate: reason !== null, reason, strong, weak, participation, normalized };
}
