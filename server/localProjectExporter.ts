import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { buildChromeExtensionFiles } from './extensionBuilder';
import { loadGroups } from './groupsStore';
import type { MonitoredGroup } from '../src/types/radar';

export const PROJECT_ROOT = path.resolve(process.cwd());
export const LOCAL_EXTENSION_DIR = path.resolve(PROJECT_ROOT, 'extensao-chrome');

const ROOT_FILES_ALLOWLIST = [
  'package.json',
  'tsconfig.json',
  'vite.config.ts',
  'index.html',
  'server.ts',
  'metadata.json',
  'firebase-applet-config.json',
  '.env.example',
];

const SOURCE_DIRS_ALLOWLIST = ['src', 'server', 'public'];

const EXCLUDED_SEGMENTS = new Set([
  'node_modules',
  'dist',
  '.git',
  '.env',
  '.env.local',
  '.aistudio',
  '.playwright-cli',
  'data',
  'extensao-chrome',
  '__pycache__',
  '.DS_Store',
]);

export function isAllowedProjectExportPath(relPath: string): boolean {
  if (!relPath || relPath.includes('\0') || relPath.includes('..')) return false;
  const normalized = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const segments = normalized.split('/');
  if (segments.some((seg) => EXCLUDED_SEGMENTS.has(seg))) return false;
  if (normalized.endsWith('.db') || normalized.endsWith('.sqlite') || normalized.endsWith('.zip')) {
    return false;
  }
  if (segments.length === 1) {
    return ROOT_FILES_ALLOWLIST.includes(segments[0]);
  }
  if (SOURCE_DIRS_ALLOWLIST.includes(segments[0])) {
    return true;
  }
  if (normalized === 'radar-imobiliario/config/groups.json') {
    return true;
  }
  return false;
}

const STRIPPED_LOCAL_EXPORT_DEPS = new Set([
  'esbuild',
  'eslint',
  '@firebase/eslint-plugin-security-rules',
  'autoprefixer',
]);

export function buildLocalExportPackageJson(rawPackageJson: string): string {
  const pkg = JSON.parse(rawPackageJson) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
    [key: string]: unknown;
  };
  if (pkg.dependencies) {
    for (const dep of STRIPPED_LOCAL_EXPORT_DEPS) {
      delete pkg.dependencies[dep];
    }
  }
  if (pkg.devDependencies) {
    for (const dep of STRIPPED_LOCAL_EXPORT_DEPS) {
      delete pkg.devDependencies[dep];
    }
  }
  return `${JSON.stringify(pkg, null, 2)}\n`;
}

export function writeLocalExtensionFolder(params: {
  targetDir?: string;
  appUrl: string;
  syncToken: string;
  groups: MonitoredGroup[];
}): { dir: string; filesWritten: number } {
  const dir = path.resolve(params.targetDir || LOCAL_EXTENSION_DIR);
  fs.mkdirSync(dir, { recursive: true });
  const files = buildChromeExtensionFiles({
    appUrl: params.appUrl,
    syncToken: params.syncToken,
    groups: params.groups,
  });
  for (const file of files) {
    const dest = path.resolve(dir, file.path);
    if (!dest.startsWith(dir + path.sep)) continue;
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, file.content, 'utf8');
  }
  return { dir, filesWritten: files.length };
}

