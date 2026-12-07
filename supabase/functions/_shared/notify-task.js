// Avisos: pega os avisos pendentes (sorteio novo, valendo agora, lembrete, horário mudou),
// monta a mensagem e manda por Web Push para cada aparelho inscrito, conforme as preferências dele.

import { env } from './env.js';
import * as db from './db.js';
import { sendPush } from './webpush.js';
import { describeHow, describeWhen } from './when.js';

export function vapidFromEnv() {
  const v = { publicKey: env('VAPID_PUBLIC_KEY'), privateKey: env('VAPID_PRIVATE_KEY'), subject: env('VAPID_SUBJECT', 'https://radar-sorteios.vercel.app') };
  if (!v.publicKey || !v.privateKey) throw new Error('VAPID_PUBLIC_KEY/VAPID_PRIVATE_KEY ausentes');
  return v;
}

/** prefs = { stations: null | string[], ads: boolean, reminders: boolean } */
export function wants(prefs, g, kind) {
  const p = prefs ?? {};
  if (Array.isArray(p.stations) && !p.stations.includes(g.station_id)) return false;
  if (g.kind === 'publicidade' && p.ads !== true) return false;
  if (kind === 'lembrete' && p.reminders === false) return false;
  return true;
}

const TITLE = { novo: 'novo sorteio', agora: 'valendo agora', lembrete: 'daqui a pouco', mudou: 'horário mudou' };
const TTL = { novo: 6 * 3600, mudou: 6 * 3600, agora: 900, lembrete: 900 };
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

export function buildMessage(n, g, now = Date.now()) {
  const station = g.stations?.name ?? g.station_id;
  const label = g.kind === 'publicidade' && n.kind === 'novo' ? 'comercial com sorteio'
    : n.kind === 'mudou' && n.key?.startsWith('definido') ? 'horário anunciado' : TITLE[n.kind];
  const when = describeWhen(g, now);
  const how = n.kind === 'lembrete' ? 'Fique ouvindo!' : describeHow(g.como_participar);
  const body = [`${cap(g.premio ?? 'sorteio anunciado')} — ${n.kind === 'mudou' && !n.key?.startsWith('definido') ? 'agora ' : ''}${when}.`, how].filter(Boolean).join(' ');
  return { title: `${station} · ${label}`, body: body.slice(0, 300), tag: `g${g.id}`, url: '/#agora', kind: n.kind };
}

const hasPrize = (g) => Boolean(g.premio && g.premio.trim());

/** Vários avisos de uma vez → um só: "3 sorteios anunciados · 1 valendo agora", uma linha por sorteio. */
export function buildDigest(items, now = Date.now()) {
  const rank = { agora: 0, novo: 1, mudou: 2 };
  const list = [...items].sort((a, b) => (rank[a.n.kind] ?? 3) - (rank[b.n.kind] ?? 3));
  const live = list.filter((x) => x.n.kind === 'agora').length;
  const lines = list.slice(0, 4).map(({ n, g }) => {
    const station = g.stations?.name ?? g.station_id;
    const when = n.kind === 'mudou' ? `horário mudou: ${describeWhen(g, now)}` : describeWhen(g, now);
    return `${station}: ${g.premio ?? 'sorteio'} (${when})`;
  });
  if (list.length > 4) lines.push(`e mais ${list.length - 4} no app`);
  return {
    title: `${list.length} sorteios anunciados${live ? ` · ${live} valendo agora` : ''}`,
    body: lines.join('\n').slice(0, 450),
    tag: 'resumo',
    url: '/#agora',
    kind: 'resumo',
  };
}

async function pool(items, size, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]); }
  }));
  return out;
}

const SUB_FIELDS = 'select=id,user_id,endpoint,p256dh,auth,prefs,fail_count';

async function pruneAndMark(subs, results) {
  const gone = [];
  const okIds = [];
  const failed = [];
  results.forEach(([s, r]) => {
    if (r.ok) okIds.push(s.id);
    else if (r.gone || (s.fail_count ?? 0) + 1 >= 10) gone.push(s.id);
    else failed.push(s);
  });
  const uniq = (a) => [...new Set(a)];
  if (gone.length) await db.remove('push_subscriptions', `id=in.(${uniq(gone).join(',')})`);
  if (okIds.length) await db.update('push_subscriptions', `id=in.(${uniq(okIds).join(',')})`, { last_ok_at: new Date().toISOString(), fail_count: 0 });
  for (const s of failed) await db.update('push_subscriptions', `id=eq.${s.id}`, { fail_count: (s.fail_count ?? 0) + 1 });
  return uniq(gone).length;
}

