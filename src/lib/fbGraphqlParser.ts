/**
 * Pure parser and extractor utilities for Facebook Comet Group GraphQL responses.
 * Adapted from the GroupsCometFeedRegularStoriesPaginationQuery response contract.
 */

export const FB_GROUP_FEED_DOC_ID = '25716860671307636';

export interface ParsedGraphqlPost {
  post_id: string;
  author_name: string;
  author_url: string | null;
  post_url: string;
  raw_text: string;
  created_at: number | null;
  comment_count: number;
  reaction_count: number;
}

export interface FacebookSessionTokens {
  userId: string | null;
  fbDtsg: string | null;
  lsd: string | null;
}

export function cleanGraphqlText(input: unknown): string {
  return String(input ?? '')
    .replace(/[\u034f\u200b\u200c\u200d\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extracts all balanced JSON objects following `"data"` keys or NDJSON lines
 * from Facebook's `for (;;);{...}\n{...}` GraphQL response format.
 */
export function parseFacebookGraphqlBlocks(rawText: string): Record<string, unknown>[] {
  const cleaned = String(rawText || '').replace(/^\s*for\s*\(;;\);/, '').trim();
  if (!cleaned) return [];

  const blocks: Record<string, unknown>[] = [];

  // Pass 1: NDJSON lines (Facebook Comet streaming GraphQL standard)
  const lines = cleaned.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  let parsedAnyLine = false;
  for (const line of lines) {
    if (!line.startsWith('{')) continue;
    try {
      const obj = JSON.parse(line) as Record<string, unknown>;
      parsedAnyLine = true;
      if (obj && typeof obj === 'object') {
        if (obj.data && typeof obj.data === 'object' && !Array.isArray(obj.data)) {
          const dataBlock = { ...(obj.data as Record<string, unknown>) };
          delete dataBlock.errors;
          delete dataBlock.extensions;
          blocks.push(dataBlock);
        } else if (obj.node || obj.group || obj.page_info) {
          const copy = { ...obj };
          delete copy.errors;
          delete copy.extensions;
          blocks.push(copy);
        }
      }
    } catch {
      // Fall through to balanced-brace scanner if concatenated on one line
    }
  }

  if (blocks.length > 0 || parsedAnyLine) {
    return blocks;
  }

  // Pass 2: Balanced `{...}` scanner after every `"data"` key (handles single-line concatenated JSON)
  let cursor = 0;
  const len = cleaned.length;
  while (cursor < len) {
    const idx = cleaned.indexOf('"data"', cursor);
    if (idx === -1) break;
    const braceStart = cleaned.indexOf('{', idx);
    if (braceStart === -1) break;

    let depth = 0;
    let inString = false;
    let escaped = false;
    let closed = false;

    for (let j = braceStart; j < len; j++) {
      const ch = cleaned[j];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\' && inString) {
        escaped = true;
        continue;
      }
      if (ch === '"') {
        inString = !inString;
        continue;
      }
      if (inString) continue;

      if (ch === '{') {
        depth += 1;
      } else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          try {
            const parsed = JSON.parse(cleaned.slice(braceStart, j + 1)) as Record<string, unknown>;
            if (parsed && typeof parsed === 'object') {
              delete parsed.errors;
              delete parsed.extensions;
              blocks.push(parsed);
            }
          } catch {
            // ignore malformed block
          }
          cursor = j + 1;
          closed = true;
          break;
        }
      }
    }

    if (!closed) break;
  }

  return blocks;
}

function asRecord(val: unknown): Record<string, unknown> | null {
  return val && typeof val === 'object' && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
}

function asArray(val: unknown): unknown[] {
  return Array.isArray(val) ? val : [];
}