export function buildLocalLauncherFiles(): Array<{ path: string; content: string; executable?: boolean }> {
  const windowsBatLines = [
    '@echo off',
    'chcp 65001 >nul',
    'title Radar Imobiliario - Servidor Local',
    'cd /d "%~dp0"',
    '',
    'echo ====================================================================',
    'echo   RADAR IMOBILIARIO - MODO 100%% LOCAL - http://localhost:3000',
    'echo ====================================================================',
    'echo.',
    '',
    'if not exist "%~dp0package.json" goto :err_not_extracted',
    '',
    'where node >nul 2>nul',
    'if errorlevel 1 goto :err_no_node',
    '',
    'node -e "const v=process.versions.node.split(\'.\').map(Number);process.exit(v[0]>22||(v[0]===22&&v[1]>=5)?0:1)" >nul 2>nul',
    'if errorlevel 1 goto :err_old_node',
    '',
    'if exist "%~dp0node_modules\\.bin\\tsx.cmd" goto :check_env',
    'echo [1/3] Primeira execucao: instalando dependencias do projeto - aguarde ~1 min...',
    'call npm install --no-audit --no-fund --legacy-peer-deps',
    'if errorlevel 1 goto :err_npm',
    '',
    ':check_env',
    'if not exist "%~dp0.env" goto :ask_key',
    'findstr /C:"MY_GEMINI_API_KEY" "%~dp0.env" >nul 2>nul',
    'if not errorlevel 1 goto :ask_key',
    'goto :start_server',
    '',
    ':ask_key',
    'echo.',
    'echo [2/3] Configuracao unica da chave gratuita do Google Gemini:',
    'echo       Gere sua chave em: https://aistudio.google.com/apikey',
    'echo       Ela fica salva apenas no arquivo .env deste seu computador.',
    'echo.',
    'set "USER_GEMINI_KEY="',
    'set /p "USER_GEMINI_KEY=Cole sua GEMINI_API_KEY aqui e aperte Enter: "',
    'if "%USER_GEMINI_KEY%"=="" goto :copy_example_env',
    '> "%~dp0.env" echo GEMINI_API_KEY="%USER_GEMINI_KEY%"',
    '>> "%~dp0.env" echo APP_URL="http://localhost:3000"',
    'echo [OK] Chave salva com seguranca no arquivo .env local!',
    'goto :start_server',
    '',
    ':copy_example_env',
    'echo [!] Chave nao informada. Copiando .env.example para .env - voce pode editar depois.',
    'copy /Y "%~dp0.env.example" "%~dp0.env" >nul',
    '',
    ':start_server',
    'echo.',
    'echo [3/3] Iniciando Radar Imobiliario em http://localhost:3000 ...',
    'echo       Deixe esta janela aberta enquanto usar o Radar - pode minimizar.',
    'echo       Pressione Ctrl+C para encerrar.',
    'echo.',
    'start "" cmd /c "timeout /t 3 /nobreak >nul && start http://localhost:3000"',
    'set "NODE_NO_WARNINGS=1"',
    'call npm run dev',
    'echo.',
    'echo O servidor foi encerrado.',
    'pause',
    'exit /b 0',
    '',
    ':err_not_extracted',
    'echo [!] ERRO: Voce abriu este arquivo dentro do ZIP sem extrair!',
    'echo.',
    'echo Clique com o botao direito no arquivo .zip, escolha "Extrair Tudo..."',
    'echo e depois abra Iniciar_Radar_Local.bat dentro da pasta extraida.',
    'echo.',
    'pause',
    'exit /b 1',
    '',
    ':err_no_node',
    'echo [!] Node.js nao foi encontrado neste computador.',
    'echo.',
    'echo Instale o Node.js 22 LTS gratuitamente - leva 1 minuto:',
    'echo   1. Acesse: https://nodejs.org/',
    'echo   2. Baixe a versao LTS e avance ate concluir',
    'echo   3. Depois de instalar, clique duas vezes em Iniciar_Radar_Local.bat novamente.',
    'echo.',
    'pause',
    'exit /b 1',
    '',
    ':err_old_node',
    'echo [!] Sua versao do Node.js e antiga. E necessario Node.js 22.5 ou superior.',
    'echo     Atualize gratuitamente em: https://nodejs.org/',
    'echo.',
    'pause',
    'exit /b 1',
    '',
    ':err_npm',
    'echo [!] Falha ao instalar dependencias. Verifique sua internet e tente novamente.',
    'echo.',
    'pause',
    'exit /b 1',
  ];
  const windowsBat = `${windowsBatLines.join('\r\n')}\r\n`;

  const macCommand = `#!/bin/bash
cd "$(dirname "$0")"

echo "===================================================================="
echo "  RADAR IMOBILIARIO — MODO 100% LOCAL (http://localhost:3000)"
echo "===================================================================="
echo ""

if [ ! -f "./package.json" ]; then
  echo "[!] Extraia todos os arquivos do ZIP antes de executar."
  read -p "Pressione Enter para sair..."
  exit 1
fi

if ! command -v node >/dev/null 2>&1; then
  echo "[!] Node.js 22 LTS nao encontrado. Instale em: https://nodejs.org/"
  read -p "Pressione Enter para sair..."
  exit 1
fi

if [ ! -x "./node_modules/.bin/tsx" ]; then
  echo "[1/3] Primeira execucao: instalando dependencias..."
  npm install --no-audit --no-fund --legacy-peer-deps || { read -p "Erro no npm install. Enter para sair..."; exit 1; }
fi

if [ ! -f "./.env" ] || grep -q "MY_GEMINI_API_KEY" "./.env"; then
  echo ""
  echo "[2/3] Cole sua chave gratuita do Google Gemini (https://aistudio.google.com/apikey):"
  read -r USER_GEMINI_KEY
  if [ -n "$USER_GEMINI_KEY" ]; then
    printf 'GEMINI_API_KEY="%s"\nAPP_URL="http://localhost:3000"\n' "$USER_GEMINI_KEY" > ./.env
    echo "[OK] Chave salva apenas no seu arquivo .env local!"
  else
    cp ./.env.example ./.env
  fi
fi

echo ""
echo "[3/3] Iniciando Radar Imobiliario em http://localhost:3000 ..."
(sleep 3 && open "http://localhost:3000") &
NODE_NO_WARNINGS=1 npm run dev
`;

  const readmeLocal = `RADAR IMOBILIARIO — MODO LOCALHOST + EXTENSAO DO CHROME
=======================================================

Toda a interface, o banco SQLite de leads e a IA rodam 100% no seu PC
(http://localhost:3000), enquanto a extensao leve na pasta "extensao-chrome/"
usa o seu proprio Chrome ja logado no Facebook — rapido, sem novo login e
sem bloqueio de IP, lendo grupos PUBLICOS e PRIVADOS!

PASSO A PASSO (WINDOWS):
1. Extraia TODOS os arquivos deste .zip para uma pasta (ex.: Area de Trabalho).
2. Clique duas vezes em "Iniciar_Radar_Local.bat".
   - Na 1a vez ele instala os pacotes e pede sua chave gratuita do Google Gemini.
   - O painel abre automaticamente em: http://localhost:3000
3. No painel, abra "Configuracoes" e clique em "Instalar Extensao no Chrome":
   - O Radar abre a pasta "extensao-chrome" e copia o caminho automaticamente.
   - No Chrome, abra chrome://extensions, ative "Modo do desenvolvedor",
     clique em "Carregar sem compactacao" e selecione a pasta "extensao-chrome".
4. Recarregue http://localhost:3000 e clique em "Rodar Varredura Agora"!

PRIVACIDADE E SEGURANCA:
- Usa sua sessao normal do Chrome ja logada no Facebook (nunca pede sua senha).
- Sua chave GEMINI_API_KEY fica apenas no seu arquivo .env local.
- Seus leads ficam salvos somente dentro da pasta radar-imobiliario/data/ do seu PC.
`;

  return [
    { path: 'Iniciar_Radar_Local.bat', content: windowsBat, executable: false },
    { path: 'Iniciar_Radar_Local.command', content: macCommand, executable: true },
    { path: 'LEIA-ME_LOCAL.txt', content: readmeLocal, executable: false },
  ];
}

