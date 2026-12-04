import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  AlertTriangle,
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  ChartNoAxesColumn,
  Check,
  CheckCircle2,
  Clock,
  Loader2,
  Menu,
  PanelLeft,
  Puzzle,
  RefreshCw,
  Search,
  Settings,
  Target,
  Trash2,
  User as UserIcon,
  Users,
  X,
} from 'lucide-react';
import { GroupsManagerView } from './components/GroupsManagerView';
import { LeadCard } from './components/LeadCard';
import { SettingsView } from './components/SettingsView';
import { auth } from './lib/firebase';
import {
  addUserGroup,
  DEFAULT_RADAR_SETTINGS,
  deleteUserLeads,
  removeUserGroup,
  saveClassifiedLeadsToFirestore,
  saveUserSettings,
  seedCloudGroupsIfEmpty,
  subscribeLatestScanRun,
  subscribeUserGroups,
  subscribeUserLeads,
  subscribeUserSeenCount,
  subscribeUserSettings,
  toggleUserGroupActive,
  updateUserGroup,
  updateUserGroupMaxPosts,
  updateUserLeadStatus,
} from './lib/firestoreStore';
import { filterLeads, formatCapturedTimestamp, sortLeadsByDate } from './lib/radarRules';
import { normalizeSearchCriteria, resolveIntentLabels } from './lib/searchCriteria';
import type {
  DashboardStats,
  Lead,
  LeadSortOrder,
  LeadStatus,
  MonitoredGroup,
  RadarSettings,
  ScanRun,
  SearchCriteriaConfig,
} from './types/radar';

type ActiveView = 'leads' | 'groups' | 'settings';
type StatusFilter = LeadStatus | 'TODOS';
type IntentFilter = 'TODOS' | 'COMPRA' | 'ALUGUEL' | 'PERMUTA_OU_OUTRO';

const INITIAL_STATS: DashboardStats = {
  novos_hoje: 0,
  total_novos: 0,
  total_contatados: 0,
  total_descartados: 0,
  total_leads: 0,
  total_posts_vistos: 0,
  active_groups: 0,
};

const STATUS_TABS: Array<{ value: StatusFilter; label: string }> = [
  { value: 'NOVO', label: 'Novos' },
  { value: 'CONTATADO', label: 'Contatados' },
  { value: 'DESCARTADO', label: 'Descartados' },
  { value: 'TODOS', label: 'Todos' },
];

const LOCAL_SETTINGS_STORAGE_KEY = 'radar_imobiliario_local_settings_v1';

function loadLocalSettings(): RadarSettings {
  try {
    const raw = window.localStorage.getItem(LOCAL_SETTINGS_STORAGE_KEY);
    if (!raw) {
      return {
        ...DEFAULT_RADAR_SETTINGS,
        searchCriteria: normalizeSearchCriteria(null),
      };
    }
    const parsed = JSON.parse(raw) as Partial<RadarSettings>;
    return {
      geminiModel:
        parsed.geminiModel === 'gemini-3.1-flash-lite'
          ? 'gemini-3.1-flash-lite'
          : 'gemini-4-hydrogen',
      minConfidence: Math.max(0, Math.min(100, Math.round(Number(parsed.minConfidence ?? 70)))),
      priorityLocations: String(parsed.priorityLocations ?? '').slice(0, 300),
      fbAccountLabel: String(parsed.fbAccountLabel ?? '').slice(0, 120),
      searchCriteria: normalizeSearchCriteria(parsed.searchCriteria),
    };
  } catch {
    return {
      ...DEFAULT_RADAR_SETTINGS,
      searchCriteria: normalizeSearchCriteria(null),
    };
  }
}

function computeCloudStats(
  allLeads: Lead[],
  groups: MonitoredGroup[],
  seenCount: number
): DashboardStats {
  const todayPrefix = new Date().toISOString().slice(0, 10);
  let novosHoje = 0;
  let totalNovos = 0;
  let totalContatados = 0;
  let totalDescartados = 0;

  for (const lead of allLeads) {
    if (lead.status === 'NOVO') {
      totalNovos += 1;
      if (lead.captured_at.slice(0, 10) === todayPrefix) {
        novosHoje += 1;
      }
    } else if (lead.status === 'CONTATADO') {
      totalContatados += 1;
    } else if (lead.status === 'DESCARTADO') {
      totalDescartados += 1;
    }
  }

  return {
    novos_hoje: novosHoje,
    total_novos: totalNovos,
    total_contatados: totalContatados,
    total_descartados: totalDescartados,
    total_leads: allLeads.length,
    total_posts_vistos: seenCount,
    active_groups: groups.filter((g) => g.active).length,
  };
}

