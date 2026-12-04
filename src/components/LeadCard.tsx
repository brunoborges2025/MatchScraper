import { useState } from 'react';
import {
  Banknote,
  Calendar,
  Check,
  ChevronDown,
  Copy,
  ExternalLink,
  Home,
  MapPin,
  MessageCircle,
  RotateCcw,
  Tag,
  Trash2,
  User,
  X,
} from 'lucide-react';
import {
  buildWhatsAppUrl,
  formatCapturedTimestamp,
  formatIntentLabel,
  formatPublishedTimestamp,
  formatStatusLabel,
  isSafeHttpUrl,
} from '../lib/radarRules';
import { isRealEstateNiche } from '../lib/searchCriteria';
import type { IntentLabelsConfig, Lead, LeadStatus } from '../types/radar';

interface LeadCardProps {
  lead: Lead;
  nicheName?: string;
  intentLabels?: IntentLabelsConfig;
  isUpdating: boolean;
  selectable?: boolean;
  selected?: boolean;
  onToggleSelect?: (leadId: string) => void;
  onStatusChange: (leadId: string, status: LeadStatus) => Promise<void>;
  onPermanentDelete?: (leadId: string) => Promise<void>;
}

function getInitials(name: string): string {
  const parts = (name || '')
    .trim()
    .split(/\s+/)
    .map((part) => part.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''))
    .filter(Boolean);
  if (parts.length === 0) return 'M';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function LeadCard({
  lead,
  nicheName,
  intentLabels,
  isUpdating,
  selectable = false,
  selected = false,
  onToggleSelect,
  onStatusChange,
  onPermanentDelete,
}: LeadCardProps) {
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const realEstateMode = isRealEstateNiche(nicheName);

  const safePostUrl = isSafeHttpUrl(lead.post_url) ? lead.post_url : null;
  const safeAuthorUrl = isSafeHttpUrl(lead.author_url) ? lead.author_url : null;
  const whatsAppUrl = buildWhatsAppUrl(lead.contact_in_text);

  const intentBadgeClass =
    lead.intent_type === 'COMPRA'
      ? 'bg-intent-buy-soft text-intent-buy border-intent-buy-border'
      : lead.intent_type === 'ALUGUEL'
        ? 'bg-intent-rent-soft text-intent-rent border-intent-rent-border'
        : 'bg-intent-other-soft text-intent-other border-intent-other-border';

  const confidenceDotClass =
    lead.confidence_score >= 85
      ? 'bg-success'
      : lead.confidence_score >= 70
        ? 'bg-text-primary'
        : 'bg-text-aux';

  const statusBadgeClass =
    lead.status === 'CONTATADO'
      ? 'bg-success-soft text-success-text border-success-border'
      : 'bg-danger-soft text-danger border-danger-border';

  const cardStatusStyle =
    lead.status === 'CONTATADO'
      ? 'border-l-[3px] border-l-success'
      : lead.status === 'DESCARTADO'
        ? 'opacity-75 hover:opacity-100'
        : '';

  async function handleCopyOpener() {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(lead.suggested_opener);
      }
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }
  }

  return (
    <article
      data-testid={`lead-card-${lead.id}`}
      className={`animate-radar-enter bg-surface border rounded-2xl p-5 sm:p-6 transition-[border-color,opacity] duration-150 shadow-[0_2px_8px_rgba(16,24,40,0.04)] ${
        selected
          ? 'border-ink ring-1 ring-ink/15'
          : 'border-border hover:border-border-strong'
      } ${cardStatusStyle}`}
    >
      {/* Top metadata row: semantic intent + confidence left, source & date right */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 mb-3.5">
        <div className="flex flex-wrap items-center gap-2">
          {selectable && onToggleSelect && (
            <label className="inline-flex items-center justify-center w-6 h-6 -ml-1 rounded cursor-pointer">
              <input
                type="checkbox"
                data-testid={`select-lead-${lead.id}`}
                checked={selected}
                onChange={() => onToggleSelect(lead.id)}
                aria-label={`Selecionar lead descartado de ${lead.author_name}`}
                className="w-4 h-4 rounded border-border-strong accent-ink cursor-pointer"
              />
            </label>
          )}

          <span
            className={`inline-flex items-center px-2.5 py-0.5 rounded-full border text-xs font-semibold ${intentBadgeClass}`}
          >
            {formatIntentLabel(lead.intent_type, intentLabels)}
          </span>

          <span
            className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-surface-subtle text-xs font-medium text-text-secondary"
            title={`Confiança da classificação IA: ${lead.confidence_score}%`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full shrink-0 ${confidenceDotClass}`}
              aria-hidden="true"
            />
            <span className="font-mono tabular-nums font-semibold text-text-primary">
              {lead.confidence_score}%
            </span>
            <span className="hidden sm:inline">confiança</span>
          </span>

          {lead.status !== 'NOVO' && (
            <span
              className={`inline-flex items-center px-2.5 py-0.5 rounded-full border text-xs font-semibold ${statusBadgeClass}`}
            >
              {formatStatusLabel(lead.status)}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-text-secondary min-w-0">
          <span
            title={lead.group_name}
            className="font-medium text-text-secondary truncate max-w-[200px] sm:max-w-[260px]"
          >
            {lead.group_name}
          </span>
          <span aria-hidden="true" className="text-border-strong">
            •
          </span>
          <span
            data-testid="lead-date-label"
            className={`inline-flex items-center gap-1.5 font-mono tabular-nums whitespace-nowrap ${
              lead.published_at
                ? 'px-2 py-0.5 rounded-md bg-surface-subtle text-text-primary font-medium'
                : 'text-text-secondary'
            }`}
            title={
              lead.published_at
                ? `Postado no Facebook em ${formatPublishedTimestamp(lead.published_at)} · Capturado em ${formatCapturedTimestamp(lead.captured_at)}`
                : `Data original do post indisponível · Capturado em ${formatCapturedTimestamp(lead.captured_at)}`
            }
          >
            <Calendar className="w-3.5 h-3.5 text-text-secondary shrink-0" aria-hidden="true" />
            <span>
              {lead.published_at
                ? `Postado ${formatPublishedTimestamp(lead.published_at)}`
                : `Sem data do post · Capturado ${formatCapturedTimestamp(lead.captured_at)}`}
            </span>
          </span>
        </div>
      </div>

      {/* Author identity + Primary opportunity summary */}
      <div className="mb-4">
        <div className="flex items-center gap-2.5 mb-2">
          <span
            aria-hidden="true"
            className="w-7 h-7 rounded-full bg-surface-subtle border border-border text-[11px] font-semibold text-text-primary inline-flex items-center justify-center shrink-0 select-none"
          >
            {getInitials(lead.author_name)}
          </span>
          <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-text-primary break-words min-w-0">
            {lead.author_name}
          </h2>
        </div>

        <p className="text-[15.5px] font-medium leading-[1.55] text-text-primary break-words">
          {lead.summary}
        </p>
      </div>

      {/* Structured real estate facts */}
      <dl className="grid grid-cols-1 sm:grid-cols-3 gap-3.5 sm:gap-5 py-3.5 border-y border-border mb-4">
        <div className="min-w-0">
          <dt className="inline-flex items-center gap-1.5 text-xs font-medium text-text-secondary mb-1">
            {realEstateMode ? (
              <Home className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            ) : (
              <Tag className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            )}
            <span>{realEstateMode ? 'Tipo de imóvel' : 'Item / Serviço'}</span>
          </dt>
          <dd className="text-sm font-medium text-text-primary break-words">
            {lead.property_type || 'Não especificado'}
          </dd>
        </div>

        <div className="min-w-0">
          <dt className="inline-flex items-center gap-1.5 text-xs font-medium text-text-secondary mb-1">
            <MapPin className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>Bairro / Região</span>
          </dt>
          <dd className="text-sm font-medium text-text-primary break-words">
            {lead.location_mentioned || 'Não informado'}
          </dd>
        </div>

        <div className="min-w-0">
          <dt className="inline-flex items-center gap-1.5 text-xs font-medium text-text-secondary mb-1">
            <Banknote className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>Orçamento citado</span>
          </dt>
          <dd className="text-sm font-semibold text-text-primary font-mono tabular-nums break-words">
            {lead.budget_mentioned || 'Não informado'}
          </dd>
        </div>
      </dl>

      {/* Suggested human opener with one-click copy */}
      <div className="bg-surface-inset border border-border rounded-xl px-4 py-3 mb-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[11px] font-semibold uppercase tracking-[0.04em] text-text-secondary mb-1">
            Sugestão de abordagem humana
          </p>
          <p className="text-sm text-text-primary leading-relaxed break-words">
            {lead.suggested_opener}
          </p>
        </div>

        <button
          type="button"
          onClick={handleCopyOpener}
          aria-label={`Copiar texto para ${lead.author_name}`}
          className={`inline-flex items-center justify-center gap-1.5 px-3.5 min-h-[40px] rounded-[9px] border text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer active:scale-[0.99] ${
            copied
              ? 'border-success-border bg-success-soft text-success-text'
              : 'border-border-strong bg-surface text-text-primary hover:bg-surface-hover'
          }`}
        >
          {copied ? (
            <>
              <Check className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Copiado</span>
            </>
          ) : (
            <>
              <Copy className="w-3.5 h-3.5 text-text-secondary shrink-0" aria-hidden="true" />
              <span>Copiar texto</span>
            </>
          )}
        </button>
      </div>

      {/* Expandable original Facebook post */}
      <div className="mb-4">
        <button
          type="button"
          aria-expanded={expanded}
          aria-label={`${expanded ? 'Ocultar' : 'Ver'} texto original do post de ${lead.author_name}`}
          onClick={() => setExpanded((prev) => !prev)}
          className="inline-flex items-center gap-1.5 min-h-[40px] text-xs font-semibold text-text-secondary hover:text-text-primary py-1 transition-colors cursor-pointer"
        >
          <ChevronDown
            className={`w-4 h-4 shrink-0 transition-transform duration-150 ${expanded ? 'rotate-180' : ''}`}
            aria-hidden="true"
          />
          <span>{expanded ? 'Ocultar texto original do post' : 'Ver texto original do post'}</span>
        </button>

        {expanded && (
          <div className="mt-2 px-4 py-3 rounded-xl bg-surface-inset border border-border text-[13px] text-text-secondary whitespace-pre-wrap break-words leading-relaxed">
            {lead.raw_text}
          </div>
        )}
      </div>

      {/* Direct action bar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pt-4 border-t border-border">
        <div className="flex flex-wrap items-center gap-2">
          {safePostUrl && (
            <a
              href={safePostUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center justify-center gap-1.5 px-4 min-h-[40px] rounded-[9px] bg-ink hover:bg-ink-hover text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 active:scale-[0.99]"
            >
              <ExternalLink className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Abrir Post no Facebook</span>
            </a>
          )}

          {whatsAppUrl && (
            <a
              href={whatsAppUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center justify-center gap-1.5 px-3.5 min-h-[40px] rounded-[9px] border border-success-border bg-success-soft hover:bg-success-hover text-success-text text-xs font-semibold transition-colors whitespace-nowrap shrink-0 active:scale-[0.99]"
            >
              <MessageCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Abrir WhatsApp</span>
            </a>
          )}

          {safeAuthorUrl && (
            <a
              href={safeAuthorUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center justify-center gap-1.5 px-3.5 min-h-[40px] rounded-[9px] border border-border-strong bg-surface hover:bg-surface-hover text-text-primary text-xs font-semibold transition-colors whitespace-nowrap shrink-0 active:scale-[0.99]"
            >
              <User className="w-3.5 h-3.5 text-text-secondary shrink-0" aria-hidden="true" />
              <span>Ver Perfil</span>
            </a>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {lead.status !== 'CONTATADO' && (
            <button
              type="button"
              disabled={isUpdating}
              aria-label={`Marcar ${lead.author_name} como contatado`}
              onClick={() => onStatusChange(lead.id, 'CONTATADO')}
              className="inline-flex items-center justify-center gap-1.5 px-3.5 min-h-[40px] rounded-[9px] border border-border-strong bg-surface hover:border-success-border hover:bg-success-soft hover:text-success-text text-text-primary text-xs font-semibold transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 cursor-pointer active:scale-[0.99]"
            >
              <Check className="w-3.5 h-3.5 text-success shrink-0" aria-hidden="true" />
              <span>Marcar como Contatado</span>
            </button>
          )}

          {lead.status !== 'DESCARTADO' && (
            <button
              type="button"
              disabled={isUpdating}
              aria-label={`Descartar lead de ${lead.author_name}`}
              onClick={() => onStatusChange(lead.id, 'DESCARTADO')}
              className="inline-flex items-center justify-center gap-1.5 px-3 min-h-[40px] rounded-[9px] border border-transparent bg-transparent hover:bg-danger-soft hover:border-danger-border hover:text-danger text-text-secondary text-xs font-semibold transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 cursor-pointer active:scale-[0.99]"
            >
              <X className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Descartar</span>
            </button>
          )}

          {lead.status !== 'NOVO' && (
            <button
              type="button"
              disabled={isUpdating}
              aria-label={`Mover ${lead.author_name} de volta para Novos`}
              onClick={() => onStatusChange(lead.id, 'NOVO')}
              className="inline-flex items-center justify-center gap-1.5 px-3.5 min-h-[40px] rounded-[9px] border border-border-strong bg-surface hover:bg-surface-hover text-text-secondary hover:text-text-primary text-xs font-semibold transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 cursor-pointer active:scale-[0.99]"
            >
              <RotateCcw className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Voltar para Novos</span>
            </button>
          )}

          {lead.status === 'DESCARTADO' && onPermanentDelete && (
            confirmingDelete ? (
              <div className="inline-flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={isUpdating}
                  data-testid={`confirm-delete-lead-btn-${lead.id}`}
                  onClick={() => {
                    void onPermanentDelete(lead.id).finally(() => setConfirmingDelete(false));
                  }}
                  className="inline-flex items-center justify-center gap-1.5 px-3 min-h-[40px] rounded-[9px] bg-danger hover:bg-danger/90 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>Confirmar exclusão</span>
                </button>
                <button
                  type="button"
                  disabled={isUpdating}
                  onClick={() => setConfirmingDelete(false)}
                  className="inline-flex items-center justify-center px-3 min-h-[40px] rounded-[9px] border border-border-strong bg-surface hover:bg-surface-hover text-text-secondary text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Cancelar
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={isUpdating}
                data-testid={`delete-lead-btn-${lead.id}`}
                aria-label={`Excluir permanentemente o lead de ${lead.author_name}`}
                onClick={() => setConfirmingDelete(true)}
                className="inline-flex items-center justify-center gap-1.5 px-3 min-h-[40px] rounded-[9px] border border-danger-border bg-danger-soft hover:bg-danger/15 text-danger text-xs font-semibold transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 cursor-pointer active:scale-[0.99]"
              >
                <Trash2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Excluir permanentemente</span>
              </button>
            )
          )}
        </div>
      </div>
    </article>
  );
}