function findDeepCreationTime(obj: unknown, depth = 0): number | null {
  if (!obj || typeof obj !== 'object' || depth > 7) return null;
  if (Array.isArray(obj)) {
    for (const item of obj) {
      const found = findDeepCreationTime(item, depth + 1);
      if (found) return found;
    }
    return null;
  }
  const rec = obj as Record<string, unknown>;
  if (typeof rec.creation_time === 'number' && Number.isFinite(rec.creation_time) && rec.creation_time > 1_000_000_000) {
    return rec.creation_time;
  }
  for (const key of Object.keys(rec)) {
    if (key === 'attachments' || key === 'feedback' || key === 'comments') continue;
    const found = findDeepCreationTime(rec[key], depth + 1);
    if (found) return found;
  }
  return null;
}

function getPath(obj: unknown, path: string[]): unknown {
  let curr: unknown = obj;
  for (const key of path) {
    const rec = asRecord(curr);
    if (!rec) return undefined;
    curr = rec[key];
  }
  return curr;
}

export function extractStoriesAndCursor(blocks: Record<string, unknown>[]): {
  stories: Record<string, unknown>[];
  nextCursor: string | null;
} {
  const stories: Record<string, unknown>[] = [];
  let nextCursor: string | null = null;

  for (const block of blocks) {
    if (!block || typeof block !== 'object') continue;

    const node = asRecord(block.node);
    const groupObj = asRecord(block.group);

    if (node) {
      if (node.__typename === 'Story') {
        stories.push(node);
      } else if (node.__typename === 'Group' || node.group_feed) {
        const groupFeed = asRecord(node.group_feed);
        const edges = asArray(groupFeed?.edges);
        for (const edge of edges) {
          const edgeNode = asRecord(asRecord(edge)?.node);
          if (edgeNode && (edgeNode.__typename === 'Story' || edgeNode.post_id || edgeNode.comet_sections)) {
            stories.push(edgeNode);
          }
        }
        const feedPageInfo = asRecord(groupFeed?.page_info);
        if (feedPageInfo?.has_next_page && typeof feedPageInfo.end_cursor === 'string' && feedPageInfo.end_cursor) {
          nextCursor = feedPageInfo.end_cursor;
        }
      }
    }

    if (groupObj?.group_feed) {
      const groupFeed = asRecord(groupObj.group_feed);
      const edges = asArray(groupFeed?.edges);
      for (const edge of edges) {
        const edgeNode = asRecord(asRecord(edge)?.node);
        if (edgeNode && (edgeNode.__typename === 'Story' || edgeNode.post_id || edgeNode.comet_sections)) {
          stories.push(edgeNode);
        }
      }
      const feedPageInfo = asRecord(groupFeed?.page_info);
      if (feedPageInfo?.has_next_page && typeof feedPageInfo.end_cursor === 'string' && feedPageInfo.end_cursor) {
        nextCursor = feedPageInfo.end_cursor;
      }
    }

    const blockPageInfo = asRecord(block.page_info);
    if (blockPageInfo?.has_next_page && typeof blockPageInfo.end_cursor === 'string' && blockPageInfo.end_cursor) {
      nextCursor = blockPageInfo.end_cursor;
    }
  }

  return { stories, nextCursor };
}

export function isReelOrVideoStory(node: Record<string, unknown>): boolean {
  if (!node || (node.__typename && node.__typename !== 'Story')) return false;

  const attachments = asArray(node.attachments);
  for (const attRaw of attachments) {
    const att = asRecord(attRaw);
    if (!att) continue;
    const media = asRecord(att.media);
    const stylesMedia = asRecord(getPath(att, ['styles', 'attachment', 'media']));
    for (const m of [media, stylesMedia]) {
      if (!m) continue;
      if (m.__typename === 'Video' || JSON.stringify(m).toLowerCase().includes('reel')) {
        return true;
      }
    }
    const subNodes = asArray(getPath(att, ['all_subattachments', 'nodes']));
    for (const sub of subNodes) {
      const m = asRecord(asRecord(sub)?.media);
      if (m && (m.__typename === 'Video' || JSON.stringify(m).toLowerCase().includes('reel'))) {
        return true;
      }
    }
  }
  return false;
}