/**
 * Chamado pelo pg_cron (a cada minuto, só quando há aviso a mandar). Por aparelho: cada lembrete sai
 * sozinho; o resto vai num aviso só (ou no aviso normal, se for um só). Sem prêmio citado → não avisa.
 */
export async function notifyTask({ fetchImpl } = {}) {
  const claimed = await db.rpc('claim_notifications');
  if (!Array.isArray(claimed) || !claimed.length) return { ok: true, notifications: 0, sent: 0 };
  const vapid = vapidFromEnv();
  const ids = [...new Set(claimed.map((n) => n.giveaway_id))];
  const giveaways = await db.select('giveaways', `id=in.(${ids.join(',')})&select=*,stations(name)`);
  const byId = new Map(giveaways.map((g) => [g.id, g]));
  const subs = await db.select('push_subscriptions', SUB_FIELDS);
  const now = Date.now();

  const valid = claimed.map((n) => ({ n, g: byId.get(n.giveaway_id) }))
    .filter(({ n, g }) => g && g.status === 'ativo' && (n.kind === 'lembrete' || hasPrize(g)));
  const jobs = [];
  for (const s of subs) {
    const mine = valid.filter(({ n, g }) => wants(s.prefs, g, n.kind));
    const rest = mine.filter((x) => x.n.kind !== 'lembrete');
    for (const x of mine.filter((y) => y.n.kind === 'lembrete')) {
      jobs.push({ s, msg: buildMessage(x.n, x.g, now), ttl: TTL.lembrete, topic: `g${x.g.id}`, nids: [x.n.id] });
    }
    if (rest.length === 1) {
      const [x] = rest;
      jobs.push({ s, msg: buildMessage(x.n, x.g, now), ttl: TTL[x.n.kind], topic: `g${x.g.id}`, nids: [x.n.id] });
    } else if (rest.length > 1) {
      // sem topic: um resumo novo não pode apagar outro ainda não entregue (cada um traz sorteios diferentes)
      jobs.push({ s, msg: buildDigest(rest, now), ttl: Math.min(...rest.map((x) => TTL[x.n.kind])), nids: rest.map((x) => x.n.id) });
    }
  }

  const rs = await pool(jobs, 8, (j) => sendPush(j.s, j.msg, vapid, { ttl: j.ttl, topic: j.topic, fetchImpl }));
  const tally = new Map(claimed.map((n) => [n.id, { recipients: 0, failures: 0 }]));
  jobs.forEach((j, i) => { for (const id of j.nids) tally.get(id)[rs[i].ok ? 'recipients' : 'failures'] += 1; });
  const sentAt = new Date().toISOString();
  for (const [id, t] of tally) await db.update('notifications', `id=eq.${id}`, { sent_at: sentAt, ...t });
  const removed = await pruneAndMark(subs, jobs.map((j, i) => [j.s, rs[i]]));
  return { ok: true, notifications: claimed.length, pushes: jobs.length, sent: rs.filter((r) => r.ok).length, removed };
}

/** Botão "Enviar aviso de teste": só para os aparelhos do próprio usuário. */
export async function sendTest({ user }, { fetchImpl } = {}) {
  const subs = await db.select('push_subscriptions', `user_id=eq.${user.id}&${SUB_FIELDS}`);
  if (!subs.length) return { status: 404, error: 'Nenhum aparelho com avisos ligados nesta conta.' };
  const vapid = vapidFromEnv();
  const msg = { title: 'Radar de Sorteios', body: 'Avisos funcionando neste aparelho. Você vai saber quando uma rádio anunciar um sorteio.', tag: 'teste', url: '/#agora' };
  const rs = await pool(subs, 4, (s) => sendPush(s, msg, vapid, { ttl: 300, fetchImpl }));
  await pruneAndMark(subs, subs.map((s, i) => [s, rs[i]]));
  return { devices: subs.length, sent: rs.filter((r) => r.ok).length, errors: rs.filter((r) => !r.ok).map((r) => r.status) };
}
