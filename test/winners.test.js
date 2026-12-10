import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scrubPersonal, cleanName, cleanWinners, sameName, planWinners } from '../supabase/functions/_shared/winners.js';

test('scrubPersonal: apaga telefone, CPF e e-mail; mantém valores, horários e o final do telefone', () => {
  assert.equal(scrubPersonal('a gente te liga no (11) 98765-4321, Fernanda'), 'a gente te liga no [dado pessoal], Fernanda');
  assert.equal(scrubPersonal('fone 11 3333-4444 ou +55 11 99999-0000'), 'fone [dado pessoal] ou [dado pessoal]');
  assert.equal(scrubPersonal('CPF 123.456.789-09 e e-mail ana.souza@gmail.com'), 'CPF [dado pessoal] e e-mail [dado pessoal]');
  assert.equal(scrubPersonal('ganhou R$ 3.500.000,00 às 17:30'), 'ganhou R$ 3.500.000,00 às 17:30');
  assert.equal(scrubPersonal('telefone final 4321, 2 ingressos'), 'telefone final 4321, 2 ingressos');
});

test('cleanName: placeholders viram null; nome dito fica', () => {
  for (const v of ['[ouvinte]', 'Ouvinte', 'o ganhador', 'Você', '[dado pessoal]', 'não dito', '  ', null, 42]) assert.equal(cleanName(v), null, String(v));
  assert.equal(cleanName('  Carlos   Henrique '), 'Carlos Henrique');
});

test('cleanWinners: limpa, limita e junta a mesma pessoa citada duas vezes no mesmo anúncio', () => {
  const out = cleanWinners([
    { nome: 'Carlos', local: null, detalhe: 'ligou pelo WhatsApp 11 98765-4321' },
    { nome: 'Carlos Henrique', local: 'Vila Mariana', detalhe: null },
    { nome: 'Fernanda Souza', local: '[ouvinte]', detalhe: null },
    'lixo',
  ]);
  assert.deepEqual(out, [
    { nome: 'Carlos', local: 'Vila Mariana', detalhe: 'ligou pelo WhatsApp [dado pessoal]' },
    { nome: 'Fernanda Souza', local: null, detalhe: null },
  ]);
  assert.deepEqual(cleanWinners(null), []);
  assert.equal(cleanWinners(Array.from({ length: 30 }, (_, i) => ({ nome: `Pessoa${i}`, local: null, detalhe: null }))).length, 10);
});

test('sameName: primeiro nome igual e sobrenome compatível', () => {
  assert.ok(sameName('Carlos', 'Carlos Henrique'));
  assert.ok(sameName('Carlos Henrique da Silva', 'carlos henrique'));
  assert.ok(sameName('José', 'Jose'));
  assert.ok(!sameName('Carlos Henrique', 'Carlos Alberto'));
  assert.ok(!sameName('Maria', 'Mariana'));
});

const det = (over = {}) => ({
  id: 70, station_id: 'nativa', categoria: 'resultado_ou_passado', premio: 'kit Natal Encantado', programa: 'Tarde Nativa',
  ganhadores: [{ nome: 'Fernanda Souza', local: 'Santo André', detalhe: null }],
  evidencia: 'a ganhadora do kit Natal Encantado é a Fernanda Souza, de Santo André', spoken_at: '2026-12-08T17:00:00.000Z', confianca: 0.9, ...over,
});

test('planWinners: primeiro anúncio cria o vencedor com prêmio, rádio, hora e frase', () => {
  const [a] = planWinners(det(), [], { giveawayId: 12 });
  assert.equal(a.action, 'insert');
  assert.deepEqual(a.row, {
    station_id: 'nativa', detection_id: 70, giveaway_id: 12, nome: 'Fernanda Souza', local: 'Santo André', detalhe: null,
    premio: 'kit Natal Encantado', programa: 'Tarde Nativa', announced_at: '2026-12-08T17:00:00.000Z', last_seen_at: '2026-12-08T17:00:00.000Z',
    mentions: 1, evidence: 'a ganhadora do kit Natal Encantado é a Fernanda Souza, de Santo André', confidence: 0.9,
  });
});

test('planWinners: o mesmo nome na mesma rádio em até 3 h é repetição (não duplica)', () => {
  const w = { id: 3, ...planWinners(det(), [])[0].row };
  const [a] = planWinners(det({ id: 71, ganhadores: [{ nome: 'Fernanda', local: null, detalhe: 'ligou pelo app' }], spoken_at: '2026-12-08T19:30:00.000Z' }), [w], { giveawayId: 12 });
  assert.equal(a.action, 'update');
  assert.equal(a.id, 3);
  assert.equal(a.patch.mentions, 2);
  assert.equal(a.patch.detalhe, 'ligou pelo app');
  assert.equal(a.patch.giveaway_id, 12); // completa o sorteio que o resultado encerrou
  assert.equal(a.patch.nome, undefined); // já tinha
  assert.equal(a.patch.last_seen_at, '2026-12-08T19:30:00.000Z');
  // outra rádio, ou 4 h depois: novo
  assert.equal(planWinners(det({ station_id: 'bandfm' }), [w])[0].action, 'insert');
  assert.equal(planWinners(det({ spoken_at: '2026-12-08T21:30:00.000Z' }), [w])[0].action, 'insert');
});

