import assert from 'node:assert/strict';
import test from 'node:test';
import {
  extractApifyDatasetError,
  formatSchedulerIntervalLabel,
  isValidApifyIdentifier,
  normalizeSchedulerInterval,
  parseApifyDatasetItems,
} from './apifyFacebookParser';

test('parseApifyDatasetItems extracts clean real-estate posts and filters reels/short noise', () => {
  const rawItems = [
    {
      id: '9876543210',
      text: 'Procuro casa para alugar em Caraguatatuba com 2 quartos, aceito pet, orçamento até R$ 2.000.',
      url: 'https://www.facebook.com/groups/caraguatatubaimoveis/posts/9876543210/',
      time: '2026-11-20T14:30:00.000Z',
      user: {
        name: 'Maria Silva',
        facebookUrl: 'https://www.facebook.com/maria.silva',
      },
    },
    {
      id: 'reel_1',
      text: 'Olha isso!',
      url: 'https://www.facebook.com/reel/555444333/',
      attachments: [{ __typename: 'Video', is_playable: true }],
    },
    {
      id: 'short_1',
      text: 'Bom dia!',
      url: 'https://www.facebook.com/groups/caraguatatubaimoveis/posts/111/',
    },
    {
      id: 'unsafe_url_post',
      text: 'Alguém indicando apartamento para comprar no Indaiá próximo à praia?',
      url: 'javascript:alert(1)',
      user: {
        name: 'João Santos',
        facebookUrl: 'data:text/html,evil',
      },
    },
    {
      error: 'empty',
      errorDescription: 'No more items',
    },
  ];

  const posts = parseApifyDatasetItems(rawItems, {
    url: 'https://www.facebook.com/groups/caraguatatubaimoveis/',
    name: 'Caraguatatuba Imóveis',
  });

  assert.equal(posts.length, 2);
  assert.equal(posts[0].post_id, '9876543210');
  assert.equal(posts[0].author_name, 'Maria Silva');
  assert.equal(posts[0].author_url, 'https://www.facebook.com/maria.silva');
  assert.equal(
    posts[0].post_url,
    'https://www.facebook.com/groups/caraguatatubaimoveis/posts/9876543210/'
  );
  assert.equal(posts[0].published_at, '2026-11-20T14:30:00.000Z');

  // Unsafe javascript:/data: URLs must be stripped/replaced with safe fallback
  assert.equal(posts[1].author_name, 'João Santos');
  assert.equal(posts[1].author_url, null);
  assert.equal(posts[1].post_url, 'https://www.facebook.com/groups/caraguatatubaimoveis/');
});

test('extractApifyDatasetError detects private/restricted group errors cleanly', () => {
  const res = extractApifyDatasetError([
    {
      error: 'no_items',
      errorDescription: 'This group is private or requires login to view posts.',
    },
  ]);

  assert.equal(res.isPrivateOrRestricted, true);
  assert.match(res.message ?? '', /private/i);
});

test('isValidApifyIdentifier blocks path traversal and query injection', () => {
  assert.equal(isValidApifyIdentifier('abc123XYZ_run-99'), true);
  assert.equal(isValidApifyIdentifier('../admin'), false);
  assert.equal(isValidApifyIdentifier('run123?token=evil'), false);
  assert.equal(isValidApifyIdentifier(''), false);
});

test('normalizeSchedulerInterval enforces strict allowlist', () => {
  assert.equal(normalizeSchedulerInterval(10), 10);
  assert.equal(normalizeSchedulerInterval(30), 30);
  assert.equal(normalizeSchedulerInterval(60), 60);
  assert.equal(normalizeSchedulerInterval(120), 120);
  assert.equal(normalizeSchedulerInterval(300), 300);
  assert.equal(normalizeSchedulerInterval(1440), 1440);
  assert.equal(normalizeSchedulerInterval(360), 60);
  assert.equal(normalizeSchedulerInterval(1), 60);
  assert.equal(normalizeSchedulerInterval('evil'), 60);
  assert.equal(formatSchedulerIntervalLabel(10), '10 minutos');
  assert.equal(formatSchedulerIntervalLabel(60), '1 hora');
  assert.equal(formatSchedulerIntervalLabel(300), '5 horas');
  assert.equal(formatSchedulerIntervalLabel(1440), '24 horas');
});