export function extractCommentCount(node: Record<string, unknown>): number {
  const candidates = [
    getPath(node, ['feedback', 'comment_rendering_instance', 'comments', 'total_count']),
    getPath(node, [
      'comet_sections',
      'feedback',
      'story',
      'story_ufi_container',
      'story',
      'feedback_context',
      'feedback_target_with_context',
      'comment_rendering_instance',
      'comments',
      'total_count',
    ]),
    getPath(node, [
      'comet_sections',
      'feedback',
      'story',
      'story_ufi_container',
      'story',
      'feedback_context',
      'feedback_target_with_context',
      'comet_ufi_summary_and_actions_renderer',
      'feedback',
      'comment_rendering_instance',
      'comments',
      'total_count',
    ]),
  ];
  for (const c of candidates) {
    if (typeof c === 'number' && Number.isFinite(c)) return c;
  }
  return 0;
}

export function extractReactionCount(node: Record<string, unknown>): number {
  const candidates = [
    getPath(node, [
      'comet_sections',
      'feedback',
      'story',
      'story_ufi_container',
      'story',
      'feedback_context',
      'feedback_target_with_context',
      'comet_ufi_summary_and_actions_renderer',
      'feedback',
      'reaction_count',
      'count',
    ]),
    getPath(node, ['feedback', 'reaction_count', 'count']),
  ];
  for (const c of candidates) {
    if (typeof c === 'number' && Number.isFinite(c)) return c;
  }
  return 0;
}

export function extractPostFromStoryNode(
  node: Record<string, unknown>,
  fallbackGroupUrl: string
): ParsedGraphqlPost | null {
  if (!node || typeof node !== 'object') return null;

  const textCandidates = [
    getPath(node, ['comet_sections', 'content', 'story', 'message', 'text']),
    getPath(node, ['comet_sections', 'content', 'story', 'comet_sections', 'message', 'story', 'message', 'text']),
    getPath(node, [
      'comet_sections',
      'content',
      'story',
      'comet_sections',
      'message_container',
      'story',
      'message',
      'text',
    ]),
    getPath(node, ['message', 'text']),
    getPath(node, ['comet_sections', 'content', 'story', 'attached_story', 'message', 'text']),
  ];

  let rawText = '';
  for (const candidate of textCandidates) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      rawText = cleanGraphqlText(candidate);
      break;
    }
  }

  // Skip reels/videos when they do not carry meaningful written demand text
  if (isReelOrVideoStory(node) && rawText.length < 35) {
    return null;
  }

  if (rawText.length < 15) {
    return null;
  }

  const actorCandidates = [
    asArray(getPath(node, ['comet_sections', 'content', 'story', 'actors']))[0],
    asArray(
      getPath(node, ['comet_sections', 'context_layout', 'story', 'comet_sections', 'actor_photo', 'story', 'actors'])
    )[0],
    asArray(node.actors)[0],
  ];

  let authorName = 'Membro do Grupo';
  let authorUrl: string | null = null;
  for (const actorRaw of actorCandidates) {
    const actor = asRecord(actorRaw);
    if (!actor) continue;
    if (typeof actor.name === 'string' && actor.name.trim().length >= 2) {
      authorName = cleanGraphqlText(actor.name).slice(0, 120);
    }
    const urlVal = actor.url ?? actor.profile_url;
    if (typeof urlVal === 'string' && urlVal.startsWith('http')) {
      authorUrl = urlVal.split('?')[0];
    }
    if (authorName !== 'Membro do Grupo') break;
  }

  const rawPostId = node.post_id ?? getPath(node, ['comet_sections', 'content', 'story', 'post_id']);
  const postId = typeof rawPostId === 'string' || typeof rawPostId === 'number' ? String(rawPostId) : '';

  const permalinkCandidate =
    (typeof node.permalink_url === 'string' && node.permalink_url) ||
    (typeof node.wwwURL === 'string' && node.wwwURL) ||
    (typeof getPath(node, ['comet_sections', 'content', 'story', 'wwwURL']) === 'string'
      ? String(getPath(node, ['comet_sections', 'content', 'story', 'wwwURL']))
      : '');

  const normalizedGroupUrl = fallbackGroupUrl.replace(/\/+$/, '');
  const postUrl = permalinkCandidate
    ? permalinkCandidate.split('&__cft__')[0]
    : postId
      ? `${normalizedGroupUrl}/posts/${postId}/`
      : fallbackGroupUrl;

  const createdRaw =
    node.creation_time ??
    getPath(node, ['comet_sections', 'timestamp', 'story', 'creation_time']) ??
    getPath(node, ['comet_sections', 'context_layout', 'story', 'comet_sections', 'metadata', '0', 'story', 'creation_time']) ??
    getPath(node, ['comet_sections', 'context_layout', 'story', 'comet_sections', 'metadata', '1', 'story', 'creation_time']) ??
    findDeepCreationTime(node);
  const createdAt = typeof createdRaw === 'number' && Number.isFinite(createdRaw) ? createdRaw : null;

  return {
    post_id: postId || postUrl,
    author_name: authorName,
    author_url: authorUrl,
    post_url: postUrl,
    raw_text: rawText.slice(0, 4000),
    created_at: createdAt,
    comment_count: extractCommentCount(node),
    reaction_count: extractReactionCount(node),
  };
}

