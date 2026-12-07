import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FrameCounter, LiveClock, adtsHeader, mp3Header, guessFormat } from '../supabase/functions/_shared/audio.js';
import { captureStream, assertPublicHttps } from '../supabase/functions/_shared/stream.js';

/** Quadro ADTS sintético (AAC-LC, 24 kHz, estéreo) com `len` bytes no total. */
export function adtsFrame(len, { sfi = 6, blocks = 1, fill = 0x11 } = {}) {
  const f = new Uint8Array(len).fill(fill);
  f[0] = 0xff;
  f[1] = 0xf1;
  f[2] = (1 << 6) | (sfi << 2);
  f[3] = 0x80 | ((len >> 11) & 0x03);
  f[4] = (len >> 3) & 0xff;
  f[5] = ((len & 7) << 5) | 0x1f;
  f[6] = 0xfc | (blocks - 1);
  return f;
}

/** Quadro MP3 sintético (MPEG1 Layer III, 128 kbps, 44,1 kHz): 417 bytes. */
export function mp3Frame() {
  const f = new Uint8Array(417).fill(0x22);
  f[0] = 0xff; f[1] = 0xfb; f[2] = 0x90; f[3] = 0x64;
  return f;
}

const concat = (arrs) => {
  const out = new Uint8Array(arrs.reduce((a, x) => a + x.length, 0));
  let o = 0;
  for (const a of arrs) { out.set(a, o); o += a.length; }
  return out;
};

test('cabeçalhos ADTS e MP3 são lidos', () => {
  assert.deepEqual(adtsHeader(adtsFrame(300), 0), { len: 300, samples: 1024, rate: 24000 });
  assert.deepEqual(mp3Header(mp3Frame(), 0), { len: 417, samples: 1152, rate: 44100 });
  assert.equal(adtsHeader(new Uint8Array([0, 1, 2, 3, 4, 5, 6]), 0), null);
});

test('conta quadros e duração de AAC entregue em pedaços quebrados', () => {
  const frames = Array.from({ length: 50 }, (_, i) => adtsFrame(200 + i));
  const all = concat(frames);
  const fc = new FrameCounter('aac');
  for (let i = 0; i < all.length; i += 333) fc.push(all.subarray(i, i + 333)); // corta no meio dos quadros
  assert.equal(fc.frames, 50);
  assert.ok(Math.abs(fc.durationS - (50 * 1024) / 24000) < 1e-9);
  assert.deepEqual(fc.bytes(), all);
  assert.equal(fc.skippedBytes, 0);
});

test('ignora lixo no começo (stream que conecta no meio de um quadro)', () => {
  const garbage = new Uint8Array([0x00, 0xff, 0x12, 0x34, 0x99, 0xff, 0xf1]);
  const frames = Array.from({ length: 10 }, () => adtsFrame(256));
  const fc = new FrameCounter('aac');
  fc.push(concat([garbage, ...frames]));
  assert.equal(fc.frames, 10);
  assert.equal(fc.skippedBytes, garbage.length);
  assert.deepEqual(fc.bytes(), concat(frames));
});

test('MP3: duração exata', () => {
  const fc = new FrameCounter('mp3');
  const all = concat(Array.from({ length: 100 }, mp3Frame));
  fc.push(all.subarray(0, 1000));
  fc.push(all.subarray(1000));
  assert.equal(fc.frames, 100);
  assert.ok(Math.abs(fc.durationS - (100 * 1152) / 44100) < 1e-9);
});

test('relógio ao vivo: rajada inicial não puxa o início para trás', () => {
  const clock = new LiveClock();
  const T = Date.parse('2026-12-07T18:00:00Z');
  // conectou em T: o servidor manda 30 s de buffer em 0,5 s; depois chega em tempo real (+80 ms de rede)
  // o áudio da rajada foi ao ar entre T-30s e T; o início real é T-30s
  for (let k = 1; k <= 30; k++) clock.observe(T + k * 16, k);
  for (let k = 31; k <= 120; k++) clock.observe(T + (k - 30) * 1000 + 80 + (k % 3) * 40, k);
  const start = clock.startMs();
  assert.ok(Math.abs(start - (T - 30_000 + 80)) <= 1, `início ${new Date(start).toISOString()}`);
  assert.ok(Math.abs(clock.burstS - 30) < 0.5, `rajada ${clock.burstS}`);
});

test('formato pelo content-type ou pela URL', () => {
  assert.equal(guessFormat('audio/aacp'), 'aac');
  assert.equal(guessFormat('audio/mpeg'), 'mp3');
  assert.equal(guessFormat('', 'https://x/y.aac?dist=a'), 'aac');
  assert.equal(guessFormat('text/html', 'https://x/y'), null);
});

test('só aceita stream https em host público', () => {
  assert.throws(() => assertPublicHttps('http://exemplo.com/a.aac'));
  assert.throws(() => assertPublicHttps('https://127.0.0.1/a'));
  assert.throws(() => assertPublicHttps('https://192.168.0.10/a'));
  assert.throws(() => assertPublicHttps('https://[::1]/a'));
  assert.doesNotThrow(() => assertPublicHttps('https://playerservices.streamtheworld.com/api/livestream-redirect/X.aac'));
});

test('captureStream: grava por N segundos e devolve só quadros inteiros', async () => {
  const frames = Array.from({ length: 400 }, () => adtsFrame(180));
  const all = concat(frames);
  let sent = 0;
  const body = new ReadableStream({
    async pull(ctrl) {
      if (sent >= all.length) { ctrl.close(); return; }
      await new Promise((r) => setTimeout(r, 5));
      ctrl.enqueue(all.slice(sent, sent + 1000)); // pedaços que cortam quadros
      sent += 1000;
    },
  });
  const fetchImpl = async () => new Response(body, { headers: { 'content-type': 'audio/aac' } });
  const r = await captureStream({ url: 'https://radio.exemplo.com/live.aac', seconds: 0.15, fetchImpl });
  assert.equal(r.format, 'aac');
  assert.equal(r.mime, 'audio/aac');
  assert.ok(r.frames > 0 && r.frames < 400, `quadros: ${r.frames}`);
  assert.equal(r.bytes.length, r.frames * 180);
  assert.ok(Math.abs(r.durationS - (r.frames * 1024) / 24000) < 1e-9);
  assert.ok(r.audioStart instanceof Date && r.audioEnd > r.audioStart);
});

test('captureStream: erro claro quando o stream não responde 200', async () => {
  const fetchImpl = async () => new Response('nope', { status: 404 });
  await assert.rejects(captureStream({ url: 'https://radio.exemplo.com/x.aac', seconds: 1, fetchImpl }), /HTTP 404/);
});
