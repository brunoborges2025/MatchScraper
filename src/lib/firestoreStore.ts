import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';
import {
  getLeadSortTimestamp,
  isSafeHttpUrl,
  isValidFacebookGroupUrl,
  sanitizePhoneDigits,
} from './radarRules';
import type {
  GeminiModelOption,
  Lead,
  LeadIntent,
  LeadStatus,
  MonitoredGroup,
  RadarSettings,
  ScanRun,
} from '../types/radar';

export const DEFAULT_RADAR_SETTINGS: RadarSettings = {
  geminiModel: 'gemini-4-hydrogen',
  minConfidence: 70,
  priorityLocations: '',
  fbAccountLabel: '',
};

const VALID_MODELS = new Set<GeminiModelOption>(['gemini-4-hydrogen', 'gemini-3.1-flash-lite']);

function clampStr(value: string | null | undefined, maxLen: number, fallback = ''): string {
  const clean = String(value ?? '').trim();
  if (!clean) return fallback;
  return clean.slice(0, maxLen);
}

function formatTs(value: unknown): string {
  if (value instanceof Timestamp) {
    return value.toDate().toISOString();
  }
  if (typeof value === 'string' && value) {
    return value;
  }
  return new Date().toISOString();
}

export function sanitizeId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128);
  return cleaned || `id_${Date.now()}`;
}

export function subscribeUserSettings(
  userId: string,
  onData: (settings: RadarSettings) => void
): () => void {
  const path = `users/${userId}/settings/default`;
  const ref = doc(db, 'users', userId, 'settings', 'default');
  return onSnapshot(
    ref,
    (snap) => {
      if (!snap.exists()) {
        onData(DEFAULT_RADAR_SETTINGS);
        return;
      }
      const data = snap.data();
      const model = VALID_MODELS.has(data.geminiModel as GeminiModelOption)
        ? (data.geminiModel as GeminiModelOption)
        : 'gemini-4-hydrogen';
      onData({
        geminiModel: model,
        minConfidence: Math.max(0, Math.min(100, Math.round(Number(data.minConfidence ?? 70)))),
        priorityLocations: String(data.priorityLocations ?? ''),
        fbAccountLabel: String(data.fbAccountLabel ?? ''),
      });
    },
    (err) => {
      handleFirestoreError(err, OperationType.GET, path);
    }
  );
}

