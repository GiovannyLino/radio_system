// Inscrição deste aparelho nos avisos (Web Push). A chave pública VAPID é pública por definição.
import { invokeFn, supabase } from './supabase.js';

const KEY = import.meta.env.VITE_VAPID_PUBLIC_KEY;
export const DEFAULT_PREFS = { stations: null, ads: false, reminders: true };

export const pushSupported = () => Boolean(KEY) && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
export const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent);
export const isStandalone = () => window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;

function keyBytes(b64) {
  const s = atob(b64.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64.length + 3) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

/** Service worker ativo; sem ele (ex.: modo de desenvolvimento) não há avisos. */
function ready(ms = 5000) {
  return Promise.race([
    navigator.serviceWorker.ready,
    new Promise((_, reject) => setTimeout(() => reject(new Error('O app ainda está carregando. Recarregue a página e tente de novo.')), ms)),
  ]);
}

export async function currentSubscription() {
  return (await ready()).pushManager.getSubscription();
}

/** Preferências salvas no servidor para esta inscrição (null = não inscrito nesta conta). */
export async function serverPrefs(sub) {
  const { data } = await supabase.from('push_subscriptions').select('prefs').eq('endpoint', sub.endpoint).maybeSingle();
  return data?.prefs ?? null;
}

export async function subscribe(prefs = DEFAULT_PREFS) {
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') {
    throw new Error(perm === 'denied' ? 'Os avisos estão bloqueados neste navegador. Libere nas configurações do site e tente de novo.' : 'Permissão não concedida.');
  }
  const reg = await ready();
  const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(KEY) }));
  const j = sub.toJSON();
  const { error } = await supabase.rpc('save_push_subscription', {
    p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth, p_prefs: prefs, p_user_agent: navigator.userAgent,
  });
  if (error) throw new Error(error.message.includes('não suportado') ? 'Este navegador usa um serviço de avisos que o Radar não conhece.' : error.message);
  return sub;
}

export async function savePrefs(sub, prefs) {
  const { error } = await supabase.from('push_subscriptions').update({ prefs }).eq('endpoint', sub.endpoint);
  if (error) throw new Error(error.message);
}

export async function unsubscribe(sub) {
  await supabase.from('push_subscriptions').delete().eq('endpoint', sub.endpoint);
  await sub.unsubscribe().catch(() => {});
}

export const sendTest = () => invokeFn('notify', { action: 'test' });
