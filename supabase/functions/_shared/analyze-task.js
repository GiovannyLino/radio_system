// Tarefa de análise: uma chamada ao Gemini com os trechos da rodada (áudio na Files API),
// grava as detecções com hora real e apaga os arquivos no Google.

import { env } from './env.js';
import { generateJsonRouted, deleteFile, QuotaError } from './gemini.js';
import { SYSTEM, PROMPT_VERSION, buildParts, responseSchema, toDetections } from './analysis.js';
import { consolidate } from './consolidate.js';
import { planWinners } from './winners.js';
import * as db from './db.js';

const MAX_ATTEMPTS = 3;
// Google sobrecarregado (503) ou sem cota não é defeito do trecho: ele espera um modelo livre por até 50 min
// (o arquivo fica 48 h na Files API). Em 10/12, desistir após 3 tentativas (~6 min) apagou 262 trechos sem análise.
const MAX_WAIT_MS = 50 * 60_000;
const idsIn = (list) => `id=in.(${list.map((c) => c.id).join(',')})`;

/** Pedidos enviados por modelo (o Google conta todos, inclusive novas tentativas e 503) e modelos que o Google deu como sem cota hoje. */
export const quotaFields = (x) => ({
  requests: x?.requests && Object.keys(x.requests).length ? x.requests : null,
  exhausted: x?.exhausted?.length ? x.exhausted : null,
});

/** Modelos em ordem de preferência, sem os que já gastaram a cota diária (RPD) no dia do Pacífico. */
export async function availableModels() {
  const models = env('GEMINI_MODELS', 'gemini-3.5-flash-lite,gemini-3.1-flash-lite').split(',').map((m) => m.trim()).filter(Boolean);
  const rpd = Number(env('GEMINI_RPD', '500'));
  const margin = Number(env('GEMINI_RPD_MARGIN', '10'));
  const used = new Map((await db.rpc('llm_calls_today')).map((r) => [r.model, Number(r.calls)]));
  return models.filter((m) => (used.get(m) ?? 0) < rpd - margin);
}

export async function analyzeTask({ chunk_ids: ids } = {}) {
  if (!Array.isArray(ids) || !ids.length) return { ok: false, error: 'chunk_ids vazio' };
  const list = ids.map(Number).filter(Number.isInteger).join(',');
  const rows = await db.select('capture_chunks',
    `id=in.(${list})&status=eq.analyzing&select=id,station_id,audio_start,audio_s,mime,gemini_file,gemini_uri,attempts,stations(name,web_delay_s)&order=station_id,audio_start`);
  const chunks = rows.filter((r) => r.gemini_uri && r.audio_start).map((r) => ({
    id: r.id, stationId: r.station_id, stationName: r.stations?.name ?? r.station_id, webDelayS: r.stations?.web_delay_s ?? 0,
    audioStart: r.audio_start, audioS: r.audio_s, mime: r.mime, fileUri: r.gemini_uri, fileName: r.gemini_file, attempts: r.attempts,
  }));
  if (!chunks.length) return { ok: true, analyzed: 0 };
  const chunkIds = chunks.map((c) => c.id);
  const inIds = `id=in.(${chunkIds.join(',')})`;
  const withSpeech = env('EVAL_SPEECH', '0') === '1';

  // Google sobrecarregado há pouco: não gasta pedido (os 503 contam na cota); o trecho segue guardado
  const pauseS = Number(await db.rpc('analysis_pause_s', { p_minutes: Number(env('GEMINI_PAUSE_MIN', '4')) })) || 0;
  if (pauseS > 0) {
    const old = chunks.filter((c) => Date.now() - Date.parse(c.audioStart) > MAX_WAIT_MS);
    const keep = chunks.filter((c) => !old.includes(c));
    if (keep.length) await db.update('capture_chunks', idsIn(keep), { status: 'uploaded' });
    if (old.length) {
      await db.update('capture_chunks', idsIn(old), { status: 'failed', error: 'análise: Google sobrecarregado por mais de 50 min' });
      await deleteAll(old, idsIn(old));
    }
    return { ok: false, paused: pauseS, waiting: keep.length, gaveUp: old.length };
  }

  let r;
  try {
    const models = await availableModels();
    if (!models.length) throw new QuotaError('cota diária de todos os modelos atingida (contagem local)', null, null);
    r = await generateJsonRouted({
      models, system: SYSTEM, user: buildParts(chunks, { withSpeech }), schema: responseSchema({ withSpeech }), temperature: 0,
      // 503 → passa direto ao próximo modelo (16/12: repetir no mesmo modelo dobrou os pedidos gastos na sobrecarga)
      serverRetries: 0,
    });
  } catch (err) {
    const quota = err instanceof QuotaError;
    await db.insert('llm_calls', [{
      model: err.model ?? null, prompt_version: PROMPT_VERSION, chunk_ids: chunkIds, status: quota ? 'quota' : 'error',
      skipped: err.skipped?.length ? err.skipped : null, error: String(err?.message ?? err).slice(0, 500),
      ...quotaFields(err),
    }]);
    // devolve para nova tentativa (o despachante reenvia) ou desiste e apaga o áudio no Google
    const attempts = Math.max(...chunks.map((c) => c.attempts)) + 1;
    const waitable = quota || err?.transient === true;
    const now = Date.now();
    const giveUp = chunks.filter((c) => (waitable ? now - Date.parse(c.audioStart) > MAX_WAIT_MS : attempts >= MAX_ATTEMPTS));
    const keep = chunks.filter((c) => !giveUp.includes(c));
    const error = `análise: ${String(err?.message ?? err).slice(0, 300)}`;
    if (keep.length) await db.update('capture_chunks', idsIn(keep), { status: 'uploaded', attempts, error });
    if (giveUp.length) {
      await db.update('capture_chunks', idsIn(giveUp), { status: 'failed', attempts, error });
      await deleteAll(giveUp, idsIn(giveUp));
    }
    return { ok: false, error: String(err?.message ?? err), waiting: keep.length, gaveUp: giveUp.length };
  }

  const audioTokens = r.usage.byModality?.find((m) => m.modality === 'AUDIO')?.tokenCount ?? null;
  await db.insert('llm_calls', [{
    model: r.model, prompt_version: PROMPT_VERSION, chunk_ids: chunkIds, status: 'ok', latency_ms: r.latencyMs,
    input_tokens: r.usage.input, audio_tokens: audioTokens, output_tokens: r.usage.output, thinking_tokens: r.usage.thinking,
    retries: r.retries, skipped: r.skipped.length ? r.skipped : null, ...quotaFields(r),
  }]);

  const webDelayS = Object.fromEntries(chunks.map((c) => [c.stationId, c.webDelayS]));
  const { rows: detections, speech } = toDetections(r.json, chunks, { webDelayS });
  let consolidated = 0;
  if (detections.length) {
    const inserted = await db.insert('detections', detections.map((d) => ({ ...d, model: r.model, prompt_version: PROMPT_VERSION })),
      { onConflict: 'chunk_id,evidencia', ignoreDuplicates: true, returning: true });
    consolidated = await consolidateAll(inserted ?? []);
  }
  if (speech.length) {
    await db.insert('eval_speech', speech.map((s) => ({ chunk_id: s.chunkId, text: s.text })), { onConflict: 'chunk_id' });
  }
  await db.update('capture_chunks', inIds, { status: 'analyzed', analyzed_at: new Date().toISOString(), error: null });
  await deleteAll(chunks, inIds);
  return { ok: true, analyzed: chunks.length, detections: detections.length, consolidated, model: r.model };
}

