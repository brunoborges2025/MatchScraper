import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildLocalAgentFiles,
  buildLocalAgentZip,
  LOCAL_AGENT_VERSION,
  normalizeLocalAgentOrigin,
  sanitizeLocalAgentGroups,
} from './localAgentBuilder';

test('normalizeLocalAgentOrigin allows only http/https origins', () => {
  assert.equal(normalizeLocalAgentOrigin('https://radar.example.com/groups?x=1'), 'https://radar.example.com');
  assert.equal(normalizeLocalAgentOrigin('javascript:alert(1)'), 'http://localhost:3000');
  assert.equal(normalizeLocalAgentOrigin('not-a-url'), 'http://localhost:3000');
});

test('sanitizeLocalAgentGroups filters non-Facebook and non-HTTPS URLs', () => {
  const clean = sanitizeLocalAgentGroups([
    { name: 'Caraguatatuba', url: 'https://www.facebook.com/groups/caraguatatubaimoveis/', active: true, max_posts: 100 },
    { name: 'Evil', url: 'http://127.0.0.1:8080/groups/123', active: true, max_posts: 50 },
    { name: 'NotGroup', url: 'https://www.facebook.com/profile', active: true, max_posts: 50 },
  ]);
  assert.equal(clean.length, 1);
  assert.equal(clean[0].name, 'Caraguatatuba');
});

test('buildLocalAgentFiles outputs v3.0 pre-configured bundle with groups and hardened Windows bat', () => {
  const files = buildLocalAgentFiles({
    appUrl: 'https://ais-dev.run.app/test',
    syncToken: 'tok_test_123456',
    intervalMinutes: 120,
    groups: [
      {
        name: 'Caraguatatuba Imóveis',
        url: 'https://www.facebook.com/groups/caraguatatubaimoveis/',
        active: true,
        max_posts: 100,
      },
    ],
  });

  const byPath = new Map(files.map((f) => [f.path, f.content]));
  assert.equal(files.length, 5);
  assert.ok(byPath.has('config.json'));
  assert.ok(byPath.has('radar_local_agent.py'));
  assert.ok(byPath.has('Iniciar_Radar.bat'));
  assert.ok(byPath.has('Iniciar_Radar.command'));
  assert.ok(byPath.has('LEIA-ME.txt'));

  const cfg = JSON.parse(byPath.get('config.json')!);
  assert.equal(cfg.version, LOCAL_AGENT_VERSION);
  assert.equal(cfg.app_url, 'https://ais-dev.run.app');
  assert.equal(cfg.sync_token, 'tok_test_123456');
  assert.equal(cfg.interval_minutes, 120);
  assert.equal(cfg.groups.length, 1);

  const py = byPath.get('radar_local_agent.py')!;
  assert.match(py, /DOC_ID = "25716860671307636"/);
  assert.match(py, /coleta_radar\.json/);
  assert.match(py, /X-Local-UI-Nonce/);
  assert.doesNotMatch(py, /^import requests/m);

  const bat = byPath.get('Iniciar_Radar.bat')!;
  assert.match(bat, /sys\.version_info >= \(3, 9\)/);
  assert.match(bat, /if not exist "%~dp0radar_local_agent\.py"/);
});

test('buildLocalAgentZip creates a valid ZIP archive buffer', async () => {
  const buf = await buildLocalAgentZip({
    appUrl: 'https://ais-dev.run.app',
    syncToken: 'tok_zip_789',
    intervalMinutes: 60,
  });
  assert.ok(buf.byteLength > 2000);
  assert.equal(buf[0], 0x50);
  assert.equal(buf[1], 0x4b);
  assert.equal(buf[2], 0x03);
  assert.equal(buf[3], 0x04);
});
