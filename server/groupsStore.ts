import fs from 'node:fs';
import path from 'node:path';
import { isValidFacebookGroupUrl } from '../src/lib/radarRules';
import type { MonitoredGroup } from '../src/types/radar';

const GROUPS_FILE = path.resolve(process.cwd(), 'radar-imobiliario', 'config', 'groups.json');

export function loadGroups(): MonitoredGroup[] {
  if (!fs.existsSync(GROUPS_FILE)) {
    return [];
  }
  const raw = fs.readFileSync(GROUPS_FILE, 'utf8');
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    return [];
  }
  return parsed.map((item) => ({
    name: String(item.name ?? '').trim(),
    url: String(item.url ?? '').trim(),
    active: Boolean(item.active),
    max_posts: Math.max(1, Math.min(150, Number(item.max_posts ?? 100) || 100)),
  }));
}

export function saveGroups(groups: MonitoredGroup[]): void {
  fs.mkdirSync(path.dirname(GROUPS_FILE), { recursive: true });
  fs.writeFileSync(GROUPS_FILE, `${JSON.stringify(groups, null, 2)}\n`, 'utf8');
}

export function validateGroupPayload(input: Partial<MonitoredGroup>): {
  valid: boolean;
  error?: string;
  group?: MonitoredGroup;
} {
  const name = String(input.name ?? '').trim();
  const url = String(input.url ?? '').trim();
  const maxPostsRaw = Number(input.max_posts ?? 100);
  const active = input.active !== undefined ? Boolean(input.active) : true;

  if (name.length < 3 || name.length > 120) {
    return { valid: false, error: 'Informe um nome do grupo entre 3 e 120 caracteres.' };
  }
  if (!isValidFacebookGroupUrl(url)) {
    return {
      valid: false,
      error: 'Informe uma URL válida de grupo do Facebook (ex.: https://www.facebook.com/groups/...).',
    };
  }
  if (!Number.isFinite(maxPostsRaw) || maxPostsRaw < 1 || maxPostsRaw > 150) {
    return { valid: false, error: 'Limite de posts por ciclo deve ficar entre 1 e 150.' };
  }

  return {
    valid: true,
    group: {
      name,
      url,
      active,
      max_posts: Math.round(maxPostsRaw),
    },
  };
}
