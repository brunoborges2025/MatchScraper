import assert from 'node:assert/strict';
import test from 'node:test';
import { NICHE_PRESETS, getNichePresetById } from './nichePresets';
import { formatIntentLabel } from './radarRules';
import {
  DEFAULT_INTENT_LABELS,
  DEFAULT_SEARCH_CRITERIA,
  MAX_KEYWORDS_PER_LIST,
  REAL_ESTATE_INTENT_LABELS,
  compilePromptMarkdown,
  isRealEstateNiche,
  normalizeSearchCriteria,
  parseKeywordInput,
  resolveIntentLabels,
  sanitizeKeywordList,
} from './searchCriteria';
import { buildGeminiSystemInstruction } from '../../server/geminiFilter';

test('normalizeSearchCriteria returns clean blank defaults on null/empty input', () => {
  const normalized = normalizeSearchCriteria(null);
  assert.equal(normalized.nicheName, DEFAULT_SEARCH_CRITERIA.nicheName);
  assert.equal(normalized.nicheName, '');
  assert.equal(normalized.searchGoal, '');
  assert.deepEqual(normalized.includeKeywords, []);
  assert.deepEqual(normalized.excludeKeywords, []);
});

test('normalizeSearchCriteria preserves custom niche and deduplicates keywords', () => {
  const normalized = normalizeSearchCriteria({
    nicheName: 'Energia Solar',
    searchGoal: 'Pessoas buscando orçamento para instalar placas solares em casa ou empresa.',
    includeKeywords: ['placa solar', 'Placa Solar', '  energia fotovoltaica  ', ''],
    excludeKeywords: [],
  });

  assert.equal(normalized.nicheName, 'Energia Solar');
  assert.equal(
    normalized.searchGoal,
    'Pessoas buscando orçamento para instalar placas solares em casa ou empresa.'
  );
  assert.deepEqual(normalized.includeKeywords, ['placa solar', 'energia fotovoltaica']);
  assert.deepEqual(normalized.excludeKeywords, []);
});

test('sanitizeKeywordList deduplicates case-insensitively and enforces max list size', () => {
  const raw = Array.from({ length: MAX_KEYWORDS_PER_LIST + 10 }, (_, idx) => `termo-${idx}`);
  raw.unshift('TERMO-0', '   ');
  const cleaned = sanitizeKeywordList(raw, []);
  assert.equal(cleaned.length, MAX_KEYWORDS_PER_LIST);
  assert.equal(cleaned[0], 'TERMO-0');
  assert.equal(cleaned.includes('termo-0'), false);
});

test('parseKeywordInput splits on comma, semicolon, and newline', () => {
  assert.deepEqual(parseKeywordInput('placa solar, inversor; orçamento\n instalação  rápida , '), [
    'placa solar',
    'inversor',
    'orçamento',
    'instalação rápida',
  ]);
});

test('isRealEstateNiche returns true only for explicit real-estate niches', () => {
  assert.equal(isRealEstateNiche('Mercado Imobiliário'), true);
  assert.equal(isRealEstateNiche('Imóveis Litoral'), true);
  assert.equal(isRealEstateNiche(''), false);
  assert.equal(isRealEstateNiche('Energia Solar'), false);
  assert.equal(isRealEstateNiche('Clínica Odontológica'), false);
});

test('buildGeminiSystemInstruction injects custom niche, goal, keywords, and locations', () => {
  const prompt = buildGeminiSystemInstruction({
    priorityLocations: 'Caraguatatuba, Ubatuba',
    searchCriteria: {
      nicheName: 'Energia Solar',
      searchGoal: 'Consumidores pedindo orçamento de energia fotovoltaica.',
      includeKeywords: ['orçamento placa solar', 'instalação fotovoltaica'],
      excludeKeywords: ['Empresa vendendo kit solar', 'Vaga de instalador'],
    },
  });

  assert.match(prompt, /Energia Solar/);
  assert.match(prompt, /Consumidores pedindo orçamento de energia fotovoltaica\./);
  assert.match(prompt, /orçamento placa solar/);
  assert.match(prompt, /instalação fotovoltaica/);
  assert.match(prompt, /Empresa vendendo kit solar/);
  assert.match(prompt, /Vaga de instalador/);
  assert.match(prompt, /Caraguatatuba, Ubatuba/);
  assert.match(prompt, /item, produto ou serviço específico procurado no ramo "Energia Solar"/i);
});