export async function saveUserSettings(
  userId: string,
  settings: RadarSettings
): Promise<void> {
  const path = `users/${userId}/settings/default`;
  const ref = doc(db, 'users', userId, 'settings', 'default');
  const model: GeminiModelOption = VALID_MODELS.has(settings.geminiModel)
    ? settings.geminiModel
    : 'gemini-4-hydrogen';

  const payload = {
    ownerId: userId,
    geminiModel: model,
    minConfidence: Math.max(0, Math.min(100, Math.round(Number(settings.minConfidence) || 70))),
    priorityLocations: clampStr(settings.priorityLocations, 300),
    fbAccountLabel: clampStr(settings.fbAccountLabel, 120),
    updatedAt: serverTimestamp(),
  };

  try {
    const existing = await getDoc(ref);
    if (existing.exists()) {
      await updateDoc(ref, {
        geminiModel: payload.geminiModel,
        minConfidence: payload.minConfidence,
        priorityLocations: payload.priorityLocations,
        fbAccountLabel: payload.fbAccountLabel,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, payload);
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export function subscribeUserGroups(
  userId: string,
  onData: (groups: MonitoredGroup[]) => void
): () => void {
  const path = `users/${userId}/groups`;
  const q = query(
    collection(db, 'users', userId, 'groups'),
    where('ownerId', '==', userId)
  );
  return onSnapshot(
    q,
    (snapshot) => {
      const items = snapshot.docs
        .map((d) => {
          const data = d.data();
          const createdTs =
            data.createdAt instanceof Timestamp ? data.createdAt.toMillis() : 0;
          return {
            createdTs,
            group: {
              id: d.id,
              name: String(data.name ?? ''),
              url: String(data.url ?? ''),
              active: Boolean(data.active),
              max_posts: Math.max(1, Math.min(150, Number(data.maxPosts ?? 100) || 100)),
            } as MonitoredGroup,
          };
        })
        .sort((a, b) => a.createdTs - b.createdTs)
        .map((entry) => entry.group);
      onData(items);
    },
    (err) => {
      handleFirestoreError(err, OperationType.LIST, path);
    }
  );
}

export async function addUserGroup(
  userId: string,
  input: { name: string; url: string; active: boolean; max_posts: number }
): Promise<void> {
  const name = clampStr(input.name, 120);
  const url = clampStr(input.url, 400);
  if (name.length < 3) {
    throw new Error('Informe um nome de grupo com pelo menos 3 caracteres.');
  }
  if (!isValidFacebookGroupUrl(url)) {
    throw new Error('Informe uma URL válida de grupo em facebook.com/groups/...');
  }
  const groupId = sanitizeId(`grp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
  const path = `users/${userId}/groups/${groupId}`;

  try {
    await setDoc(doc(db, 'users', userId, 'groups', groupId), {
      ownerId: userId,
      name,
      url,
      active: Boolean(input.active),
      maxPosts: Math.max(1, Math.min(150, Math.round(Number(input.max_posts) || 100))),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function updateUserGroup(
  userId: string,
  groupId: string,
  input: { name: string; url: string; active: boolean; max_posts: number }
): Promise<void> {
  const name = clampStr(input.name, 120);
  const url = clampStr(input.url, 400);
  if (name.length < 3) {
    throw new Error('Informe um nome de grupo com pelo menos 3 caracteres.');
  }
  if (!isValidFacebookGroupUrl(url)) {
    throw new Error('Informe uma URL válida de grupo em facebook.com/groups/...');
  }
  const path = `users/${userId}/groups/${groupId}`;
  try {
    await updateDoc(doc(db, 'users', userId, 'groups', groupId), {
      name,
      url,
      active: Boolean(input.active),
      maxPosts: Math.max(1, Math.min(150, Math.round(Number(input.max_posts) || 100))),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function updateUserGroupMaxPosts(
  userId: string,
  groupId: string,
  maxPosts: number
): Promise<void> {
  const path = `users/${userId}/groups/${groupId}`;
  try {
    await updateDoc(doc(db, 'users', userId, 'groups', groupId), {
      maxPosts: Math.max(1, Math.min(150, Math.round(Number(maxPosts) || 100))),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function toggleUserGroupActive(
  userId: string,
  groupId: string,
  nextActive: boolean
): Promise<void> {
  const path = `users/${userId}/groups/${groupId}`;
  try {
    await updateDoc(doc(db, 'users', userId, 'groups', groupId), {
      active: Boolean(nextActive),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function removeUserGroup(userId: string, groupId: string): Promise<void> {
  const path = `users/${userId}/groups/${groupId}`;
  try {
    await deleteDoc(doc(db, 'users', userId, 'groups', groupId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export function subscribeUserLeads(
  userId: string,
  onData: (leads: Lead[]) => void
): () => void {
  const path = `users/${userId}/leads`;
  const q = query(
    collection(db, 'users', userId, 'leads'),
    where('ownerId', '==', userId)
  );
  return onSnapshot(
    q,
    (snapshot) => {
      const leads: Lead[] = snapshot.docs
        .map((d) => {
          const data = d.data();
          const publishedAt =
            typeof data.publishedAt === 'string' && data.publishedAt.trim()
              ? data.publishedAt.trim()
              : null;
          const capturedAt = formatTs(data.capturedAt);
          const lead: Lead = {
            id: d.id,
            post_hash: String(data.postHash ?? d.id),
            group_name: String(data.groupName ?? ''),
            author_name: String(data.authorName ?? ''),
            author_url: data.authorUrl ? String(data.authorUrl) : null,
            post_url: String(data.postUrl ?? ''),
            raw_text: String(data.rawText ?? ''),
            intent_type: (data.intentType as LeadIntent) || 'PERMUTA_OU_OUTRO',
            confidence_score: Number(data.confidenceScore ?? 0),
            property_type: String(data.propertyType ?? 'Não especificado'),
            location_mentioned: String(data.locationMentioned ?? 'Não informado'),
            budget_mentioned: String(data.budgetMentioned ?? 'Não informado'),
            contact_in_text: data.contactInText ? String(data.contactInText) : null,
            summary: String(data.summary ?? ''),
            suggested_opener: String(data.suggestedOpener ?? ''),
            status: (data.status as LeadStatus) || 'NOVO',
            published_at: publishedAt,
            captured_at: capturedAt,
          };
          return {
            sortTs: getLeadSortTimestamp(lead),
            lead,
          };
        })
        .sort((a, b) => b.sortTs - a.sortTs)
        .map((entry) => entry.lead);
      onData(leads);
    },
    (err) => {
      handleFirestoreError(err, OperationType.LIST, path);
    }
  );
}

export function subscribeUserSeenCount(
  userId: string,
  onData: (hashes: Set<string>) => void
): () => void {
  const path = `users/${userId}/seen_posts`;
  const q = query(
    collection(db, 'users', userId, 'seen_posts'),
    where('ownerId', '==', userId)
  );
  return onSnapshot(
    q,
    (snapshot) => {
      const set = new Set<string>();
      for (const d of snapshot.docs) {
        set.add(d.id);
      }
      onData(set);
    },
    (err) => {
      handleFirestoreError(err, OperationType.LIST, path);
    }
  );
}

export function subscribeLatestScanRun(
  userId: string,
  onData: (run: ScanRun | null) => void
): () => void {
  const path = `users/${userId}/scan_runs`;
  const q = query(
    collection(db, 'users', userId, 'scan_runs'),
    where('ownerId', '==', userId)
  );
  return onSnapshot(
    q,
    (snapshot) => {
      if (snapshot.empty) {
        onData(null);
        return;
      }
      const sorted = [...snapshot.docs].sort((a, b) => {
        const aTs = a.data().createdAt instanceof Timestamp ? a.data().createdAt.toMillis() : 0;
        const bTs = b.data().createdAt instanceof Timestamp ? b.data().createdAt.toMillis() : 0;
        return bTs - aTs;
      });
      const first = sorted[0];
      const data = first.data();
      const ts = formatTs(data.createdAt);
      onData({
        id: first.id,
        started_at: ts,
        finished_at: ts,
        status: data.status === 'ERROR' ? 'ERROR' : 'COMPLETED',
        posts_collected: Number(data.postsCollected ?? 0),
        posts_new: Number(data.postsNew ?? 0),
        leads_created: Number(data.leadsCreated ?? 0),
        checkpoint_alert: 0,
        message: String(data.message ?? ''),
      });
    },
    (err) => {
      handleFirestoreError(err, OperationType.LIST, path);
    }
  );
}

export async function updateUserLeadStatus(
  userId: string,
  leadId: string,
  status: LeadStatus
): Promise<void> {
  const path = `users/${userId}/leads/${leadId}`;
  try {
    await updateDoc(doc(db, 'users', userId, 'leads', leadId), {
      status,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteUserLeads(userId: string, leadIds: string[]): Promise<number> {
  const uniqueIds = Array.from(new Set(leadIds.map((id) => String(id).trim()).filter(Boolean)));
  if (uniqueIds.length === 0) return 0;

  const CHUNK_SIZE = 450;
  try {
    for (let i = 0; i < uniqueIds.length; i += CHUNK_SIZE) {
      const slice = uniqueIds.slice(i, i + CHUNK_SIZE);
      const batch = writeBatch(db);
      for (const leadId of slice) {
        batch.delete(doc(db, 'users', userId, 'leads', leadId));
      }
      await batch.commit();
    }
    return uniqueIds.length;
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `users/${userId}/leads`);
  }
}

export async function saveClassifiedLeadsToFirestore(
  userId: string,
  params: {
    seenEntries: Array<{ postHash: string; isLead: boolean }>;
    newLeads: Array<{
      post_hash: string;
      group_name: string;
      author_name: string;
      author_url: string | null;
      post_url: string;
      raw_text: string;
      intent_type: LeadIntent;
      confidence_score: number;
      property_type: string;
      location_mentioned: string;
      budget_mentioned: string;
      contact_in_text: string | null;
      summary: string;
      suggested_opener: string;
      status?: LeadStatus;
      published_at?: string | null;
    }>;
    scanRun?: {
      status: 'COMPLETED' | 'ERROR';
      postsCollected: number;
      postsNew: number;
      leadsCreated: number;
      message: string;
    };
  }
): Promise<number> {
  const batch = writeBatch(db);
  let savedCount = 0;

  for (const seen of params.seenEntries) {
    const hashId = sanitizeId(seen.postHash);
    const seenRef = doc(db, 'users', userId, 'seen_posts', hashId);
    batch.set(seenRef, {
      ownerId: userId,
      postHash: hashId,
      isLead: Boolean(seen.isLead),
      seenAt: serverTimestamp(),
    });
  }

  for (const lead of params.newLeads) {
    const hashId = sanitizeId(lead.post_hash);
    const leadRef = doc(db, 'users', userId, 'leads', hashId);
    const safePostUrl = isSafeHttpUrl(lead.post_url)
      ? clampStr(lead.post_url, 400)
      : 'https://www.facebook.com/groups/radar-online/';
    const safeAuthorUrl = isSafeHttpUrl(lead.author_url) ? clampStr(lead.author_url, 400) : '';
    const digits = sanitizePhoneDigits(lead.contact_in_text) ?? '';

    batch.set(leadRef, {
      ownerId: userId,
      postHash: hashId,
      groupName: clampStr(lead.group_name, 140, 'Grupo do Facebook'),
      authorName: clampStr(lead.author_name, 120, 'Membro do Grupo'),
      authorUrl: safeAuthorUrl,
      postUrl: safePostUrl,
      rawText: clampStr(lead.raw_text, 4000, 'Post capturado'),
      intentType: lead.intent_type,
      confidenceScore: Math.max(0, Math.min(100, Math.round(lead.confidence_score))),
      propertyType: clampStr(lead.property_type, 120, 'Não especificado'),
      locationMentioned: clampStr(lead.location_mentioned, 160, 'Não informado'),
      budgetMentioned: clampStr(lead.budget_mentioned, 120, 'Não informado'),
      contactInText: digits.slice(0, 20),
      summary: clampStr(lead.summary, 400, 'Demanda imobiliária identificada'),
      suggestedOpener: clampStr(
        lead.suggested_opener,
        500,
        'Olá! Vi sua publicação no grupo e tenho opções nessa região.'
      ),
      status: lead.status ?? 'NOVO',
      publishedAt: clampStr(lead.published_at, 40),
      capturedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    savedCount += 1;
  }

  if (params.scanRun) {
    const runId = sanitizeId(`run_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`);
    const runRef = doc(db, 'users', userId, 'scan_runs', runId);
    batch.set(runRef, {
      ownerId: userId,
      status: params.scanRun.status,
      postsCollected: Math.max(0, Math.min(1000, Math.round(params.scanRun.postsCollected))),
      postsNew: Math.max(0, Math.min(1000, Math.round(params.scanRun.postsNew))),
      leadsCreated: Math.max(0, Math.min(1000, Math.round(params.scanRun.leadsCreated))),
      message: clampStr(params.scanRun.message, 500),
      createdAt: serverTimestamp(),
    });
  }

  try {
    await batch.commit();
    return savedCount;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `users/${userId}/leads`);
  }
}

export async function seedCloudGroupsIfEmpty(
  userId: string,
  initialGroups: MonitoredGroup[]
): Promise<boolean> {
  const groupsPath = `users/${userId}/groups`;
  try {
    const existingGroups = await getDocs(
      query(collection(db, 'users', userId, 'groups'), where('ownerId', '==', userId))
    );

    if (!existingGroups.empty || initialGroups.length === 0) {
      return false;
    }

    const batch = writeBatch(db);
    for (let i = 0; i < initialGroups.length; i++) {
      const g = initialGroups[i];
      if (!isValidFacebookGroupUrl(g.url)) continue;
      const gid = sanitizeId(`grp_real_${i + 1}`);
      batch.set(doc(db, 'users', userId, 'groups', gid), {
        ownerId: userId,
        name: clampStr(g.name, 120, `Grupo ${i + 1}`),
        url: clampStr(g.url, 400),
        active: Boolean(g.active),
        maxPosts: Math.max(1, Math.min(150, Math.round(g.max_posts || 100))),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    batch.set(doc(db, 'users', userId, 'settings', 'default'), {
      ownerId: userId,
      geminiModel: DEFAULT_RADAR_SETTINGS.geminiModel,
      minConfidence: DEFAULT_RADAR_SETTINGS.minConfidence,
      priorityLocations: DEFAULT_RADAR_SETTINGS.priorityLocations,
      fbAccountLabel: DEFAULT_RADAR_SETTINGS.fbAccountLabel,
      updatedAt: serverTimestamp(),
    });

    await batch.commit();
    return true;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, groupsPath);
  }
}
