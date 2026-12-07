import { serveApi, serveTask, logShutdown } from '../_shared/http.js';
import { getUser } from '../_shared/auth.js';
import { notifyTask, sendTest } from '../_shared/notify-task.js';

logShutdown('notify');
// pg_cron (com o segredo interno) manda os avisos pendentes; o site (usuário logado) só pode pedir um teste
const cron = serveTask(() => notifyTask());
const api = serveApi(({ user, body }) => (body?.action === 'test' ? sendTest({ user }) : { status: 400, error: 'ação desconhecida' }), { getUser });

Deno.serve((req) => (req.headers.has('x-radar-secret') ? cron(req) : api(req)));
