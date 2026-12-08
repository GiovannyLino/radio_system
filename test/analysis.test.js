import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseOffset, toDetections, buildParts, responseSchema } from '../supabase/functions/_shared/analysis.js';

test('parseOffset aceita MM:SS, H:MM:SS e segundos', () => {
  assert.equal(parseOffset('01:05'), 65);
  assert.equal(parseOffset('1:05'), 65);
  assert.equal(parseOffset('00:00'), 0);
  assert.equal(parseOffset('1:02:03'), 3723);
  assert.equal(parseOffset('42'), 42);
  assert.equal(parseOffset(12.5), 12.5);
  assert.equal(parseOffset('01:75'), null);
  assert.equal(parseOffset('meio do trecho'), null);
  assert.equal(parseOffset(null), null);
});

const chunks = [
  { id: 11, stationId: 'mixfm', stationName: 'Mix FM', audioStart: '2026-12-07T18:00:00.000Z', audioS: 140, mime: 'audio/aac', fileUri: 'https://g/files/a' },
  { id: 12, stationId: 'alpha', stationName: 'Alpha FM', audioStart: '2026-12-07T18:00:05.000Z', audioS: 120, mime: 'audio/aac', fileUri: 'https://g/files/b' },
];

const evento = (over = {}) => ({
  categoria: 'sorteio_radio', programa: null, premio: 'par de ingressos', tempo: { tipo: 'relativo', expressao: 'daqui a duas horas', minutos: 120, dia: null, periodo: null, horario: null, gatilho: null },
  como_participar: { canal: 'whatsapp', contato: null, palavra_chave: null, instrucao: null }, prazo_inscricao: null, regras_citadas: null,
  evidencia: 'daqui a duas horas vamos sortear um par de ingressos', inicio: '01:30', confianca: 0.9, ...over,
});

test('toDetections: hora real = início do trecho + offset − atraso web×FM', () => {
  const json = { trechos: [{ trecho: 1, eventos: [evento()] }, { trecho: 2, eventos: [] }] };
  const { rows } = toDetections(json, chunks, { webDelayS: { mixfm: 10 } });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].chunk_id, 11);
  assert.equal(rows[0].station_id, 'mixfm');
  assert.equal(rows[0].spoken_at, '2026-12-07T18:01:20.000Z'); // 18:00:00 + 90 s − 10 s
  assert.equal(rows[0].offset_valid, true);
});

test('toDetections: offset fora do trecho é preso e marcado; trecho inexistente é descartado', () => {
  const json = { trechos: [{ trecho: 2, eventos: [evento({ inicio: '09:59', confianca: 7 })] }, { trecho: 5, eventos: [evento()] }] };
  const { rows } = toDetections(json, chunks);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].offset_s, 120);
  assert.equal(rows[0].offset_valid, false);
  assert.equal(rows[0].confianca, 1);
});

test('toDetections: evidência cortada em 300 caracteres e fala guardada só quando pedida', () => {
  const json = { trechos: [{ trecho: 1, eventos: [evento({ evidencia: 'x'.repeat(500) })], fala: '[00:01] Mix FM' }] };
  const { rows, speech } = toDetections(json, chunks);
  assert.equal(rows[0].evidencia.length, 300);
  assert.deepEqual(speech, [{ chunkId: 11, text: '[00:01] Mix FM' }]);
});

test('toDetections: ganhadores só em resultado, limpos; telefone some da evidência do resultado (e fica no anúncio da rádio)', () => {
  const json = { trechos: [{ trecho: 1, eventos: [
    evento({ categoria: 'resultado_ou_passado', premio: 'kit de Natal', ganhadores: [{ nome: 'Fernanda Souza', local: 'Santo André', detalhe: null }, { nome: '[ouvinte]', local: null, detalhe: null }],
      evidencia: 'a ganhadora é a Fernanda Souza, de Santo André, a gente liga no 11 98765-4321' }),
    evento({ ganhadores: [{ nome: 'Intruso', local: null, detalhe: null }], evidencia: 'mande WhatsApp para 11 3003-8900 e concorra' }),
  ] }] };
  const { rows } = toDetections(json, chunks);
  assert.deepEqual(rows[0].ganhadores, [{ nome: 'Fernanda Souza', local: 'Santo André', detalhe: null }, { nome: null, local: null, detalhe: null }]);
  assert.equal(rows[0].evidencia, 'a ganhadora é a Fernanda Souza, de Santo André, a gente liga no [dado pessoal]');
  assert.deepEqual(rows[1].ganhadores, []);
  assert.equal(rows[1].evidencia, 'mande WhatsApp para 11 3003-8900 e concorra');
});

test('responseSchema: todo evento traz "ganhadores" (nome, local, detalhe)', () => {
  const ev = responseSchema().properties.trechos.items.properties.eventos.items;
  assert.ok(ev.required.includes('ganhadores'));
  assert.deepEqual(ev.properties.ganhadores.items.required, ['nome', 'local', 'detalhe']);
});

test('buildParts: um cabeçalho e um áudio por trecho, com hora de Brasília', () => {
  const parts = buildParts(chunks);
  assert.equal(parts.length, 5);
  assert.match(parts[0].text, /Trecho 1: rádio Mix FM; começa em 07\/12\/2026, 15:00:00/);
  assert.deepEqual(parts[1], { fileData: { mimeType: 'audio/aac', fileUri: 'https://g/files/a' } });
  assert.match(parts[4].text, /2 trecho/);
});

test('responseSchema: campo "fala" só no modo de avaliação', () => {
  assert.equal(responseSchema().properties.trechos.items.properties.fala, undefined);
  assert.ok(responseSchema({ withSpeech: true }).properties.trechos.items.required.includes('fala'));
});
