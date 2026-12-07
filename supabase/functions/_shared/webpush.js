// Web Push sem biblioteca: criptografia aes128gcm (RFC 8291) e assinatura VAPID (RFC 8292) com WebCrypto.
// Roda igual no Deno (Edge Functions) e no Node (testes).

const enc = new TextEncoder();

export const b64u = {
  encode(bytes) {
    let s = '';
    for (const b of bytes) s += String.fromCharCode(b);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  },
  decode(str) {
    const s = atob(str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4));
    return Uint8Array.from(s, (c) => c.charCodeAt(0));
  },
};

function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parts) { out.set(p, i); i += p.length; }
  return out;
}

async function hkdf(salt, ikm, info, length) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8));
}

/** Chave EC P-256 a partir do ponto público (65 bytes) e, se houver, do escalar privado `d` (base64url). */
async function importP256(publicRaw, d, alg, usages) {
  const jwk = { kty: 'EC', crv: 'P-256', x: b64u.encode(publicRaw.slice(1, 33)), y: b64u.encode(publicRaw.slice(33, 65)), ext: true };
  if (d) jwk.d = d;
  return crypto.subtle.importKey('jwk', jwk, { name: alg, namedCurve: 'P-256' }, false, usages);
}

/**
 * Cifra a mensagem para uma inscrição (RFC 8291, um único registro).
 * @param {string|Uint8Array} plaintext
 * @param {{p256dh:string, auth:string}} sub   chaves do navegador (base64url)
 * @param {object} [fixed]                     só para teste: { asPublic, asPrivateD, salt }
 */
export async function encryptPayload(plaintext, { p256dh, auth }, fixed = {}) {
  const uaPublic = b64u.decode(p256dh);
  const authSecret = b64u.decode(auth);
  let asPublic;
  let asPrivate;
  if (fixed.asPrivateD) {
    asPublic = b64u.decode(fixed.asPublic);
    asPrivate = await importP256(asPublic, fixed.asPrivateD, 'ECDH', ['deriveBits']);
  } else {
    const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
    asPrivate = pair.privateKey;
  }
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, asPrivate, 256));
  const ikm = await hkdf(authSecret, ecdh, concat(enc.encode('WebPush: info\0'), uaPublic, asPublic), 32);
  const salt = fixed.salt ? b64u.decode(fixed.salt) : crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const data = typeof plaintext === 'string' ? enc.encode(plaintext) : plaintext;
  if (data.length > 3800) throw new Error('mensagem grande demais para um aviso');
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, concat(data, new Uint8Array([2]))));
  const header = new Uint8Array(21 + asPublic.length);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096);
  header[20] = asPublic.length;
  header.set(asPublic, 21);
  return concat(header, cipher);
}

/** Cabeçalho Authorization VAPID para o serviço de push do endpoint (vale 12 h). */
export async function vapidAuth(endpoint, { publicKey, privateKey, subject }, now = Date.now()) {
  const json = (o) => b64u.encode(enc.encode(JSON.stringify(o)));
  const unsigned = `${json({ typ: 'JWT', alg: 'ES256' })}.${json({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject })}`;
  const key = await importP256(b64u.decode(publicKey), privateKey, 'ECDSA', ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(unsigned)));
  return `vapid t=${unsigned}.${b64u.encode(sig)}, k=${publicKey}`;
}

// Só serviços de push conhecidos: o endpoint vem do navegador do usuário e não pode apontar para outro lugar.
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /^web\.push\.apple\.com$/, /\.notify\.windows\.com$/];

export function isPushEndpoint(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && !u.port && PUSH_HOSTS.some((re) => re.test(u.hostname));
  } catch { return false; }
}

/**
 * Envia um aviso. Devolve { ok, status, gone } — gone = inscrição não existe mais (404/410).
 * @param {{endpoint:string, p256dh:string, auth:string}} sub
 */
export async function sendPush(sub, payload, vapid, { ttl = 3600, urgency = 'high', topic, fetchImpl = fetch } = {}) {
  if (!isPushEndpoint(sub.endpoint)) return { ok: false, status: 0, gone: true, error: 'endpoint fora da lista' };
  const body = await encryptPayload(JSON.stringify(payload), sub);
  const headers = {
    authorization: await vapidAuth(sub.endpoint, vapid),
    'content-encoding': 'aes128gcm',
    'content-type': 'application/octet-stream',
    ttl: String(ttl),
    urgency,
  };
  if (topic) headers.topic = topic;
  let res;
  try {
    res = await fetchImpl(sub.endpoint, { method: 'POST', headers, body, signal: AbortSignal.timeout(15_000) });
  } catch (err) {
    return { ok: false, status: 0, gone: false, error: String(err?.message ?? err).slice(0, 200) };
  }
  const text = res.ok ? '' : (await res.text().catch(() => '')).slice(0, 200);
  if (res.ok) await res.body?.cancel?.();
  return { ok: res.ok, status: res.status, gone: res.status === 404 || res.status === 410, error: text || undefined };
}
