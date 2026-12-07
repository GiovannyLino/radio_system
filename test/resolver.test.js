import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveTime, zonedToUtc, relativeMinutes, parseClock } from '../supabase/functions/_shared/resolver.js';

// helpers: hora local de São Paulo → ISO UTC
const sp = (y, m, d, hh, mm = 0) => new Date(zonedToUtc(y, m, d, hh, mm)).toISOString();
const T = (tipo, extra = {}) => ({ tipo, expressao: null, minutos: null, dia: null, periodo: null, horario: null, gatilho: null, ...extra });
const iso = (d) => (d ? d.toISOString() : null);

test('fuso: 15:00 em SP = 18:00Z (UTC-3, sem horário de verão desde 2019)', () => {
  assert.equal(sp(2026, 12, 7, 15), '2026-12-07T18:00:00.000Z');
});

test('números por extenso e horários falados', () => {
  assert.equal(relativeMinutes('daqui a duas horas'), 120);
  assert.equal(relativeMinutes('daqui a meia hora'), 30);
  assert.equal(relativeMinutes('em 15 minutos'), 15);
  assert.equal(relativeMinutes('daqui a uma hora e meia'), 90);
  assert.deepEqual(parseClock('às 17h'), { hh: 17, mm: 0 });
  assert.deepEqual(parseClock('17:30'), { hh: 17, mm: 30 });
  assert.deepEqual(parseClock('às cinco da tarde'), { hh: 17, mm: 0 });
  assert.deepEqual(parseClock('ao meio-dia'), { hh: 12, mm: 0 });
});

// ---- tabela da especificação
test('"daqui a duas horas" → fala + 120 min (±10), exata', () => {
  const r = resolveTime(T('relativo', { expressao: 'daqui a duas horas', minutos: 120 }), sp(2026, 12, 7, 15, 0));
  assert.equal(iso(r.start), sp(2026, 12, 7, 16, 50));
  assert.equal(iso(r.end), sp(2026, 12, 7, 17, 10));
  assert.equal(r.precision, 'exata');
});

test('"daqui a duas horas" sem minutos preenchidos: lê o número da expressão', () => {
  const r = resolveTime(T('relativo', { expressao: 'daqui a duas horas' }), sp(2026, 12, 7, 15, 0));
  assert.equal(iso(r.start), sp(2026, 12, 7, 16, 50));
});

test('"hoje à noite" → 18:00–23:59, aproximada', () => {
  const r = resolveTime(T('parte_do_dia', { expressao: 'hoje à noite', periodo: 'noite' }), sp(2026, 12, 7, 10, 0));
  assert.equal(iso(r.start), sp(2026, 12, 7, 18, 0));
  assert.equal(iso(r.end), sp(2026, 12, 7, 23, 59));
  assert.equal(r.precision, 'aproximada');
});

test('"hoje à noite" dito às 21h → começa agora', () => {
  const r = resolveTime(T('parte_do_dia', { expressao: 'hoje à noite' }), sp(2026, 12, 7, 21, 0));
  assert.equal(iso(r.start), sp(2026, 12, 7, 21, 0));
});

test('"amanhã nesse mesmo horário" → dia seguinte, mesmo HH:MM (±15), exata', () => {
  const r = resolveTime(T('mesmo_horario', { expressao: 'amanhã nesse mesmo horário', dia: 'amanhã' }), sp(2026, 12, 7, 15, 40));
  assert.equal(iso(r.start), sp(2026, 12, 8, 15, 25));
  assert.equal(iso(r.end), sp(2026, 12, 8, 15, 55));
  assert.equal(r.precision, 'exata');
});

test('"sexta, no programa da manhã" → próxima sexta, janela do programa da grade', () => {
  const programs = [{ name: 'Manhã da Mix', days: [1, 2, 3, 4, 5], start: '06:00', end: '10:00' }];
  // 07/12/2026 é segunda-feira
  const r = resolveTime(T('dia_semana', { expressao: 'sexta, no programa da manhã', dia: 'sexta', periodo: 'Manhã da Mix' }), sp(2026, 12, 7, 15), { programs });
  assert.equal(iso(r.start), sp(2026, 12, 11, 6, 0));
  assert.equal(iso(r.end), sp(2026, 12, 11, 10, 0));
  assert.equal(r.precision, 'aproximada');
});

test('"sexta, no programa da manhã" sem grade → 06:00–12:00', () => {
  const r = resolveTime(T('dia_semana', { expressao: 'sexta, no programa da manhã', dia: 'sexta', periodo: 'manhã' }), sp(2026, 12, 7, 15));
  assert.equal(iso(r.start), sp(2026, 12, 11, 6, 0));
  assert.equal(iso(r.end), sp(2026, 12, 11, 12, 0));
});

