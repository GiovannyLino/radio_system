import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { captureTask } from '../supabase/functions/_shared/capture-task.js';
import { captureStream } from '../supabase/functions/_shared/stream.js';
import { mockFetch, setEnv, isRest, realFetch, aacStreamResponse } from './helpers.js';

beforeEach(() => setEnv({ CAPTURE_SECONDS: '1' }));
afterEach(() => { globalThis.fetch = realFetch; delete process.env.CAPTURE_SECONDS; });

const job = (id, station, url) => ({ chunk_id: id, station_id: station, url, format: 'aac', round_start: '2026-12-07T21:00:00Z' });

test('captura: um worker grava todas as rádios da rodada juntas e chama o analyze uma vez', async () => {
  let uploads = 0;
  const calls = mockFetch([
    [(m, u) => u.startsWith('https://radio-a.exemplo.com/'), () => aacStreamResponse()],
    [(m, u) => u.startsWith('https://radio-b.exemplo.com/'), () => new Response('fora do ar', { status: 503 })],
    [(m, u) => u.startsWith('https://radio-c.exemplo.com/'), () => aacStreamResponse()],
    [(m, u) => m === 'POST' && u.endsWith('/upload/v1beta/files'), { status: 200, headers: { 'x-goog-upload-url': 'https://upload.google/x' } }],
    [(m, u) => u === 'https://upload.google/x', () => ({ body: { file: { name: `files/f${++uploads}`, uri: `https://g/files/f${uploads}` } } })],
    [isRest('capture_chunks', 'PATCH'), (init) => ({ body: [{ id: 1, ...JSON.parse(init.body) }] })],
    [isRest('rpc/claim_round', 'POST'), { body: [11, 13] }],
    [(m, u) => u === 'https://proj.supabase.co/functions/v1/analyze', { status: 202, body: {} }],
  ]);
  const r = await captureTask('capture-a')({ jobs: [job(11, 'a', 'https://radio-a.exemplo.com/live'), job(12, 'b', 'https://radio-b.exemplo.com/live'), job(13, 'c', 'https://radio-c.exemplo.com/live')] });
  assert.deepEqual(r, { ok: true, captured: 2, failed: 1, claimed: 2 });
  // as três gravações começaram juntas (antes de qualquer upload)
  const firstUpload = calls.findIndex((c) => c.url.endsWith('/upload/v1beta/files'));
  const streams = calls.map((c, i) => [c.url, i]).filter(([u]) => u.includes('.exemplo.com/'));
  assert.equal(streams.length, 3);
  assert.ok(streams.every(([, i]) => i < firstUpload));
  const patches = calls.filter((c) => c.method === 'PATCH').map((c) => ({ url: c.url, status: c.body.status }));
  assert.ok(patches.some((p) => p.url.includes('id=eq.12') && p.status === 'failed'));
  assert.equal(patches.filter((p) => p.status === 'uploaded').length, 2);
  const analyze = calls.filter((c) => c.url.endsWith('/functions/v1/analyze'));
  assert.equal(analyze.length, 1);
  assert.deepEqual(analyze[0].body, { chunk_ids: [11, 13] });
  assert.equal(analyze[0].headers['x-radar-secret'], 's3cr3t');
});

test('captura: servidor derruba a conexão → reconecta e corta o trecho repetido pela rajada', async () => {
  let n = 0;
  const fetchImpl = async () => { n++; return aacStreamResponse(300); }; // 300 quadros = 12,8 s, entregues de uma vez (rajada)
  const t0 = Date.now();
  const r = await captureStream({ url: 'https://radio-a.exemplo.com/live', format: 'aac', seconds: 0.8, minRemainingMs: 0, fetchImpl });
  const elapsed = (Date.now() - t0) / 1000;
  assert.ok(n >= 2 && r.reconnects === n - 1, `conexões: ${n}`);
  // sem o corte seriam n × 12,8 s; com o corte, 12,8 s + o tempo real entre as conexões
  assert.ok(r.durationS < 12.8 + elapsed + 0.3, `duração ${r.durationS} (decorrido ${elapsed})`);
  assert.ok(r.durationS >= 12.8, `duração ${r.durationS}`);
  assert.ok(r.overlapS > 10);
  assert.equal(r.bytes.length, r.frames * 180);
});

test('captura: ainda aceita o formato antigo (um job só)', async () => {
  mockFetch([
    [(m, u) => u.startsWith('https://radio-a.exemplo.com/'), () => aacStreamResponse()],
    [(m, u) => m === 'POST' && u.endsWith('/upload/v1beta/files'), { status: 200, headers: { 'x-goog-upload-url': 'https://upload.google/x' } }],
    [(m, u) => u === 'https://upload.google/x', { body: { file: { name: 'files/f1', uri: 'https://g/files/f1' } } }],
    [isRest('capture_chunks', 'PATCH'), { body: [{ id: 11 }] }],
    [isRest('rpc/claim_round', 'POST'), { body: [] }],
  ]);
  const r = await captureTask('capture-b')(job(11, 'a', 'https://radio-a.exemplo.com/live'));
  assert.deepEqual(r, { ok: true, captured: 1, failed: 0, claimed: 0 });
});
