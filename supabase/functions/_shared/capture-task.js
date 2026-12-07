// Tarefa de captura: grava ~110 s de cada rádio da rodada AO MESMO TEMPO (um worker para todas),
// envia cada trecho à Files API do Gemini e, se a rodada estiver completa, dispara a análise.
// Contar quadros sem decodificar custa ~2 ms de CPU por rádio por rodada, então um worker dá conta de todas.

import { env } from './env.js';
import { captureStream } from './stream.js';
import { uploadFile, deleteFile } from './gemini.js';
import * as db from './db.js';
import { WORKER_ID, WORKER_STARTED } from './http.js';

async function captureOne(fnName, job, seconds) {
  const { chunk_id: id, station_id: stationId, url, format } = job;
  const t0 = Date.now();
  await db.update('capture_chunks', `id=eq.${id}&status=eq.dispatched`, {
    status: 'capturing', function_name: fnName, worker_id: WORKER_ID, worker_age_ms: t0 - WORKER_STARTED, started_at: new Date(t0).toISOString(),
  });
  let fileName = null;
  try {
    const cap = await captureStream({ url, format: format ?? undefined, seconds });
    if (cap.durationS < 5) throw new Error(`áudio insuficiente (${cap.durationS.toFixed(1)} s, ${cap.bytes.length} bytes)`);
    const tUp = Date.now();
    // prazo curto: o worker inteiro (todas as rádios) precisa terminar antes de 150 s
    const file = await uploadFile({ bytes: cap.bytes, mime: cap.mime, displayName: `radar-${stationId}-${id}`, timeoutMs: 25_000 });
    fileName = file.name;
    const [row] = await db.update('capture_chunks', `id=eq.${id}&status=eq.capturing`, {
      status: 'uploaded',
      audio_start: cap.audioStart?.toISOString() ?? null,
      audio_end: cap.audioEnd?.toISOString() ?? null,
      audio_s: +cap.durationS.toFixed(3),
      bytes: cap.bytes.length,
      frames: cap.frames,
      sample_rate: cap.sampleRate,
      mime: cap.mime,
      burst_s: cap.burstS,
      connect_ms: cap.connectMs,
      capture_wall_ms: cap.wallMs,
      upload_ms: Date.now() - tUp,
      wall_ms: Date.now() - t0,
      skipped_bytes: cap.skippedBytes,
      reconnects: cap.reconnects,
      gap_s: cap.gapS,
      gemini_file: file.name,
      gemini_uri: file.uri,
    });
    if (!row) {
      // o despachante já deu este trecho como perdido (timeout): não deixa arquivo órfão no Google
      await deleteFile(file.name).catch(() => {});
      return { ok: false, error: 'trecho expirou antes do fim da captura' };
    }
    return { ok: true };
  } catch (err) {
    await db.update('capture_chunks', `id=eq.${id}`, { status: 'failed', error: String(err?.message ?? err).slice(0, 500), wall_ms: Date.now() - t0 }).catch(() => {});
    if (fileName) await deleteFile(fileName).catch(() => {});
    return { ok: false, error: String(err?.message ?? err) };
  }
}

/** Aceita { jobs: [...] } (rodada inteira) ou um job só (formato antigo). */
export function captureTask(fnName) {
  return async (payload) => {
    const jobs = (Array.isArray(payload?.jobs) ? payload.jobs : [payload]).filter((j) => j?.chunk_id && j?.url && j?.round_start);
    if (!jobs.length) return { ok: false, error: 'campos faltando' };
    const seconds = Number(env('CAPTURE_SECONDS', '110'));
    const results = await Promise.all(jobs.map((j) => captureOne(fnName, j, seconds)));
    // quem terminar a rodada por último reivindica e chama o analyze (uma chamada ao Gemini para todas as rádios)
    let claimed = 0;
    for (const round of new Set(jobs.map((j) => j.round_start))) {
      const ids = await db.rpc('claim_round', { p_round: round });
      if (Array.isArray(ids) && ids.length) {
        claimed += ids.length;
        await db.invokeFunction('analyze', { chunk_ids: ids });
      }
    }
    return { ok: true, captured: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, claimed };
  };
}
