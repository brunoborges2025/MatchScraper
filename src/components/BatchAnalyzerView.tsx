import { useEffect, useState, type FormEvent } from 'react';
import { ArrowRight, CheckCircle2, Loader2, XCircle } from 'lucide-react';
import { formatIntentLabel } from '../lib/radarRules';
import type {
  ClassifiedPostResult,
  MonitoredGroup,
  RadarSettings,
} from '../types/radar';

interface BatchAnalyzerViewProps {
  groups: MonitoredGroup[];
  settings: RadarSettings;
  isCloudMode: boolean;
  onClassifyBatch: (params: {
    groupName: string;
    groupUrl: string;
    rawText: string;
  }) => Promise<{
    message: string;
    results: ClassifiedPostResult[];
    leadsCreated: number;
  }>;
  onNavigateToLeads: () => void;
}

export function BatchAnalyzerView({
  groups,
  settings,
  isCloudMode,
  onClassifyBatch,
  onNavigateToLeads,
}: BatchAnalyzerViewProps) {
  const defaultGroup = groups[0];
  const [selectedGroupName, setSelectedGroupName] = useState(
    defaultGroup?.name ?? 'Grupo Manual'
  );
  const [rawBatch, setRawBatch] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [summaryMessage, setSummaryMessage] = useState<string | null>(null);
  const [results, setResults] = useState<ClassifiedPostResult[]>([]);

  useEffect(() => {
    if (groups.length > 0 && !groups.some((g) => g.name === selectedGroupName)) {
      setSelectedGroupName(groups[0].name);
    }
  }, [groups, selectedGroupName]);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setErrorMessage(null);
    setSummaryMessage(null);

    if (!rawBatch.trim()) {
      setErrorMessage('Cole pelo menos um post de grupo do Facebook para classificar.');
      return;
    }

    const matchedGroup = groups.find((g) => g.name === selectedGroupName);
    setIsSubmitting(true);

    try {
      const data = await onClassifyBatch({
        groupName: selectedGroupName,
        groupUrl: matchedGroup?.url ?? 'https://www.facebook.com/groups/analise-manual/',
        rawText: rawBatch,
      });
      setSummaryMessage(data.message);
      setResults(data.results);
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : 'Não foi possível conectar ao servidor para classificar o lote.'
      );
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <section className="space-y-6 animate-radar-enter" aria-labelledby="analyzer-heading">
      <div>
        <h1
          id="analyzer-heading"
          className="text-2xl font-bold tracking-[-0.025em] text-text-primary"
        >
          Filtro em Lote com Gemini AI
        </h1>
        <p className="text-sm text-text-secondary mt-1 max-w-[68ch]">
          Cole posts reais de grupos do Facebook separados por{' '}
          <code className="font-mono text-xs bg-surface-subtle border border-border px-1.5 py-0.5 rounded text-text-primary">
            ---
          </code>{' '}
          ou linha em branco. Modelo ativo:{' '}
          <code className="font-mono text-xs bg-surface-subtle border border-border px-1.5 py-0.5 rounded text-text-primary">
            {settings.geminiModel}
          </code>{' '}
          · Destino:{' '}
          <strong className="text-text-primary">
            {isCloudMode ? 'Firebase Firestore' : 'Servidor local'}
          </strong>
          .
        </p>
      </div>

      <form
        onSubmit={handleSubmit}
        className="bg-surface border border-border rounded-xl p-5 sm:p-6 space-y-4 shadow-2xs"
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label
              htmlFor="batch-group-select"
              className="block text-xs font-semibold text-text-secondary mb-1.5"
            >
              Grupo de origem
            </label>
            <select
              id="batch-group-select"
              value={selectedGroupName}
              onChange={(e) => setSelectedGroupName(e.target.value)}
              className="w-full h-10 px-3 rounded-md border border-border-strong bg-surface hover:border-text-muted/60 text-sm text-text-primary transition-colors cursor-pointer"
            >
              {groups.map((g) => (
                <option key={g.url} value={g.name}>
                  {g.name}
                </option>
              ))}
              {groups.length === 0 && <option value="Grupo Manual">Grupo Manual</option>}
            </select>
          </div>
          <div className="flex items-end">
            <p className="text-xs text-text-muted leading-relaxed">
              Formato opcional por post:{' '}
              <span className="font-mono text-text-secondary">
                Nome do Autor: texto do post...
              </span>{' '}
              Posts com menos de 20 caracteres são descartados antes da chamada à IA.
            </p>
          </div>
        </div>

        <div>
          <label
            htmlFor="batch-raw-input"
            className="block text-xs font-semibold text-text-secondary mb-1.5"
          >
            Posts coletados do grupo
          </label>
          <textarea
            id="batch-raw-input"
            rows={10}
            value={rawBatch}
            onChange={(e) => setRawBatch(e.target.value)}
            placeholder="Cole um ou mais posts aqui, separados por --- ou uma linha em branco..."
            className="w-full p-3.5 rounded-lg border border-border-strong bg-surface-inset focus:bg-surface text-sm text-text-primary placeholder:text-text-muted/80 leading-relaxed resize-y transition-colors"
          />
        </div>

        {errorMessage && (
          <div
            role="alert"
            className="px-4 py-3 rounded-lg border border-danger-border bg-danger-soft text-sm text-danger"
          >
            {errorMessage}
          </div>
        )}

        {summaryMessage && (
          <div
            role="status"
            className="px-4 py-3 rounded-lg border border-success-border bg-success-soft text-sm text-success flex flex-wrap items-center justify-between gap-3"
          >
            <span>{summaryMessage}</span>
            <button
              type="button"
              onClick={onNavigateToLeads}
              className="inline-flex items-center gap-1 font-semibold text-text-primary hover:underline cursor-pointer"
            >
              <span>Ver na fila de Leads</span>
              <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
        )}

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2 border-t border-border">
          <span className="text-xs text-text-muted">
            Lote máximo: 16 posts por envio · Deduplicação ativa via{' '}
            <code className="font-mono text-text-secondary">raw_posts_seen</code>
          </span>
          <button
            type="submit"
            disabled={isSubmitting}
            className="inline-flex items-center justify-center gap-2 px-5 min-h-[40px] rounded-[9px] bg-ink hover:bg-ink-hover text-white text-sm font-semibold transition-colors whitespace-nowrap shrink-0 disabled:opacity-60 cursor-pointer active:scale-[0.99]"
          >
            {isSubmitting && <Loader2 className="w-4 h-4 animate-spin shrink-0" aria-hidden="true" />}
            <span>{isSubmitting ? 'Classificando com Gemini...' : 'Classificar Lote com Gemini'}</span>
          </button>
        </div>
      </form>

      {results.length > 0 && (
        <div className="bg-surface border border-border rounded-xl overflow-hidden shadow-2xs">
          <div className="px-5 sm:px-6 py-4 border-b border-border flex items-center justify-between">
            <h2 className="text-base font-semibold text-text-primary">
              Resultado da Classificação ({results.length} posts)
            </h2>
          </div>
          <div className="divide-y divide-border">
            {results.map((item) => (
              <div key={item.post_hash} className="px-5 sm:px-6 py-4 space-y-1.5">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-mono tabular-nums">
                  {item.is_lead ? (
                    <span className="inline-flex items-center gap-1 font-sans font-semibold text-success">
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      Lead salvo ({formatIntentLabel(item.intent_type)})
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 font-sans font-semibold text-text-muted">
                      <XCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      Ruído descartado
                    </span>
                  )}
                  <span aria-hidden="true" className="text-border-strong">
                    •
                  </span>
                  <span className="text-text-secondary">Confiança {item.confidence_score}%</span>
                  <span aria-hidden="true" className="text-border-strong">
                    •
                  </span>
                  <span className="font-sans text-text-secondary">{item.author_name}</span>
                </div>
                <p className="text-sm text-text-primary font-medium break-words">
                  {item.summary || item.raw_text}
                </p>
                {item.is_lead && (
                  <p className="text-xs text-text-secondary font-mono tabular-nums">
                    {item.property_type} · {item.location_mentioned} · {item.budget_mentioned}
                  </p>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
