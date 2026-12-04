import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  filterLeads,
  getLeadSortTimestamp,
  normalizePublishedAt,
  sortLeadsByDate,
} from './radarRules';
import type { Lead } from '../types/radar';

function makeLead(overrides: Partial<Lead>): Lead {
  return {
    id: overrides.id ?? 'lead_1',
    post_hash: overrides.post_hash ?? 'hash_12345678',
    group_name: overrides.group_name ?? 'Imóveis Caraguatatuba',
    author_name: overrides.author_name ?? 'Maria Silva',
    author_url: null,
    post_url: 'https://www.facebook.com/groups/caraguatatubaimoveis/posts/123/',
    raw_text: 'Procuro casa 2 quartos no Indaiá para comprar.',
    intent_type: overrides.intent_type ?? 'COMPRA',
    confidence_score: overrides.confidence_score ?? 90,
    property_type: 'Casa 2 quartos',
    location_mentioned: 'Indaiá',
    budget_mentioned: 'Até R$ 350 mil',
    contact_in_text: null,
    summary: 'Busca casa no Indaiá',
    suggested_opener: 'Olá Maria!',
    status: overrides.status ?? 'NOVO',
    published_at: overrides.published_at ?? null,
    captured_at: overrides.captured_at ?? '2026-12-03T12:00:00.000Z',
  };
}

describe('normalizePublishedAt', () => {
  const refMs = Date.parse('2026-12-03T15:00:00.000Z');

  it('parses Unix seconds and milliseconds', () => {
    const sec = Math.floor(Date.parse('2026-11-28T10:30:00.000Z') / 1000);
    assert.equal(normalizePublishedAt(sec, refMs), '2026-11-28T10:30:00.000Z');
    assert.equal(normalizePublishedAt(String(sec), refMs), '2026-11-28T10:30:00.000Z');
    assert.equal(normalizePublishedAt(sec * 1000, refMs), '2026-11-28T10:30:00.000Z');
  });

  it('parses ISO and SQL timestamps', () => {
    assert.equal(
      normalizePublishedAt('2026-12-01T08:15:00Z', refMs),
      '2026-12-01T08:15:00.000Z'
    );
    assert.equal(
      normalizePublishedAt('2026-12-01 08:15:00', refMs),
      '2026-12-01T08:15:00.000Z'
    );
  });

  it('parses Portuguese & English relative Facebook timestamps', () => {
    assert.equal(normalizePublishedAt('Agora', refMs), '2026-12-03T15:00:00.000Z');
    assert.equal(normalizePublishedAt('15 min', refMs), '2026-12-03T14:45:00.000Z');
    assert.equal(normalizePublishedAt('2 h', refMs), '2026-12-03T13:00:00.000Z');
    assert.equal(normalizePublishedAt('3 d', refMs), '2026-11-30T15:00:00.000Z');
    assert.equal(normalizePublishedAt('1 sem', refMs), '2026-11-26T15:00:00.000Z');
  });

  it('parses Portuguese date strings like "12 de nov às 09:15", "Ontem às 14:30", DD/MM/YYYY and months/years', () => {
    const ontem = normalizePublishedAt('Ontem às 14:30', refMs);
    assert.ok(ontem !== null);
    assert.equal(new Date(ontem).getDate(), 2);

    const nov12 = normalizePublishedAt('12 de nov às 09:15', refMs);
    assert.ok(nov12 !== null);
    const parsedNov12 = new Date(nov12);
    assert.equal(parsedNov12.getFullYear(), 2026);
    assert.equal(parsedNov12.getMonth(), 10); // November = 10
    assert.equal(parsedNov12.getDate(), 12);

    const brSlash = normalizePublishedAt('15/08/2025 às 10:20', refMs);
    assert.ok(brSlash !== null);
    const parsedBr = new Date(brSlash);
    assert.equal(parsedBr.getFullYear(), 2025);
    assert.equal(parsedBr.getMonth(), 7);
    assert.equal(parsedBr.getDate(), 15);

    const enDate = normalizePublishedAt('November 12, 2024', refMs);
    assert.ok(enDate !== null);
    assert.equal(new Date(enDate).getFullYear(), 2024);

    assert.ok(normalizePublishedAt('2 meses', refMs) !== null);
    assert.ok(normalizePublishedAt('1 ano', refMs) !== null);

    // Facebook obfuscated \u034f combining grapheme joiner & hover tooltip formats
    assert.equal(normalizePublishedAt('6\u034fh', refMs), '2026-12-03T09:00:00.000Z');
    assert.equal(normalizePublishedAt('6\u034f h', refMs), '2026-12-03T09:00:00.000Z');

    const ptTooltip = normalizePublishedAt('quinta-feira, 3 de dezembro de 2026 às 17:16', refMs);
    assert.ok(ptTooltip !== null);
    const parsedPtTip = new Date(ptTooltip);
    assert.equal(parsedPtTip.getFullYear(), 2026);
    assert.equal(parsedPtTip.getMonth(), 11);
    assert.equal(parsedPtTip.getDate(), 3);
    assert.equal(parsedPtTip.getHours(), 17);
    assert.equal(parsedPtTip.getMinutes(), 16);

    const enTooltip = normalizePublishedAt('Thursday, December 3, 2026 at 5:16 PM', refMs);
    assert.ok(enTooltip !== null);
    const parsedEnTip = new Date(enTooltip);
    assert.equal(parsedEnTip.getFullYear(), 2026);
    assert.equal(parsedEnTip.getMonth(), 11);
    assert.equal(parsedEnTip.getDate(), 3);
    assert.equal(parsedEnTip.getHours(), 17);
    assert.equal(parsedEnTip.getMinutes(), 16);

    const hoje = normalizePublishedAt('Hoje às 14:30', refMs);
    assert.ok(hoje !== null);
    assert.equal(new Date(hoje).getHours(), 14);
    assert.equal(new Date(hoje).getMinutes(), 30);
  });

  it('returns null for empty or invalid values', () => {
    assert.equal(normalizePublishedAt(null, refMs), null);
    assert.equal(normalizePublishedAt('', refMs), null);
    assert.equal(normalizePublishedAt('texto sem data', refMs), null);
  });
});

