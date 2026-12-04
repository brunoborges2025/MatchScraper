import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseCookieString,
  parseFacebookCurlCommand,
  parseFacebookSessionInput,
  maskFacebookUserId,
  isAllowedFacebookCloudUrl,
} from './fbSessionAuth';

test('parseCookieString parses standard browser cookies and strips control characters', () => {
  const parsed = parseCookieString('Cookie: datr=abc123; c_user=1000456789; xs=42%3Axyz; bad=foo\r\nbar');
  assert.equal(parsed.datr, 'abc123');
  assert.equal(parsed.c_user, '1000456789');
  assert.equal(parsed.xs, '42%3Axyz');
  assert.equal(parsed.bad, undefined);
});

test('parseFacebookCurlCommand extracts cookies, fb_dtsg, and lsd from Chrome Copy as cURL', () => {
  const curl = `curl 'https://www.facebook.com/api/graphql/' \\
    -H 'accept: */*' \\
    -b 'datr=d1; c_user=1000999888; xs=tok123' \\
    --data-raw 'av=1000999888&__user=1000999888&fb_dtsg=NAcToken%3A12345&lsd=Lsd99&doc_id=25716860671307636'`;

  const res = parseFacebookCurlCommand(curl);
  assert.equal(res.cookieString, 'datr=d1; c_user=1000999888; xs=tok123');
  assert.equal(res.fbDtsg, 'NAcToken:12345');
  assert.equal(res.lsd, 'Lsd99');

  const session = parseFacebookSessionInput({ curl });
  assert.equal(session.userId, '1000999888');
  assert.equal(session.fbDtsg, 'NAcToken:12345');
  assert.equal(maskFacebookUserId(session.userId), '100•••888');
});

test('isAllowedFacebookCloudUrl strictly allows only HTTPS facebook.com hosts', () => {
  assert.equal(isAllowedFacebookCloudUrl('https://www.facebook.com/groups/caraguatatubaimoveis/'), true);
  assert.equal(isAllowedFacebookCloudUrl('https://www.facebook.com/api/graphql/'), true);
  assert.equal(isAllowedFacebookCloudUrl('http://www.facebook.com/groups/123'), false);
  assert.equal(isAllowedFacebookCloudUrl('http://127.0.0.1:3000/api/stats'), false);
  assert.equal(isAllowedFacebookCloudUrl('http://169.254.169.254/latest/meta-data/'), false);
  assert.equal(isAllowedFacebookCloudUrl('https://evil-facebook.com/groups/123'), false);
});