function getUserInitials(user: User | null): string | null {
  if (!user) return null;
  const source = (user.displayName || user.email || '').trim();
  if (!source) return null;
  if (source.includes('@')) {
    const localPart = source.split('@')[0];
    return localPart.slice(0, 2).toUpperCase();
  }
  const parts = source.split(/\s+/).filter(Boolean);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export default function App() {
  const [activeView, setActiveView] = useState<ActiveView>('leads');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('NOVO');
  const [intentFilter, setIntentFilter] = useState<IntentFilter>('TODOS');
  const [sortOrder, setSortOrder] = useState<LeadSortOrder>('newest');
  const [searchTerm, setSearchTerm] = useState('');
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 768 && window.innerWidth < 1024 : false
  );
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);

  useEffect(() => {
    if (!mobileDrawerOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMobileDrawerOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileDrawerOpen]);

  // Firebase Auth state
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);

  // Cloud state (Firestore real-time)
  const [cloudLeads, setCloudLeads] = useState<Lead[]>([]);
  const [cloudGroups, setCloudGroups] = useState<MonitoredGroup[]>([]);
  const [cloudSeenHashes, setCloudSeenHashes] = useState<Set<string>>(new Set());
  const [cloudLastScan, setCloudLastScan] = useState<ScanRun | null>(null);
  const [cloudSettings, setCloudSettings] = useState<RadarSettings>(DEFAULT_RADAR_SETTINGS);
  const [loadingCloud, setLoadingCloud] = useState(false);

  // Local preview state (SQLite fallback when signed out)
  const [localLeads, setLocalLeads] = useState<Lead[]>([]);
  const [localStats, setLocalStats] = useState<DashboardStats>(INITIAL_STATS);
  const [localGroups, setLocalGroups] = useState<MonitoredGroup[]>([]);
  const [localLastScan, setLocalLastScan] = useState<ScanRun | null>(null);
  const [localSettings, setLocalSettings] = useState<RadarSettings>(() => loadLocalSettings());
  const [searchCriteria, setSearchCriteria] = useState<SearchCriteriaConfig>(() =>
    normalizeSearchCriteria(loadLocalSettings().searchCriteria)
  );
  const [loadingLocalLeads, setLoadingLocalLeads] = useState(true);

  const syncTokenRef = useRef<string>('');
  const [updatingLeadId, setUpdatingLeadId] = useState<string | null>(null);
  const [selectedDiscardedIds, setSelectedDiscardedIds] = useState<Set<string>>(new Set());
  const [confirmBulkDelete, setConfirmBulkDelete] = useState<'selected' | 'all' | null>(null);
  const [deletingDiscarded, setDeletingDiscarded] = useState(false);
  const [extensionReady, setExtensionReady] = useState<boolean>(
    () => typeof document !== 'undefined' && document.documentElement.dataset.radarExtensionReady === '1'
  );
  const [extensionVersion, setExtensionVersion] = useState<string>(
    () => (typeof document !== 'undefined' ? document.documentElement.dataset.radarExtensionVersion || '' : '')
  );
  const [scanRunning, setScanRunning] = useState(false);
  const [scanNotice, setScanNotice] = useState<{
    tone: 'info' | 'error';
    text: string;
    actionLabel?: string;
    onAction?: () => void;
    externalHref?: string;
    externalLabel?: string;
  } | null>(null);

  const isCloudMode = Boolean(user);

  // Load personal sync token for extension ingest & active AI search criteria from server
  useEffect(() => {
    fetch('/api/extension/meta', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data && typeof data.token === 'string') {
          syncTokenRef.current = data.token;
        }
      })
      .catch(() => {
        // Retry lazily during ingest if needed
      });

    fetch('/api/search-criteria', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data && data.searchCriteria) {
          setSearchCriteria(normalizeSearchCriteria(data.searchCriteria));
        }
      })
      .catch(() => {
        // Keep local default criteria on transient error
      });
  }, []);

  // Detect Chrome Extension bridge script (works inside AI Studio iframe via all_frames: true)
  useEffect(() => {
    const markReady = () => {
      setExtensionReady(true);
      if (document.documentElement.dataset.radarExtensionVersion) {
        setExtensionVersion(document.documentElement.dataset.radarExtensionVersion);
      }
    };
    if (document.documentElement.dataset.radarExtensionReady === '1') {
      markReady();
    }

    const onPong = (event: MessageEvent) => {
      if (event.source !== window || event.origin !== window.location.origin) return;
      if (event.data?.source === 'radar-extension' && event.data?.type === 'RADAR_PONG') {
        setExtensionReady(true);
        if (typeof event.data.version === 'string') {
          setExtensionVersion(event.data.version);
        }
      }
    };

    window.addEventListener('radar-extension-ready', markReady);
    window.addEventListener('message', onPong);
    window.postMessage({ source: 'radar-web', type: 'RADAR_PING' }, window.location.origin);

    return () => {
      window.removeEventListener('radar-extension-ready', markReady);
      window.removeEventListener('message', onPong);
    };
  }, []);

  // 1. Subscribe to Firebase Auth state (gracefully skips when Firebase is not configured)
  useEffect(() => {
    if (!auth) {
      setUser(null);
      setAuthReady(true);
      return;
    }
    const unsub = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
    });
    return () => unsub();
  }, []);

  // 2. Subscribe to Firestore collections when signed in
  useEffect(() => {
    if (!user) {
      setCloudLeads([]);
      setCloudGroups([]);
      setCloudSeenHashes(new Set());
      setCloudLastScan(null);
      setLoadingCloud(false);
      return;
    }

    setLoadingCloud(true);
    let leadsLoaded = false;

    const unsubSettings = subscribeUserSettings(user.uid, (nextSettings) => {
      setCloudSettings(nextSettings);
    });
    const unsubGroups = subscribeUserGroups(user.uid, (nextGroups) => {
      setCloudGroups(nextGroups);
    });
    const unsubLeads = subscribeUserLeads(user.uid, (nextLeads) => {
      setCloudLeads(nextLeads);
      if (!leadsLoaded) {
        leadsLoaded = true;
        setLoadingCloud(false);
      }
    });
    const unsubSeen = subscribeUserSeenCount(user.uid, (hashes) => {
      setCloudSeenHashes(hashes);
    });
    const unsubScan = subscribeLatestScanRun(user.uid, (run) => {
      setCloudLastScan(run);
    });

    return () => {
      unsubSettings();
      unsubGroups();
      unsubLeads();
      unsubSeen();
      unsubScan();
    };
  }, [user]);

  // 3. Local preview fetching when signed out
  const fetchLocalLeads = useCallback(async () => {
    setLoadingLocalLeads(true);
    try {
      const params = new URLSearchParams({
        status: statusFilter,
        intent: intentFilter,
        sort: sortOrder,
      });
      if (searchTerm.trim()) {
        params.set('search', searchTerm.trim());
      }
      const res = await fetch(`/api/leads?${params.toString()}`);
      if (!res.ok) return;
      const data = await res.json();
      setLocalLeads(Array.isArray(data.leads) ? data.leads : []);
      if (data.stats) setLocalStats(data.stats);
    } finally {
      setLoadingLocalLeads(false);
    }
  }, [statusFilter, intentFilter, sortOrder, searchTerm]);

  const fetchLocalMeta = useCallback(async () => {
    try {
      const [statusRes, groupsRes] = await Promise.all([
        fetch('/api/scan/status'),
        fetch('/api/groups'),
      ]);
      if (statusRes.ok) {
        const statusData = await statusRes.json();
        setScanRunning(Boolean(statusData.running));
        if (statusData.last_scan) setLocalLastScan(statusData.last_scan);
        if (statusData.stats) setLocalStats(statusData.stats);
      }
      if (groupsRes.ok) {
        const groupsData = await groupsRes.json();
        setLocalGroups(Array.isArray(groupsData.groups) ? groupsData.groups : []);
      }
    } catch {
      // Keep current state on transient error
    }
  }, []);

  useEffect(() => {
    if (!isCloudMode) {
      fetchLocalLeads();
    }
  }, [isCloudMode, fetchLocalLeads]);

  useEffect(() => {
    if (!isCloudMode) {
      fetchLocalMeta();
    }
  }, [isCloudMode, fetchLocalMeta]);

  // Unified derived view values
  const activeSettings = useMemo<RadarSettings>(
    () => ({
      ...(isCloudMode ? cloudSettings : localSettings),
      searchCriteria,
    }),
    [isCloudMode, cloudSettings, localSettings, searchCriteria]
  );
  const activeGroups = isCloudMode ? cloudGroups : localGroups;
  const activeLastScan = isCloudMode ? cloudLastScan : localLastScan;
  const loadingLeads = isCloudMode ? loadingCloud : loadingLocalLeads;
  const activeIntentLabels = useMemo(
    () => resolveIntentLabels(searchCriteria),
    [searchCriteria]
  );
  const intentTabs = useMemo<Array<{ value: IntentFilter; label: string }>>(
    () => [
      { value: 'TODOS', label: 'Todas' },
      { value: 'COMPRA', label: activeIntentLabels.primary },
      { value: 'ALUGUEL', label: activeIntentLabels.secondary },
    ],
    [activeIntentLabels]
  );

  // 4. Mirror active groups & Gemini settings so the Chrome Extension always reads current links/rules
  useEffect(() => {
    if (!authReady || activeGroups.length === 0) return;
    fetch('/api/extension/sync-mirror', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        groups: activeGroups,
        settings: {
          geminiModel: activeSettings.geminiModel,
          minConfidence: activeSettings.minConfidence,
          priorityLocations: activeSettings.priorityLocations,
          searchCriteria: activeSettings.searchCriteria,
        },
      }),
    }).catch(() => {
      // Best-effort sync mirror
    });
  }, [authReady, activeGroups, activeSettings]);

  const drainExtensionInbox = useCallback(async (targetUser: User): Promise<number> => {
    const res = await fetch('/api/extension/pending', { cache: 'no-store' });
    const contentType = res.headers.get('content-type') || '';
    if (!res.ok || !contentType.includes('application/json')) return 0;
    const data = (await res.json()) as {
      items?: Array<{
        id: number;
        postHash: string;
        isLead: boolean;
        payload: {
          post_hash: string;
          group_name: string;
          author_name: string;
          author_url: string | null;
          post_url: string;
          raw_text: string;
          intent_type: Lead['intent_type'];
          confidence_score: number;
          property_type: string;
          location_mentioned: string;
          budget_mentioned: string;
          contact_in_text: string | null;
          summary: string;
          suggested_opener: string;
          status?: LeadStatus;
          published_at?: string | null;
        };
      }>;
    };
    const items = Array.isArray(data.items) ? data.items : [];
    if (items.length === 0) return 0;

    const seenEntries = items.map((item) => ({
      postHash: item.postHash,
      isLead: item.isLead,
    }));
    const newLeads = items.filter((item) => item.isLead).map((item) => item.payload);

    await saveClassifiedLeadsToFirestore(targetUser.uid, {
      seenEntries,
      newLeads,
      scanRun:
        newLeads.length > 0
          ? {
              status: 'COMPLETED',
              postsCollected: items.length,
              postsNew: items.length,
              leadsCreated: newLeads.length,
              message: `Extensão Chrome sincronizou ${newLeads.length} novo(s) lead(s) no Firebase Firestore.`,
            }
          : undefined,
    });

    await fetch('/api/extension/ack', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: items.map((i) => i.id) }),
    });

    return newLeads.length;
  }, []);

  // 5. Automatically import newly captured Chrome Extension leads into Firebase Firestore when signed in
  useEffect(() => {
    if (!user) return;
    let active = true;
    const currentUser = user;

    const runDrain = () => {
      if (!active) return;
      drainExtensionInbox(currentUser).catch(() => {
        // Retry on next interval
      });
    };

    runDrain();
    const timer = window.setInterval(runDrain, 15_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [user, drainExtensionInbox]);

  const displayedLeads = useMemo(() => {
    if (!isCloudMode) {
      return sortLeadsByDate(localLeads, sortOrder);
    }
    const filtered = filterLeads(cloudLeads, {
      status: statusFilter,
      intent: intentFilter,
      search: searchTerm,
    });
    return sortLeadsByDate(filtered, sortOrder);
  }, [isCloudMode, localLeads, cloudLeads, statusFilter, intentFilter, searchTerm, sortOrder]);

  useEffect(() => {
    if (statusFilter !== 'DESCARTADO') {
      setSelectedDiscardedIds(new Set());
      setConfirmBulkDelete(null);
      return;
    }
    const visibleIds = new Set(displayedLeads.map((l) => l.id));
    setSelectedDiscardedIds((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (visibleIds.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [statusFilter, displayedLeads]);

  const activeStats = useMemo(() => {
    if (!isCloudMode) return localStats;
    return computeCloudStats(cloudLeads, cloudGroups, cloudSeenHashes.size);
  }, [isCloudMode, localStats, cloudLeads, cloudGroups, cloudSeenHashes]);

  async function handleStatusChange(leadId: string, newStatus: LeadStatus) {
    setUpdatingLeadId(leadId);
    try {
      if (user) {
        await updateUserLeadStatus(user.uid, leadId, newStatus);
      } else {
        const res = await fetch(`/api/leads/${leadId}/status`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: newStatus }),
        });
        if (res.ok) {
          await fetchLocalLeads();
        }
      }
    } finally {
      setUpdatingLeadId(null);
    }
  }

  function handleToggleSelectDiscarded(leadId: string) {
    setConfirmBulkDelete(null);
    setSelectedDiscardedIds((prev) => {
      const next = new Set(prev);
      if (next.has(leadId)) next.delete(leadId);
      else next.add(leadId);
      return next;
    });
  }

  function handleToggleSelectAllDiscarded() {
    setConfirmBulkDelete(null);
    if (selectedDiscardedIds.size === displayedLeads.length && displayedLeads.length > 0) {
      setSelectedDiscardedIds(new Set());
    } else {
      setSelectedDiscardedIds(new Set(displayedLeads.map((l) => l.id)));
    }
  }

  async function handleDeleteSingleLead(leadId: string) {
    setUpdatingLeadId(leadId);
    try {
      if (user) {
        await deleteUserLeads(user.uid, [leadId]);
      } else {
        const res = await fetch(`/api/leads/${leadId}`, { method: 'DELETE' });
        if (res.ok) {
          await fetchLocalLeads();
        }
      }
      setSelectedDiscardedIds((prev) => {
        if (!prev.has(leadId)) return prev;
        const next = new Set(prev);
        next.delete(leadId);
        return next;
      });
    } finally {
      setUpdatingLeadId(null);
    }
  }

  async function handleDeleteSelectedDiscarded() {
    const ids = Array.from(selectedDiscardedIds);
    if (ids.length === 0) return;
    setDeletingDiscarded(true);
    try {
      if (user) {
        await deleteUserLeads(user.uid, ids);
      } else {
        const res = await fetch('/api/leads/delete-batch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ids }),
        });
        if (res.ok) {
          await fetchLocalLeads();
        }
      }
      setSelectedDiscardedIds(new Set());
      setConfirmBulkDelete(null);
    } finally {
      setDeletingDiscarded(false);
    }
  }

  async function handleDeleteAllDiscarded() {
    setDeletingDiscarded(true);
    try {
      if (user) {
        const discardedIds = cloudLeads
          .filter((l) => l.status === 'DESCARTADO')
          .map((l) => l.id);
        if (discardedIds.length > 0) {
          await deleteUserLeads(user.uid, discardedIds);
        }
      } else {
        const res = await fetch('/api/leads/discarded', { method: 'DELETE' });
        if (res.ok) {
          await fetchLocalLeads();
        }
      }
      setSelectedDiscardedIds(new Set());
      setConfirmBulkDelete(null);
    } finally {
      setDeletingDiscarded(false);
    }
  }

  async function handleSaveSettings(next: RadarSettings) {
    const normalizedCriteria = normalizeSearchCriteria(next.searchCriteria ?? searchCriteria);
    const mergedNext: RadarSettings = {
      ...next,
      searchCriteria: normalizedCriteria,
    };

    const criteriaRes = await fetch('/api/search-criteria', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ searchCriteria: normalizedCriteria }),
    });
    if (!criteriaRes.ok) {
      throw new Error('Não foi possível salvar os critérios de busca no servidor.');
    }

    setSearchCriteria(normalizedCriteria);

    if (user) {
      await saveUserSettings(user.uid, next);
    } else {
      setLocalSettings(mergedNext);
    }

    try {
      window.localStorage.setItem(LOCAL_SETTINGS_STORAGE_KEY, JSON.stringify(mergedNext));
    } catch {
      // Ignore storage quota issues
    }
  }

  async function handleSeedCloudGroups(): Promise<boolean> {
    if (!user) return false;
    const groupsRes = await fetch('/api/groups');
    const groupsData = groupsRes.ok ? await groupsRes.json() : { groups: [] };
    return seedCloudGroupsIfEmpty(
      user.uid,
      Array.isArray(groupsData.groups) ? groupsData.groups : []
    );
  }

  async function handleAddGroup(input: {
    name: string;
    url: string;
    active: boolean;
    max_posts: number;
  }) {
    if (user) {
      await addUserGroup(user.uid, input);
      return;
    }

    const res = await fetch('/api/groups', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Erro ao adicionar grupo.');
    }
    const updated = Array.isArray(data.groups) ? data.groups : [];
    setLocalGroups(updated);
    setLocalStats((prev) => ({
      ...prev,
      active_groups: updated.filter((g: MonitoredGroup) => g.active).length,
    }));
  }

  async function handleUpdateGroup(
    index: number,
    group: MonitoredGroup,
    updates: { name: string; url: string; active: boolean; max_posts: number }
  ) {
    if (user && group.id) {
      await updateUserGroup(user.uid, group.id, updates);
      return;
    }

    const res = await fetch(`/api/groups/${index}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(updates),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Erro ao editar grupo.');
    }
    const updated = Array.isArray(data.groups) ? data.groups : [];
    setLocalGroups(updated);
    setLocalStats((prev) => ({
      ...prev,
      active_groups: updated.filter((g: MonitoredGroup) => g.active).length,
    }));
  }

  async function handleToggleGroup(index: number, group: MonitoredGroup) {
    if (user && group.id) {
      await toggleUserGroupActive(user.uid, group.id, !group.active);
      return;
    }

    const res = await fetch(`/api/groups/${index}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ active: !group.active }),
    });
    if (res.ok) {
      const data = await res.json();
      const updated = Array.isArray(data.groups) ? data.groups : [];
      setLocalGroups(updated);
      setLocalStats((prev) => ({
        ...prev,
        active_groups: updated.filter((g: MonitoredGroup) => g.active).length,
      }));
    }
  }

  async function handleUpdateGroupMaxPosts(
    index: number,
    group: MonitoredGroup,
    nextMaxPosts: number
  ) {
    const clamped = Math.max(1, Math.min(150, Math.round(nextMaxPosts)));
    if (user && group.id) {
      await updateUserGroupMaxPosts(user.uid, group.id, clamped);
      return;
    }

    const res = await fetch(`/api/groups/${index}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ max_posts: clamped }),
    });
    if (res.ok) {
      const data = await res.json();
      const updated = Array.isArray(data.groups) ? data.groups : [];
      setLocalGroups(updated);
    }
  }

  async function handleRemoveGroup(index: number, group: MonitoredGroup) {
    if (user && group.id) {
      await removeUserGroup(user.uid, group.id);
      return;
    }

    const res = await fetch(`/api/groups/${index}`, { method: 'DELETE' });
    if (res.ok) {
      const data = await res.json();
      const updated = Array.isArray(data.groups) ? data.groups : [];
      setLocalGroups(updated);
      setLocalStats((prev) => ({
        ...prev,
        active_groups: updated.filter((g: MonitoredGroup) => g.active).length,
      }));
    }
  }

  async function parseApiJson<T = Record<string, unknown>>(
    res: Response,
    fallbackContext: string
  ): Promise<T> {
    const raw = await res.text();
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('<')) {
      throw new Error(
        `O servidor retornou uma resposta inválida (${res.status}) ao ${fallbackContext}. Recarregue esta aba e tente novamente.`
      );
    }
    try {
      return JSON.parse(trimmed) as T;
    } catch {
      throw new Error(
        `Não foi possível ler a resposta JSON do servidor (${res.status}) ao ${fallbackContext}.`
      );
    }
  }

  const ingestScrapedBatches = useCallback(
    async (
      batches: Array<{
        group_name: string;
        group_url: string;
        posts: Array<{
          author_name?: string;
          author_url?: string | null;
          post_url?: string;
          raw_text: string;
          created_at?: number | null;
          published_at?: string | null;
        }>;
      }>,
      onChunkProgress?: (label: string) => void,
      sourceTag: 'local-agent' | 'extension' = 'extension'
    ): Promise<{ totalPosts: number; totalNew: number; leadsCreated: number }> => {
      let token = syncTokenRef.current;
      if (!token) {
        const metaRes = await fetch('/api/extension/meta', { cache: 'no-store' });
        if (metaRes.ok) {
          const metaData = await parseApiJson<{ token?: string }>(metaRes, 'validar token');
          token = String(metaData.token ?? '');
          syncTokenRef.current = token;
        }
      }

      let totalPosts = 0;
      let totalNew = 0;
      let leadsCreated = 0;
      const CHUNK_SIZE = 25;

      for (const batch of batches) {
        if (!Array.isArray(batch.posts) || batch.posts.length === 0) continue;
        const totalInGroup = batch.posts.length;

        for (let offset = 0; offset < totalInGroup; offset += CHUNK_SIZE) {
          const slice = batch.posts.slice(offset, offset + CHUNK_SIZE);
          const endIdx = Math.min(offset + slice.length, totalInGroup);
          onChunkProgress?.(
            `Classificando "${batch.group_name}" (${offset + 1}–${endIdx} de ${totalInGroup} posts) no Gemini AI...`
          );

          const res = await fetch('/api/extension/ingest', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Radar-Token': token,
            },
            body: JSON.stringify({
              source: sourceTag,
              group_name: batch.group_name,
              group_url: batch.group_url,
              posts: slice,
            }),
          });
          const data = await parseApiJson<{
            error?: string;
            posts_received?: number;
            posts_new?: number;
            leads_created?: number;
          }>(res, `classificar posts de ${batch.group_name}`);
          if (!res.ok) {
            throw new Error(data.error || `Erro ao classificar posts de ${batch.group_name}.`);
          }
          totalPosts += Number(data.posts_received ?? slice.length);
          totalNew += Number(data.posts_new ?? 0);
          leadsCreated += Number(data.leads_created ?? 0);
        }
      }

      if (user) {
        await drainExtensionInbox(user);
      } else {
        await fetchLocalMeta();
        await fetchLocalLeads();
      }

      return { totalPosts, totalNew, leadsCreated };
    },
    [user, drainExtensionInbox, fetchLocalMeta, fetchLocalLeads]
  );

  // Sync current active groups into the Chrome Extension storage & flush any queued captures
  useEffect(() => {
    if (!extensionReady || activeGroups.length === 0) return;
    window.postMessage(
      {
        source: 'radar-web',
        type: 'RADAR_SYNC_GROUPS',
        groups: activeGroups,
        syncToken: syncTokenRef.current,
      },
      window.location.origin
    );
  }, [extensionReady, activeGroups]);

  // Receive real extracted posts relayed from Chrome Extension popup or background alarm
  useEffect(() => {
    const onExtensionBatches = async (event: MessageEvent) => {
      if (event.source !== window || event.origin !== window.location.origin) return;
      const msg = event.data;
      if (!msg || msg.source !== 'radar-extension' || msg.type !== 'RADAR_INGEST_BATCHES') {
        return;
      }

      const relayId = msg.relayId;
      const batches = Array.isArray(msg.batches) ? msg.batches : [];
      try {
        const result = await ingestScrapedBatches(batches);
        const summary = `Extensão Chrome sincronizada: ${result.totalPosts} post(s) lido(s), ${result.totalNew} inédito(s) avaliado(s) pelo Gemini e ${result.leadsCreated} novo(s) lead(s) salvo(s).`;
        setScanNotice({ tone: 'info', text: summary });
        window.postMessage(
          {
            source: 'radar-web',
            type: 'RADAR_INGEST_RESULT',
            relayId,
            ok: true,
            leadsCreated: result.leadsCreated,
            message: summary,
          },
          window.location.origin
        );
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : 'Erro ao processar posts da extensão.';
        setScanNotice({ tone: 'error', text: errMsg });
        window.postMessage(
          {
            source: 'radar-web',
            type: 'RADAR_INGEST_RESULT',
            relayId,
            ok: false,
            error: errMsg,
          },
          window.location.origin
        );
      }
    };

    window.addEventListener('message', onExtensionBatches);
    return () => window.removeEventListener('message', onExtensionBatches);
  }, [ingestScrapedBatches]);

  type ScrapedGroupBatch = {
    group_name: string;
    group_url: string;
    posts: Array<{
      author_name?: string;
      author_url?: string | null;
      post_url?: string;
      raw_text: string;
      created_at?: number | null;
      published_at?: string | null;
    }>;
  };

  function triggerChromeExtensionSync(
    groupsToScan: MonitoredGroup[],
    callbacks?: {
      onProgress?: (text: string) => void;
      onGroupBatch?: (
        batch: ScrapedGroupBatch,
        meta: { groupIndex: number; totalGroups: number }
      ) => void;
    }
  ): Promise<{
    ok: boolean;
    cancelled?: boolean;
    batches?: ScrapedGroupBatch[];
    groupsScanned?: number;
    postsCollected?: number;
    message?: string;
    error?: string;
    timedOut?: boolean;
  }> {
    return new Promise((resolve) => {
      const requestId = `sync_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      let settled = false;
      let inactivityTimer = 0;

      const finish = (result: {
        ok: boolean;
        cancelled?: boolean;
        batches?: ScrapedGroupBatch[];
        groupsScanned?: number;
        postsCollected?: number;
        message?: string;
        error?: string;
        timedOut?: boolean;
      }) => {
        if (settled) return;
        settled = true;
        window.removeEventListener('message', onMessage);
        window.clearTimeout(inactivityTimer);
        resolve(result);
      };

      const resetInactivityWatchdog = () => {
        window.clearTimeout(inactivityTimer);
        // 45s without any progress/heartbeat/batch means the worker stopped or is on an older version
        inactivityTimer = window.setTimeout(() => {
          finish({
            ok: false,
            timedOut: true,
            error:
              'A Extensão do Chrome parou de responder. Baixe a versão atualizada em Configurações, atualize em chrome://extensions e recarregue esta aba.',
          });
        }, 45_000);
      };

      const onMessage = (event: MessageEvent) => {
        if (event.source !== window || event.origin !== window.location.origin) return;
        const msg = event.data;
        if (!msg || msg.source !== 'radar-extension' || msg.requestId !== requestId) {
          return;
        }

        if (msg.type === 'RADAR_SYNC_HEARTBEAT') {
          resetInactivityWatchdog();
          return;
        }

        if (msg.type === 'RADAR_SYNC_PROGRESS') {
          resetInactivityWatchdog();
          if (typeof msg.text === 'string' && msg.text.trim()) {
            callbacks?.onProgress?.(msg.text.trim());
          }
          return;
        }

        if (msg.type === 'RADAR_SYNC_BATCH' && msg.batch) {
          resetInactivityWatchdog();
          callbacks?.onGroupBatch?.(msg.batch as ScrapedGroupBatch, {
            groupIndex: Number(msg.groupIndex ?? 1),
            totalGroups: Number(msg.totalGroups ?? groupsToScan.length),
          });
          return;
        }

        if (msg.type === 'RADAR_SYNC_RESULT') {
          finish({
            ok: Boolean(msg.ok),
            cancelled: Boolean(msg.cancelled),
            batches: Array.isArray(msg.batches) ? msg.batches : [],
            groupsScanned: Number(msg.groupsScanned ?? 0),
            postsCollected: Number(msg.postsCollected ?? 0),
            message: msg.message || undefined,
            error: msg.error || undefined,
          });
        }
      };

      resetInactivityWatchdog();
      window.addEventListener('message', onMessage);
      window.postMessage(
        {
          source: 'radar-web',
          type: 'RADAR_TRIGGER_SYNC',
          requestId,
          groups: groupsToScan,
        },
        window.location.origin
      );
    });
  }

  function handleCancelScan() {
    if (!scanRunning) return;
    window.postMessage(
      {
        source: 'radar-web',
        type: 'RADAR_CANCEL_SYNC',
      },
      window.location.origin
    );
    setScanNotice({
      tone: 'info',
      text: 'Cancelamento solicitado — encerrando a varredura e preservando o que já foi coletado...',
    });
  }

  async function runExtensionScanFlow(activeOnly: MonitoredGroup[]): Promise<void> {
    setScanNotice({
      tone: 'info',
      text: `Iniciando varredura nos seus ${activeOnly.length} grupo(s)...`,
    });

    let streamedBatchesCount = 0;
    let totalPosts = 0;
    let totalNew = 0;
    let leadsCreated = 0;
    const ingestErrors: string[] = [];
    let ingestChain = Promise.resolve();

    const extResult = await triggerChromeExtensionSync(activeOnly, {
      onProgress: (text) => {
        setScanNotice({ tone: 'info', text });
      },
      onGroupBatch: (batch, meta) => {
        streamedBatchesCount += 1;
        ingestChain = ingestChain.then(async () => {
          const postCount = Array.isArray(batch.posts) ? batch.posts.length : 0;
          if (postCount === 0) return;
          setScanNotice({
            tone: 'info',
            text: `Grupo ${meta.groupIndex}/${meta.totalGroups} ("${batch.group_name}"): classificando ${postCount} post(s) no Gemini AI...`,
          });
          try {
            const res = await ingestScrapedBatches([batch], (chunkLabel) => {
              setScanNotice({
                tone: 'info',
                text: `Grupo ${meta.groupIndex}/${meta.totalGroups} — ${chunkLabel}`,
              });
            });
            totalPosts += res.totalPosts;
            totalNew += res.totalNew;
            leadsCreated += res.leadsCreated;
          } catch (err) {
            ingestErrors.push(
              err instanceof Error
                ? err.message
                : `Erro ao classificar posts de ${batch.group_name}.`
            );
          }
        });
      },
    });

    await ingestChain;

    if (!extResult.ok) {
      setScanNotice({
        tone: 'error',
        text: extResult.error || 'A Extensão do Chrome retornou um erro durante a varredura.',
        actionLabel:
          extResult.timedOut || !extensionVersion.startsWith('2.0')
            ? 'Abrir Configurações'
            : undefined,
        onAction:
          extResult.timedOut || !extensionVersion.startsWith('2.0')
            ? () => {
                setScanNotice(null);
                setActiveView('settings');
              }
            : undefined,
      });
      return;
    }

    const legacyBatches = extResult.batches ?? [];
    if (streamedBatchesCount === 0 && legacyBatches.length > 0) {
      setScanNotice({
        tone: 'info',
        text: `${extResult.postsCollected ?? 0} post(s) extraído(s) dos seus ${extResult.groupsScanned ?? activeOnly.length} grupo(s). Classificando com o Gemini AI...`,
      });
      const ingested = await ingestScrapedBatches(legacyBatches);
      totalPosts += ingested.totalPosts;
      totalNew += ingested.totalNew;
      leadsCreated += ingested.leadsCreated;
    }

    if (ingestErrors.length > 0 && totalPosts === 0) {
      setScanNotice({ tone: 'error', text: ingestErrors[0] });
      return;
    }

    if (totalPosts === 0) {
      setScanNotice({
        tone: 'info',
        text: extResult.cancelled
          ? 'Varredura cancelada antes de coletar novos posts.'
          : `Varredura concluída em ${extResult.groupsScanned ?? activeOnly.length} grupo(s), mas nenhum post legível foi encontrado no feed no momento.`,
      });
      return;
    }

    const partialNote = ingestErrors.length > 0 ? ` (aviso em 1 grupo: ${ingestErrors[0]})` : '';
    const prefix = extResult.cancelled ? 'Varredura cancelada — parcial:' : 'Concluído:';
    setScanNotice({
      tone: 'info',
      text: `${prefix} ${extResult.groupsScanned ?? activeOnly.length} grupo(s) varrido(s), ${totalPosts} post(s) lido(s), ${totalNew} inédito(s) avaliado(s) pelo Gemini e ${leadsCreated} novo(s) lead(s) qualificado(s).${partialNote}`,
    });
    setActiveView('leads');
    setStatusFilter('NOVO');
  }

  async function handleRunScan() {
    if (scanRunning) return;
    setScanRunning(true);
    setScanNotice(null);
    window.scrollTo({ top: 0, behavior: 'smooth' });

    try {
      const activeOnly = activeGroups.filter((g) => g.active);
      if (activeOnly.length === 0) {
        setScanNotice({
          tone: 'error',
          text: 'Ative pelo menos um grupo na aba Grupos antes de iniciar a varredura.',
          actionLabel: 'Ir para Grupos',
          onAction: () => {
            setScanNotice(null);
            setActiveView('groups');
          },
        });
        return;
      }

      // Mirror latest groups & Gemini criteria to server before scanning
      await fetch('/api/extension/sync-mirror', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          groups: activeGroups,
          settings: {
            geminiModel: activeSettings.geminiModel,
            minConfidence: activeSettings.minConfidence,
            priorityLocations: activeSettings.priorityLocations,
            searchCriteria: activeSettings.searchCriteria,
          },
        }),
      });

      if (extensionReady) {
        await runExtensionScanFlow(activeOnly);
        return;
      }

      setScanNotice({
        tone: 'error',
        text: 'Extensão do Chrome não detectada nesta aba. Baixe e instale a extensão em Configurações e recarregue esta página.',
        actionLabel: 'Abrir Configurações',
        onAction: () => {
          setScanNotice(null);
          setActiveView('settings');
        },
      });
    } catch (err) {
      const detail = err instanceof Error ? err.message : '';
      setScanNotice({
        tone: 'error',
        text: detail
          ? `Erro ao iniciar a varredura: ${detail}`
          : 'Não foi possível comunicar com o servidor. Recarregue a página e tente novamente.',
      });
    } finally {
      setScanRunning(false);
    }
  }

  const statusCounts: Record<StatusFilter, number> = {
    NOVO: activeStats.total_novos,
    CONTATADO: activeStats.total_contatados,
    DESCARTADO: activeStats.total_descartados,
    TODOS: activeStats.total_leads,
  };

  const hasActiveFilters =
    statusFilter !== 'NOVO' || intentFilter !== 'TODOS' || searchTerm.trim().length > 0;

  const userInitials = getUserInitials(user);
  const userDisplayTitle = user
    ? user.displayName?.trim() || user.email?.split('@')[0] || 'Conta Google'
    : 'Modo local';
  const userDisplaySub = user ? 'Sincronizado na nuvem' : 'Entrar com Google';

  const navConfig: Array<{
    key: ActiveView;
    label: string;
    icon: typeof ChartNoAxesColumn;
  }> = [
    { key: 'leads', label: 'Leads', icon: ChartNoAxesColumn },
    { key: 'groups', label: 'Grupos', icon: Users },
  ];

  function handleSelectView(view: ActiveView) {
    setActiveView(view);
    setMobileDrawerOpen(false);
  }

  function renderBrandIcon(sizeClass = 'w-6 h-6') {
    return (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={`${sizeClass} text-text-primary shrink-0`}
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="9" />
        <path d="M12 12 18 6" />
        <path d="M12 3a9 9 0 0 0-6.36 2.64" />
        <circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none" />
      </svg>
    );
  }

  function renderUserAvatar(sizeClass = 'w-8 h-8') {
    return (
      <span
        className={`${sizeClass} rounded-full inline-flex items-center justify-center overflow-hidden text-xs font-semibold shrink-0 select-none ${
          user
            ? 'bg-ink text-white'
            : 'bg-surface-subtle border border-border text-text-secondary'
        }`}
      >
        {user?.photoURL ? (
          <img
            src={user.photoURL}
            alt={userDisplayTitle}
            referrerPolicy="no-referrer"
            className="w-full h-full object-cover"
          />
        ) : userInitials ? (
          <span>{userInitials}</span>
        ) : (
          <UserIcon className="w-4 h-4" aria-hidden="true" />
        )}
      </span>
    );
  }

  return (
    <div className="min-h-screen flex bg-canvas text-text-primary">
      {/* Mobile Sidebar Drawer Backdrop */}
      {mobileDrawerOpen && (
        <div
          aria-hidden="true"
          onClick={() => setMobileDrawerOpen(false)}
          className="fixed inset-0 z-40 bg-ink/25 backdrop-blur-[1px] md:hidden"
        />
      )}

      {/* Mobile Sidebar Drawer */}
      <aside
        aria-label="Menu de navegação móvel"
        className={`fixed inset-y-0 left-0 z-50 w-[248px] bg-surface border-r border-border flex flex-col justify-between transition-transform duration-200 ease-out md:hidden ${
          mobileDrawerOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div>
          <div className="h-16 px-4 flex items-center justify-between border-b border-border">
            <button
              type="button"
              onClick={() => handleSelectView('leads')}
              className="inline-flex items-center gap-2.5 text-left cursor-pointer"
            >
              {renderBrandIcon('w-5 h-5')}
              <span className="text-[13.5px] font-bold leading-tight tracking-[-0.02em] text-text-primary">
                MatchScraper
              </span>
            </button>
            <button
              type="button"
              onClick={() => setMobileDrawerOpen(false)}
              aria-label="Recolher menu"
              className="w-9 h-9 rounded-lg inline-flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-surface-hover transition-colors cursor-pointer"
            >
              <PanelLeft className="w-[18px] h-[18px]" aria-hidden="true" />
            </button>
          </div>

          <nav aria-label="Navegação principal móvel" className="p-3 space-y-1">
            {navConfig.map(({ key, label, icon: Icon }) => {
              const isActive = activeView === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => handleSelectView(key)}
                  aria-current={isActive ? 'page' : undefined}
                  className={`relative w-full flex items-center gap-3 px-3 min-h-[42px] rounded-[9px] text-[13.5px] transition-colors cursor-pointer ${
                    isActive
                      ? 'bg-surface-subtle text-text-primary font-semibold'
                      : 'text-text-secondary font-medium hover:bg-surface-hover hover:text-text-primary'
                  }`}
                >
                  {isActive && (
                    <span
                      aria-hidden="true"
                      className="absolute left-0 top-1/2 -translate-y-1/2 w-[3px] h-5 rounded-r-full bg-ink"
                    />
                  )}
                  <Icon className="w-[18px] h-[18px] shrink-0" aria-hidden="true" />
                  <span className="truncate">{label}</span>
                  {key === 'leads' && activeStats.total_novos > 0 && (
                    <span className="ml-auto font-mono tabular-nums text-[11px] font-semibold px-1.5 py-0.5 rounded-full bg-surface text-text-primary border border-border leading-none">
                      {activeStats.total_novos}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Mobile Bottom Profile + Settings Gear */}
        <div className="p-3 border-t border-border">
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => handleSelectView('settings')}
              className="flex items-center gap-2.5 min-w-0 flex-1 px-1.5 py-1.5 rounded-[9px] hover:bg-surface-hover text-left transition-colors cursor-pointer"
            >
              {renderUserAvatar('w-8 h-8')}
              <span className="min-w-0 flex-1">
                <span className="block text-[13px] font-semibold text-text-primary truncate leading-tight">
                  {authReady ? userDisplayTitle : 'Verificando...'}
                </span>
                <span className="block text-[11px] text-text-secondary truncate mt-0.5">
                  {authReady ? userDisplaySub : ''}
                </span>
              </span>
            </button>

            <button
              type="button"
              onClick={() => handleSelectView('settings')}
              aria-label="Configurações"
              aria-current={activeView === 'settings' ? 'page' : undefined}
              title="Configurações"
              className={`w-9 h-9 rounded-[9px] inline-flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
                activeView === 'settings'
                  ? 'bg-surface-subtle text-text-primary'
                  : 'text-text-secondary hover:text-text-primary hover:bg-surface-hover'
              }`}
            >
              <Settings className="w-[18px] h-[18px]" aria-hidden="true" />
            </button>
          </div>
        </div>
      </aside>

      {/* Desktop & Tablet Collapsible Sidebar */}
      <aside
        aria-label="Navegação lateral"
        className={`hidden md:flex flex-col justify-between sticky top-0 h-screen bg-surface border-r border-border shrink-0 transition-[width] duration-200 ease-out z-30 ${
          sidebarCollapsed ? 'w-[68px]' : 'w-[216px]'
        }`}
      >
        <div>
          {/* Top Brand + Collapse/Expand Toggle (Gemini/ChatGPT-style hover-swap when collapsed) */}
          <div
            className={`h-14 px-3 flex items-center ${
              sidebarCollapsed ? 'justify-center' : 'justify-between gap-2'
            }`}
          >
            {sidebarCollapsed ? (
              <button
                type="button"
                onClick={() => setSidebarCollapsed(false)}
                aria-label="Expandir menu"
                title="Expandir menu"
                className="group relative w-10 h-10 rounded-[9px] inline-flex items-center justify-center hover:bg-surface-hover transition-colors cursor-pointer"
              >
                <span className="inline-flex items-center justify-center transition-all duration-150 opacity-100 scale-100 group-hover:opacity-0 group-hover:scale-90 group-focus-visible:opacity-0 group-focus-visible:scale-90">
                  {renderBrandIcon('w-5 h-5')}
                </span>
                <span className="absolute inset-0 inline-flex items-center justify-center text-text-primary transition-all duration-150 opacity-0 scale-90 group-hover:opacity-100 group-hover:scale-100 group-focus-visible:opacity-100 group-focus-visible:scale-100">
                  <PanelLeft className="w-[18px] h-[18px]" aria-hidden="true" />
                </span>
                <span
                  role="tooltip"
                  className="pointer-events-none opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity duration-150 absolute left-full ml-2.5 px-2.5 py-1.5 rounded-lg bg-ink text-white text-xs font-medium whitespace-nowrap shadow-md z-50"
                >
                  Expandir menu
                </span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => handleSelectView('leads')}
                  title="MatchScraper"
                  className="inline-flex items-center gap-2.5 px-1 py-1 text-left cursor-pointer min-w-0 rounded-lg hover:bg-surface-hover/70 transition-colors"
                >
                  {renderBrandIcon('w-5 h-5')}
                  <span className="text-[14px] font-bold tracking-[-0.02em] text-text-primary truncate">
                    MatchScraper
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setSidebarCollapsed(true)}
                  aria-label="Recolher menu"
                  title="Recolher menu"
                  className="w-8 h-8 rounded-[8px] inline-flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-surface-hover transition-colors shrink-0 cursor-pointer"
                >
                  <PanelLeft className="w-[18px] h-[18px]" aria-hidden="true" />
                </button>
              </>
            )}
          </div>

          {/* Primary Navigation items (Leads & Grupos) */}
          <nav
            aria-label="Navegação principal"
            className={`mt-2 space-y-1 ${sidebarCollapsed ? 'px-2' : 'px-3'}`}
          >
            {navConfig.map(({ key, label, icon: Icon }) => {
              const isActive = activeView === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => handleSelectView(key)}
                  aria-current={isActive ? 'page' : undefined}
                  aria-label={label}
                  title={sidebarCollapsed ? label : undefined}
                  className={`group relative w-full flex items-center min-h-[40px] rounded-[9px] text-[13.5px] transition-colors cursor-pointer ${
                    sidebarCollapsed ? 'justify-center px-0' : 'gap-2.5 px-3'
                  } ${
                    isActive
                      ? 'bg-surface-subtle text-text-primary font-semibold'
                      : 'text-text-secondary font-medium hover:bg-surface-hover hover:text-text-primary'
                  }`}
                >
                  {isActive && (
                    <span
                      aria-hidden="true"
                      className="absolute left-0 top-1/2 -translate-y-1/2 w-[3px] h-5 rounded-r-full bg-ink"
                    />
                  )}
                  <Icon
                    className={`w-[18px] h-[18px] shrink-0 ${
                      isActive ? 'text-text-primary' : 'text-text-secondary group-hover:text-text-primary'
                    }`}
                    aria-hidden="true"
                  />
                  {!sidebarCollapsed && <span className="truncate">{label}</span>}
                  {!sidebarCollapsed && key === 'leads' && activeStats.total_novos > 0 && (
                    <span className="ml-auto font-mono tabular-nums text-[11px] font-semibold px-1.5 py-0.5 rounded-full bg-surface text-text-primary border border-border leading-none">
                      {activeStats.total_novos}
                    </span>
                  )}

                  {/* Collapsed hover tooltip */}
                  {sidebarCollapsed && (
                    <span
                      role="tooltip"
                      className="pointer-events-none opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity duration-150 absolute left-full ml-2.5 px-2.5 py-1.5 rounded-lg bg-ink text-white text-xs font-medium whitespace-nowrap shadow-md z-50"
                    >
                      {label}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Bottom Profile + Compact Settings Gear */}
        <div className={`border-t border-border/80 ${sidebarCollapsed ? 'p-2' : 'p-3'}`}>
          {sidebarCollapsed ? (
            <div className="flex flex-col items-center gap-2">
              <button
                type="button"
                onClick={() => handleSelectView('settings')}
                aria-label="Configurações"
                aria-current={activeView === 'settings' ? 'page' : undefined}
                title="Configurações"
                className={`group relative w-10 h-10 rounded-[9px] inline-flex items-center justify-center transition-colors cursor-pointer ${
                  activeView === 'settings'
                    ? 'bg-surface-subtle text-text-primary'
                    : 'text-text-secondary hover:text-text-primary hover:bg-surface-hover'
                }`}
              >
                {activeView === 'settings' && (
                  <span
                    aria-hidden="true"
                    className="absolute left-0 top-1/2 -translate-y-1/2 w-[3px] h-5 rounded-r-full bg-ink"
                  />
                )}
                <Settings className="w-[18px] h-[18px]" aria-hidden="true" />
                <span
                  role="tooltip"
                  className="pointer-events-none opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity duration-150 absolute left-full ml-2.5 px-2.5 py-1.5 rounded-lg bg-ink text-white text-xs font-medium whitespace-nowrap shadow-md z-50"
                >
                  Configurações
                </span>
              </button>

              <button
                type="button"
                onClick={() => handleSelectView('settings')}
                aria-label={user ? `Conta conectada: ${user.email}` : 'Entrar com Google'}
                title={user ? user.email || userDisplayTitle : 'Entrar com Google'}
                className="group relative rounded-full hover:opacity-90 transition-opacity cursor-pointer"
              >
                {renderUserAvatar('w-8 h-8')}
                <span
                  role="tooltip"
                  className="pointer-events-none opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity duration-150 absolute left-full ml-2.5 px-2.5 py-1.5 rounded-lg bg-ink text-white text-xs font-medium whitespace-nowrap shadow-md z-50"
                >
                  {user ? user.email || userDisplayTitle : 'Entrar com Google'}
                </span>
              </button>
            </div>
          ) : (
            <div className="flex items-center justify-between gap-1.5">
              <button
                type="button"
                onClick={() => handleSelectView('settings')}
                title={user ? user.email || userDisplayTitle : 'Abrir conta e configurações'}
                className="flex items-center gap-2.5 min-w-0 flex-1 px-1.5 py-1.5 -ml-1.5 rounded-[9px] hover:bg-surface-hover text-left transition-colors cursor-pointer"
              >
                {renderUserAvatar('w-8 h-8')}
                <span className="min-w-0 flex-1">
                  <span className="block text-[13px] font-semibold text-text-primary truncate leading-tight">
                    {authReady ? userDisplayTitle : 'Verificando...'}
                  </span>
                  <span className="block text-[11px] text-text-secondary truncate mt-0.5">
                    {authReady ? userDisplaySub : ''}
                  </span>
                </span>
              </button>

              <button
                type="button"
                onClick={() => handleSelectView('settings')}
                aria-label="Configurações"
                aria-current={activeView === 'settings' ? 'page' : undefined}
                title="Configurações"
                className={`relative w-8 h-8 rounded-[8px] inline-flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
                  activeView === 'settings'
                    ? 'bg-surface-subtle text-text-primary'
                    : 'text-text-secondary hover:text-text-primary hover:bg-surface-hover'
                }`}
              >
                <Settings className="w-[17px] h-[17px]" aria-hidden="true" />
              </button>
            </div>
          )}
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Compact Content Area Top Bar */}
        <header className="h-14 sm:h-16 px-4 sm:px-8 flex items-center justify-between gap-3 shrink-0">
          {/* Mobile menu trigger + brand */}
          <div className="flex items-center gap-2.5 md:hidden min-w-0">
            <button
              type="button"
              onClick={() => setMobileDrawerOpen(true)}
              aria-label="Abrir menu"
              className="w-10 h-10 -ml-1.5 rounded-[9px] inline-flex items-center justify-center text-text-primary hover:bg-surface transition-colors cursor-pointer"
            >
              <Menu className="w-5 h-5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => handleSelectView('leads')}
              className="inline-flex items-center gap-2 min-w-0 cursor-pointer"
            >
              {renderBrandIcon('w-5 h-5')}
              <span className="text-sm font-bold tracking-[-0.02em] text-text-primary truncate">
                MatchScraper
              </span>
            </button>
          </div>

          {/* Right status & scan action cluster */}
          <div className="ml-auto flex items-center gap-2.5 sm:gap-3">
            {/* Extension status pill */}
            <button
              type="button"
              onClick={() => handleSelectView('settings')}
              title={
                extensionReady
                  ? 'Extensão do Chrome conectada — abrir Configurações'
                  : 'Extensão não detectada nesta aba — abrir Configurações'
              }
              className={`inline-flex items-center gap-2 px-3 min-h-[34px] rounded-full border text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                extensionReady
                  ? 'bg-success-soft border-success-border/70 text-success-text hover:bg-success-hover'
                  : 'bg-surface border-border text-text-secondary hover:bg-surface-hover hover:text-text-primary'
              }`}
            >
              <span
                aria-hidden="true"
                className={`w-2 h-2 rounded-full shrink-0 ${
                  extensionReady ? 'bg-success' : 'bg-text-aux'
                }`}
              />
              <span>
                {extensionReady ? 'Extensão ativa' : 'Extensão inativa'}
              </span>
            </button>

            {/* Global Scan CTA only when Leads has items (avoids duplicate CTA with empty state or Settings card) */}
            {activeView === 'leads' && displayedLeads.length > 0 && (
              <button
                type="button"
                disabled={scanRunning}
                onClick={() => void handleRunScan()}
                aria-label="Rodar Varredura Agora"
                className="inline-flex items-center justify-center gap-2 px-3.5 min-h-[38px] rounded-[9px] bg-ink hover:bg-ink-hover active:bg-ink-active text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 disabled:opacity-60 cursor-pointer"
              >
                {scanRunning ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" />
                ) : (
                  <RefreshCw className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                )}
                <span className="hidden sm:inline">
                  {scanRunning ? 'Varrendo...' : 'Rodar Varredura Agora'}
                </span>
                <span className="sm:hidden">{scanRunning ? 'Varrendo...' : 'Varrer'}</span>
              </button>
            )}
          </div>
        </header>

        {/* Main View Canvas */}
        <main className="flex-1 w-full max-w-[1280px] px-4 sm:px-8 pb-10 pt-2">
          {/* Checkpoint alert if detected */}
          {activeLastScan && activeLastScan.checkpoint_alert === 1 && (
            <div
              role="alert"
              className="mb-6 px-4 py-3.5 rounded-2xl border border-danger-border border-l-[3px] border-l-danger bg-danger-soft text-sm text-danger flex items-start gap-3"
            >
              <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" aria-hidden="true" />
              <div className="min-w-0">
                <p className="font-semibold">Alerta de Checkpoint do Facebook</p>
                <p className="mt-0.5 break-words">{activeLastScan.message}</p>
              </div>
            </div>
          )}

          {/* Transient scan notice */}
          {scanNotice && (
            <div
              role={scanNotice.tone === 'error' ? 'alert' : 'status'}
              className={`animate-radar-enter mb-6 px-4 py-3.5 rounded-2xl border text-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                scanNotice.tone === 'error'
                  ? 'border-danger-border bg-danger-soft text-danger'
                  : 'border-border bg-surface text-text-primary shadow-[0_2px_8px_rgba(16,24,40,0.04)]'
              }`}
            >
              <div className="flex items-start sm:items-center gap-2.5 min-w-0">
                {scanRunning ? (
                  <Loader2
                    className="w-4 h-4 text-text-primary animate-spin shrink-0 mt-0.5 sm:mt-0"
                    aria-hidden="true"
                  />
                ) : scanNotice.tone === 'error' ? (
                  <AlertTriangle
                    className="w-4 h-4 text-danger shrink-0 mt-0.5 sm:mt-0"
                    aria-hidden="true"
                  />
                ) : (
                  <CheckCircle2
                    className="w-4 h-4 text-success shrink-0 mt-0.5 sm:mt-0"
                    aria-hidden="true"
                  />
                )}
                <span className="break-words">{scanNotice.text}</span>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {scanRunning && (
                  <button
                    type="button"
                    onClick={handleCancelScan}
                    className="inline-flex items-center justify-center px-3 min-h-[38px] rounded-[9px] border border-danger-border bg-danger-soft hover:bg-danger/10 text-danger text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
                  >
                    Cancelar varredura
                  </button>
                )}
                {scanNotice.externalHref && scanNotice.externalLabel && (
                  <a
                    href={scanNotice.externalHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center justify-center px-3 min-h-[38px] rounded-[9px] bg-ink hover:bg-ink-hover text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
                  >
                    {scanNotice.externalLabel}
                  </a>
                )}
                {scanNotice.actionLabel && scanNotice.onAction && (
                  <button
                    type="button"
                    onClick={scanNotice.onAction}
                    className="inline-flex items-center justify-center px-3 min-h-[38px] rounded-[9px] bg-ink hover:bg-ink-hover text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
                  >
                    {scanNotice.actionLabel}
                  </button>
                )}
                {!scanRunning && (
                  <button
                    type="button"
                    onClick={() => setScanNotice(null)}
                    aria-label="Fechar aviso"
                    className="inline-flex items-center justify-center gap-1 px-2.5 min-h-[38px] rounded-[9px] text-xs font-semibold opacity-80 hover:opacity-100 hover:bg-black/5 transition-colors shrink-0 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Fechar</span>
                  </button>
                )}
              </div>
            </div>
          )}

          {/* VIEW 1: Leads / Fila de Demanda */}
          {activeView === 'leads' && (
            <div className="space-y-6 animate-radar-enter">
              {/* Page Title & Last Update */}
              <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2.5">
                    <ChartNoAxesColumn
                      className="w-5 h-5 text-text-primary shrink-0"
                      aria-hidden="true"
                    />
                    <h1 className="text-[24px] sm:text-[26px] font-bold tracking-[-0.025em] text-text-primary leading-tight">
                      Fila de Demanda
                    </h1>
                  </div>
                  <p className="text-[13.5px] text-text-secondary mt-1">
                    Acompanhe e gerencie os leads qualificados pela IA
                    {searchCriteria.nicheName ? (
                      <>
                        {' '}
                        ·{' '}
                        <span className="font-medium text-text-primary">
                          {searchCriteria.nicheName}
                        </span>
                      </>
                    ) : null}
                  </p>
                </div>

                <div className="inline-flex items-center gap-2 text-xs text-text-secondary shrink-0">
                  <span className="font-mono tabular-nums whitespace-nowrap">
                    {activeLastScan
                      ? `Última atualização: ${formatCapturedTimestamp(activeLastScan.finished_at ?? activeLastScan.started_at)}`
                      : 'Nenhuma varredura realizada ainda'}
                  </span>
                  <button
                    type="button"
                    disabled={scanRunning}
                    onClick={() => void handleRunScan()}
                    aria-label="Atualizar varredura"
                    title="Rodar Varredura Agora"
                    className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-surface transition-colors disabled:opacity-50 cursor-pointer"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${scanRunning ? 'animate-spin' : ''}`}
                      aria-hidden="true"
                    />
                  </button>
                </div>
              </div>

              {/* 4 Individual KPI Cards */}
              <section
                aria-label="Resumo operacional"
                className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4"
              >
                <button
                  type="button"
                  onClick={() => setStatusFilter('NOVO')}
                  className="bg-surface border border-border hover:border-border-strong rounded-2xl p-5 text-left shadow-[0_2px_8px_rgba(16,24,40,0.04)] transition-colors cursor-pointer flex flex-col justify-between"
                >
                  <Users className="w-[18px] h-[18px] text-text-primary/80" aria-hidden="true" />
                  <div className="mt-3.5">
                    <span
                      data-testid="stat-novos-hoje"
                      className="block text-[26px] leading-none font-bold font-mono tabular-nums tracking-[-0.02em] text-text-primary"
                    >
                      {activeStats.novos_hoje}
                    </span>
                    <span className="block text-[13px] font-medium text-text-secondary mt-1.5">
                      Leads novos hoje
                    </span>
                    <span className="block text-[11.5px] text-text-aux mt-1">
                      Capturados hoje
                    </span>
                  </div>
                </button>

                <button
                  type="button"
                  aria-pressed={statusFilter === 'NOVO'}
                  onClick={() => setStatusFilter('NOVO')}
                  className={`bg-surface rounded-2xl p-5 text-left shadow-[0_2px_8px_rgba(16,24,40,0.04)] transition-colors cursor-pointer flex flex-col justify-between border ${
                    statusFilter === 'NOVO'
                      ? 'border-border-strong'
                      : 'border-border hover:border-border-strong'
                  }`}
                >
                  <Clock className="w-[18px] h-[18px] text-text-primary/80" aria-hidden="true" />
                  <div className="mt-3.5">
                    <span
                      data-testid="stat-total-novos"
                      className="block text-[26px] leading-none font-bold font-mono tabular-nums tracking-[-0.02em] text-text-primary"
                    >
                      {activeStats.total_novos}
                    </span>
                    <span className="block text-[13px] font-medium text-text-secondary mt-1.5">
                      Fila em aberto
                    </span>
                    <span className="block text-[11.5px] text-text-aux mt-1">
                      Aguardando abordagem
                    </span>
                  </div>
                </button>

                <button
                  type="button"
                  aria-pressed={statusFilter === 'CONTATADO'}
                  onClick={() => setStatusFilter('CONTATADO')}
                  className={`bg-surface rounded-2xl p-5 text-left shadow-[0_2px_8px_rgba(16,24,40,0.04)] transition-colors cursor-pointer flex flex-col justify-between border ${
                    statusFilter === 'CONTATADO'
                      ? 'border-border-strong'
                      : 'border-border hover:border-border-strong'
                  }`}
                >
                  <Check className="w-[18px] h-[18px] text-text-primary/80" aria-hidden="true" />
                  <div className="mt-3.5">
                    <span
                      data-testid="stat-total-contatados"
                      className="block text-[26px] leading-none font-bold font-mono tabular-nums tracking-[-0.02em] text-text-primary"
                    >
                      {activeStats.total_contatados}
                    </span>
                    <span className="block text-[13px] font-medium text-text-secondary mt-1.5">
                      Total contatados
                    </span>
                    <span className="block text-[11.5px] text-success-text mt-1">
                      Atendimentos iniciados
                    </span>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => handleSelectView('groups')}
                  className="bg-surface border border-border hover:border-border-strong rounded-2xl p-5 text-left shadow-[0_2px_8px_rgba(16,24,40,0.04)] transition-colors cursor-pointer flex flex-col justify-between"
                >
                  <Users className="w-[18px] h-[18px] text-text-primary/80" aria-hidden="true" />
                  <div className="mt-3.5">
                    <span className="block text-[26px] leading-none font-bold font-mono tabular-nums tracking-[-0.02em] text-text-primary">
                      {activeStats.active_groups}
                    </span>
                    <span className="block text-[13px] font-medium text-text-secondary mt-1.5">
                      Grupos ativos
                    </span>
                    <span className="block text-[11.5px] font-mono tabular-nums text-text-secondary mt-1">
                      {activeStats.total_posts_vistos} posts analisados
                    </span>
                  </div>
                </button>
              </section>

              {/* Horizontal Filter & Search Bar */}
              <section aria-label="Filtros de leads" className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  {/* Status Filter Pills */}
                  <div
                    role="tablist"
                    aria-label="Filtrar por status"
                    className="flex flex-wrap sm:flex-nowrap items-center gap-1.5 shrink-0"
                  >
                    {STATUS_TABS.map((tab) => {
                      const active = statusFilter === tab.value;
                      const count = statusCounts[tab.value];
                      return (
                        <button
                          key={tab.value}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          onClick={() => setStatusFilter(tab.value)}
                          className={`inline-flex items-center gap-1.5 px-2.5 min-h-[38px] rounded-full text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                            active
                              ? 'bg-ink text-white'
                              : 'bg-surface-subtle text-text-primary hover:bg-border/80'
                          }`}
                        >
                          <span>{tab.label}</span>
                          <span
                            className={`font-mono tabular-nums text-[11px] px-1.5 py-0.5 rounded-full leading-none ${
                              active
                                ? 'bg-white/15 text-white'
                                : 'bg-surface/80 text-text-secondary'
                            }`}
                          >
                            {count}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {/* Compact Intent, Sort, and Search */}
                  <div className="flex flex-wrap items-center gap-2 flex-1 justify-start xl:justify-end min-w-0">
                    <div
                      role="group"
                      aria-label="Filtrar por intenção"
                      className="inline-flex items-center rounded-[9px] border border-border-strong bg-surface overflow-hidden divide-x divide-border shrink-0"
                    >
                      {intentTabs.map((tab) => {
                        const active = intentFilter === tab.value;
                        return (
                          <button
                            key={tab.value}
                            type="button"
                            aria-pressed={active}
                            onClick={() => setIntentFilter(tab.value)}
                            className={`px-2.5 min-h-[38px] text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                              active
                                ? 'bg-ink text-white font-semibold'
                                : 'bg-surface text-text-secondary hover:bg-surface-hover hover:text-text-primary'
                            }`}
                          >
                            {tab.label}
                          </button>
                        );
                      })}
                    </div>

                    <button
                      type="button"
                      data-testid="sort-order-toggle"
                      title="Ordenar pela data de publicação do post no Facebook"
                      onClick={() =>
                        setSortOrder((prev) => (prev === 'newest' ? 'oldest' : 'newest'))
                      }
                      aria-label={
                        sortOrder === 'newest'
                          ? 'Ordenado pelas postagens mais recentes. Clique para ordenar pelas mais antigas.'
                          : 'Ordenado pelas postagens mais antigas. Clique para ordenar pelas mais recentes.'
                      }
                      className="inline-flex items-center gap-1.5 px-2.5 min-h-[38px] rounded-[9px] border border-border-strong bg-surface hover:bg-surface-hover text-xs font-medium text-text-primary transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      {sortOrder === 'newest' ? (
                        <ArrowDownWideNarrow
                          className="w-3.5 h-3.5 text-text-secondary shrink-0"
                          aria-hidden="true"
                        />
                      ) : (
                        <ArrowUpNarrowWide
                          className="w-3.5 h-3.5 text-text-secondary shrink-0"
                          aria-hidden="true"
                        />
                      )}
                      <span>
                        {sortOrder === 'newest'
                          ? 'Post mais recente'
                          : 'Post mais antigo'}
                      </span>
                    </button>

                    {/* Search input */}
                    <div className="relative w-full sm:w-[200px] shrink-0">
                      <Search
                        className="w-4 h-4 text-text-aux absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                        aria-hidden="true"
                      />
                      <label htmlFor="lead-search-input" className="sr-only">
                        Buscar por bairro, imóvel, autor ou grupo
                      </label>
                      <input
                        id="lead-search-input"
                        type="search"
                        value={searchTerm}
                        onChange={(e) => setSearchTerm(e.target.value)}
                        placeholder="Buscar bairro, item ou autor..."
                        className="w-full h-[38px] pl-9 pr-9 rounded-[9px] border border-border-strong bg-surface hover:border-text-aux text-[13px] text-text-primary placeholder:text-text-aux transition-colors"
                      />
                      {searchTerm && (
                        <button
                          type="button"
                          onClick={() => setSearchTerm('')}
                          aria-label="Limpar busca"
                          className="absolute inset-y-0 right-0 w-9 rounded-r-[9px] inline-flex items-center justify-center text-text-secondary hover:text-text-primary transition-colors cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {!loadingLeads && (intentFilter !== 'TODOS' || searchTerm.trim().length > 0) && (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-text-secondary">
                    <span className="font-mono tabular-nums">
                      {displayedLeads.length}{' '}
                      {displayedLeads.length === 1 ? 'lead encontrado' : 'leads encontrados'} com os
                      filtros atuais
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setIntentFilter('TODOS');
                        setSearchTerm('');
                      }}
                      className="font-semibold text-text-primary hover:underline cursor-pointer"
                    >
                      Limpar filtros
                    </button>
                  </div>
                )}
              </section>

              {/* Lead Feed / Loading / Empty State */}
              {loadingLeads ? (
                <div className="space-y-4" aria-busy="true" aria-label="Carregando leads">
                  {[1, 2, 3].map((n) => (
                    <div
                      key={n}
                      className="bg-surface border border-border rounded-2xl p-5 sm:p-6 animate-pulse space-y-4 shadow-[0_2px_8px_rgba(16,24,40,0.04)]"
                    >
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2">
                          <div className="h-5 w-16 bg-surface-subtle rounded-full" />
                          <div className="h-5 w-28 bg-surface-subtle rounded-full" />
                        </div>
                        <div className="h-4 w-40 bg-surface-subtle rounded" />
                      </div>
                      <div className="space-y-2">
                        <div className="flex items-center gap-2.5">
                          <div className="w-7 h-7 rounded-full bg-surface-subtle" />
                          <div className="h-4 w-36 bg-surface-subtle rounded" />
                        </div>
                        <div className="h-5 w-4/5 bg-surface-subtle rounded" />
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 py-3.5 border-y border-border">
                        <div className="h-9 bg-surface-inset rounded-lg" />
                        <div className="h-9 bg-surface-inset rounded-lg" />
                        <div className="h-9 bg-surface-inset rounded-lg" />
                      </div>
                      <div className="h-14 bg-surface-inset rounded-xl" />
                    </div>
                  ))}
                </div>
              ) : displayedLeads.length === 0 ? (
                <div className="bg-surface border border-border rounded-2xl px-6 py-16 text-center shadow-[0_2px_8px_rgba(16,24,40,0.04)]">
                  <div className="w-12 h-12 rounded-full bg-surface-subtle inline-flex items-center justify-center text-text-secondary mx-auto mb-4">
                    {hasActiveFilters ? (
                      <Search className="w-5 h-5" aria-hidden="true" />
                    ) : (
                      <Target className="w-5 h-5" aria-hidden="true" />
                    )}
                  </div>
                  <h2 className="text-[16px] font-semibold text-text-primary">
                    {hasActiveFilters
                      ? 'Nenhum lead corresponde aos filtros'
                      : 'Nenhum lead na fila ainda'}
                  </h2>
                  <p className="text-[13.5px] text-text-secondary max-w-md mx-auto mt-1.5 leading-relaxed">
                    {hasActiveFilters
                      ? 'Ajuste o status, a intenção ou o termo de busca para visualizar outros registros.'
                      : `Clique em "Rodar Varredura Agora" para buscar compradores nos seus ${activeStats.active_groups} grupo(s) ativo(s).`}
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-2.5 mt-6">
                    {hasActiveFilters && (
                      <button
                        type="button"
                        onClick={() => {
                          setStatusFilter('TODOS');
                          setIntentFilter('TODOS');
                          setSearchTerm('');
                        }}
                        className="inline-flex items-center justify-center px-4 min-h-[40px] rounded-[9px] border border-border-strong bg-surface hover:bg-surface-hover text-xs font-semibold text-text-primary transition-colors cursor-pointer"
                      >
                        Limpar filtros
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={scanRunning}
                      onClick={() => void handleRunScan()}
                      aria-label="Rodar Varredura Agora"
                      className="inline-flex items-center justify-center gap-2 px-5 min-h-[40px] rounded-[9px] bg-ink hover:bg-ink-hover active:bg-ink-active text-xs font-semibold text-white transition-colors cursor-pointer disabled:opacity-60"
                    >
                      {scanRunning ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" />
                      ) : (
                        <RefreshCw className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      )}
                      <span>{scanRunning ? 'Varrendo...' : 'Rodar Varredura Agora'}</span>
                    </button>

                    {!extensionReady && (
                      <button
                        type="button"
                        onClick={() => handleSelectView('settings')}
                        className="inline-flex items-center justify-center gap-1.5 px-4 min-h-[40px] rounded-[9px] border border-border-strong bg-surface hover:bg-surface-hover text-xs font-semibold text-text-primary transition-colors cursor-pointer"
                      >
                        <Puzzle className="w-3.5 h-3.5 text-text-secondary shrink-0" aria-hidden="true" />
                        <span>Configurar Extensão</span>
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  {statusFilter === 'DESCARTADO' && (
                    <div
                      data-testid="discarded-bulk-bar"
                      className="bg-surface border border-border rounded-2xl px-4 sm:px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-[0_2px_8px_rgba(16,24,40,0.04)]"
                    >
                      <div className="flex flex-wrap items-center gap-3">
                        <label className="inline-flex items-center gap-2.5 text-xs font-semibold text-text-primary cursor-pointer select-none">
                          <input
                            type="checkbox"
                            data-testid="select-all-discarded-checkbox"
                            checked={
                              displayedLeads.length > 0 &&
                              selectedDiscardedIds.size === displayedLeads.length
                            }
                            onChange={handleToggleSelectAllDiscarded}
                            className="w-4 h-4 rounded border-border-strong accent-ink cursor-pointer"
                          />
                          <span>Selecionar todos ({displayedLeads.length})</span>
                        </label>
                        {selectedDiscardedIds.size > 0 && (
                          <span className="text-xs font-mono tabular-nums text-text-secondary">
                            {selectedDiscardedIds.size}{' '}
                            {selectedDiscardedIds.size === 1 ? 'selecionado' : 'selecionados'}
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {confirmBulkDelete === 'selected' ? (
                          <>
                            <button
                              type="button"
                              disabled={deletingDiscarded}
                              data-testid="confirm-delete-selected-btn"
                              onClick={() => void handleDeleteSelectedDiscarded()}
                              className="inline-flex items-center justify-center gap-1.5 px-3.5 min-h-[38px] rounded-[9px] bg-danger hover:bg-danger/90 text-white text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50"
                            >
                              {deletingDiscarded ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" />
                              ) : (
                                <Trash2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                              )}
                              <span>Confirmar exclusão ({selectedDiscardedIds.size})</span>
                            </button>
                            <button
                              type="button"
                              disabled={deletingDiscarded}
                              onClick={() => setConfirmBulkDelete(null)}
                              className="inline-flex items-center justify-center px-3 min-h-[38px] rounded-[9px] border border-border-strong bg-surface hover:bg-surface-hover text-text-secondary text-xs font-semibold transition-colors cursor-pointer"
                            >
                              Cancelar
                            </button>
                          </>
                        ) : confirmBulkDelete === 'all' ? (
                          <>
                            <button
                              type="button"
                              disabled={deletingDiscarded}
                              data-testid="confirm-delete-all-discarded-btn"
                              onClick={() => void handleDeleteAllDiscarded()}
                              className="inline-flex items-center justify-center gap-1.5 px-3.5 min-h-[38px] rounded-[9px] bg-danger hover:bg-danger/90 text-white text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50"
                            >
                              {deletingDiscarded ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" />
                              ) : (
                                <Trash2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                              )}
                              <span>
                                Confirmar excluir todos ({activeStats.total_descartados})
                              </span>
                            </button>
                            <button
                              type="button"
                              disabled={deletingDiscarded}
                              onClick={() => setConfirmBulkDelete(null)}
                              className="inline-flex items-center justify-center px-3 min-h-[38px] rounded-[9px] border border-border-strong bg-surface hover:bg-surface-hover text-text-secondary text-xs font-semibold transition-colors cursor-pointer"
                            >
                              Cancelar
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              data-testid="delete-selected-discarded-btn"
                              disabled={selectedDiscardedIds.size === 0 || deletingDiscarded}
                              onClick={() => setConfirmBulkDelete('selected')}
                              className="inline-flex items-center justify-center gap-1.5 px-3.5 min-h-[38px] rounded-[9px] border border-border-strong bg-surface hover:bg-danger-soft hover:border-danger-border hover:text-danger text-text-primary text-xs font-semibold transition-colors whitespace-nowrap disabled:opacity-45 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                              <span>Excluir selecionados ({selectedDiscardedIds.size})</span>
                            </button>
                            <button
                              type="button"
                              data-testid="delete-all-discarded-btn"
                              disabled={activeStats.total_descartados === 0 || deletingDiscarded}
                              onClick={() => setConfirmBulkDelete('all')}
                              className="inline-flex items-center justify-center gap-1.5 px-3.5 min-h-[38px] rounded-[9px] border border-danger-border bg-danger-soft hover:bg-danger/15 text-danger text-xs font-semibold transition-colors whitespace-nowrap disabled:opacity-45 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                              <span>Excluir todos ({activeStats.total_descartados})</span>
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  )}

                  <div data-testid="leads-list" className="space-y-4">
                    {displayedLeads.map((lead) => (
                      <LeadCard
                        key={lead.id}
                        lead={lead}
                        nicheName={searchCriteria.nicheName}
                        intentLabels={activeIntentLabels}
                        isUpdating={updatingLeadId === lead.id || deletingDiscarded}
                        selectable={statusFilter === 'DESCARTADO'}
                        selected={selectedDiscardedIds.has(lead.id)}
                        onToggleSelect={handleToggleSelectDiscarded}
                        onStatusChange={handleStatusChange}
                        onPermanentDelete={handleDeleteSingleLead}
                      />
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* VIEW 2: Grupos Monitorados */}
          {activeView === 'groups' && (
            <GroupsManagerView
              groups={activeGroups}
              isCloudMode={isCloudMode}
              onAddGroup={handleAddGroup}
              onUpdateGroup={handleUpdateGroup}
              onToggleGroup={handleToggleGroup}
              onUpdateGroupMaxPosts={handleUpdateGroupMaxPosts}
              onRemoveGroup={handleRemoveGroup}
            />
          )}

          {/* VIEW 3: Configurações */}
          {activeView === 'settings' && (
            <SettingsView
              user={user}
              authReady={authReady}
              extensionReady={extensionReady}
              scanRunning={scanRunning}
              onRunScan={() => void handleRunScan()}
              settings={activeSettings}
              onSaveSettings={handleSaveSettings}
              onSeedCloudGroups={handleSeedCloudGroups}
              hasCloudGroups={cloudGroups.length > 0}
              onNavigateToGroups={() => handleSelectView('groups')}
            />
          )}
        </main>
      </div>
    </div>
  );
}