test('"sexta" dita numa sexta de manhã = hoje; dita na sexta à noite = sexta que vem', () => {
  const tempo = T('dia_semana', { expressao: 'sexta de manhã', dia: 'sexta', periodo: 'manhã' });
  const cedo = resolveTime(tempo, sp(2026, 12, 11, 7, 0));
  assert.equal(iso(cedo.start), sp(2026, 12, 11, 7, 0)); // janela em andamento: começa agora
  assert.equal(iso(cedo.end), sp(2026, 12, 11, 12, 0));
  const tarde = resolveTime(tempo, sp(2026, 12, 11, 20, 0));
  assert.equal(iso(tarde.start), sp(2026, 12, 18, 6, 0));
});

test('"daqui a pouco" → fala até +30 min, alerta imediato', () => {
  const r = resolveTime(T('vago_proximo', { expressao: 'daqui a pouco' }), sp(2026, 12, 7, 15, 0));
  assert.equal(iso(r.start), sp(2026, 12, 7, 15, 0));
  assert.equal(iso(r.end), sp(2026, 12, 7, 15, 30));
  assert.equal(r.alertNow, true);
});

test('"quando tocar a música X, ligue" → sem horário, com a condição, alerta imediato', () => {
  const r = resolveTime(T('condicional', { expressao: 'quando tocar a música X', gatilho: 'tocar a música X' }), sp(2026, 12, 7, 15, 0));
  assert.equal(r.precision, 'condicional');
  assert.equal(r.condition, 'tocar a música X');
  assert.equal(r.end, null);
  assert.equal(r.alertNow, true);
});

test('"às 17h" dito às 18h sem dia → dia seguinte; "às 17h" dito às 15h → hoje', () => {
  const tarde = resolveTime(T('horario', { expressao: 'às 17h', horario: '17h' }), sp(2026, 12, 7, 18, 0));
  assert.equal(iso(tarde.start), sp(2026, 12, 8, 16, 50));
  const cedo = resolveTime(T('horario', { expressao: 'às 17h', horario: '17h' }), sp(2026, 12, 7, 15, 0));
  assert.equal(iso(cedo.start), sp(2026, 12, 7, 16, 50));
});

// ---- viradas de calendário
test('virada de dia: "daqui a duas horas" dito às 23h → 01h do dia seguinte', () => {
  const r = resolveTime(T('relativo', { minutos: 120 }), sp(2026, 12, 7, 23, 0));
  assert.equal(iso(r.start), sp(2026, 12, 8, 0, 50));
});

test('virada de mês e de ano: "amanhã nesse horário" em 31/12', () => {
  const r = resolveTime(T('mesmo_horario', { expressao: 'amanhã nesse mesmo horário' }), sp(2026, 12, 31, 20, 0));
  assert.equal(iso(r.start), sp(2027, 1, 1, 19, 45));
  const m = resolveTime(T('mesmo_horario', { expressao: 'amanhã nesse mesmo horário' }), sp(2027, 4, 30, 9, 0));
  assert.equal(iso(m.start), sp(2027, 5, 1, 8, 45));
});

test('ano bissexto: "amanhã" em 28/02/2028 → 29/02; em 28/02/2027 → 01/03', () => {
  const a = resolveTime(T('mesmo_horario', { expressao: 'amanhã nesse horário' }), sp(2028, 2, 28, 12, 0));
  assert.equal(iso(a.start), sp(2028, 2, 29, 11, 45));
  const b = resolveTime(T('mesmo_horario', { expressao: 'amanhã nesse horário' }), sp(2027, 2, 28, 12, 0));
  assert.equal(iso(b.start), sp(2027, 3, 1, 11, 45));
});

test('mudança de regra de fuso: horário de verão de 2018 (04/11) é respeitado pelo tzdata', () => {
  // 03/11/2018 12:00 em SP era UTC-3; 04/11/2018 12:00 já era UTC-2 (horário de verão)
  assert.equal(sp(2018, 11, 3, 12, 0), '2018-11-03T15:00:00.000Z');
  assert.equal(sp(2018, 11, 4, 12, 0), '2018-11-04T14:00:00.000Z');
  const r = resolveTime(T('mesmo_horario', { expressao: 'amanhã nesse mesmo horário' }), '2018-11-03T15:00:00.000Z');
  // mesmo HH:MM local no dia seguinte (12:00), não "24 h depois"
  assert.equal(iso(r.start), '2018-11-04T13:45:00.000Z');
});

test('expressão não dita → sem horário, alerta imediato', () => {
  const r = resolveTime(T('nao_dito'), sp(2026, 12, 7, 15));
  assert.equal(r.precision, 'desconhecida');
  assert.equal(r.alertNow, true);
});