test('planWinners: vários ganhadores no mesmo anúncio (kit churrasco da Metropolitana, 08/12)', () => {
  const d = det({
    station_id: 'metropolitana', premio: 'kit churrasco',
    ganhadores: [{ nome: 'Odaí', local: null, detalhe: null }, { nome: 'Abigail', local: null, detalhe: null }, { nome: 'Maira Heroína', local: null, detalhe: null }],
    evidencia: 'Parabéns para os cinco ouvintes, Odaí, final do telefone 4929, Abigail, final do telefone 6115',
  });
  assert.deepEqual(planWinners(d, []).map((a) => [a.action, a.row.nome]), [['insert', 'Odaí'], ['insert', 'Abigail'], ['insert', 'Maira Heroína']]);
});

test('planWinners: sem prêmio dito, usa o do sorteio que o resultado encerrou', () => {
  const d = det({ premio: null, evidencia: 'o nome dele é Luan Gustavo, de Campos Elísios' });
  assert.equal(planWinners(d, [], { giveawayId: 747, giveawayPremio: 'par de ingressos do Gusttavo Lima' })[0].row.premio, 'par de ingressos do Gusttavo Lima');
  // ligado a um sorteio, não precisa da palavra "ganhou" na frase
  assert.equal(planWinners(d, [], { giveawayId: 747, giveawayPremio: 'ingressos' })[0].action, 'insert');
});

test('planWinners: só vira vencedor com nome, prêmio e frase de vitória (falsos de 08/12 ficam de fora)', () => {
  const skip = (over, o) => planWinners(det(over), [], o).map((a) => a.action);
  // notícia: "prenderam o Baker" (sem prêmio e sem vitória)
  assert.deepEqual(skip({ premio: null, ganhadores: [{ nome: 'Baker', local: null, detalhe: 'foi preso' }], evidencia: 'Então prenderam o Baker' }), ['skip']);
  // depoimento de comercial: tem nome e "prêmio", mas ninguém ganhou nada
  assert.deepEqual(skip({ premio: 'Puri Ervas Premium', ganhadores: [{ nome: 'Madilene', local: 'Vila Jacuí', detalhe: null }], evidencia: 'Eu sou Madilene, moro aqui na Vila Jacuí e eu comprei pela primeira vez' }), ['skip']);
  // história de ouvinte sem nome
  assert.deepEqual(skip({ premio: 'pneu', ganhadores: [{ nome: null, local: null, detalhe: 'furou o pneu' }], evidencia: 'o meu pneu fura e eu não sei trocar pneu' }), ['skip']);
  // "você acabou de ganhar um panetone", nome não dito: não aparece (a aba só mostra quem tem nome)
  assert.deepEqual(skip({ premio: 'panetone', ganhadores: [{ nome: null, local: null, detalhe: null }], evidencia: 'você acabou de ganhar um panetone' }), ['skip']);
  // frases de vitória aceitas
  for (const ev of ['Parabéns, Fernanda!', 'quem levou foi a Fernanda', 'a sorteada de hoje é a Fernanda', 'Fernanda é a vencedora', 'Fernanda foi contemplada']) {
    assert.deepEqual(skip({ evidencia: ev }), ['insert'], ev);
  }
});

test('planWinners: outras formas de dizer quem ganhou, ouvidas de 08 a 10/12 e antes descartadas', () => {
  const ok = (ev) => planWinners(det({ evidencia: ev }), [])[0].action;
  for (const ev of [
    'Kit da Kiss ficou para Helena Campos. A partir de amanhã, Helena, você tem cinco dias úteis para passar aqui', // Kiss
    'O par de ingressos para o show do Jão, saiu para o Anderson Soares da Silva', // 89 FM
    'Quem tá levando é o Breno Miguel da Silva Painso, tá bom?', // 89 FM
    'Ana Paula Almeida, do Nascimento. Você está levando aqui da Nativa o panetone delicioso.', // Nativa
    'E sorte maior ainda do Caíque José de Souza Alves, que vai levar Gabriele para o Villa Country', // Top FM
    'Ivonete, leva para casa essa camiseta lindona da sua Nativa',
    'Quem vai faturar esse presentão na madrugada é a Ruth Viana',
  ]) assert.equal(ok(ev), 'insert', ev);
  // "vou levar ... pra você" não é vitória (piada no ar da Band, 09/12)
  assert.equal(ok('Ô Caipira, vou levar o vibrador pra você'), 'skip');
});

test('planWinners: ignora outras categorias, lista vazia e confiança muito baixa', () => {
  assert.deepEqual(planWinners(det({ categoria: 'sorteio_radio' }), []), []);
  assert.deepEqual(planWinners(det({ ganhadores: [] }), []), []);
  assert.equal(planWinners(det({ confianca: 0.2 }), [])[0].action, 'skip');
});
