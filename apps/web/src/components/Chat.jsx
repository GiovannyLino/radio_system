import { useEffect, useRef, useState } from 'react';
import { invokeFn } from '../lib/supabase.js';
import { fmtTime } from '../lib/time.js';

const STORE = 'radar-chat-v1';
const SUGESTOES = ['Tem sorteio hoje?', 'E amanhã, o que vai ter?', 'Como eu participo?', 'Quais rádios você está ouvindo?'];

function load() {
  try { return JSON.parse(localStorage.getItem(STORE)) ?? []; } catch { return []; }
}

/** Conversa com o assistente. O histórico fica só neste aparelho; o servidor não guarda as perguntas. */
export function Chat() {
  const [msgs, setMsgs] = useState(load);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const end = useRef(null);
  const input = useRef(null);

  useEffect(() => {
    localStorage.setItem(STORE, JSON.stringify(msgs.slice(-30)));
    end.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [msgs, busy]);

  async function ask(history) {
    setBusy(true);
    setErr(null);
    try {
      const data = await invokeFn('chat', { messages: history.slice(-8).map(({ role, text: t }) => ({ role, text: t })) });
      setMsgs([...history, { role: 'model', text: data.answer, at: Date.now() }]);
    } catch (e) {
      setErr(e.message);
    }
    setBusy(false);
  }

  function send(q) {
    const question = (q ?? text).trim();
    if (!question || busy) return;
    const history = [...msgs, { role: 'user', text: question, at: Date.now() }];
    setMsgs(history);
    setText('');
    ask(history);
    input.current?.focus();
  }

  return (
    <div className="flex min-h-[60dvh] flex-col">
      <div className="mb-4 flex items-start justify-between gap-3">
        <div>
          <h2 className="font-semibold">Pergunte ao Radar</h2>
          <p className="text-xs text-ink-400">Respostas geradas por IA com base no que o Radar ouviu nas rádios (últimos 7 dias). Confira na aba Agora.</p>
        </div>
        {msgs.length > 0 && <button className="shrink-0 text-xs text-ink-400 hover:text-ink-100" onClick={() => { setMsgs([]); setErr(null); }}>Limpar</button>}
      </div>

      <div className="flex-1 space-y-3">
        {!msgs.length && (
          <div className="card p-4">
            <p className="mb-3 text-sm text-ink-300">Experimente:</p>
            <div className="flex flex-wrap gap-2">
              {SUGESTOES.map((s) => <button key={s} className="chip bg-ink-850 px-3 py-1.5 text-sm text-ink-200 hover:bg-ink-800" onClick={() => send(s)}>{s}</button>)}
            </div>
          </div>
        )}
        {msgs.map((m, i) => (
          <div key={i} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
            <div className={`max-w-[85%] whitespace-pre-wrap rounded-2xl px-4 py-2.5 text-sm leading-relaxed ${m.role === 'user' ? 'rounded-br-md bg-sun/15 text-ink-100' : 'rounded-bl-md border border-ink-800 bg-ink-900 text-ink-100'}`}>
              {m.text}
              <span className="mt-1 block text-right text-[10px] text-ink-500">{fmtTime(m.at)}</span>
            </div>
          </div>
        ))}
        {busy && (
          <div className="flex justify-start">
            <div className="rounded-2xl rounded-bl-md border border-ink-800 bg-ink-900 px-4 py-3 text-sm text-ink-400">
              <span className="live-dot">Pensando…</span>
            </div>
          </div>
        )}
        {err && (
          <div className="card flex items-center justify-between gap-3 p-3 text-sm">
            <span className="text-rose">{err}</span>
            <button className="btn-ghost shrink-0 px-3 py-1" onClick={() => ask(msgs)}>Tentar de novo</button>
          </div>
        )}
        <div ref={end} />
      </div>

      <form className="sticky bottom-20 mt-4 flex gap-2 rounded-2xl bg-ink-950/90 py-2 backdrop-blur sm:bottom-2" onSubmit={(e) => { e.preventDefault(); send(); }}>
        <input ref={input} className="input" maxLength={500} placeholder="Ex.: tem sorteio na Band hoje?" value={text} onChange={(e) => setText(e.target.value)} />
        <button className="btn-primary shrink-0" disabled={busy || !text.trim()}>Enviar</button>
      </form>
    </div>
  );
}
