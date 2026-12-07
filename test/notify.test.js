import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { notifyTask, sendTest, buildMessage, buildDigest, wants } from '../supabase/functions/_shared/notify-task.js';
import { b64u } from '../supabase/functions/_shared/webpush.js';
import { mockFetch, setEnv, isRest, realFetch } from './helpers.js';

let vapid;
beforeEach(async () => {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  vapid = {
    VAPID_PUBLIC_KEY: b64u.encode(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))),
    VAPID_PRIVATE_KEY: (await crypto.subtle.exportKey('jwk', pair.privateKey)).d,
  };
  setEnv(vapid);
});
afterEach(() => { globalThis.fetch = realFetch; });

const NOW = Date.UTC(2026, 11, 7, 21, 0, 0);
const g = {
  id: 5, station_id: 'mix', kind: 'radio', status: 'ativo', premio: 'ingressos para o show do J Quest', precision: 'exata',
  start_at: '2026-12-08T19:52:00Z', end_at: '2026-12-08T20:12:00Z', como_participar: { canal: 'whatsapp', contato: '11 99999-0000', palavra_chave: 'MIX' },
  stations: { name: 'Mix FM' },
};

async function sub(id, endpoint, prefs, extra = {}) {
  const ua = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  return { id, user_id: 'u', endpoint, p256dh: b64u.encode(new Uint8Array(await crypto.subtle.exportKey('raw', ua.publicKey))), auth: b64u.encode(new Uint8Array(16)), prefs, fail_count: 0, ...extra };
}

test('avisos: mensagem curta com rádio, prêmio, quando e como participar', () => {
  assert.deepEqual(buildMessage({ kind: 'novo' }, g, NOW), {
    title: 'Mix FM · novo sorteio',
    body: 'Ingressos para o show do J Quest — amanhã por volta das 17:02. WhatsApp 11 99999-0000 · palavra-chave MIX',
    tag: 'g5', url: '/#agora', kind: 'novo',
  });
  assert.equal(buildMessage({ kind: 'lembrete' }, g, NOW).body, 'Ingressos para o show do J Quest — amanhã por volta das 17:02. Fique ouvindo!');
  assert.equal(buildMessage({ kind: 'mudou', key: 'x' }, g, NOW).body.startsWith('Ingressos para o show do J Quest — agora amanhã'), true);
  assert.equal(buildMessage({ kind: 'mudou', key: 'definido:x' }, g, NOW).title, 'Mix FM · horário anunciado');
  assert.equal(buildMessage({ kind: 'novo' }, { ...g, kind: 'publicidade', premio: null, precision: 'desconhecida' }, NOW).title, 'Mix FM · comercial com sorteio');
});

test('avisos: preferências por rádio, comerciais e lembretes', () => {
  assert.equal(wants(null, g, 'novo'), true);
  assert.equal(wants({ stations: ['bandfm'] }, g, 'novo'), false);
  assert.equal(wants({ stations: ['mix'] }, g, 'novo'), true);
  assert.equal(wants({}, { ...g, kind: 'publicidade' }, 'novo'), false);
  assert.equal(wants({ ads: true }, { ...g, kind: 'publicidade' }, 'novo'), true);
  assert.equal(wants({ reminders: false }, g, 'lembrete'), false);
});

test('avisos: envia para quem quer, apaga inscrição encerrada (410) e marca o aviso como enviado', async () => {
  const subs = [
    await sub(1, 'https://fcm.googleapis.com/fcm/send/a', null),
    await sub(2, 'https://updates.push.services.mozilla.com/wpush/v2/b', { stations: ['bandfm'] }), // não quer Mix
    await sub(3, 'https://web.push.apple.com/c', { ads: false }),
  ];
  const calls = mockFetch([
    [isRest('rpc/claim_notifications', 'POST'), { body: [{ id: 9, giveaway_id: 5, kind: 'novo', key: '' }] }],
    [isRest('giveaways', 'GET'), { body: [g] }],
    [isRest('push_subscriptions', 'GET'), { body: subs }],
    [(m, u) => u === 'https://fcm.googleapis.com/fcm/send/a', { status: 201 }],
    [(m, u) => u === 'https://web.push.apple.com/c', { status: 410, body: {} }],
    [isRest('notifications', 'PATCH'), { body: [] }],
    [isRest('push_subscriptions', 'DELETE'), { status: 204 }],
    [isRest('push_subscriptions', 'PATCH'), { body: [] }],
  ]);
  const r = await notifyTask();
  assert.deepEqual(r, { ok: true, notifications: 1, pushes: 2, sent: 1, removed: 1 });
  const pushes = calls.filter((c) => c.method === 'POST' && !c.url.includes('supabase.co'));
  // envios saem em paralelo: a ordem varia
  assert.deepEqual(pushes.map((c) => c.url).sort(), ['https://fcm.googleapis.com/fcm/send/a', 'https://web.push.apple.com/c']);
  assert.ok(pushes.every((c) => c.headers.topic === 'g5' && c.headers.ttl === String(6 * 3600)));
  const mark = calls.find((c) => c.method === 'PATCH' && c.url.includes('/notifications'));
  assert.ok(mark.url.includes('id=eq.9'));
  assert.equal(mark.body.recipients, 1);
  assert.equal(mark.body.failures, 1);
  assert.ok(calls.some((c) => c.method === 'DELETE' && c.url.includes('push_subscriptions?id=in.(3)')));
});