export function resolveGroupIdFromUrlOrHtml(url: string, html: string): string | null {
  const urlPatterns = [/\/groups\/(\d+)/, /group_id=(\d+)/, /gid=(\d+)/];
  for (const re of urlPatterns) {
    const m = String(url || '').match(re);
    if (m?.[1]) return m[1];
  }

  const htmlPatterns = [
    /fb:\/\/group\/(\d+)/,
    /fb:\/\/group\/\?id=(\d+)/,
    /"group_id"\s*:\s*"(\d+)"/,
    /"groupID"\s*:\s*"(\d+)"/,
    /"__typename"\s*:\s*"Group"\s*,\s*"id"\s*:\s*"(\d+)"/,
  ];
  for (const re of htmlPatterns) {
    const m = String(html || '').match(re);
    if (m?.[1]) return m[1];
  }

  return null;
}

export function extractFacebookTokensFromHtml(html: string, cookieString = ''): FacebookSessionTokens {
  const safeHtml = String(html || '');
  const safeCookies = String(cookieString || '');

  let userId: string | null = null;
  const cookieMatch = safeCookies.match(/(?:^|;\s*)c_user=(\d+)/);
  if (cookieMatch?.[1]) {
    userId = cookieMatch[1];
  } else {
    const uidPatterns = [/"USER_ID"\s*:\s*"(\d+)"/, /"ACCOUNT_ID"\s*:\s*"(\d+)"/, /"actorID"\s*:\s*"(\d+)"/];
    for (const re of uidPatterns) {
      const m = safeHtml.match(re);
      if (m?.[1] && m[1] !== '0') {
        userId = m[1];
        break;
      }
    }
  }

  let fbDtsg: string | null = null;
  const dtsgPatterns = [
    /\["DTSGInitialData",\[\],\{"token":"([^"]+)"/,
    /\["DTSGInitData",\[\],\{"token":"([^"]+)"/,
    /"dtsg"\s*:\s*\{"token"\s*:\s*"([^"]+)"/,
    /name="fb_dtsg"\s+value="([^"]+)"/,
    /"fb_dtsg"\s*:\s*"([^"]+)"/,
  ];
  for (const re of dtsgPatterns) {
    const m = safeHtml.match(re);
    if (m?.[1]) {
      fbDtsg = m[1];
      break;
    }
  }

  let lsd: string | null = null;
  const lsdPatterns = [
    /\["LSD",\[\],\{"token":"([^"]+)"/,
    /name="lsd"\s+value="([^"]+)"/,
    /"lsd"\s*:\s*"([^"]+)"/,
  ];
  for (const re of lsdPatterns) {
    const m = safeHtml.match(re);
    if (m?.[1]) {
      lsd = m[1];
      break;
    }
  }

  return { userId, fbDtsg, lsd };
}
