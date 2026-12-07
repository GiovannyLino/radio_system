// Utilitários dos testes: fetch simulado com rotas, ambiente das Edge Functions e áudio sintético.

export const realFetch = globalThis.fetch;

/**
 * Troca o fetch global. Cada rota é [match(method, url, init), reply]; reply pode ser
 * { status, body } (vira JSON), uma Response pronta, ou uma função (init) que devolve um dos dois.
 * @returns {Array<{method:string, url:string, body:any, headers:any}>} chamadas feitas
 */
export function mockFetch(routes) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    const method = init.method ?? 'GET';
    let body = init.body;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch { /* texto */ } }
    calls.push({ method, url: u, body, headers: init.headers ?? {} });
    for (const [match, reply] of routes) {
      if (match(method, u, init)) {
        const r = typeof reply === 'function' ? await reply(init, u) : reply;
        if (r instanceof Response) return r;
        const status = r.status ?? 200;
        const body = status === 204 || r.body === undefined ? null : JSON.stringify(r.body);
        return new Response(body, { status, headers: r.headers });
      }
    }
    throw new Error(`fetch não esperado: ${method} ${u}`);
  };
  return calls;
}

export function setEnv(extra = {}) {
  Object.assign(process.env, {
    SUPABASE_URL: 'https://proj.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'service-jwt',
    SUPABASE_ANON_KEY: 'anon-jwt',
    GEMINI_API_KEY: 'gkey',
    RADAR_CRON_SECRET: 's3cr3t',
    ALLOWED_ORIGINS: 'https://radar-sorteios.vercel.app',
    ...extra,
  });
}

export const isRest = (table, method) => (m, u) => m === method && u.startsWith(`https://proj.supabase.co/rest/v1/${table}`);

/** Quadro ADTS sintético (AAC-LC, 24 kHz) com `len` bytes. */
export function adtsFrame(len, fill = 0x11) {
  const f = new Uint8Array(len).fill(fill);
  f[0] = 0xff; f[1] = 0xf1; f[2] = (1 << 6) | (6 << 2);
  f[3] = 0x80 | ((len >> 11) & 0x03); f[4] = (len >> 3) & 0xff; f[5] = ((len & 7) << 5) | 0x1f; f[6] = 0xfc;
  return f;
}

export function concat(arrs) {
  const out = new Uint8Array(arrs.reduce((a, x) => a + x.length, 0));
  let o = 0;
  for (const a of arrs) { out.set(a, o); o += a.length; }
  return out;
}

/** Response de um stream AAC que entrega `frames` quadros em pedaços. */
export function aacStreamResponse(frames = 300) {
  const all = concat(Array.from({ length: frames }, () => adtsFrame(180)));
  let sent = 0;
  const body = new ReadableStream({
    async pull(ctrl) {
      if (sent >= all.length) { ctrl.close(); return; }
      await new Promise((r) => setTimeout(r, 1));
      ctrl.enqueue(all.slice(sent, sent + 4000));
      sent += 4000;
    },
  });
  return new Response(body, { headers: { 'content-type': 'audio/aac' } });
}