test('buildGeminiSystemInstruction handles clean empty criteria gracefully and supports real estate when configured', () => {
  const cleanPrompt = buildGeminiSystemInstruction({
    priorityLocations: '',
    searchCriteria: DEFAULT_SEARCH_CRITERIA,
  });
  assert.match(cleanPrompt, /Geral \(qualquer segmento\)/);
  assert.match(cleanPrompt, /item, produto ou serviço específico procurado/i);

  const realEstatePrompt = buildGeminiSystemInstruction({
    priorityLocations: '',
    searchCriteria: {
      nicheName: 'Mercado Imobiliário',
      searchGoal: 'Pessoas procurando casa ou apartamento.',
      includeKeywords: ['Procuro casa'],
      excludeKeywords: ['Corretor anunciando'],
    },
  });
  assert.match(realEstatePrompt, /Mercado Imobiliário/);
  assert.match(realEstatePrompt, /Procuro casa/);
  assert.match(realEstatePrompt, /tipo de imóvel/i);
});

test('NICHE_PRESETS exposes 8 niche templates plus blank Personalizado skeleton and matches buildGeminiSystemInstruction', () => {
  assert.equal(NICHE_PRESETS.length, 9);
  const seenIds = new Set<string>();
  for (const preset of NICHE_PRESETS) {
    assert.ok(preset.id && !seenIds.has(preset.id));
    seenIds.add(preset.id);
    assert.match(preset.criteria.searchGoal, /^##\s+/m);
    if (preset.isCustom) {
      assert.equal(preset.criteria.nicheName, '');
      assert.deepEqual(preset.criteria.includeKeywords, []);
      assert.deepEqual(preset.criteria.excludeKeywords, []);
    } else {
      assert.ok(preset.criteria.nicheName.length >= 3);
      assert.ok(preset.criteria.includeKeywords.length >= 5);
      assert.ok(preset.criteria.excludeKeywords.length >= 4);
    }
  }

  const veiculos = getNichePresetById('veiculos');
  assert.ok(veiculos);
  const compiled = compilePromptMarkdown({
    priorityLocations: 'São José dos Campos',
    searchCriteria: {
      ...veiculos.criteria,
      includeKeywords: [...veiculos.criteria.includeKeywords, 'Honda Civic 2020'],
      excludeKeywords: [...veiculos.criteria.excludeKeywords, 'Leilão de seguradora'],
    },
  });
  const serverPrompt = buildGeminiSystemInstruction({
    priorityLocations: 'São José dos Campos',
    searchCriteria: {
      ...veiculos.criteria,
      includeKeywords: [...veiculos.criteria.includeKeywords, 'Honda Civic 2020'],
      excludeKeywords: [...veiculos.criteria.excludeKeywords, 'Leilão de seguradora'],
    },
  });

  assert.equal(compiled, serverPrompt);
  assert.match(compiled, /# Palavras-chave e Sinais de Demanda Real \(CONSIDERAR\)/);
  assert.match(compiled, /- Honda Civic 2020/);
  assert.match(compiled, /# Filtros de Ruído e Concorrentes \(IGNORAR \/ DESCARTAR/);
  assert.match(compiled, /- Leilão de seguradora/);
  assert.match(compiled, /# Regiões Prioritárias do Atendimento/);
  assert.match(compiled, /"COMPRA"` → \*\*Compra\*\*/);
  assert.match(compiled, /"ALUGUEL"` → \*\*Troca \/ Financ\.\*\*/);
  assert.match(compiled, /"OUTRO"` → \*\*Indicação \/ Outro\*\*/);
});

test('resolveIntentLabels and formatIntentLabel adapt dynamically per niche and custom tags', () => {
  assert.deepEqual(resolveIntentLabels({ nicheName: '' }), DEFAULT_INTENT_LABELS);
  assert.deepEqual(
    resolveIntentLabels({ nicheName: 'Mercado Imobiliário' }),
    REAL_ESTATE_INTENT_LABELS
  );

  const solar = getNichePresetById('energia-solar');
  assert.ok(solar);
  const solarLabels = resolveIntentLabels(solar.criteria);
  assert.equal(solarLabels.primary, 'Instalação');
  assert.equal(solarLabels.secondary, 'Manutenção');
  assert.equal(solarLabels.other, 'Orçamento / Dúvida');
  assert.equal(formatIntentLabel('COMPRA', solarLabels), 'Instalação');
  assert.equal(formatIntentLabel('ALUGUEL', solarLabels), 'Manutenção');
  assert.equal(formatIntentLabel('PERMUTA_OU_OUTRO', solarLabels), 'Orçamento / Dúvida');
});
