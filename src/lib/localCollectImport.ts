export interface ImportedLocalPost {
  post_id: string;
  author_name: string;
  author_url: string | null;
  post_url: string;
  raw_text: string;
}

export interface ImportedLocalBatch {
  group_name: string;
  group_url: string;
  posts: ImportedLocalPost[];
}

export interface ParsedLocalCollectionResult {
  batches: ImportedLocalBatch[];
  totalPosts: number;
  errors: string[];
  collectedAt: string | null;
}

const MAX_GROUPS = 50;
const MAX_POSTS_PER_GROUP = 200;

function isSafeHttpUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 400) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function parseLocalCollectionJson(rawContent: string): ParsedLocalCollectionResult {
  if (!rawContent || !rawContent.trim()) {
    throw new Error('O arquivo selecionado está vazio.');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawContent);
  } catch {
    throw new Error('Arquivo inválido: selecione o arquivo coleta_radar.json gerado pelo Agente Local.');
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Estrutura inválida no arquivo coleta_radar.json.');
  }

  const root = parsed as Record<string, unknown>;
  const rawGroups = Array.isArray(root.groups_results) ? root.groups_results : null;
  if (!rawGroups) {
    throw new Error('Arquivo coleta_radar.json sem o campo esperado "groups_results".');
  }

  const errors: string[] = Array.isArray(root.errors)
    ? root.errors
        .filter((e): e is string => typeof e === 'string' && e.trim().length > 0)
        .map((e) => e.trim().slice(0, 300))
    : [];

  const batches: ImportedLocalBatch[] = [];
  let totalPosts = 0;

  for (const item of rawGroups.slice(0, MAX_GROUPS)) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as Record<string, unknown>;
    const groupName = String(entry.group_name ?? 'Grupo').trim().slice(0, 120) || 'Grupo';
    const groupUrl = isSafeHttpUrl(entry.group_url) ? entry.group_url.trim() : 'https://www.facebook.com/groups/';
    const rawPosts = Array.isArray(entry.posts) ? entry.posts : [];

    const posts: ImportedLocalPost[] = [];
    for (const p of rawPosts.slice(0, MAX_POSTS_PER_GROUP)) {
      if (!p || typeof p !== 'object') continue;
      const postObj = p as Record<string, unknown>;
      const rawText = typeof postObj.raw_text === 'string' ? postObj.raw_text.trim() : '';
      if (rawText.length < 10) continue;

      const postId = String(postObj.post_id ?? `import_${posts.length + 1}`).trim().slice(0, 120);
      const authorName = String(postObj.author_name ?? 'Membro do grupo').trim().slice(0, 120) || 'Membro do grupo';
      const authorUrl = isSafeHttpUrl(postObj.author_url) ? postObj.author_url.trim() : null;
      const postUrl = isSafeHttpUrl(postObj.post_url) ? postObj.post_url.trim() : groupUrl;

      posts.push({
        post_id: postId,
        author_name: authorName,
        author_url: authorUrl,
        post_url: postUrl,
        raw_text: rawText.slice(0, 3500),
      });
    }

    if (posts.length > 0) {
      batches.push({
        group_name: groupName,
        group_url: groupUrl,
        posts,
      });
      totalPosts += posts.length;
    }
  }

  return {
    batches,
    totalPosts,
    errors,
    collectedAt: typeof root.collected_at === 'string' ? root.collected_at : null,
  };
}