/** Junta cada detecção nova a um sorteio (novo, nova menção ou encerramento), em ordem de fala. */
export async function consolidateAll(dets) {
  if (!dets.length) return 0;
  const stations = [...new Set(dets.map((d) => d.station_id))];
  const since = new Date(Date.now() - 13 * 3_600_000).toISOString();
  const inStations = `station_id=in.(${stations.map((s) => `"${s}"`).join(',')})`;
  const recent = await db.select('giveaways', `${inStations}&status=neq.encerrado&last_seen_at=gte.${since}&order=last_seen_at.desc&limit=200`);
  const progRows = await db.select('programs', `${inStations}&select=station_id,name,days,start_time,end_time`);
  const programsOf = (sid) => progRows.filter((p) => p.station_id === sid).map((p) => ({ name: p.name, days: p.days, start: p.start_time.slice(0, 5), end: p.end_time.slice(0, 5) }));
  const winners = dets.some((d) => d.ganhadores?.length)
    ? await db.select('winners', `${inStations}&last_seen_at=gte.${new Date(Date.now() - 4 * 3_600_000).toISOString()}&order=last_seen_at.desc&limit=200`).catch(() => [])
    : [];
  let n = 0;
  for (const d of [...dets].sort((a, b) => String(a.spoken_at).localeCompare(String(b.spoken_at)))) {
    const c = consolidate(d, recent, { programs: programsOf(d.station_id) });
    let giveawayId = c.giveawayId ?? null;
    let closedPremio = null;
    if (c.action === 'insert') {
      const [g] = await db.insert('giveaways', [c.row], { returning: true });
      giveawayId = g.id;
      recent.unshift(g);
    } else if (c.action === 'update' || c.action === 'close') {
      const [g] = await db.update('giveaways', `id=eq.${c.giveawayId}`, c.patch);
      const i = recent.findIndex((x) => x.id === c.giveawayId);
      if (g && i >= 0) recent[i] = g;
      if (c.action === 'close') closedPremio = g?.premio ?? null;
    }
    await db.update('detections', `id=eq.${d.id}`, { giveaway_id: giveawayId, consolidation: `${c.action}: ${c.reason}` });
    if (c.action !== 'skip') n++;
    // ganhadores são um extra: uma falha aqui não pode travar a rodada (o trecho ficaria preso e o áudio no Google)
    if (d.ganhadores?.length) {
      await saveWinners(d, c.action === 'close' ? { giveawayId, giveawayPremio: closedPremio } : {}, winners).catch((e) => console.error('ganhadores:', e.message));
    }
  }
  return n;
}

/** Grava os ganhadores anunciados numa detecção de resultado (novo ou repetição de um já gravado). */
async function saveWinners(det, closed, recent) {
  for (const a of planWinners(det, recent, closed)) {
    if (a.action === 'insert') {
      const [w] = await db.insert('winners', [a.row], { returning: true });
      if (w) recent.unshift(w);
    } else if (a.action === 'update') {
      const [w] = await db.update('winners', `id=eq.${a.id}`, a.patch);
      const i = recent.findIndex((x) => x.id === a.id);
      if (w && i >= 0) recent[i] = w;
    }
  }
}

async function deleteAll(chunks, inIds) {
  const results = await Promise.allSettled(chunks.filter((c) => c.fileName).map((c) => deleteFile(c.fileName)));
  if (results.every((x) => x.status === 'fulfilled')) {
    await db.update('capture_chunks', inIds, { gemini_deleted_at: new Date().toISOString() });
  }
}
