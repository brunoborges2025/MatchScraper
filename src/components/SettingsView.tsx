import { useEffect, useMemo, useState, type FormEvent, type KeyboardEvent } from 'react';
import type { User } from 'firebase/auth';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
  Cloud,
  Copy,
  Download,
  FileText,
  Info,
  Loader2,
  LogOut,
  Plus,
  Puzzle,
  RefreshCw,
  RotateCcw,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Tag,
  X,
} from 'lucide-react';
import { formatSchedulerIntervalLabel } from '../lib/apifyFacebookParser';
import { isFirebaseConfigured, signInWithGoogle, signOutGoogle } from '../lib/firebase';
import { NICHE_PRESETS, type NichePreset } from '../lib/nichePresets';
import { formatCapturedTimestamp } from '../lib/radarRules';
import {
  compilePromptMarkdown,
  DEFAULT_INTENT_LABELS,
  DEFAULT_SEARCH_CRITERIA,
  MAX_INTENT_LABEL_LENGTH,
  MAX_KEYWORDS_PER_LIST,
  MAX_SEARCH_GOAL_LENGTH,
  normalizeSearchCriteria,
  parseKeywordInput,
  resolveIntentLabels,
} from '../lib/searchCriteria';
import type { GeminiModelOption, RadarSettings } from '../types/radar';

interface SettingsViewProps {
  user: User | null;
  authReady: boolean;
  extensionReady?: boolean;
  scanRunning?: boolean;
  onRunScan?: () => void;
  settings: RadarSettings;
  onSaveSettings: (next: RadarSettings) => Promise<void>;
  onSeedCloudGroups: () => Promise<boolean>;
  hasCloudGroups: boolean;
  onNavigateToGroups: () => void;
}

interface SchedulerState {
  enabled: boolean;
  intervalMinutes: number;
  lastAutoRunAt: string | null;
}

interface InlineFeedback {
  tone: 'success' | 'error';
  text: string;
}

