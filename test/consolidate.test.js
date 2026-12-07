import { test } from 'node:test';
import assert from 'node:assert/strict';
import { consolidate, prizeSimilarity } from '../supabase/functions/_shared/consolidate.js';

const tempoRel = { tipo: 'relativo', expressao: 'daqui a duas horas', minutos: 120, dia: null, periodo: null, horario: null, gatilho: null };
const det = (over = {}) => ({
  station_id: 'mix', categoria: 'sorteio_radio', premio: 'par de ingressos para o show do Coldplay', programa: 'Mix Tudo',
  tempo: tempoRel, como_participar: { canal: 'whatsapp', contato: null, palavra_chave: 'MIX', instrucao: null },
  prazo_inscricao: null, regras_citadas: null, evidencia: 'vamos sortear', spoken_at: '2026-12-07T18:00:00.000Z', confianca: 0.9, ...over,
});

test('similaridade de prêmio ignora artigos e plural', () => {
  assert.ok(prizeSimilarity('um par de ingressos pro show do Coldplay', 'ingresso show Coldplay') >= 0.6);
  assert.ok(prizeSimilarity('vale-compras de 500 reais', 'par de ingressos') < 0.2);
});

test('primeira menção cria sorteio com janela resolvida', () => {
  const r = consolidate(det(), []);
  assert.equal(r.action, 'insert');
  assert.equal(r.row.kind, 'radio');
  assert.equal(r.row.start_at, '2026-12-07T19:50:00.000Z');
  assert.equal(r.row.precision, 'exata');
  assert.equal(r.row.status, 'ativo');
});

test('segunda menção do mesmo prêmio atualiza (não duplica)', () => {
  const g = { id: 5, ...consolidate(det(), []).row };
  const r = consolidate(det({ premio: 'ingressos para o Coldplay', spoken_at: '2026-12-07T18:30:00.000Z', tempo: { ...tempoRel, expressao: 'daqui a uma hora e meia', minutos: 90 } }), [g]);
  assert.equal(r.action, 'update');
  assert.equal(r.giveawayId, 5);
  assert.equal(r.patch.mentions, 2);
  assert.equal(r.patch.time_changed_at, undefined); // 18:30 + 90 min = mesmo horário
});

test('horário exato que muda mais de 15 min → avisa "horário mudou"', () => {
  const g = { id: 5, ...consolidate(det(), []).row };
  const r = consolidate(det({ spoken_at: '2026-12-07T18:10:00.000Z', tempo: { ...tempoRel, minutos: 180, expressao: 'daqui a três horas' } }), [g], { now: Date.parse('2026-12-07T18:11:00Z') });
  assert.equal(r.action, 'update');
  assert.equal(r.patch.start_at, '2026-12-07T21:00:00.000Z');
  assert.ok(r.patch.time_changed_at);
});

test('prêmio diferente na mesma rádio = sorteio novo', () => {
  const g = { id: 5, ...consolidate(det(), []).row };
  const r = consolidate(det({ premio: 'vale-compras de 500 reais' }), [g]);
  assert.equal(r.action, 'insert');
});

test('publicidade com sorteio vira item separado (kind publicidade)', () => {
  const r = consolidate(det({ categoria: 'publicidade_com_sorteio', premio: 'três carros', tempo: { ...tempoRel, tipo: 'nao_dito', minutos: null } }), []);
  assert.equal(r.row.kind, 'publicidade');
  assert.equal(r.row.precision, 'desconhecida');
});

test('"parabéns ao ganhador" encerra o sorteio ativo do mesmo prêmio; sem correspondente, ignora', () => {
  const g = { id: 5, ...consolidate(det(), []).row };
  const close = consolidate(det({ categoria: 'resultado_ou_passado', premio: 'ingressos do Coldplay', spoken_at: '2026-12-07T20:05:00.000Z' }), [g]);
  assert.equal(close.action, 'close');
  assert.equal(close.patch.status, 'encerrado');
  const none = consolidate(det({ categoria: 'resultado_ou_passado', premio: 'uma moto' }), [g]);
  assert.equal(none.action, 'skip');
});

test('baixa confiança vai para revisão', () => {
  const r = consolidate(det({ confianca: 0.4 }), []);
  assert.equal(r.row.status, 'revisar');
});
