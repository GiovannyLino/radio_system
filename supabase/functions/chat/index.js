import { serveApi } from '../_shared/http.js';
import { getUser } from '../_shared/auth.js';
import { chatTask } from '../_shared/chat-task.js';

Deno.serve(serveApi(chatTask, { getUser }));
