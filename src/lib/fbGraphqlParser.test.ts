import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseFacebookGraphqlBlocks,
  extractStoriesAndCursor,
  extractPostFromStoryNode,
  isReelOrVideoStory,
  resolveGroupIdFromUrlOrHtml,
  extractFacebookTokensFromHtml,
} from './fbGraphqlParser';

test('parseFacebookGraphqlBlocks parses for(;;); multi-line NDJSON responses cleanly', () => {
  const payload =
    'for (;;);{"data":{"node":{"__typename":"Group","group_feed":{"edges":[{"node":{"__typename":"Story","post_id":"101","comet_sections":{"content":{"story":{"actors":[{"name":"Maria Silva","url":"https://www.facebook.com/maria"}],"message":{"text":"Procuro casa para alugar no Indaiá até 2500 reais anual"}}}}}}],"page_info":{"has_next_page":true,"end_cursor":"CURSOR_PAGE_2"}}}},"extensions":{"is_final":false}}\n' +
    '{"data":{"node":{"__typename":"Story","post_id":"102","permalink_url":"https://www.facebook.com/groups/717/posts/102/","comet_sections":{"content":{"story":{"actors":[{"name":"João Pedro"}],"message":{"text":"Quero comprar apartamento 2 dormitórios no Centro de Caraguatatuba"}}}}}}}';

  const blocks = parseFacebookGraphqlBlocks(payload);
  assert.equal(blocks.length, 2);

  const { stories, nextCursor } = extractStoriesAndCursor(blocks);
  assert.equal(stories.length, 2);
  assert.equal(nextCursor, 'CURSOR_PAGE_2');

  const post1 = extractPostFromStoryNode(stories[0], 'https://www.facebook.com/groups/717');
  assert.ok(post1);
  assert.equal(post1.post_id, '101');
  assert.equal(post1.author_name, 'Maria Silva');
  assert.equal(post1.author_url, 'https://www.facebook.com/maria');
  assert.match(post1.raw_text, /Indaiá/);

  const post2 = extractPostFromStoryNode(stories[1], 'https://www.facebook.com/groups/717');
  assert.ok(post2);
  assert.equal(post2.post_id, '102');
  assert.equal(post2.post_url, 'https://www.facebook.com/groups/717/posts/102/');
});

test('isReelOrVideoStory filters pure video/reel posts without substantial text', () => {
  const pureReel = {
    __typename: 'Story',
    post_id: '201',
    attachments: [{ styles: { attachment: { media: { __typename: 'Video', id: 'vid1' } } } }],
    comet_sections: {
      content: {
        story: {
          actors: [{ name: 'Corretor Video' }],
          message: { text: 'Confira esse vídeo!' },
        },
      },
    },
  };
  assert.equal(isReelOrVideoStory(pureReel), true);
  assert.equal(extractPostFromStoryNode(pureReel, 'https://www.facebook.com/groups/1'), null);
});

test('resolveGroupIdFromUrlOrHtml resolves numeric URLs and slug pages via HTML patterns', () => {
  assert.equal(
    resolveGroupIdFromUrlOrHtml('https://www.facebook.com/groups/717644302723989', ''),
    '717644302723989'
  );
  assert.equal(
    resolveGroupIdFromUrlOrHtml(
      'https://www.facebook.com/groups/caraguatatubaimoveis/',
      '<script>{"groupID":"987654321098765"}</script>'
    ),
    '987654321098765'
  );
  assert.equal(
    resolveGroupIdFromUrlOrHtml(
      'https://www.facebook.com/groups/caraguatatubaimoveis/',
      '<meta property="al:ios:url" content="fb://group/555444333222111" />'
    ),
    '555444333222111'
  );
});

test('extractFacebookTokensFromHtml extracts fb_dtsg, c_user, and lsd tokens', () => {
  const html =
    '<script>["DTSGInitialData",[],{"token":"NAcTestToken:12345"},258]</script>' +
    '<script>["LSD",[],{"token":"LsdTok99"},323]</script>' +
    '<script>{"USER_ID":"1000123456789"}</script>';

  const tokens = extractFacebookTokensFromHtml(html, 'datr=abc; c_user=999888777; xs=xyz');
  assert.equal(tokens.userId, '999888777');
  assert.equal(tokens.fbDtsg, 'NAcTestToken:12345');
  assert.equal(tokens.lsd, 'LsdTok99');

  const tokensNoCookie = extractFacebookTokensFromHtml(html, '');
  assert.equal(tokensNoCookie.userId, '1000123456789');
});
