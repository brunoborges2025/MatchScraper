import type { IntentLabelsConfig, SearchCriteriaConfig } from '../types/radar';

export const MAX_KEYWORDS_PER_LIST = 40;
export const MAX_KEYWORD_LENGTH = 80;
export const MAX_SEARCH_GOAL_LENGTH = 4000;
export const MAX_INTENT_LABEL_LENGTH = 28;

export const DEFAULT_INTENT_LABELS: IntentLabelsConfig = {
  primary: 'Compra / Serviço',
  secondary: 'Locação / Recorrente',
  other: 'Orçamento / Indicação',
};

export const REAL_ESTATE_INTENT_LABELS: IntentLabelsConfig = {
  primary: 'Compra',
  secondary: 'Aluguel',
  other: 'Permuta / Outro',
};

export const DEFAULT_SEARCH_CRITERIA: SearchCriteriaConfig = {
  nicheName: '',
  searchGoal: '',
  includeKeywords: [],
  excludeKeywords: [],
};

export function sanitizeKeywordList(input: unknown, fallback: string[] = []): string[] {
  if (!Array.isArray(input)) {
    return [...fallback];
  }
  const seen = new Set<string>();
  const cleaned: string[] = [];

  for (const item of input) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim().replace(/\s+/g, ' ').slice(0, MAX_KEYWORD_LENGTH);
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    cleaned.push(trimmed);
    if (cleaned.length >= MAX_KEYWORDS_PER_LIST) break;
  }

  return cleaned;
}

export function sanitizeRawIntentLabels(
  input: Partial<IntentLabelsConfig> | null | undefined
): IntentLabelsConfig | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const primary =
    typeof input.primary === 'string'
      ? input.primary.trim().replace(/\s+/g, ' ').slice(0, MAX_INTENT_LABEL_LENGTH)
      : '';
  const secondary =
    typeof input.secondary === 'string'
      ? input.secondary.trim().replace(/\s+/g, ' ').slice(0, MAX_INTENT_LABEL_LENGTH)
      : '';
  const other =
    typeof input.other === 'string'
      ? input.other.trim().replace(/\s+/g, ' ').slice(0, MAX_INTENT_LABEL_LENGTH)
      : '';
  if (!primary && !secondary && !other) return undefined;
  return { primary, secondary, other };
}

export function resolveIntentLabels(
  criteria: Partial<SearchCriteriaConfig> | null | undefined
): IntentLabelsConfig {
  const fallback = isRealEstateNiche(criteria?.nicheName)
    ? REAL_ESTATE_INTENT_LABELS
    : DEFAULT_INTENT_LABELS;
  const raw = criteria?.intentLabels;
  return {
    primary: raw?.primary?.trim() || fallback.primary,
    secondary: raw?.secondary?.trim() || fallback.secondary,
    other: raw?.other?.trim() || fallback.other,
  };
}

export function normalizeSearchCriteria(
  input: Partial<SearchCriteriaConfig> | null | undefined
): SearchCriteriaConfig {
  if (!input || typeof input !== 'object') {
    return {
      nicheName: DEFAULT_SEARCH_CRITERIA.nicheName,
      searchGoal: DEFAULT_SEARCH_CRITERIA.searchGoal,
      includeKeywords: [...DEFAULT_SEARCH_CRITERIA.includeKeywords],
      excludeKeywords: [...DEFAULT_SEARCH_CRITERIA.excludeKeywords],
    };
  }

  const rawNiche = typeof input.nicheName === 'string' ? input.nicheName.trim().slice(0, 80) : '';
  const rawGoal =
    typeof input.searchGoal === 'string'
      ? input.searchGoal.trim().slice(0, MAX_SEARCH_GOAL_LENGTH)
      : '';
  const cleanedLabels = sanitizeRawIntentLabels(input.intentLabels);

  const normalized: SearchCriteriaConfig = {
    nicheName: rawNiche,
    searchGoal: rawGoal,
    includeKeywords: sanitizeKeywordList(input.includeKeywords, []),
    excludeKeywords: sanitizeKeywordList(input.excludeKeywords, []),
  };

  if (cleanedLabels) {
    normalized.intentLabels = cleanedLabels;
  }

  return normalized;
}

