import { test } from 'node:test';
import assert from 'node:assert/strict';
import { b64u, encryptPayload, vapidAuth, isPushEndpoint, sendPush } from '../supabase/functions/_shared/webpush.js';

const enc = new TextEncoder();

// RFC 8291, seção 5 (exemplo de mensagem cifrada).
const RFC = {
  plaintext: 'When I grow up, I want to be a watermelon',
  asPublic: 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  asPrivateD: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  uaPublic: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  body: 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
};

test('webpush: reproduz o exemplo da RFC 8291 byte a byte', async () => {
  const out = await encryptPayload(RFC.plaintext, { p256dh: RFC.uaPublic, auth: RFC.auth },
    { asPublic: RFC.asPublic, asPrivateD: RFC.asPrivateD, salt: RFC.salt });
  assert.equal(b64u.encode(out), RFC.body);
});

async function decrypt(body, uaPair, authSecret) {
  const salt = body.slice(0, 16);
  const idlen = body[20];
  const asPublic = body.slice(21, 21 + idlen);
  const uaPublic = new Uint8Array(await crypto.subtle.exportKey('raw', uaPair.publicKey));
  const asKey = await crypto.subtle.importKey('raw', asPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: asKey }, uaPair.privateKey, 256));
  const h = async (s, k, info, n) => new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: s, info },
    await crypto.subtle.importKey('raw', k, 'HKDF', false, ['deriveBits']), n * 8));
  const info = new Uint8Array([...enc.encode('WebPush: info\0'), ...uaPublic, ...asPublic]);
  const ikm = await h(authSecret, ecdh, info, 32);
  const cek = await h(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await h(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']);
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, key, body.slice(21 + idlen)));
  assert.equal(plain.at(-1), 2); // delimitador do último registro
  return new TextDecoder().decode(plain.slice(0, -1));
}

test('webpush: o navegador consegue decifrar (chaves novas a cada envio)', async () => {
  const ua = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const authSecret = crypto.getRandomValues(new Uint8Array(16));
  const sub = { p256dh: b64u.encode(new Uint8Array(await crypto.subtle.exportKey('raw', ua.publicKey))), auth: b64u.encode(authSecret) };
  const msg = JSON.stringify({ title: 'Mix FM · novo sorteio', body: 'Ingressos — amanhã por volta das 17:02 ✓' });
  const a = await encryptPayload(msg, sub);
  const b = await encryptPayload(msg, sub);
  assert.notEqual(b64u.encode(a), b64u.encode(b));
  assert.equal(await decrypt(a, ua, authSecret), msg);
});

test('webpush: VAPID assina com ES256 e a assinatura confere com a chave pública', async () => {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  const publicKey = b64u.encode(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)));
  const now = Date.UTC(2026, 11, 7, 20, 0, 0);
  const h = await vapidAuth('https://fcm.googleapis.com/fcm/send/abc', { publicKey, privateKey: jwk.d, subject: 'https://radar-sorteios.vercel.app' }, now);
  const m = h.match(/^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/);
  assert.ok(m, h);
  assert.equal(m[4], publicKey);
  const claims = JSON.parse(new TextDecoder().decode(b64u.decode(m[2])));
  assert.deepEqual(claims, { aud: 'https://fcm.googleapis.com', exp: now / 1000 + 43200, sub: 'https://radar-sorteios.vercel.app' });
  const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pair.publicKey, b64u.decode(m[3]), enc.encode(`${m[1]}.${m[2]}`));
  assert.ok(ok);
});

test('webpush: só aceita endpoints de serviços de push conhecidos', () => {
  for (const u of ['https://fcm.googleapis.com/fcm/send/x', 'https://updates.push.services.mozilla.com/wpush/v2/x', 'https://web.push.apple.com/x', 'https://wns2-bl2p.notify.windows.com/w/?token=x']) {
    assert.ok(isPushEndpoint(u), u);
  }
  for (const u of ['http://fcm.googleapis.com/x', 'https://fcm.googleapis.com.evil.com/x', 'https://evil.com/fcm.googleapis.com', 'https://localhost/x', 'https://fcm.googleapis.com:8443/x', 'nada']) {
    assert.ok(!isPushEndpoint(u), u);
  }
});

test('webpush: sendPush manda os cabeçalhos certos e marca 410 como inscrição encerrada', async () => {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const vapid = { publicKey: b64u.encode(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))), privateKey: (await crypto.subtle.exportKey('jwk', pair.privateKey)).d, subject: 'https://radar-sorteios.vercel.app' };
  const ua = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const sub = { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', p256dh: b64u.encode(new Uint8Array(await crypto.subtle.exportKey('raw', ua.publicKey))), auth: b64u.encode(new Uint8Array(16)) };
  let seen;
  const fetchImpl = async (url, init) => { seen = { url, init }; return new Response('', { status: 410 }); };
  const r = await sendPush(sub, { title: 't' }, vapid, { fetchImpl });
  assert.deepEqual({ ok: r.ok, status: r.status, gone: r.gone }, { ok: false, status: 410, gone: true });
  assert.equal(seen.url, sub.endpoint);
  assert.equal(seen.init.headers['content-encoding'], 'aes128gcm');
  assert.match(seen.init.headers.authorization, /^vapid t=/);
  assert.equal(seen.init.headers.ttl, '3600');
  const blocked = await sendPush({ ...sub, endpoint: 'https://evil.com/x' }, { title: 't' }, vapid, { fetchImpl: () => assert.fail('não deveria chamar') });
  assert.equal(blocked.gone, true);
});
