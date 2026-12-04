import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
import JSZip from 'jszip';
import {
  buildFullLocalProjectZip,
  buildLocalExportPackageJson,
  buildLocalLauncherFiles,
  collectExportableProjectFiles,
  isAllowedProjectExportPath,
  writeLocalExtensionFolder,
} from './localProjectExporter';

test('isAllowedProjectExportPath strictly blocks secrets, databases, and traversal', () => {
  assert.equal(isAllowedProjectExportPath('.env'), false);
  assert.equal(isAllowedProjectExportPath('.env.local'), false);
  assert.equal(isAllowedProjectExportPath('node_modules/express/index.js'), false);
  assert.equal(isAllowedProjectExportPath('radar-imobiliario/data/leads.db'), false);
  assert.equal(isAllowedProjectExportPath('radar-imobiliario/data/fb-chrome-profile/Cookies'), false);
  assert.equal(isAllowedProjectExportPath('../etc/passwd'), false);
  assert.equal(isAllowedProjectExportPath('server.ts'), true);
  assert.equal(isAllowedProjectExportPath('src/App.tsx'), true);
  assert.equal(isAllowedProjectExportPath('server/localBrowserScraper.ts'), true);
  assert.equal(isAllowedProjectExportPath('radar-imobiliario/config/groups.json'), true);
});

test('buildLocalExportPackageJson strips conflicting esbuild/eslint template deps while keeping runtime deps', () => {
  const raw = JSON.stringify({
    dependencies: {
      express: '^4.21.2',
      vite: '^8.3.0',
      eslint: '^10.16.0',
      '@firebase/eslint-plugin-security-rules': '^0.0.2',
    },
    devDependencies: {
      esbuild: '^0.25.0',
      tsx: '^4.21.0',
      autoprefixer: '^10.4.21',
    },
  });
  const sanitized = JSON.parse(buildLocalExportPackageJson(raw)) as {
    dependencies: Record<string, string>;
    devDependencies: Record<string, string>;
  };
  assert.equal(sanitized.dependencies.express, '^4.21.2');
  assert.equal(sanitized.dependencies.vite, '^8.3.0');
  assert.equal(sanitized.dependencies.eslint, undefined);
  assert.equal(sanitized.dependencies['@firebase/eslint-plugin-security-rules'], undefined);
  assert.equal(sanitized.devDependencies.tsx, '^4.21.0');
  assert.equal(sanitized.devDependencies.esbuild, undefined);
  assert.equal(sanitized.devDependencies.autoprefixer, undefined);
});

test('writeLocalExtensionFolder writes unpacked MV3 Chrome extension ready for localhost:3000', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'radar-ext-test-'));
  try {
    const out = writeLocalExtensionFolder({
      targetDir: tmpDir,
      appUrl: 'http://localhost:3000',
      syncToken: 'test-token-12345678901234567890',
      groups: [
        {
          name: 'Grupo Teste',
          url: 'https://www.facebook.com/groups/123456/',
          active: true,
          max_posts: 100,
        },
      ],
    });
    assert.equal(out.dir, tmpDir);
    assert.ok(out.filesWritten >= 7);
    assert.ok(fs.existsSync(path.join(tmpDir, 'manifest.json')));
    assert.ok(fs.existsSync(path.join(tmpDir, 'background.js')));
    assert.ok(fs.existsSync(path.join(tmpDir, 'bridge.js')));
    const bridge = fs.readFileSync(path.join(tmpDir, 'bridge.js'), 'utf8');
    assert.match(bridge, /RADAR_SET_INTERVAL/);
    const cfg = JSON.parse(fs.readFileSync(path.join(tmpDir, 'config.json'), 'utf8')) as {
      appUrl: string;
      groups: Array<{ name: string }>;
    };
    assert.equal(cfg.appUrl, 'http://localhost:3000');
    assert.equal(cfg.groups[0].name, 'Grupo Teste');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('buildLocalLauncherFiles outputs Windows .bat with CRLF, zero parenthesized if-blocks, Mac .command, and README', () => {
  const launchers = buildLocalLauncherFiles();
  const byPath = new Map(launchers.map((l) => [l.path, l.content]));
  assert.ok(byPath.has('Iniciar_Radar_Local.bat'));
  assert.ok(byPath.has('Iniciar_Radar_Local.command'));
  assert.ok(byPath.has('LEIA-ME_LOCAL.txt'));

  const bat = byPath.get('Iniciar_Radar_Local.bat')!;
  assert.match(bat, /\r\n/);
  assert.doesNotMatch(bat, /^if\s+.*\(\s*$/im);
  assert.match(bat, /package\.json/);
  assert.match(bat, /node_modules\\\.bin\\tsx\.cmd/);
  assert.match(bat, /--legacy-peer-deps/);
  assert.match(bat, /GEMINI_API_KEY/);
  assert.match(bat, /http:\/\/localhost:3000/);
  assert.match(bat, /\bpause\b/);
});

test('collectExportableProjectFiles and buildFullLocalProjectZip produce valid runnable archive with pre-bundled extensao-chrome', async () => {
  const listed = collectExportableProjectFiles();
  assert.ok(listed.includes('server.ts'));
  assert.ok(listed.includes('package.json'));
  assert.ok(listed.includes('radar-imobiliario/config/groups.json'));
  assert.equal(listed.some((f) => f === '.env' || f.includes('leads.db') || f.includes('node_modules')), false);

  const zipBuf = await buildFullLocalProjectZip();
  assert.ok(zipBuf.byteLength > 10_000);
  const parsedZip = await JSZip.loadAsync(zipBuf);
  assert.ok(parsedZip.file('radar-imobiliario-local/Iniciar_Radar_Local.bat'));
  assert.ok(parsedZip.file('radar-imobiliario-local/Iniciar_Radar_Local.command'));
  assert.ok(parsedZip.file('radar-imobiliario-local/server.ts'));
  assert.ok(parsedZip.file('radar-imobiliario-local/radar-imobiliario/config/groups.json'));
  assert.ok(parsedZip.file('radar-imobiliario-local/extensao-chrome/manifest.json'));
  assert.ok(parsedZip.file('radar-imobiliario-local/extensao-chrome/background.js'));
  assert.ok(parsedZip.file('radar-imobiliario-local/extensao-chrome/bridge.js'));
  assert.equal(parsedZip.file('radar-imobiliario-local/.env'), null);

  const exportedPkgRaw = await parsedZip.file('radar-imobiliario-local/package.json')!.async('string');
  const exportedPkg = JSON.parse(exportedPkgRaw) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  assert.equal(exportedPkg.devDependencies?.esbuild, undefined);
  assert.ok(exportedPkg.dependencies?.vite);
  assert.ok(exportedPkg.devDependencies?.tsx);
});
