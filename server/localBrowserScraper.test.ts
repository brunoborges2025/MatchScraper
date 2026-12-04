import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getCandidateBrowserPaths,
  isLoginOrCheckpointUrl,
  normalizeDomExtractedPosts,
} from './localBrowserScraper';

test('getCandidateBrowserPaths lists Chrome and Edge for Windows and macOS', () => {
  const winPaths = getCandidateBrowserPaths('win32', {
    PROGRAMFILES: 'C:\\Program Files',
    'PROGRAMFILES(X86)': 'C:\\Program Files (x86)',
    LOCALAPPDATA: 'C:\\Users\\Bruno\\AppData\\Local',
  });
  assert.ok(winPaths.some((p) => p.name === 'Google Chrome' && p.path.endsWith('chrome.exe')));
  assert.ok(winPaths.some((p) => p.name === 'Microsoft Edge' && p.path.endsWith('msedge.exe')));

  const macPaths = getCandidateBrowserPaths('darwin', {});
  assert.ok(macPaths.some((p) => p.name === 'Google Chrome'));
});

test('isLoginOrCheckpointUrl flags Facebook login redirects and security checkpoints', () => {
  assert.deepEqual(isLoginOrCheckpointUrl('https://www.facebook.com/groups/caraguatatubaimoveis/'), {
    needsLogin: false,
    isCheckpoint: false,
  });
  assert.deepEqual(isLoginOrCheckpointUrl('https://www.facebook.com/login/?next=https://www.facebook.com/groups/123'), {
    needsLogin: true,
    isCheckpoint: false,
  });
  assert.deepEqual(isLoginOrCheckpointUrl('https://www.facebook.com/checkpoint/828281030927956/'), {
    needsLogin: true,
    isCheckpoint: true,
  });
});

test('normalizeDomExtractedPosts deduplicates, drops short/video noise, and sanitizes URLs', () => {
  const groupUrl = 'https://www.facebook.com/groups/caraguatatubaimoveis/';
  const posts = normalizeDomExtractedPosts(
    [
      {
        post_id: '999',
        author_name: 'Carlos Pereira',
        author_url: 'javascript:alert(1)',
        post_url: 'https://www.facebook.com/groups/caraguatatubaimoveis/posts/999/',
        raw_text: 'Procuro casa com 3 quartos para comprar no Indaiá ou Martim de Sá até R$ 650 mil.',
        has_video_or_reel: false,
      },
      {
        post_id: '999',
        author_name: 'Duplicate',
        post_url: 'https://www.facebook.com/groups/caraguatatubaimoveis/posts/999/',
        raw_text: 'Procuro casa com 3 quartos para comprar no Indaiá ou Martim de Sá até R$ 650 mil.',
      },
      {
        post_id: 'reel1',
        author_name: 'Reel curto',
        raw_text: 'Veja esse video curto aqui',
        has_video_or_reel: true,
      },
      {
        post_id: 'short1',
        author_name: 'Curto',
        raw_text: 'Bom dia',
      },
    ],
    groupUrl,
    10
  );

  assert.equal(posts.length, 1);
  assert.equal(posts[0].author_name, 'Carlos Pereira');
  assert.equal(posts[0].author_url, null);
  assert.equal(posts[0].post_id, '999');
});
