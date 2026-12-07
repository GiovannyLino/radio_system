// Quem está chamando: valida o token do usuário no Supabase Auth e lê o perfil.

import { env } from './env.js';
import * as db from './db.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * @returns {Promise<null | { id: string, guest: boolean, approved: boolean, admin: boolean, canView: boolean }>}
 */
export async function getUser(req) {
  const h = req.headers.get('authorization') ?? '';
  if (!/^Bearer\s+\S+$/.test(h)) return null;
  const apikey = env('SUPABASE_ANON_KEY') ?? env('SUPABASE_SERVICE_ROLE_KEY');
  const r = await fetch(`${env('SUPABASE_URL')}/auth/v1/user`, { headers: { apikey, authorization: h } });
  if (!r.ok) { await r.body?.cancel(); return null; }
  const u = await r.json();
  if (!UUID.test(u?.id ?? '')) return null;
  const guest = u.is_anonymous === true;
  const [p] = await db.select('profiles', `id=eq.${u.id}&select=approved,role`);
  const approved = p?.approved === true;
  return { id: u.id, guest, approved, admin: approved && p?.role === 'admin', canView: approved || guest };
}
