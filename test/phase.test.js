import { test } from 'node:test';
import assert from 'node:assert/strict';
import { phase as serverPhase } from '../supabase/functions/_shared/when.js';
import { phase as sitePhase } from '../apps/web/src/lib/time.js';

const NOW = Date.UTC(2026, 11, 7, 22, 0, 0);
const t = (min) => new Date(NOW + min * 60_000).toISOString();

// [descrição, sorteio, fase esperada]
const CASES = [
  ['em andamento ouvido há 15 min, sem fim', { precision: 'em_andamento', start_at: t(-15), end_at: null, last_seen_at: t(-15) }, 'agora'],
  ['em andamento ouvido há 7 h', { precision: 'em_andamento', start_at: t(-420), end_at: null, last_seen_at: t(-420) }, 'antigo'],
  ['condicional ouvido há 1 h', { precision: 'condicional', start_at: t(-60), end_at: null, last_seen_at: t(-60) }, 'agora'],
  ['em andamento encerrado pela rádio', { precision: 'em_andamento', status: 'encerrado', start_at: t(-30), end_at: null, last_seen_at: t(-5) }, 'encerrado'],
  ['sem horário dito', { precision: 'desconhecida', start_at: t(-10), end_at: null, last_seen_at: t(-10) }, 'sem_horario'],
  ['exata amanhã', { precision: 'exata', start_at: t(1200), end_at: t(1220), last_seen_at: t(-60) }, 'proximo'],
  ['janela aberta agora', { precision: 'aproximada', start_at: t(-30), end_at: t(30), last_seen_at: t(-40) }, 'agora'],
  ['janela que já fechou', { precision: 'aproximada', start_at: t(-90), end_at: t(-30), last_seen_at: t(-100) }, 'encerrado'],
];

test('fase do sorteio: mesma regra no chat/avisos e na aba Agora do site', () => {
  for (const [desc, g, want] of CASES) {
    const full = { status: 'ativo', ...g };
    assert.equal(serverPhase(full, NOW), want, `servidor: ${desc}`);
    assert.equal(sitePhase(full, NOW), want, `site: ${desc}`);
  }
});