export function collectExportableProjectFiles(rootDir: string = PROJECT_ROOT): string[] {
  const results: string[] = [];

  for (const rootFile of ROOT_FILES_ALLOWLIST) {
    const abs = path.resolve(rootDir, rootFile);
    if (abs.startsWith(rootDir + path.sep) && fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      results.push(rootFile);
    }
  }

  function walkDir(currentAbs: string, relPrefix: string): void {
    if (!fs.existsSync(currentAbs)) return;
    const entries = fs.readdirSync(currentAbs, { withFileTypes: true });
    for (const entry of entries) {
      if (EXCLUDED_SEGMENTS.has(entry.name)) continue;
      const absPath = path.resolve(currentAbs, entry.name);
      if (!absPath.startsWith(rootDir + path.sep)) continue;
      const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walkDir(absPath, relPath);
      } else if (entry.isFile() && isAllowedProjectExportPath(relPath)) {
        results.push(relPath);
      }
    }
  }

  for (const dirName of SOURCE_DIRS_ALLOWLIST) {
    walkDir(path.resolve(rootDir, dirName), dirName);
  }

  const groupsConfigRel = 'radar-imobiliario/config/groups.json';
  const groupsConfigAbs = path.resolve(rootDir, groupsConfigRel);
  if (
    groupsConfigAbs.startsWith(rootDir + path.sep) &&
    fs.existsSync(groupsConfigAbs) &&
    fs.statSync(groupsConfigAbs).isFile()
  ) {
    results.push(groupsConfigRel);
  }

  results.sort();
  return results;
}

export async function buildFullLocalProjectZip(
  rootDir: string = PROJECT_ROOT,
  options?: { groups?: MonitoredGroup[]; syncToken?: string }
): Promise<Buffer> {
  const zip = new JSZip();
  const root = zip.folder('radar-imobiliario-local');
  if (!root) {
    throw new Error('Falha ao inicializar pacote ZIP do projeto local.');
  }

  const files = collectExportableProjectFiles(rootDir);
  for (const relPath of files) {
    const absPath = path.resolve(rootDir, relPath);
    if (!absPath.startsWith(rootDir + path.sep)) continue;
    const stat = fs.statSync(absPath);
    const content =
      relPath === 'package.json'
        ? Buffer.from(buildLocalExportPackageJson(fs.readFileSync(absPath, 'utf8')), 'utf8')
        : fs.readFileSync(absPath);
    root.file(relPath, content, {
      date: stat.mtime,
      compression: 'DEFLATE',
    });
  }

  const now = new Date();
  for (const launcher of buildLocalLauncherFiles()) {
    root.file(launcher.path, launcher.content, {
      date: now,
      compression: 'DEFLATE',
      unixPermissions: launcher.executable ? '755' : '644',
    });
  }

  // Pre-bundle the unpacked Chrome Extension right inside extensao-chrome/ ready for localhost:3000
  const extGroups = options?.groups && options.groups.length > 0 ? options.groups : loadGroups();
  const extFiles = buildChromeExtensionFiles({
    appUrl: 'http://localhost:3000',
    syncToken: options?.syncToken || '',
    groups: extGroups,
  });
  for (const extFile of extFiles) {
    root.file(`extensao-chrome/${extFile.path}`, extFile.content, {
      date: now,
      compression: 'DEFLATE',
    });
  }

  return zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
    platform: 'UNIX',
  });
}
