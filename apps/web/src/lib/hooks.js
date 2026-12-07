import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from './supabase.js';

/** Relógio que atualiza a cada `ms` (para contagens regressivas). */
export function useNow(ms = 30_000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

/**
 * Busca dados e refaz a busca quando as tabelas mudam (Supabase Realtime) ou a aba volta ao foco.
 * @param {() => Promise<any>} fetcher
 * @param {string[]} tables
 */
export function useLive(fetcher, tables, deps = []) {
  const [state, setState] = useState({ data: null, error: null, loading: true });
  const ref = useRef(fetcher);
  ref.current = fetcher;
  const timer = useRef(null);

  const load = useCallback(async () => {
    try {
      const data = await ref.current();
      setState({ data, error: null, loading: false });
    } catch (error) {
      setState((s) => ({ ...s, error, loading: false }));
    }
  }, []);

  useEffect(() => {
    load();
    const schedule = () => { clearTimeout(timer.current); timer.current = setTimeout(load, 800); };
    const ch = supabase.channel(`live-${tables.join('-')}-${Math.random().toString(36).slice(2, 7)}`);
    for (const t of tables) ch.on('postgres_changes', { event: '*', schema: 'public', table: t }, schedule);
    ch.subscribe();
    const onFocus = () => document.visibilityState === 'visible' && load();
    document.addEventListener('visibilitychange', onFocus);
    const poll = setInterval(load, 60_000);
    return () => {
      supabase.removeChannel(ch);
      document.removeEventListener('visibilitychange', onFocus);
      clearInterval(poll);
      clearTimeout(timer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return { ...state, reload: load };
}

export async function must(q) {
  const { data, error } = await q;
  if (error) throw error;
  return data;
}
