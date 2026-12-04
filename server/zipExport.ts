import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import type { PythonProjectFileEntry } from '../src/types/radar';

export const PYTHON_PROJECT_ROOT = path.resolve(process.cwd(), 'radar-imobiliario');

const IGNORED_SEGMENTS = new Set([
  'data',
  '.env',
  '__pycache__',
  '.venv',
  'venv',
  '.DS_Store',
]);

function classifyCategory(relPath: string): PythonProjectFileEntry['category'] {
  if (relPath.startsWith('config/') || relPath.endsWith('.txt') || relPath.startsWith('.')) {
    return 'config';
  }
  if (relPath.startsWith('templates/')) {
    return 'template';
  }
  if (relPath.endsWith('.md')) {
    return 'docs';
  }
  return 'backend';
}

export function listPythonProjectFiles(): PythonProjectFileEntry[] {
  const entries: PythonProjectFileEntry[] = [];

  function walk(dir: string, relPrefix: string): void {
    if (!fs.existsSync(dir)) return;
    const items = fs.readdirSync(dir, { withFileTypes: true });
    for (const item of items) {
      if (IGNORED_SEGMENTS.has(item.name)) continue;
      const fullPath = path.join(dir, item.name);
      const relPath = relPrefix ? `${relPrefix}/${item.name}` : item.name;
      if (item.isDirectory()) {
        walk(fullPath, relPath);
      } else if (item.isFile()) {
        const stat = fs.statSync(fullPath);
        entries.push({
          path: relPath,
          size: stat.size,
          category: classifyCategory(relPath),
        });
      }
    }
  }

  walk(PYTHON_PROJECT_ROOT, '');
  entries.sort((a, b) => a.path.localeCompare(b.path));
  return entries;
}

export function readPythonProjectFile(relPath: string): { path: string; content: string } | null {
  if (!relPath || relPath.includes('\0')) return null;
  const resolved = path.resolve(PYTHON_PROJECT_ROOT, relPath);
  if (!resolved.startsWith(PYTHON_PROJECT_ROOT + path.sep)) {
    return null;
  }

  const relativeSegments = path.relative(PYTHON_PROJECT_ROOT, resolved).split(path.sep);
  if (relativeSegments.some((seg) => IGNORED_SEGMENTS.has(seg))) {
    return null;
  }

  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    return null;
  }

  return {
    path: relativeSegments.join('/'),
    content: fs.readFileSync(resolved, 'utf8'),
  };
}

export function getPythonProjectBundle(): Array<{ path: string; content: string }> {
  const files = listPythonProjectFiles();
  const bundle: Array<{ path: string; content: string }> = [];

  for (const file of files) {
    const read = readPythonProjectFile(file.path);
    if (read) {
      bundle.push(read);
    }
  }

  return bundle;
}

/**
 * Empacota a pasta radar-imobiliario/ com JSZip (compatível com Windows Explorer, WinRAR, 7-Zip, macOS e Linux).
 */
export async function buildPythonProjectZip(): Promise<Buffer> {
  const zip = new JSZip();
  const rootFolder = zip.folder('radar-imobiliario');
  if (!rootFolder) {
    throw new Error('Falha ao inicializar diretório raiz do arquivo ZIP.');
  }

  const files = listPythonProjectFiles();
  for (const file of files) {
    const resolved = path.resolve(PYTHON_PROJECT_ROOT, file.path);
    if (!resolved.startsWith(PYTHON_PROJECT_ROOT + path.sep)) continue;

    const stat = fs.statSync(resolved);
    const data = fs.readFileSync(resolved);
    rootFolder.file(file.path, data, {
      date: stat.mtime,
      compression: 'DEFLATE',
    });
  }

  return zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
    platform: 'DOS',
  });
}
