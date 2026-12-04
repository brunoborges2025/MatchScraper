import assert from 'node:assert/strict';
import test from 'node:test';
import { parseLocalCollectionJson } from './localCollectImport';

test('parseLocalCollectionJson extracts valid groups and sanitizes unsafe URLs', () => {
  const payload = JSON.stringify({
    source: 'local-agent',
    version: '3.0.0',
    collected_at: '2026-12-03T11:00:00',
    groups_results: [
      {
        group_name: 'Caraguatatuba Imóveis',
        group_url: 'https://www.facebook.com/groups/caraguatatubaimoveis/',
        posts: [
          {
            post_id: '123456',
            author_name: 'Maria Silva',
            author_url: 'javascript:alert(1)',
            post_url: 'https://www.facebook.com/groups/caraguatatubaimoveis/posts/123456/',
            raw_text: 'Procuro casa 2 quartos para alugar anual no Indaiá até R$ 2.200.',
          },
          {
            post_id: 'short',
            author_name: 'Curto',
            post_url: 'https://www.facebook.com/groups/caraguatatubaimoveis/posts/99/',
            raw_text: 'Oi',
          },
        ],
      },
    ],
    errors: [],
  });

  const parsed = parseLocalCollectionJson(payload);
  assert.equal(parsed.totalPosts, 1);
  assert.equal(parsed.batches.length, 1);
  assert.equal(parsed.batches[0].posts[0].author_url, null);
  assert.equal(parsed.batches[0].posts[0].author_name, 'Maria Silva');
  assert.equal(parsed.collectedAt, '2026-12-03T11:00:00');
});

test('parseLocalCollectionJson rejects invalid JSON and missing groups_results', () => {
  assert.throws(() => parseLocalCollectionJson('not json'), /Arquivo inválido/);
  assert.throws(() => parseLocalCollectionJson('{"foo": 1}'), /groups_results/);
});
