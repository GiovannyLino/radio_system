import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prefilter } from '../supabase/functions/_shared/prefilter.js';

// Frases da tabela "O que o sistema precisa entender": todas devem chegar ao LLM,
// inclusive as que o LLM vai descartar (ganhador de ontem, propaganda de loja).
const MUST_PASS = [
  'Daqui a duas horas vou sortear um par de ingressos',
  'Hoje à noite tem sorteio',
  'Amanhã nesse mesmo horário tem mais promoção aqui na Mix',
  'Sexta, no programa da manhã, a gente sorteia um kit',
  'Daqui a pouco tem sorteio, fica ligado',
  'Quando tocar a música X, ligue pra rádio e ganhe um prêmio',
  'Parabéns ao ganhador de ontem',
  'Na Loja Tal, comprou, concorreu: são três carros no sorteio de Natal',
  'Manda a palavra-chave no WhatsApp e concorra',
  'Quer ganhar ingresso pro show? Liga agora',
  'O ouvinte número dez que ligar leva o camarote',
];

for (const phrase of MUST_PASS) {
  test(`passa: ${phrase}`, () => {
    assert.equal(prefilter(phrase).candidate, true);
  });
}

const MUST_NOT_PASS = [
  'Eu só quero ganhar o seu amor', // letra de música: termo fraco isolado
  'Agora no trânsito, a Marginal está lenta no sentido Castello',
  'Toca aí a nova da Anitta',
  'Hoje vai fazer sol a tarde toda em São Paulo',
];

for (const phrase of MUST_NOT_PASS) {
  test(`não passa: ${phrase}`, () => {
    assert.equal(prefilter(phrase).candidate, false);
  });
}

test('acentos e caixa não importam', () => {
  assert.equal(prefilter('PROMOÇÃO').candidate, true);
  assert.equal(prefilter('promocao').candidate, true);
});
