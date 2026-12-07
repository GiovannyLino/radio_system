// Lê variável de ambiente no Deno (Supabase Edge Functions) ou no Node (testes).
export function env(name, fallback) {
  const v = globalThis.Deno?.env?.get(name) ?? globalThis.process?.env?.[name];
  return v === undefined || v === '' ? fallback : v;
}