describe('sortLeadsByDate & intent filtering', () => {
  const leads: Lead[] = [
    makeLead({
      id: 'compra_old',
      intent_type: 'COMPRA',
      published_at: '2026-11-20T10:00:00.000Z',
      captured_at: '2026-12-03T12:00:00.000Z',
    }),
    makeLead({
      id: 'compra_new',
      intent_type: 'COMPRA',
      published_at: '2026-12-02T18:00:00.000Z',
      captured_at: '2026-12-03T11:00:00.000Z',
    }),
    makeLead({
      id: 'aluguel_mid',
      intent_type: 'ALUGUEL',
      published_at: '2026-11-28T09:00:00.000Z',
      captured_at: '2026-12-03T10:00:00.000Z',
    }),
    makeLead({
      id: 'aluguel_fallback',
      intent_type: 'ALUGUEL',
      published_at: null,
      captured_at: '2026-12-03T09:30:00.000Z',
    }),
  ];

  it('prefers published_at over captured_at when sorting', () => {
    assert.equal(
      getLeadSortTimestamp(leads[0]),
      Date.parse('2026-11-20T10:00:00.000Z')
    );
    assert.equal(
      getLeadSortTimestamp(leads[3]),
      Date.parse('2026-12-03T09:30:00.000Z')
    );
  });

  it('sorts newest-first and oldest-first across all intents', () => {
    const newest = sortLeadsByDate(leads, 'newest').map((l) => l.id);
    assert.deepEqual(newest, ['aluguel_fallback', 'compra_new', 'aluguel_mid', 'compra_old']);

    const oldest = sortLeadsByDate(leads, 'oldest').map((l) => l.id);
    assert.deepEqual(oldest, ['compra_old', 'aluguel_mid', 'compra_new', 'aluguel_fallback']);
  });

  it('sorts Compra and Aluguel subsets independently', () => {
    const compra = filterLeads(leads, { intent: 'COMPRA' });
    assert.deepEqual(
      sortLeadsByDate(compra, 'newest').map((l) => l.id),
      ['compra_new', 'compra_old']
    );
    assert.deepEqual(
      sortLeadsByDate(compra, 'oldest').map((l) => l.id),
      ['compra_old', 'compra_new']
    );

    const aluguel = filterLeads(leads, { intent: 'ALUGUEL' });
    assert.deepEqual(
      sortLeadsByDate(aluguel, 'newest').map((l) => l.id),
      ['aluguel_fallback', 'aluguel_mid']
    );
    assert.deepEqual(
      sortLeadsByDate(aluguel, 'oldest').map((l) => l.id),
      ['aluguel_mid', 'aluguel_fallback']
    );
  });
});
