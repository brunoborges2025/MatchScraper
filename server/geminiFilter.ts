import { GoogleGenAI, Type } from '@google/genai';
import { chunkArray, prefilterRawPosts, sanitizePhoneDigits } from '../src/lib/radarRules';
import { compilePromptMarkdown } from '../src/lib/searchCriteria';
import type {
  ClassifiedPostResult,
  GeminiModelOption,
  LeadIntent,
  RawPostInput,
  SearchCriteriaConfig,
} from '../src/types/radar';

const ALLOWED_MODELS = new Set<GeminiModelOption>([
  'gemini-4-hydrogen',
  'gemini-3.1-flash-lite',
]);
const DEFAULT_GEMINI_MODEL: GeminiModelOption = 'gemini-4-hydrogen';
const BATCH_SIZE = 15;

export function buildGeminiSystemInstruction(options?: {
  priorityLocations?: string;
  searchCriteria?: Partial<SearchCriteriaConfig> | null;
}): string {
  return compilePromptMarkdown(options);
}

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY não configurada no servidor. Configure a chave em Settings > Secrets.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function isTransientGeminiError(err: unknown): boolean {
  const msg = String(err instanceof Error ? err.message : err).toUpperCase();
  return (
    msg.includes('429') ||
    msg.includes('503') ||
    msg.includes('502') ||
    msg.includes('504') ||
    msg.includes('500') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('QUOTA') ||
    msg.includes('UNAVAILABLE') ||
    msg.includes('OVERLOADED') ||
    msg.includes('HIGH DEMAND') ||
    msg.includes('TRY AGAIN LATER')
  );
}

function getFallbackModel(model: GeminiModelOption): GeminiModelOption {
  return model === 'gemini-4-hydrogen' ? 'gemini-3.1-flash-lite' : 'gemini-4-hydrogen';
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface RawGeminiResultItem {
  post_hash: string;
  is_lead: boolean;
  intent_type: string;
  confidence_score: number;
  property_type: string;
  location_mentioned: string;
  budget_mentioned: string;
  contact_in_text?: string | null;
  summary: string;
  suggested_opener: string;
}

export async function classifyPostsWithGemini(
  posts: Array<RawPostInput & { post_hash: string }>,
  options?: {
    model?: string;
    priorityLocations?: string;
    searchCriteria?: Partial<SearchCriteriaConfig> | null;
  }
): Promise<ClassifiedPostResult[]> {
  const eligible = prefilterRawPosts(posts);
  if (eligible.length === 0) {
    return [];
  }

  const chosenModel: GeminiModelOption =
    options?.model && ALLOWED_MODELS.has(options.model as GeminiModelOption)
      ? (options.model as GeminiModelOption)
      : DEFAULT_GEMINI_MODEL;

  const systemInstruction = buildGeminiSystemInstruction({
    priorityLocations: options?.priorityLocations,
    searchCriteria: options?.searchCriteria,
  });

  const ai = getAiClient();
  const batches = chunkArray(eligible, BATCH_SIZE);
  const allResults: ClassifiedPostResult[] = [];

  for (let idx = 0; idx < batches.length; idx++) {
    const batch = batches[idx];
    const payload = batch.map((p) => ({
      post_hash: p.post_hash,
      group_name: p.group_name,
      author_name: p.author_name,
      raw_text: p.raw_text.slice(0, 2000),
    }));

    const prompt = `Classifique os ${payload.length} posts abaixo seguindo rigorosamente as regras:\n${JSON.stringify(payload, null, 2)}`;

    const batchItems = await invokeBatchWithBackoff(ai, chosenModel, systemInstruction, prompt);

    for (const item of batchItems) {
      const normalizedIntent: LeadIntent =
        item.intent_type === 'COMPRA'
          ? 'COMPRA'
          : item.intent_type === 'ALUGUEL'
            ? 'ALUGUEL'
            : 'PERMUTA_OU_OUTRO';

      allResults.push({
        post_hash: String(item.post_hash),
        is_lead: Boolean(item.is_lead),
        intent_type: normalizedIntent,
        confidence_score: Math.max(0, Math.min(100, Math.round(Number(item.confidence_score) || 0))),
        property_type: (item.property_type || 'Não especificado').trim(),
        location_mentioned: (item.location_mentioned || 'Não informado').trim(),
        budget_mentioned: (item.budget_mentioned || 'Não informado').trim(),
        contact_in_text: sanitizePhoneDigits(item.contact_in_text),
        summary: (item.summary || '').trim(),
        suggested_opener: (item.suggested_opener || '').trim(),
      });
    }

    if (idx < batches.length - 1) {
      await sleep(500);
    }
  }

  return allResults;
}

async function invokeBatchWithBackoff(
  ai: GoogleGenAI,
  primaryModel: GeminiModelOption,
  systemInstruction: string,
  prompt: string
): Promise<RawGeminiResultItem[]> {
  const fallbackModel = getFallbackModel(primaryModel);
  // Try primary model twice, then automatically fall back to alternate Flash model if 503/overloaded
  const attemptModels: GeminiModelOption[] = [
    primaryModel,
    fallbackModel,
    primaryModel,
    fallbackModel,
  ];

  let lastError: unknown = null;

  for (let attempt = 0; attempt < attemptModels.length; attempt++) {
    const model = attemptModels[attempt];
    try {
      const response = await ai.models.generateContent({
        model,
        contents: prompt,
        config: {
          systemInstruction,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              results: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    post_hash: { type: Type.STRING },
                    is_lead: { type: Type.BOOLEAN },
                    intent_type: { type: Type.STRING },
                    confidence_score: { type: Type.INTEGER },
                    property_type: { type: Type.STRING },
                    location_mentioned: { type: Type.STRING },
                    budget_mentioned: { type: Type.STRING },
                    contact_in_text: { type: Type.STRING },
                    summary: { type: Type.STRING },
                    suggested_opener: { type: Type.STRING },
                  },
                  required: [
                    'post_hash',
                    'is_lead',
                    'intent_type',
                    'confidence_score',
                    'property_type',
                    'location_mentioned',
                    'budget_mentioned',
                    'summary',
                    'suggested_opener',
                  ],
                },
              },
            },
            required: ['results'],
          },
        },
      });

      const rawText = (response.text ?? '').trim();
      if (!rawText) {
        throw new Error('Resposta vazia da API Gemini.');
      }
      const parsed = JSON.parse(rawText) as { results?: RawGeminiResultItem[] };
      if (!Array.isArray(parsed.results)) {
        throw new Error('Formato inesperado na resposta JSON do Gemini.');
      }
      return parsed.results;
    } catch (err) {
      lastError = err;
      const isLast = attempt >= attemptModels.length - 1;
      if (isTransientGeminiError(err) && !isLast) {
        await sleep(Math.min(5000, 1200 * (attempt + 1)));
        continue;
      }
      throw new Error(formatFriendlyGeminiError(err));
    }
  }

  throw new Error(formatFriendlyGeminiError(lastError));
}

function formatFriendlyGeminiError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? 'Erro desconhecido no Gemini.');
  const upper = raw.toUpperCase();
  if (upper.includes('503') || upper.includes('UNAVAILABLE') || upper.includes('HIGH DEMAND')) {
    return 'A API do Gemini está temporariamente sobrecarregada (503). Aguarde alguns segundos e clique em Rodar Varredura Agora novamente.';
  }
  if (upper.includes('429') || upper.includes('RESOURCE_EXHAUSTED') || upper.includes('QUOTA')) {
    return 'Limite temporário de requisições da API Gemini atingido (429). Aguarde 1 minuto e tente novamente.';
  }
  return raw;
}
