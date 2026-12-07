// Captura de uma rádio por rodada. capture-a e capture-b têm o mesmo código e são alternadas
// pelo despachante a cada rodada (ver supabase/config.jsonc).
import { serveTask, logShutdown } from '../_shared/http.js';
import { captureTask } from '../_shared/capture-task.js';

logShutdown('capture-a');
Deno.serve(serveTask(captureTask('capture-a')));
