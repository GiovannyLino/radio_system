// Gera a migração de seed das rádios a partir de config/stations.seed.json.
// Uso: node scripts/seed-sql.js > supabase/migrations/<ts>_seed_stations.sql
import { readFile } from 'node:fs/promises';

const seed = JSON.parse(await readFile('config/stations.seed.json', 'utf8'));
const list = Array.isArray(seed) ? seed : seed.stations;
const q = (v) => (v === null || v === undefined ? 'null' : `'${String(v).replaceAll("'", "''")}'`);
const fmt = (s) => (/\.m3u8(\?|$)/i.test(s.url) ? 'hls' : /\.mp3(\?|$)/i.test(s.url) ? 'mp3' : /aac/i.test(`${s.format} ${s.url}`) ? 'aac' : null);

const out = ['-- Gerado por scripts/seed-sql.js a partir de config/stations.seed.json. Fase 0: só a Mix FM grava.'];
for (const s of list) {
  out.push(`insert into public.stations (id, name, city, active, inactive_reason, capture_enabled, terms) values (${q(s.id)}, ${q(s.name)}, ${q(s.city)}, ${s.active}, ${q(s.inactiveReason)}, ${s.id === 'mix'}, ${q(JSON.stringify(s.terms ?? null))}::jsonb);`);
  s.streams.forEach((st, i) => {
    out.push(`insert into public.station_streams (station_id, url, format, priority, source_page) values (${q(s.id)}, ${q(st.url)}, ${q(fmt(st))}, ${st.primary ? 0 : i + 1}, ${q(st.sourcePage)});`);
  });
}
console.log(out.join('\n'));
