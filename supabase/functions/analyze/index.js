// Análise de uma rodada: Gemini ouve os trechos e devolve os sorteios anunciados.
import { serveTask, logShutdown } from '../_shared/http.js';
import { analyzeTask } from '../_shared/analyze-task.js';

logShutdown('analyze');
Deno.serve(serveTask(analyzeTask));