export function isRealEstateNiche(nicheName: string | null | undefined): boolean {
  const normalized = (nicheName || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
  if (!normalized) return false;
  return (
    normalized.includes('imob') ||
    normalized.includes('imovel') ||
    normalized.includes('imoveis')
  );
}

export function parseKeywordInput(raw: string): string[] {
  return raw
    .split(/[,;\n]+/)
    .map((part) => part.trim().replace(/\s+/g, ' ').slice(0, MAX_KEYWORD_LENGTH))
    .filter(Boolean);
}

/**
 * Compiles the full Markdown (.md) system prompt sent directly to Gemini AI.
 * Shared between the Settings UI live preview and server/geminiFilter.ts so
 * what the user sees in the preview is 100% identical to what Gemini receives.
 */
export function compilePromptMarkdown(options?: {
  priorityLocations?: string;
  searchCriteria?: Partial<SearchCriteriaConfig> | null;
}): string {
  const criteria = normalizeSearchCriteria(options?.searchCriteria);
  const realEstate = isRealEstateNiche(criteria.nicheName);
  const labels = resolveIntentLabels(criteria);
  const nicheLabel = criteria.nicheName || 'Geral (qualquer segmento)';
  const goalBody =
    criteria.searchGoal ||
    'Identifique pessoas físicas ou empresas reais demonstrando interesse ativo em comprar, contratar, alugar ou pedir orçamento/indicação.';
  const regionHint = (options?.priorityLocations ?? '').trim().slice(0, 300);

  const includeSection =
    criteria.includeKeywords.length > 0
      ? [
          'Considere estes termos, variações e equivalentes semânticos como fortes indicadores de demanda real:',
          ...criteria.includeKeywords.map((kw) => `- ${kw}`),
        ].join('\n')
      : '- Qualquer busca ativa, pedido de orçamento ou pedido de indicação compatível com a diretriz acima.';

  const excludeSection =
    criteria.excludeKeywords.length > 0
      ? [
          'Ignore e descarte imediatamente como ruído (`is_lead = false`) qualquer publicação com estes termos, perfis ou assuntos:',
          ...criteria.excludeKeywords.map((kw) => `- ${kw}`),
        ].join('\n')
      : '- Anúncios de empresas, vendedores ou prestadores oferecendo produto/serviço, spam, memes ou assuntos fora do tema.';

  const intentRule = [
    '- `intent_type`: classifique a intenção usando o código interno correspondente às categorias deste nicho:',
    `  - \`"COMPRA"\` → **${labels.primary}**`,
    `  - \`"ALUGUEL"\` → **${labels.secondary}**`,
    `  - \`"OUTRO"\` → **${labels.other}**`,
  ].join('\n');

  const propertyTypeRule = realEstate
    ? '- `property_type`: tipo de imóvel procurado (ex.: `"Casa 2 quartos"`, `"Apartamento"`, `"Terreno"`, `"Kitnet"`).'
    : `- \`property_type\`: item, produto ou serviço específico procurado no ramo "${nicheLabel}" (ou \`"Não especificado"\`).`;

  const sections: string[] = [
    '# Papel e Contexto',
    `Você é um analista especialista em qualificação de demanda no Brasil para o ramo: **${nicheLabel}**.`,
    'Sua função é classificar lotes de posts extraídos de Grupos do Facebook e separar **com rigor** clientes reais com demanda ativa de anúncios, concorrentes e ruído.',
    '',
    '# Diretriz Principal de Qualificação (`is_lead = true`)',
    goalBody,
    '',
    '# Palavras-chave e Sinais de Demanda Real (CONSIDERAR)',
    includeSection,
    '',
    '# Filtros de Ruído e Concorrentes (IGNORAR / DESCARTAR — `is_lead = false`)',
    excludeSection,
  ];

  if (regionHint) {
    sections.push(
      '',
      '# Regiões Prioritárias do Atendimento',
      `Dê atenção especial à extração de bairros e cidades compatíveis com: **${regionHint}**.`
    );
  }

  sections.push(
    '',
    '# Regras de Extração e Formato de Saída',
    intentRule,
    '- `confidence_score`: inteiro de `0` a `100` representando o grau de certeza de que o autor é um cliente real dentro dos critérios acima.',
    propertyTypeRule,
    '- `location_mentioned`: bairros/cidades mencionados no post ou `"Não informado"`.',
    '- `budget_mentioned`: faixa de valor/orçamento mencionado ou `"Não informado"`.',
    '- `contact_in_text`: apenas dígitos do WhatsApp/telefone se publicado no texto; senão `""`.',
    '- `summary`: resumo objetivo em 1 linha da necessidade do autor.',
    '- `suggested_opener`: 1 frase curta, natural e educada em português para abordagem humana manual, citando o primeiro nome do autor e a necessidade do post.',
    '',
    'Retorne exatamente 1 item no array `"results"` para cada post recebido, mantendo o `post_hash` exato.'
  );

  return sections.join('\n').trim();
}