function hasZipSignature(buffer: ArrayBuffer): boolean {
  if (buffer.byteLength < 22) return false;
  const bytes = new Uint8Array(buffer, 0, 4);
  return bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

function describeConfidenceLevel(value: number): { badge: string; detail: string } {
  if (value >= 85) {
    return { badge: 'Rigor alto', detail: 'apenas intenções muito explícitas' };
  }
  if (value >= 65) {
    return { badge: 'Equilibrado', detail: 'precisão e volume na medida' };
  }
  return { badge: 'Amplo', detail: 'inclui buscas mais curtas ou informais' };
}

function GoogleMark() {
  return (
    <svg viewBox="0 0 24 24" className="w-4 h-4 shrink-0" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.51h6.47a5.53 5.53 0 0 1-2.4 3.63v3.02h3.88c2.27-2.09 3.54-5.17 3.54-8.89Z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.07 7.94-2.91l-3.88-3.02c-1.07.72-2.45 1.15-4.06 1.15-3.12 0-5.77-2.11-6.72-4.95H1.27v3.12A12 12 0 0 0 12 24Z"
      />
      <path
        fill="#FBBC05"
        d="M5.28 14.27a7.2 7.2 0 0 1 0-4.54V6.61H1.27a12 12 0 0 0 0 10.78l4.01-3.12Z"
      />
      <path
        fill="#EA4335"
        d="M12 4.78c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.27 6.61l4.01 3.12C6.23 6.89 8.88 4.78 12 4.78Z"
      />
    </svg>
  );
}

export function SettingsView({
  user,
  authReady,
  extensionReady = false,
  scanRunning = false,
  onRunScan,
  settings,
  onSaveSettings,
  onSeedCloudGroups,
  hasCloudGroups,
  onNavigateToGroups,
}: SettingsViewProps) {
  const initialCriteria = normalizeSearchCriteria(settings.searchCriteria);
  const initialLabels = initialCriteria.intentLabels ?? resolveIntentLabels(initialCriteria);

  const [geminiModel, setGeminiModel] = useState<GeminiModelOption>(settings.geminiModel);
  const [minConfidence, setMinConfidence] = useState<number>(settings.minConfidence);
  const [priorityLocations, setPriorityLocations] = useState<string>(settings.priorityLocations);
  const [nicheName, setNicheName] = useState<string>(initialCriteria.nicheName);
  const [searchGoal, setSearchGoal] = useState<string>(initialCriteria.searchGoal);
  const [includeKeywords, setIncludeKeywords] = useState<string[]>(initialCriteria.includeKeywords);
  const [excludeKeywords, setExcludeKeywords] = useState<string[]>(initialCriteria.excludeKeywords);
  const [intentPrimary, setIntentPrimary] = useState<string>(
    initialCriteria.nicheName ? initialLabels.primary : initialCriteria.intentLabels?.primary ?? ''
  );
  const [intentSecondary, setIntentSecondary] = useState<string>(
    initialCriteria.nicheName
      ? initialLabels.secondary
      : initialCriteria.intentLabels?.secondary ?? ''
  );
  const [intentOther, setIntentOther] = useState<string>(
    initialCriteria.nicheName ? initialLabels.other : initialCriteria.intentLabels?.other ?? ''
  );
  const [newIncludeInput, setNewIncludeInput] = useState('');
  const [newExcludeInput, setNewExcludeInput] = useState('');

  const [downloadingExt, setDownloadingExt] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  const [scheduler, setScheduler] = useState<SchedulerState>({
    enabled: false,
    intervalMinutes: 60,
    lastAutoRunAt: null,
  });
  const [savingScheduler, setSavingScheduler] = useState(false);
  const [schedulerFeedback, setSchedulerFeedback] = useState<InlineFeedback | null>(null);

  const [savingSettings, setSavingSettings] = useState(false);
  const [saveFeedback, setSaveFeedback] = useState<InlineFeedback | null>(null);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [seedingCloud, setSeedingCloud] = useState(false);

  useEffect(() => {
    const synced = normalizeSearchCriteria(settings.searchCriteria);
    const resolved = resolveIntentLabels(synced);
    setGeminiModel(settings.geminiModel);
    setMinConfidence(settings.minConfidence);
    setPriorityLocations(settings.priorityLocations);
    setNicheName(synced.nicheName);
    setSearchGoal(synced.searchGoal);
    setIncludeKeywords(synced.includeKeywords);
    setExcludeKeywords(synced.excludeKeywords);
    setIntentPrimary(synced.nicheName ? resolved.primary : synced.intentLabels?.primary ?? '');
    setIntentSecondary(
      synced.nicheName ? resolved.secondary : synced.intentLabels?.secondary ?? ''
    );
    setIntentOther(synced.nicheName ? resolved.other : synced.intentLabels?.other ?? '');
  }, [settings]);

  useEffect(() => {
    fetch('/api/cloud-scheduler', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!data || typeof data !== 'object') return;
        setScheduler({
          enabled: Boolean(data.enabled),
          intervalMinutes: Number(data.intervalMinutes) || 60,
          lastAutoRunAt: data.lastAutoRunAt || null,
        });
      })
      .catch(() => {
        // Ignore transient load error
      });
  }, []);

  function handleAddKeywords(
    rawInput: string,
    currentList: string[],
    setter: (next: string[]) => void,
    clearInput: () => void
  ) {
    const parsed = parseKeywordInput(rawInput);
    if (parsed.length === 0) return;

    const existingLower = new Set(currentList.map((k) => k.toLowerCase()));
    const merged = [...currentList];
    for (const term of parsed) {
      const key = term.toLowerCase();
      if (!existingLower.has(key) && merged.length < MAX_KEYWORDS_PER_LIST) {
        existingLower.add(key);
        merged.push(term);
      }
    }

    setter(merged);
    clearInput();
    setSaveFeedback(null);
  }

  function handleRemoveKeyword(
    targetIndex: number,
    currentList: string[],
    setter: (next: string[]) => void
  ) {
    setter(currentList.filter((_, idx) => idx !== targetIndex));
    setSaveFeedback(null);
  }

  function handleKeywordKeyDown(
    event: KeyboardEvent<HTMLInputElement>,
    onCommit: () => void
  ) {
    if (event.key === 'Enter') {
      event.preventDefault();
      onCommit();
    }
  }

  function handleClearCriteria() {
    setNicheName(DEFAULT_SEARCH_CRITERIA.nicheName);
    setSearchGoal(DEFAULT_SEARCH_CRITERIA.searchGoal);
    setIncludeKeywords([]);
    setExcludeKeywords([]);
    setIntentPrimary('');
    setIntentSecondary('');
    setIntentOther('');
    setNewIncludeInput('');
    setNewExcludeInput('');
    setSaveFeedback(null);
  }

  function handleApplyPreset(preset: NichePreset) {
    setNicheName(preset.criteria.nicheName);
    setSearchGoal(preset.criteria.searchGoal);
    setIncludeKeywords([...preset.criteria.includeKeywords]);
    setExcludeKeywords([...preset.criteria.excludeKeywords]);
    setIntentPrimary(preset.criteria.intentLabels?.primary ?? '');
    setIntentSecondary(preset.criteria.intentLabels?.secondary ?? '');
    setIntentOther(preset.criteria.intentLabels?.other ?? '');
    setNewIncludeInput('');
    setNewExcludeInput('');
    setSaveFeedback(null);
    if (preset.isCustom) {
      window.setTimeout(() => {
        document.getElementById('settings-niche-name')?.focus();
      }, 0);
    }
  }

  const compiledPromptMarkdown = useMemo(
    () =>
      compilePromptMarkdown({
        priorityLocations,
        searchCriteria: {
          nicheName,
          searchGoal,
          includeKeywords,
          excludeKeywords,
          intentLabels: {
            primary: intentPrimary,
            secondary: intentSecondary,
            other: intentOther,
          },
        },
      }),
    [
      priorityLocations,
      nicheName,
      searchGoal,
      includeKeywords,
      excludeKeywords,
      intentPrimary,
      intentSecondary,
      intentOther,
    ]
  );

  async function handleCopyCompiledPrompt() {
    try {
      await navigator.clipboard.writeText(compiledPromptMarkdown);
      setCopiedPrompt(true);
      window.setTimeout(() => setCopiedPrompt(false), 2000);
    } catch {
      // Clipboard may be restricted
    }
  }

  async function handleCopyExtensionsUrl() {
    try {
      await navigator.clipboard.writeText('chrome://extensions');
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 2000);
    } catch {
      // Clipboard may be restricted
    }
  }

  async function handleDownloadExtension() {
    if (downloadingExt) return;
    setDownloadingExt(true);
    setDownloadError(null);
    try {
      const endpoint = `/api/extension/download?origin=${encodeURIComponent(window.location.origin)}`;
      const res = await fetch(endpoint, {
        cache: 'no-store',
        credentials: 'same-origin',
      });
      if (!res.ok) {
        throw new Error('Não foi possível baixar a extensão. Tente novamente.');
      }
      const buffer = await res.arrayBuffer();
      if (!hasZipSignature(buffer)) {
        throw new Error('O arquivo baixado não é um ZIP válido. Tente novamente.');
      }
      const blob = new Blob([buffer], { type: 'application/zip' });
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = 'matchscraper-extensao.zip';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000);
    } catch (err) {
      setDownloadError(err instanceof Error ? err.message : 'Erro ao baixar a extensão.');
    } finally {
      setDownloadingExt(false);
    }
  }

  async function handleSaveScheduler(nextEnabled: boolean, nextInterval: number) {
    if (savingScheduler) return;
    setSavingScheduler(true);
    setSchedulerFeedback(null);

    try {
      const res = await fetch('/api/cloud-scheduler', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled: nextEnabled,
          interval_minutes: nextInterval,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error ?? 'Não foi possível atualizar o agendamento.');
      }
      setScheduler({
        enabled: Boolean(data.enabled),
        intervalMinutes: Number(data.intervalMinutes) || nextInterval,
        lastAutoRunAt: data.lastAutoRunAt || null,
      });

      if (extensionReady) {
        window.postMessage(
          {
            source: 'radar-web',
            type: 'RADAR_SET_INTERVAL',
            intervalMinutes: data.enabled ? Number(data.intervalMinutes) || nextInterval : 0,
          },
          window.location.origin
        );
      }

      setSchedulerFeedback({
        tone: 'success',
        text: data.enabled
          ? `Varredura automática ativada (a cada ${formatSchedulerIntervalLabel(Number(data.intervalMinutes) || nextInterval)}).`
          : 'Varredura automática desativada.',
      });
    } catch (err) {
      setSchedulerFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Erro ao salvar agendamento.',
      });
    } finally {
      setSavingScheduler(false);
    }
  }

  async function handleGoogleLogin() {
    setAuthBusy(true);
    setAuthError(null);
    try {
      await signInWithGoogle();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Não foi possível concluir o login Google.';
      if (!msg.includes('popup-closed-by-user')) {
        setAuthError(msg);
      }
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleGoogleLogout() {
    setAuthBusy(true);
    setAuthError(null);
    try {
      await signOutGoogle();
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Erro ao sair da conta.');
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleSubmitSettings(event: FormEvent) {
    event.preventDefault();
    setSavingSettings(true);
    setSaveFeedback(null);

    const pendingInclude = parseKeywordInput(newIncludeInput);
    const pendingExclude = parseKeywordInput(newExcludeInput);
    const finalInclude =
      pendingInclude.length > 0
        ? Array.from(new Set([...includeKeywords, ...pendingInclude]))
        : includeKeywords;
    const finalExclude =
      pendingExclude.length > 0
        ? Array.from(new Set([...excludeKeywords, ...pendingExclude]))
        : excludeKeywords;

    const nextCriteria = normalizeSearchCriteria({
      nicheName,
      searchGoal,
      includeKeywords: finalInclude,
      excludeKeywords: finalExclude,
      intentLabels: {
        primary: intentPrimary,
        secondary: intentSecondary,
        other: intentOther,
      },
    });

    try {
      await onSaveSettings({
        geminiModel,
        minConfidence: Math.max(0, Math.min(100, Math.round(minConfidence))),
        priorityLocations: priorityLocations.trim().slice(0, 300),
        fbAccountLabel: settings.fbAccountLabel,
        searchCriteria: nextCriteria,
      });
      setNewIncludeInput('');
      setNewExcludeInput('');
      setSaveFeedback({
        tone: 'success',
        text: 'Critérios do filtro IA salvos e aplicados às próximas varreduras.',
      });
    } catch (err) {
      setSaveFeedback({
        tone: 'error',
        text:
          err instanceof Error ? err.message : 'Não foi possível salvar as configurações.',
      });
    } finally {
      setSavingSettings(false);
    }
  }

  const savedCriteria = normalizeSearchCriteria(settings.searchCriteria);
  const savedResolvedLabels = resolveIntentLabels(savedCriteria);
  const currentResolvedLabels = resolveIntentLabels({
    nicheName,
    intentLabels: {
      primary: intentPrimary,
      secondary: intentSecondary,
      other: intentOther,
    },
  });
  const hasUnsavedChanges =
    geminiModel !== settings.geminiModel ||
    minConfidence !== settings.minConfidence ||
    priorityLocations.trim() !== settings.priorityLocations.trim() ||
    nicheName.trim() !== savedCriteria.nicheName ||
    searchGoal.trim() !== savedCriteria.searchGoal ||
    currentResolvedLabels.primary !== savedResolvedLabels.primary ||
    currentResolvedLabels.secondary !== savedResolvedLabels.secondary ||
    currentResolvedLabels.other !== savedResolvedLabels.other ||
    JSON.stringify(includeKeywords) !== JSON.stringify(savedCriteria.includeKeywords) ||
    JSON.stringify(excludeKeywords) !== JSON.stringify(savedCriteria.excludeKeywords) ||
    newIncludeInput.trim().length > 0 ||
    newExcludeInput.trim().length > 0;

  const installSteps = (
    <ol className="space-y-3 text-xs text-text-secondary">
      <li className="flex items-start gap-3">
        <span className="w-5 h-5 rounded-full bg-surface-subtle text-[11px] font-mono font-semibold text-text-primary inline-flex items-center justify-center shrink-0 mt-0.5">
          1
        </span>
        <div>
          <span className="font-semibold text-text-primary">Baixe e extraia o pacote ZIP</span>
          <p className="mt-0.5">
            Clique no botão acima e extraia os arquivos em uma pasta fixa no computador.
          </p>
        </div>
      </li>
      <li className="flex items-start gap-3">
        <span className="w-5 h-5 rounded-full bg-surface-subtle text-[11px] font-mono font-semibold text-text-primary inline-flex items-center justify-center shrink-0 mt-0.5">
          2
        </span>
        <div>
          <span className="font-semibold text-text-primary">Carregue no Chrome</span>
          <p className="mt-0.5 leading-relaxed">
            Abra{' '}
            <code className="font-mono text-[11px] bg-surface-subtle px-1.5 py-0.5 rounded text-text-primary">
              chrome://extensions
            </code>
            , ative o <strong className="text-text-primary">Modo do desenvolvedor</strong> e clique
            em <strong className="text-text-primary">Carregar sem compactação</strong> na pasta
            extraída.
          </p>
        </div>
      </li>
      <li className="flex items-start gap-3">
        <span className="w-5 h-5 rounded-full bg-surface-subtle text-[11px] font-mono font-semibold text-text-primary inline-flex items-center justify-center shrink-0 mt-0.5">
          3
        </span>
        <div>
          <span className="font-semibold text-text-primary">Recarregue esta página</span>
          <p className="mt-0.5">
            Pressione <strong className="text-text-primary">F5</strong> para confirmar a conexão e
            iniciar a captura pelos seus grupos.
          </p>
        </div>
      </li>
    </ol>
  );

  return (
    <section className="space-y-6 animate-radar-enter" aria-labelledby="settings-heading">
      {/* Page Header */}
      <div>
        <div className="flex items-center gap-2.5">
          <Settings className="w-5 h-5 text-text-primary shrink-0" aria-hidden="true" />
          <h1
            id="settings-heading"
            className="text-[24px] sm:text-[26px] font-bold tracking-[-0.025em] text-text-primary leading-tight"
          >
            Configurações
          </h1>
        </div>
        <p className="text-[13.5px] text-text-secondary mt-1">
          Configure a extensão do Chrome, a sincronização na nuvem e personalize os critérios da IA para qualquer ramo.
        </p>
      </div>

      {/* Top 2-Column Grid: Extensão do Chrome (left) | Conta na Nuvem + Varredura automática (right) */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
        {/* Card 1: Extensão do Chrome */}
        <div
          data-testid="extension-settings-card"
          className="h-full flex flex-col justify-between bg-surface border border-border rounded-2xl p-5 sm:p-6 shadow-[0_2px_8px_rgba(16,24,40,0.04)]"
        >
          <div className="space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
            <div className="flex items-start gap-3 min-w-0">
              <Puzzle
                className="w-5 h-5 text-text-primary shrink-0 mt-0.5"
                aria-hidden="true"
              />
              <div className="space-y-1 min-w-0">
                <h2 className="text-[15.5px] font-semibold tracking-[-0.015em] text-text-primary">
                  Extensão do Chrome
                </h2>
                <p className="text-[13px] text-text-secondary leading-relaxed">
                  Use sua própria sessão logada no Facebook para ler grupos públicos e privados com segurança.
                </p>
              </div>
            </div>

            <button
              type="button"
              data-testid="download-extension-zip-btn"
              disabled={downloadingExt}
              onClick={() => void handleDownloadExtension()}
              className="inline-flex items-center justify-center gap-1.5 px-3.5 min-h-[38px] rounded-[9px] border border-border-strong bg-surface hover:bg-surface-hover text-xs font-semibold text-text-primary transition-colors whitespace-nowrap shrink-0 disabled:opacity-60 cursor-pointer"
            >
              {downloadingExt ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" />
              ) : (
                <Download className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              )}
              <span>
                {downloadingExt
                  ? 'Baixando...'
                  : extensionReady
                    ? 'Atualizar Extensão (.zip)'
                    : 'Baixar Extensão (.zip)'}
              </span>
            </button>
          </div>

          {/* Extension Status Strip */}
          <div
            className={`flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 rounded-xl border ${
              extensionReady
                ? 'bg-success-soft border-success-border/70'
                : 'bg-surface-subtle/70 border-border'
            }`}
          >
            {extensionReady ? (
              <>
                <span
                  data-testid="extension-status-badge"
                  className="inline-flex items-center gap-2 text-xs font-semibold text-success-text"
                >
                  <CheckCircle2 className="w-4 h-4 text-success shrink-0" aria-hidden="true" />
                  <span>Extensão conectada e pronta para varrer seus grupos.</span>
                </span>
                {onRunScan && (
                  <button
                    type="button"
                    disabled={scanRunning}
                    onClick={onRunScan}
                    aria-label="Rodar Varredura Agora"
                    className="inline-flex items-center justify-center gap-1.5 px-3.5 min-h-[38px] rounded-[9px] bg-ink hover:bg-ink-hover text-white text-xs font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer disabled:opacity-60"
                  >
                    {scanRunning ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" />
                    ) : (
                      <RefreshCw className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    )}
                    <span>{scanRunning ? 'Varrendo...' : 'Rodar Varredura Agora'}</span>
                  </button>
                )}
              </>
            ) : (
              <>
                <span
                  data-testid="extension-status-badge"
                  className="inline-flex items-center gap-2 text-xs font-medium text-text-primary"
                >
                  <Puzzle className="w-4 h-4 text-text-secondary shrink-0" aria-hidden="true" />
                  <span>Extensão ainda não detectada nesta aba.</span>
                </span>
                <button
                  type="button"
                  onClick={() => void handleCopyExtensionsUrl()}
                  className="inline-flex items-center justify-center gap-1.5 px-3 min-h-[38px] rounded-[9px] border border-border-strong bg-surface hover:bg-surface-hover text-xs font-semibold text-text-primary transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {copiedUrl ? (
                    <Check className="w-3.5 h-3.5 text-success shrink-0" aria-hidden="true" />
                  ) : (
                    <Copy className="w-3.5 h-3.5 text-text-secondary shrink-0" aria-hidden="true" />
                  )}
                  <span>{copiedUrl ? 'Copiado' : 'Copiar chrome://extensions'}</span>
                </button>
              </>
            )}
          </div>

            {downloadError && (
              <div
                role="alert"
                className="px-4 py-3 rounded-xl border border-danger-border bg-danger-soft text-xs font-medium text-danger"
              >
                {downloadError}
              </div>
            )}
          </div>

          {/* Collapsible manual install/update guide */}
          <details open={!extensionReady} className="group mt-5 pt-2 border-t border-border">
            <summary className="flex items-center justify-between gap-2 min-h-[38px] text-xs font-semibold text-text-primary hover:text-ink-hover cursor-pointer list-none select-none">
              <span className="inline-flex items-center gap-2">
                <Check className="w-3.5 h-3.5 text-text-secondary shrink-0" aria-hidden="true" />
                <span>Ver instruções de instalação ou atualização manual</span>
              </span>
              <ChevronDown
                className="w-4 h-4 text-text-secondary transition-transform duration-150 group-open:rotate-180 shrink-0"
                aria-hidden="true"
              />
            </summary>
            <div className="mt-3 pt-3 border-t border-border/70">{installSteps}</div>
          </details>
        </div>

        {/* Right Column: Conta na Nuvem + Varredura automática */}
        <div className="flex flex-col gap-6 h-full">
          {/* Card 2: Conta na Nuvem */}
          <div className="bg-surface border border-border rounded-2xl p-5 sm:p-6 space-y-4 shadow-[0_2px_8px_rgba(16,24,40,0.04)]">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-start gap-3 min-w-0">
                <Cloud
                  className="w-5 h-5 text-text-primary shrink-0 mt-0.5"
                  aria-hidden="true"
                />
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-[15.5px] font-semibold tracking-[-0.015em] text-text-primary">
                      Conta na Nuvem
                    </h2>
                    {authReady && user && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-success-soft border border-success-border/70 text-[11px] font-semibold text-success-text">
                        <span className="w-1.5 h-1.5 rounded-full bg-success" aria-hidden="true" />
                        Conectada
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-text-secondary leading-relaxed break-words">
                    {user
                      ? `Conectado como ${user.email}`
                      : isFirebaseConfigured
                        ? 'Entre com sua conta Google para salvar leads, histórico e grupos na nuvem.'
                        : 'Opcional — configure firebase-applet-config.json para habilitar sincronização na nuvem.'}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {!authReady ? (
                  <span className="text-xs text-text-secondary">Verificando...</span>
                ) : user ? (
                  <button
                    type="button"
                    disabled={authBusy}
                    onClick={handleGoogleLogout}
                    className="inline-flex items-center justify-center gap-1.5 px-4 min-h-[40px] rounded-[9px] border border-border-strong bg-surface hover:bg-surface-hover text-xs font-semibold text-text-primary transition-colors cursor-pointer"
                  >
                    <LogOut className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>Sair</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={authBusy}
                    onClick={handleGoogleLogin}
                    className="inline-flex items-center justify-center gap-2 px-4 min-h-[40px] rounded-[9px] bg-ink hover:bg-ink-hover text-white text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer disabled:opacity-60"
                  >
                    {authBusy ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" />
                    ) : (
                      <GoogleMark />
                    )}
                    <span>Entrar com Google</span>
                  </button>
                )}
              </div>
            </div>

            {authError && (
              <div
                role="alert"
                className="px-4 py-3 rounded-xl border border-danger-border bg-danger-soft text-xs font-medium text-danger"
              >
                {authError}
              </div>
            )}

            {user && !hasCloudGroups && (
              <div className="px-4 py-3 rounded-xl bg-surface-inset border border-border flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <p className="text-xs text-text-secondary">
                  Deseja importar os grupos locais configurados para a sua conta Google?
                </p>
                <button
                  type="button"
                  disabled={seedingCloud}
                  onClick={async () => {
                    setSeedingCloud(true);
                    try {
                      await onSeedCloudGroups();
                    } finally {
                      setSeedingCloud(false);
                    }
                  }}
                  className="inline-flex items-center justify-center px-3.5 min-h-[38px] rounded-[9px] border border-border-strong bg-surface hover:bg-surface-hover text-xs font-semibold text-text-primary transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {seedingCloud ? 'Importando...' : 'Importar grupos locais'}
                </button>
              </div>
            )}
          </div>

          {/* Card 3: Varredura automática */}
          <div
            data-testid="scheduler-card"
            className="flex-1 flex flex-col justify-between bg-surface border border-border rounded-2xl p-5 sm:p-6 gap-4 shadow-[0_2px_8px_rgba(16,24,40,0.04)]"
          >
            <div className="flex flex-col flex-1 justify-between gap-4">
              <div className="flex items-start gap-3 min-w-0">
                <Clock
                  className="w-5 h-5 text-text-primary shrink-0 mt-0.5"
                  aria-hidden="true"
                />
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-[15.5px] font-semibold tracking-[-0.015em] text-text-primary">
                      Varredura automática
                    </h2>
                    {scheduler.enabled && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-success-soft border border-success-border/70 text-[11px] font-semibold text-success-text">
                        <span className="w-1.5 h-1.5 rounded-full bg-success" aria-hidden="true" />
                        Ativa
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-text-secondary leading-relaxed">
                    {scheduler.enabled
                      ? `Ativa a cada ${formatSchedulerIntervalLabel(scheduler.intervalMinutes)} enquanto o Chrome estiver aberto.`
                      : 'Desativada — rode manualmente ou ative para varrer periodicamente.'}
                    {scheduler.lastAutoRunAt
                      ? ` Última: ${formatCapturedTimestamp(scheduler.lastAutoRunAt)}.`
                      : ''}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-border/70">
                <div className="flex flex-wrap items-center gap-2">
                  <label htmlFor="scheduler-interval" className="sr-only">
                    Intervalo da varredura automática
                  </label>
                  <select
                    id="scheduler-interval"
                    data-testid="scheduler-interval-select"
                    value={scheduler.intervalMinutes}
                    disabled={savingScheduler}
                    onChange={(e) => {
                      const nextInterval = Number(e.target.value);
                      setScheduler((prev) => ({ ...prev, intervalMinutes: nextInterval }));
                      if (scheduler.enabled) {
                        void handleSaveScheduler(true, nextInterval);
                      }
                    }}
                    className="h-10 px-3 rounded-[9px] border border-border-strong bg-surface hover:border-text-aux text-xs font-medium text-text-primary transition-colors cursor-pointer"
                  >
                    <option value={10}>A cada 10 min</option>
                    <option value={30}>A cada 30 min</option>
                    <option value={60}>A cada 1 hora (Padrão)</option>
                    <option value={120}>A cada 2 horas</option>
                    <option value={300}>A cada 5 horas</option>
                    <option value={1440}>A cada 24 horas</option>
                  </select>

                  <button
                    type="button"
                    data-testid="scheduler-toggle-btn"
                    disabled={savingScheduler}
                    onClick={() =>
                      void handleSaveScheduler(!scheduler.enabled, scheduler.intervalMinutes)
                    }
                    className={`inline-flex items-center justify-center gap-1.5 px-4 min-h-[40px] rounded-[9px] text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer disabled:opacity-60 ${
                      scheduler.enabled
                        ? 'border border-border-strong bg-surface hover:bg-surface-hover text-text-primary'
                        : 'bg-ink hover:bg-ink-hover text-white'
                    }`}
                  >
                    {savingScheduler && (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                    )}
                    <span>{scheduler.enabled ? 'Desativar' : 'Ativar'}</span>
                  </button>
                </div>

                <button
                  type="button"
                  onClick={onNavigateToGroups}
                  className="inline-flex items-center gap-1 px-2 min-h-[40px] text-xs font-semibold text-text-primary hover:text-text-secondary transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <span>Ver grupos</span>
                  <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>

            {schedulerFeedback && (
              <p
                role={schedulerFeedback.tone === 'error' ? 'alert' : 'status'}
                className={`text-xs font-medium inline-flex items-center gap-1.5 ${
                  schedulerFeedback.tone === 'error' ? 'text-danger' : 'text-success-text'
                }`}
              >
                {schedulerFeedback.tone === 'error' ? (
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                ) : (
                  <CheckCircle2 className="w-3.5 h-3.5 text-success shrink-0" aria-hidden="true" />
                )}
                <span>{schedulerFeedback.text}</span>
              </p>
            )}
          </div>
        </div>
      </div>

      {/* Full-Width Card 4: Critérios do filtro IA & Personalização para Qualquer Ramo */}
      <form
        onSubmit={handleSubmitSettings}
        data-testid="ai-criteria-card"
        className="bg-surface border border-border rounded-2xl p-5 sm:p-6 space-y-6 shadow-[0_2px_8px_rgba(16,24,40,0.04)]"
      >
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 pb-4 border-b border-border">
          <div className="flex items-start gap-3 min-w-0">
            <SlidersHorizontal
              className="w-5 h-5 text-text-primary shrink-0 mt-0.5"
              aria-hidden="true"
            />
            <div className="space-y-1 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-[15.5px] font-semibold tracking-[-0.015em] text-text-primary">
                  Critérios do filtro IA
                </h2>
                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full bg-surface-subtle text-[11px] font-medium text-text-primary font-mono tabular-nums">
                  {includeKeywords.length} palavras · {excludeKeywords.length} exclusões
                </span>
              </div>
              <p className="text-xs text-text-secondary leading-relaxed">
                Visualize e personalize o ramo, o que a IA deve procurar e as palavras-chave — funciona para qualquer mercado ou segmento.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={handleClearCriteria}
            className="inline-flex items-center justify-center gap-1.5 px-3 min-h-[38px] rounded-[9px] border border-border-strong bg-surface hover:bg-surface-hover text-xs font-semibold text-text-secondary hover:text-text-primary transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>Limpar critérios</span>
          </button>
        </div>

        {/* Niche Preset Selector */}
        <div
          data-testid="niche-presets-bar"
          className="rounded-xl bg-surface-inset border border-border p-4 space-y-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-text-primary">
              <Sparkles className="w-3.5 h-3.5 text-text-secondary shrink-0" aria-hidden="true" />
              <span>Modelos prontos por nicho</span>
            </span>
            <span className="text-[11.5px] text-text-secondary">
              Selecione um nicho para carregar prompt Markdown, palavras-chave e ruídos prontos.
            </span>
          </div>
          <div className="flex flex-wrap gap-2">
            {NICHE_PRESETS.map((preset) => {
              const matchedNamedPreset = NICHE_PRESETS.some(
                (p) =>
                  !p.isCustom &&
                  nicheName.trim().toLowerCase() === p.criteria.nicheName.toLowerCase()
              );
              const isSelected = preset.isCustom
                ? !matchedNamedPreset
                : nicheName.trim().toLowerCase() === preset.criteria.nicheName.toLowerCase();
              return (
                <button
                  key={preset.id}
                  type="button"
                  data-testid={`niche-preset-${preset.id}`}
                  title={preset.shortDesc}
                  onClick={() => handleApplyPreset(preset)}
                  className={`inline-flex items-center gap-1.5 px-3 min-h-[34px] rounded-full border text-xs font-medium transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-ink text-white border-ink font-semibold'
                      : preset.isCustom
                        ? 'bg-surface border-dashed border-border-strong text-text-primary hover:bg-surface-hover hover:border-text-aux'
                        : 'bg-surface border-border-strong text-text-primary hover:bg-surface-hover hover:border-text-aux'
                  }`}
                >
                  <span>{preset.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Row 1: Niche + Model + Confidence (level baseline) */}
        <div className="space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-5 items-start">
            <div>
              <label
                htmlFor="settings-niche-name"
                className="block text-xs font-semibold text-text-primary mb-1.5"
              >
                Ramo / Nicho de atuação
              </label>
              <input
                id="settings-niche-name"
                type="text"
                maxLength={80}
                value={nicheName}
                onChange={(e) => {
                  setNicheName(e.target.value);
                  setSaveFeedback(null);
                }}
                placeholder="Ex.: Mercado Imobiliário, Veículos, Energia Solar..."
                className="w-full h-10 px-3 rounded-[9px] border border-border-strong bg-surface hover:border-text-aux text-[13.5px] text-text-primary placeholder:text-text-aux transition-colors"
              />
            </div>

            <div>
              <label
                htmlFor="settings-gemini-model"
                className="block text-xs font-semibold text-text-primary mb-1.5"
              >
                Modelo Gemini
              </label>
              <select
                id="settings-gemini-model"
                value={geminiModel}
                onChange={(e) => {
                  setGeminiModel(e.target.value as GeminiModelOption);
                  setSaveFeedback(null);
                }}
                className="w-full h-10 px-3 rounded-[9px] border border-border-strong bg-surface hover:border-text-aux text-[13.5px] text-text-primary transition-colors cursor-pointer"
              >
                <option value="gemini-4-hydrogen">Gemini 4 Flash (Recomendado)</option>
                <option value="gemini-3.1-flash-lite">Gemini 3.1 Flash Lite (Mais rápido)</option>
              </select>
            </div>

            <div>
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <label
                  htmlFor="settings-min-confidence"
                  className="text-xs font-semibold text-text-primary"
                >
                  Confiança mínima
                </label>
                <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-surface-subtle text-[11px] font-medium text-text-secondary">
                  {describeConfidenceLevel(minConfidence).badge}
                </span>
              </div>
              <div className="flex items-center gap-3 h-10">
                <div className="flex-1 min-w-0">
                  <input
                    id="settings-min-confidence"
                    type="range"
                    min={40}
                    max={95}
                    step={5}
                    value={minConfidence}
                    onChange={(e) => {
                      setMinConfidence(Number(e.target.value));
                      setSaveFeedback(null);
                    }}
                    className="radar-range"
                  />
                  <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-text-secondary mt-1">
                    <span>40%</span>
                    <span>95%</span>
                  </div>
                </div>
                <span className="inline-flex items-center justify-center min-w-[54px] h-10 px-2.5 rounded-[9px] border border-border-strong bg-surface font-mono tabular-nums text-xs font-semibold text-text-primary shrink-0">
                  {minConfidence}%
                </span>
              </div>
            </div>
          </div>

          <div className="rounded-xl bg-surface-inset border border-border px-4 py-2.5 flex items-start sm:items-center gap-2.5 text-xs text-text-secondary leading-relaxed">
            <Info className="w-4 h-4 text-text-aux shrink-0 mt-0.5 sm:mt-0" aria-hidden="true" />
            <p className="min-w-0">
              <strong className="font-semibold text-text-primary">
                Nível de confiança ({minConfidence}% · {describeConfidenceLevel(minConfidence).badge}):
              </strong>{' '}
              {describeConfidenceLevel(minConfidence).detail}. A IA avalia cada post de 0% a 100% e envia para a fila apenas publicações com certeza igual ou acima de{' '}
              <span className="font-mono font-semibold text-text-primary">{minConfidence}%</span>.
            </p>
          </div>
        </div>

        {/* Row 2: Markdown Prompt Directive + Priority locations */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          <div className="lg:col-span-8">
            <div className="flex items-center justify-between gap-2 mb-1.5">
              <label
                htmlFor="settings-search-goal"
                className="text-xs font-semibold text-text-primary"
              >
                Diretriz do prompt em Markdown (o que a IA está buscando)
              </label>
              <span className="text-[11px] font-mono tabular-nums text-text-secondary">
                {searchGoal.length}/{MAX_SEARCH_GOAL_LENGTH}
              </span>
            </div>
            <textarea
              id="settings-search-goal"
              rows={7}
              maxLength={MAX_SEARCH_GOAL_LENGTH}
              value={searchGoal}
              onChange={(e) => {
                setSearchGoal(e.target.value);
                setSaveFeedback(null);
              }}
              placeholder="Selecione um nicho pronto acima ou escreva em Markdown (## Perfil, listas com -) quem é o cliente ideal..."
              className="w-full p-3.5 rounded-[9px] border border-border-strong bg-surface hover:border-text-aux text-[12.5px] font-mono text-text-primary placeholder:text-text-aux leading-relaxed resize-y transition-colors"
            />
            <p className="text-xs text-text-secondary mt-1.5 inline-flex items-start gap-1.5">
              <Info className="w-3.5 h-3.5 text-text-aux shrink-0 mt-0.5" aria-hidden="true" />
              <span>
                As palavras-chave e os ruídos abaixo são inseridos automaticamente nas seções CONSIDERAR e IGNORAR deste prompt.
              </span>
            </p>
          </div>

          <div className="lg:col-span-4">
            <label
              htmlFor="settings-priority-locations"
              className="block text-xs font-semibold text-text-primary mb-1.5"
            >
              Bairros ou cidades prioritárias (opcional)
            </label>
            <textarea
              id="settings-priority-locations"
              rows={7}
              maxLength={300}
              value={priorityLocations}
              onChange={(e) => {
                setPriorityLocations(e.target.value);
                setSaveFeedback(null);
              }}
              placeholder="Ex.: Martim de Sá, Indaiá, Centro, Caraguatatuba"
              className="w-full p-3.5 rounded-[9px] border border-border-strong bg-surface hover:border-text-aux text-[13px] text-text-primary placeholder:text-text-aux leading-relaxed resize-y transition-colors"
            />
            <p className="text-xs text-text-secondary mt-1.5 inline-flex items-start gap-1.5">
              <Info className="w-3.5 h-3.5 text-text-aux shrink-0 mt-0.5" aria-hidden="true" />
              <span>
                Ajuda a IA a reconhecer apelidos locais e dar precisão na extração da região citada no post.
              </span>
            </p>
          </div>
        </div>

        {/* Row 2.5: Configurable Intent Tags (3 categories per niche) */}
        <div
          data-testid="intent-labels-section"
          className="rounded-xl bg-surface-inset border border-border p-4 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-text-primary">
              <Tag className="w-3.5 h-3.5 text-text-secondary shrink-0" aria-hidden="true" />
              <span>Tags de classificação dos leads</span>
            </span>
            <span className="text-[11.5px] text-text-secondary">
              Defina os 3 rótulos exibidos nos filtros da fila, nos cards e no prompt do Gemini.
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
            <div>
              <label
                htmlFor="settings-intent-primary"
                className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-text-primary mb-1"
              >
                <span
                  aria-hidden="true"
                  className="w-2 h-2 rounded-full bg-intent-buy shrink-0"
                />
                <span>Tag 1 (Principal)</span>
              </label>
              <input
                id="settings-intent-primary"
                data-testid="intent-label-primary-input"
                type="text"
                maxLength={MAX_INTENT_LABEL_LENGTH}
                value={intentPrimary}
                onChange={(e) => {
                  setIntentPrimary(e.target.value);
                  setSaveFeedback(null);
                }}
                placeholder={DEFAULT_INTENT_LABELS.primary}
                className="w-full h-9 px-3 rounded-[8px] border border-border-strong bg-surface hover:border-text-aux text-xs text-text-primary placeholder:text-text-aux transition-colors"
              />
            </div>

            <div>
              <label
                htmlFor="settings-intent-secondary"
                className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-text-primary mb-1"
              >
                <span
                  aria-hidden="true"
                  className="w-2 h-2 rounded-full bg-intent-rent shrink-0"
                />
                <span>Tag 2 (Secundária)</span>
              </label>
              <input
                id="settings-intent-secondary"
                data-testid="intent-label-secondary-input"
                type="text"
                maxLength={MAX_INTENT_LABEL_LENGTH}
                value={intentSecondary}
                onChange={(e) => {
                  setIntentSecondary(e.target.value);
                  setSaveFeedback(null);
                }}
                placeholder={DEFAULT_INTENT_LABELS.secondary}
                className="w-full h-9 px-3 rounded-[8px] border border-border-strong bg-surface hover:border-text-aux text-xs text-text-primary placeholder:text-text-aux transition-colors"
              />
            </div>

            <div>
              <label
                htmlFor="settings-intent-other"
                className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-text-primary mb-1"
              >
                <span
                  aria-hidden="true"
                  className="w-2 h-2 rounded-full bg-intent-other shrink-0"
                />
                <span>Tag 3 (Outros / Indicação)</span>
              </label>
              <input
                id="settings-intent-other"
                data-testid="intent-label-other-input"
                type="text"
                maxLength={MAX_INTENT_LABEL_LENGTH}
                value={intentOther}
                onChange={(e) => {
                  setIntentOther(e.target.value);
                  setSaveFeedback(null);
                }}
                placeholder={DEFAULT_INTENT_LABELS.other}
                className="w-full h-9 px-3 rounded-[8px] border border-border-strong bg-surface hover:border-text-aux text-xs text-text-primary placeholder:text-text-aux transition-colors"
              />
            </div>
          </div>
        </div>

        {/* Row 3: Visual Keyword Editors (Include & Exclude) */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 pt-5 border-t border-border">
          {/* Include Keywords */}
          <div className="rounded-xl bg-surface-inset border border-border p-4 space-y-3.5">
            <div>
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="settings-include-keyword-input"
                  className="text-xs font-semibold text-text-primary"
                >
                  Palavras-chave de busca (capturar como lead)
                </label>
                <span className="text-[11px] font-mono tabular-nums text-text-secondary">
                  {includeKeywords.length}/{MAX_KEYWORDS_PER_LIST}
                </span>
              </div>
              <p className="text-[11.5px] text-text-secondary mt-0.5">
                Termos e frases que indicam demanda real. Separe por vírgula ou pressione Enter.
              </p>
            </div>

            <div className="flex items-center gap-2">
              <input
                id="settings-include-keyword-input"
                type="text"
                value={newIncludeInput}
                onChange={(e) => setNewIncludeInput(e.target.value)}
                onKeyDown={(e) =>
                  handleKeywordKeyDown(e, () =>
                    handleAddKeywords(newIncludeInput, includeKeywords, setIncludeKeywords, () =>
                      setNewIncludeInput('')
                    )
                  )
                }
                placeholder="Ex.: Procuro carro, Orçamento energia solar..."
                className="flex-1 min-w-0 h-9 px-3 rounded-[8px] border border-border-strong bg-surface hover:border-text-aux text-xs text-text-primary placeholder:text-text-aux transition-colors"
              />
              <button
                type="button"
                onClick={() =>
                  handleAddKeywords(newIncludeInput, includeKeywords, setIncludeKeywords, () =>
                    setNewIncludeInput('')
                  )
                }
                disabled={
                  !newIncludeInput.trim() || includeKeywords.length >= MAX_KEYWORDS_PER_LIST
                }
                className="inline-flex items-center justify-center gap-1 px-3 h-9 rounded-[8px] bg-ink hover:bg-ink-hover text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 disabled:opacity-45 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Inserir</span>
              </button>
            </div>

            {includeKeywords.length === 0 ? (
              <p className="text-xs text-text-secondary py-2">
                Nenhuma palavra-chave cadastrada — a IA usará apenas a descrição de busca acima.
              </p>
            ) : (
              <div
                data-testid="include-keywords-list"
                className="flex flex-wrap gap-2"
              >
                {includeKeywords.map((kw, idx) => (
                  <span
                    key={`${kw}-${idx}`}
                    className="inline-flex items-center gap-1.5 pl-3 pr-1.5 py-1 rounded-full bg-success-soft border border-success-border/80 text-xs font-medium text-success-text"
                  >
                    <span className="break-words">{kw}</span>
                    <button
                      type="button"
                      onClick={() => handleRemoveKeyword(idx, includeKeywords, setIncludeKeywords)}
                      aria-label={`Excluir palavra-chave ${kw}`}
                      title={`Excluir "${kw}"`}
                      className="w-5 h-5 rounded-full inline-flex items-center justify-center text-success-text/80 hover:text-danger hover:bg-danger-soft transition-colors cursor-pointer shrink-0"
                    >
                      <X className="w-3 h-3" aria-hidden="true" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Exclude Keywords */}
          <div className="rounded-xl bg-surface-inset border border-border p-4 space-y-3.5">
            <div>
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="settings-exclude-keyword-input"
                  className="text-xs font-semibold text-text-primary"
                >
                  O que a IA deve ignorar (descartar como ruído)
                </label>
                <span className="text-[11px] font-mono tabular-nums text-text-secondary">
                  {excludeKeywords.length}/{MAX_KEYWORDS_PER_LIST}
                </span>
              </div>
              <p className="text-[11.5px] text-text-secondary mt-0.5">
                Perfis, anúncios de concorrentes ou assuntos que não devem entrar na sua fila.
              </p>
            </div>

            <div className="flex items-center gap-2">
              <input
                id="settings-exclude-keyword-input"
                type="text"
                value={newExcludeInput}
                onChange={(e) => setNewExcludeInput(e.target.value)}
                onKeyDown={(e) =>
                  handleKeywordKeyDown(e, () =>
                    handleAddKeywords(newExcludeInput, excludeKeywords, setExcludeKeywords, () =>
                      setNewExcludeInput('')
                    )
                  )
                }
                placeholder="Ex.: Concessionária anunciando, Spam, Vendo..."
                className="flex-1 min-w-0 h-9 px-3 rounded-[8px] border border-border-strong bg-surface hover:border-text-aux text-xs text-text-primary placeholder:text-text-aux transition-colors"
              />
              <button
                type="button"
                onClick={() =>
                  handleAddKeywords(newExcludeInput, excludeKeywords, setExcludeKeywords, () =>
                    setNewExcludeInput('')
                  )
                }
                disabled={
                  !newExcludeInput.trim() || excludeKeywords.length >= MAX_KEYWORDS_PER_LIST
                }
                className="inline-flex items-center justify-center gap-1 px-3 h-9 rounded-[8px] bg-ink hover:bg-ink-hover text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 disabled:opacity-45 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Inserir</span>
              </button>
            </div>

            {excludeKeywords.length === 0 ? (
              <p className="text-xs text-text-secondary py-2">
                Nenhuma exclusão definida — a IA aplicará apenas o descarte padrão de anúncios e spam.
              </p>
            ) : (
              <div
                data-testid="exclude-keywords-list"
                className="flex flex-wrap gap-2"
              >
                {excludeKeywords.map((kw, idx) => (
                  <span
                    key={`${kw}-${idx}`}
                    className="inline-flex items-center gap-1.5 pl-3 pr-1.5 py-1 rounded-full bg-surface border border-border-strong text-xs font-medium text-text-primary"
                  >
                    <span className="break-words">{kw}</span>
                    <button
                      type="button"
                      onClick={() => handleRemoveKeyword(idx, excludeKeywords, setExcludeKeywords)}
                      aria-label={`Excluir filtro de ruído ${kw}`}
                      title={`Excluir "${kw}"`}
                      className="w-5 h-5 rounded-full inline-flex items-center justify-center text-text-secondary hover:text-danger hover:bg-danger-soft transition-colors cursor-pointer shrink-0"
                    >
                      <X className="w-3 h-3" aria-hidden="true" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Row 4: Live Compiled Markdown Prompt Preview (.md) */}
        <details
          data-testid="prompt-markdown-preview"
          className="group rounded-xl border border-border bg-surface-inset/70 overflow-hidden"
        >
          <summary className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 cursor-pointer list-none select-none hover:bg-surface-hover/60 transition-colors">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <FileText className="w-4 h-4 text-text-primary shrink-0" aria-hidden="true" />
              <span className="text-xs font-semibold text-text-primary">
                Visualizar prompt final em Markdown (.md) enviado ao Gemini
              </span>
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-success-soft border border-success-border/70 text-[10.5px] font-semibold text-success-text">
                Atualizado ao vivo
              </span>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  void handleCopyCompiledPrompt();
                }}
                className="inline-flex items-center gap-1.5 px-2.5 h-8 rounded-[8px] border border-border-strong bg-surface hover:bg-surface-hover text-[11.5px] font-semibold text-text-primary transition-colors cursor-pointer"
              >
                {copiedPrompt ? (
                  <Check className="w-3.5 h-3.5 text-success shrink-0" aria-hidden="true" />
                ) : (
                  <Copy className="w-3.5 h-3.5 text-text-secondary shrink-0" aria-hidden="true" />
                )}
                <span>{copiedPrompt ? 'Copiado' : 'Copiar .md'}</span>
              </button>
              <ChevronDown
                className="w-4 h-4 text-text-secondary transition-transform duration-150 group-open:rotate-180 shrink-0"
                aria-hidden="true"
              />
            </div>
          </summary>

          <div className="px-4 pb-4 pt-2 border-t border-border">
            <pre
              data-testid="compiled-prompt-markdown-content"
              className="p-4 rounded-xl bg-surface border border-border text-[12px] font-mono leading-relaxed text-text-primary whitespace-pre-wrap break-words max-h-[380px] overflow-y-auto"
            >
              {compiledPromptMarkdown}
            </pre>
          </div>
        </details>

        {/* Footer Action Bar */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-4 border-t border-border">
          <div className="min-h-[20px]">
            {saveFeedback ? (
              <p
                role={saveFeedback.tone === 'error' ? 'alert' : 'status'}
                className={`text-xs font-medium inline-flex items-center gap-1.5 ${
                  saveFeedback.tone === 'error' ? 'text-danger' : 'text-success-text'
                }`}
              >
                {saveFeedback.tone === 'error' ? (
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                ) : (
                  <CheckCircle2 className="w-3.5 h-3.5 text-success shrink-0" aria-hidden="true" />
                )}
                <span>{saveFeedback.text}</span>
              </p>
            ) : hasUnsavedChanges ? (
              <p className="text-xs font-medium text-text-secondary">
                Há alterações não salvas nos critérios da IA.
              </p>
            ) : null}
          </div>

          <button
            type="submit"
            disabled={savingSettings}
            className="inline-flex items-center justify-center gap-2 px-4 min-h-[40px] rounded-[9px] bg-ink hover:bg-ink-hover active:bg-ink-active text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-60 whitespace-nowrap shrink-0"
          >
            {savingSettings ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" />
            ) : (
              <Check className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            )}
            <span>{savingSettings ? 'Salvando...' : 'Salvar critérios da IA'}</span>
          </button>
        </div>
      </form>
    </section>
  );
}