test('avisos: vários de uma vez viram um resumo; lembrete sai sozinho; sem prêmio não avisa', async () => {
  const rodox = { ...g, id: 6, station_id: '89fm', premio: 'ingressos para o show do Rodox', precision: 'em_andamento', start_at: '2026-12-07T20:55:00Z', end_at: null, last_seen_at: '2026-12-07T20:55:00Z', como_participar: null, stations: { name: '89 FM' } };
  const soon = { ...g, id: 7, premio: 'cupons de 400 reais', start_at: '2026-12-07T21:04:00Z', end_at: '2026-12-07T21:04:00Z' };
  const empty = { ...g, id: 8, premio: '  ', precision: 'desconhecida', start_at: null, end_at: null };
  const s1 = await sub(1, 'https://fcm.googleapis.com/fcm/send/a', null);
  const calls = mockFetch([
    [isRest('rpc/claim_notifications', 'POST'), { body: [
      { id: 21, giveaway_id: 5, kind: 'novo', key: '' }, { id: 22, giveaway_id: 6, kind: 'agora', key: '' },
      { id: 23, giveaway_id: 7, kind: 'lembrete', key: 'x' }, { id: 24, giveaway_id: 8, kind: 'novo', key: '' },
    ] }],
    [isRest('giveaways', 'GET'), { body: [g, rodox, soon, empty] }],
    [isRest('push_subscriptions', 'GET'), { body: [s1] }],
    [(m, u) => u === 'https://fcm.googleapis.com/fcm/send/a', { status: 201 }],
    [isRest('notifications', 'PATCH'), { body: [] }],
    [isRest('push_subscriptions', 'PATCH'), { body: [] }],
  ]);
  const r = await notifyTask();
  assert.equal(r.pushes, 2);
  const pushes = calls.filter((c) => c.url.startsWith('https://fcm'));
  const digest = pushes.find((c) => !c.headers.topic);
  const reminder = pushes.find((c) => c.headers.topic === 'g7');
  assert.ok(digest && reminder);
  assert.equal(digest.headers.ttl, '900'); // o mais curto dos itens ("valendo agora")
  const marks = Object.fromEntries(calls.filter((c) => c.method === 'PATCH' && c.url.includes('/notifications'))
    .map((c) => [c.url.match(/id=eq\.(\d+)/)[1], c.body.recipients]));
  assert.deepEqual(marks, { 21: 1, 22: 1, 23: 1, 24: 0 });

  const d = buildDigest([{ n: { kind: 'novo' }, g }, { n: { kind: 'agora' }, g: rodox }], NOW);
  assert.equal(d.title, '2 sorteios anunciados · 1 valendo agora');
  assert.equal(d.body, '89 FM: ingressos para o show do Rodox (valendo agora)\nMix FM: ingressos para o show do J Quest (amanhã por volta das 17:02)');
  assert.equal(d.tag, 'resumo');
});

test('avisos: nada pendente → não lê mais nada', async () => {
  const calls = mockFetch([[isRest('rpc/claim_notifications', 'POST'), { body: [] }]]);
  assert.deepEqual(await notifyTask(), { ok: true, notifications: 0, sent: 0 });
  assert.equal(calls.length, 1);
});

test('avisos: teste vai só para os aparelhos do próprio usuário', async () => {
  const mine = await sub(4, 'https://fcm.googleapis.com/fcm/send/meu', null, { user_id: 'eu' });
  const calls = mockFetch([
    [(m, u) => m === 'GET' && u.includes('/rest/v1/push_subscriptions?user_id=eq.eu'), { body: [mine] }],
    [(m, u) => u === 'https://fcm.googleapis.com/fcm/send/meu', { status: 201 }],
    [isRest('push_subscriptions', 'PATCH'), { body: [] }],
  ]);
  assert.deepEqual(await sendTest({ user: { id: 'eu' } }), { devices: 1, sent: 1, errors: [] });
  assert.equal(calls.filter((c) => c.url.includes('fcm.googleapis.com')).length, 1);
});
