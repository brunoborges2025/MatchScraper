import { useState, type FormEvent } from 'react';
import { Check, ExternalLink, Layers, Pencil, Plus, Trash2, Users, X } from 'lucide-react';
import { isSafeHttpUrl, isValidFacebookGroupUrl } from '../lib/radarRules';
import type { MonitoredGroup } from '../types/radar';

interface GroupsManagerViewProps {
  groups: MonitoredGroup[];
  isCloudMode: boolean;
  onAddGroup: (input: {
    name: string;
    url: string;
    active: boolean;
    max_posts: number;
  }) => Promise<void>;
  onUpdateGroup: (
    index: number,
    group: MonitoredGroup,
    updates: { name: string; url: string; active: boolean; max_posts: number }
  ) => Promise<void>;
  onToggleGroup: (index: number, group: MonitoredGroup) => Promise<void>;
  onUpdateGroupMaxPosts: (index: number, group: MonitoredGroup, maxPosts: number) => Promise<void>;
  onRemoveGroup: (index: number, group: MonitoredGroup) => Promise<void>;
}

export function GroupsManagerView({
  groups,
  isCloudMode,
  onAddGroup,
  onUpdateGroup,
  onToggleGroup,
  onUpdateGroupMaxPosts,
  onRemoveGroup,
}: GroupsManagerViewProps) {
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [maxPosts, setMaxPosts] = useState('100');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmRemoveKey, setConfirmRemoveKey] = useState<string | null>(null);

  const [editingRowKey, setEditingRowKey] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editUrl, setEditUrl] = useState('');
  const [editMaxPosts, setEditMaxPosts] = useState('100');
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  const activeCount = groups.filter((g) => g.active).length;

  async function handleAddGroup(event: FormEvent) {
    event.preventDefault();
    setError(null);

    const trimmedName = name.trim();
    const trimmedUrl = url.trim();
    const parsedMax = Number(maxPosts);

    if (trimmedName.length < 3) {
      setError('Informe um nome de grupo com pelo menos 3 caracteres.');
      return;
    }
    if (!isValidFacebookGroupUrl(trimmedUrl)) {
      setError(
        'Use uma URL válida de grupo do Facebook (ex.: https://www.facebook.com/groups/seu-grupo/).'
      );
      return;
    }
    if (!Number.isFinite(parsedMax) || parsedMax < 1 || parsedMax > 150) {
      setError('O limite de posts por ciclo deve estar entre 1 e 150.');
      return;
    }

    setSaving(true);
    try {
      await onAddGroup({
        name: trimmedName,
        url: trimmedUrl,
        active: true,
        max_posts: Math.round(parsedMax),
      });
      setName('');
      setUrl('');
      setMaxPosts('100');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível salvar o grupo.');
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleActive(index: number, group: MonitoredGroup) {
    setError(null);
    try {
      await onToggleGroup(index, group);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao atualizar status do grupo.');
    }
  }

  async function handleRemoveGroup(index: number, group: MonitoredGroup) {
    setError(null);
    try {
      await onRemoveGroup(index, group);
      setConfirmRemoveKey(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao remover grupo.');
    }
  }

  function startEditGroup(rowKey: string, group: MonitoredGroup) {
    setConfirmRemoveKey(null);
    setEditError(null);
    setEditingRowKey(rowKey);
    setEditName(group.name);
    setEditUrl(group.url);
    setEditMaxPosts(String(group.max_posts));
  }

  function cancelEditGroup() {
    setEditingRowKey(null);
    setEditError(null);
  }

  async function handleSaveEdit(index: number, group: MonitoredGroup) {
    setEditError(null);
    const trimmedName = editName.trim();
    const trimmedUrl = editUrl.trim();
    const parsedMax = Number(editMaxPosts);

    if (trimmedName.length < 3) {
      setEditError('Informe um nome de grupo com pelo menos 3 caracteres.');
      return;
    }
    if (!isValidFacebookGroupUrl(trimmedUrl)) {
      setEditError(
        'Use uma URL válida de grupo do Facebook (ex.: https://www.facebook.com/groups/seu-grupo/).'
      );
      return;
    }
    if (!Number.isFinite(parsedMax) || parsedMax < 1 || parsedMax > 150) {
      setEditError('O limite de posts por ciclo deve estar entre 1 e 150.');
      return;
    }

    setSavingEdit(true);
    try {
      await onUpdateGroup(index, group, {
        name: trimmedName,
        url: trimmedUrl,
        active: group.active,
        max_posts: Math.round(parsedMax),
      });
      setEditingRowKey(null);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : 'Não foi possível salvar a edição.');
    } finally {
      setSavingEdit(false);
    }
  }

  function renderMaxPostsSelect(idx: number, group: MonitoredGroup) {
    return (
      <select
        aria-label={`Máximo de posts para ${group.name}`}
        value={group.max_posts}
        onChange={(e) => {
          const nextVal = Number(e.target.value);
          if (Number.isFinite(nextVal)) {
            onUpdateGroupMaxPosts(idx, group, nextVal).catch((err) => {
              setError(
                err instanceof Error
                  ? err.message
                  : 'Erro ao atualizar limite de posts do grupo.'
              );
            });
          }
        }}
        className="h-9 px-2.5 rounded-[8px] border border-border-strong bg-surface hover:border-text-aux text-xs font-medium font-mono tabular-nums text-text-primary transition-colors cursor-pointer"
      >
        {Array.from(new Set([15, 30, 50, 100, 150, group.max_posts]))
          .sort((a, b) => a - b)
          .map((val) => (
            <option key={val} value={val}>
              {val} posts
            </option>
          ))}
      </select>
    );
  }

  function renderStatusSwitch(idx: number, group: MonitoredGroup) {
    return (
      <button
        type="button"
        role="switch"
        aria-checked={group.active}
        onClick={() => handleToggleActive(idx, group)}
        aria-label={`${group.active ? 'Desativar' : 'Ativar'} monitoramento do grupo ${group.name}`}
        className="inline-flex items-center gap-2.5 min-h-[40px] px-2 -mx-2 rounded-[9px] hover:bg-surface-hover transition-colors cursor-pointer"
      >
        <span
          aria-hidden="true"
          className={`relative inline-flex h-[22px] w-10 shrink-0 items-center rounded-full transition-colors duration-150 ${
            group.active ? 'bg-success' : 'bg-border-strong'
          }`}
        >
          <span
            className={`inline-block h-4 w-4 rounded-full bg-surface shadow-xs transition-transform duration-150 ${
              group.active ? 'translate-x-[21px]' : 'translate-x-[3px]'
            }`}
          />
        </span>
        <span
          className={`text-xs font-medium ${
            group.active ? 'text-text-primary' : 'text-text-secondary'
          }`}
        >
          {group.active ? 'Ativo' : 'Inativo'}
        </span>
      </button>
    );
  }

  function renderRemoveAction(idx: number, group: MonitoredGroup, rowKey: string) {
    const isConfirming = confirmRemoveKey === rowKey;
    if (isConfirming) {
      return (
        <div className="inline-flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void handleRemoveGroup(idx, group)}
            className="inline-flex items-center justify-center px-3 min-h-[36px] rounded-[8px] bg-danger hover:bg-danger/90 text-white text-xs font-semibold transition-colors cursor-pointer"
          >
            Confirmar
          </button>
          <button
            type="button"
            onClick={() => setConfirmRemoveKey(null)}
            className="inline-flex items-center justify-center px-2.5 min-h-[36px] rounded-[8px] border border-border-strong bg-surface hover:bg-surface-hover text-text-secondary text-xs font-semibold transition-colors cursor-pointer"
          >
            Cancelar
          </button>
        </div>
      );
    }

    return (
      <button
        type="button"
        onClick={() => setConfirmRemoveKey(rowKey)}
        aria-label={`Remover grupo ${group.name}`}
        className="inline-flex items-center justify-center gap-1.5 px-2.5 min-h-[36px] rounded-[8px] border border-transparent text-xs font-medium text-text-secondary hover:text-danger hover:bg-danger-soft hover:border-danger-border transition-colors cursor-pointer"
      >
        <Trash2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span>Remover</span>
      </button>
    );
  }

  return (
    <section className="space-y-6 animate-radar-enter" aria-labelledby="groups-heading">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <div className="flex items-center gap-2.5">
            <Users className="w-5 h-5 text-text-primary shrink-0" aria-hidden="true" />
            <h1
              id="groups-heading"
              className="text-[24px] sm:text-[26px] font-bold tracking-[-0.025em] text-text-primary leading-tight"
            >
              Grupos Monitorados
            </h1>
          </div>
          <p className="text-[13.5px] text-text-secondary mt-1 max-w-[68ch]">
            {isCloudMode
              ? 'Gerencie os grupos monitorados na nuvem com sincronização automática no Google.'
              : 'Gerencie os grupos monitorados localmente e sincronize com o Google.'}
          </p>
        </div>

        <span className="inline-flex items-center gap-1.5 self-start sm:self-auto px-3 py-1.5 rounded-full bg-success-soft border border-success-border/70 text-xs font-semibold text-success-text font-mono tabular-nums whitespace-nowrap">
          <span className="w-2 h-2 rounded-full bg-success shrink-0" aria-hidden="true" />
          <span>
            {activeCount} {activeCount === 1 ? 'grupo' : 'grupos'}
          </span>
        </span>
      </div>

      {/* Add Group Form Card */}
      <form
        onSubmit={handleAddGroup}
        className="bg-surface border border-border rounded-2xl p-5 sm:p-6 space-y-4 shadow-[0_2px_8px_rgba(16,24,40,0.04)]"
      >
        <div className="flex items-start gap-3">
          <span
            aria-hidden="true"
            className="w-8 h-8 rounded-[9px] bg-surface-subtle inline-flex items-center justify-center text-text-primary shrink-0 mt-0.5"
          >
            <Plus className="w-4 h-4" />
          </span>
          <div>
            <h2 className="text-[15.5px] font-semibold tracking-[-0.015em] text-text-primary">
              Adicionar grupo do Facebook
            </h2>
            <p className="text-xs text-text-secondary mt-0.5">
              Cole o link direto do grupo público ou privado em que sua conta do Chrome já participa.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-end">
          <div className="lg:col-span-4">
            <label
              htmlFor="group-name-input"
              className="block text-xs font-semibold text-text-primary mb-1.5"
            >
              Nome do grupo
            </label>
            <input
              id="group-name-input"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Ex.: Classificados - Região Sul"
              className="w-full h-10 px-3 rounded-[9px] border border-border-strong bg-surface hover:border-text-aux text-[13.5px] text-text-primary placeholder:text-text-aux transition-colors"
            />
          </div>

          <div className="lg:col-span-4">
            <label
              htmlFor="group-url-input"
              className="block text-xs font-semibold text-text-primary mb-1.5"
            >
              URL do grupo no Facebook
            </label>
            <input
              id="group-url-input"
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://www.facebook.com/groups/..."
              className="w-full h-10 px-3 rounded-[9px] border border-border-strong bg-surface hover:border-text-aux text-[13.5px] text-text-primary placeholder:text-text-aux transition-colors"
            />
          </div>

          <div className="lg:col-span-2">
            <label
              htmlFor="group-max-input"
              className="block text-xs font-semibold text-text-primary mb-1.5"
            >
              Máx. posts
            </label>
            <input
              id="group-max-input"
              type="number"
              min={1}
              max={150}
              value={maxPosts}
              onChange={(e) => setMaxPosts(e.target.value)}
              className="w-full h-10 px-3 rounded-[9px] border border-border-strong bg-surface hover:border-text-aux text-[13.5px] font-mono tabular-nums text-text-primary transition-colors"
            />
          </div>

          <div className="lg:col-span-2">
            <button
              type="submit"
              disabled={saving}
              className="w-full inline-flex items-center justify-center gap-1.5 px-4 h-10 rounded-[9px] bg-ink hover:bg-ink-hover active:bg-ink-active text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 disabled:opacity-60 cursor-pointer"
            >
              <Plus className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>{saving ? 'Salvando...' : 'Adicionar Grupo'}</span>
            </button>
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="px-4 py-3 rounded-xl border border-danger-border bg-danger-soft text-xs font-medium text-danger"
          >
            {error}
          </div>
        )}

        <p className="text-xs text-text-secondary">
          Recomendado: entre 30 e 100 posts por ciclo para equilíbrio entre cobertura e velocidade.
        </p>
      </form>

      {/* Group List: Desktop Table + Mobile Cards */}
      {groups.length === 0 ? (
        <div className="bg-surface border border-border rounded-2xl px-6 py-12 text-center space-y-2.5 shadow-[0_2px_8px_rgba(16,24,40,0.04)]">
          <div className="w-11 h-11 rounded-full bg-surface-subtle inline-flex items-center justify-center text-text-secondary mx-auto">
            <Layers className="w-5 h-5" aria-hidden="true" />
          </div>
          <h2 className="text-[15.5px] font-semibold text-text-primary">
            Nenhum grupo cadastrado ainda
          </h2>
          <p className="text-[13.5px] text-text-secondary max-w-md mx-auto">
            Adicione acima o link do primeiro grupo do Facebook para iniciar o monitoramento.
          </p>
        </div>
      ) : (
        <>
          {/* Desktop table */}
          <div className="hidden md:block bg-surface border border-border rounded-2xl overflow-hidden shadow-[0_2px_8px_rgba(16,24,40,0.04)]">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-border text-xs font-semibold text-text-secondary">
                    <th className="py-3.5 px-6">Grupo</th>
                    <th className="py-3.5 px-4 whitespace-nowrap">Limite / ciclo</th>
                    <th className="py-3.5 px-4 whitespace-nowrap">Monitoramento</th>
                    <th className="py-3.5 px-6 text-right whitespace-nowrap">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border text-[13.5px]">
                  {groups.map((group, idx) => {
                    const rowKey = `${group.id ?? group.url}-${idx}`;
                    const isEditing = editingRowKey === rowKey;

                    if (isEditing) {
                      return (
                        <tr key={rowKey} data-testid={`edit-group-row-${idx}`} className="bg-surface-inset/70">
                          <td colSpan={4} className="py-4 px-6">
                            <div className="space-y-3">
                              <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-end">
                                <div className="lg:col-span-4">
                                  <label
                                    htmlFor={`edit-group-name-${idx}`}
                                    className="block text-[11.5px] font-semibold text-text-primary mb-1"
                                  >
                                    Nome do grupo
                                  </label>
                                  <input
                                    id={`edit-group-name-${idx}`}
                                    data-testid="edit-group-name-input"
                                    type="text"
                                    maxLength={120}
                                    value={editName}
                                    onChange={(e) => setEditName(e.target.value)}
                                    className="w-full h-9 px-3 rounded-[8px] border border-border-strong bg-surface text-xs text-text-primary"
                                  />
                                </div>
                                <div className="lg:col-span-5">
                                  <label
                                    htmlFor={`edit-group-url-${idx}`}
                                    className="block text-[11.5px] font-semibold text-text-primary mb-1"
                                  >
                                    URL do grupo no Facebook
                                  </label>
                                  <input
                                    id={`edit-group-url-${idx}`}
                                    data-testid="edit-group-url-input"
                                    type="url"
                                    value={editUrl}
                                    onChange={(e) => setEditUrl(e.target.value)}
                                    className="w-full h-9 px-3 rounded-[8px] border border-border-strong bg-surface text-xs font-mono text-text-primary"
                                  />
                                </div>
                                <div className="lg:col-span-1">
                                  <label
                                    htmlFor={`edit-group-max-${idx}`}
                                    className="block text-[11.5px] font-semibold text-text-primary mb-1"
                                  >
                                    Máx.
                                  </label>
                                  <input
                                    id={`edit-group-max-${idx}`}
                                    type="number"
                                    min={1}
                                    max={150}
                                    value={editMaxPosts}
                                    onChange={(e) => setEditMaxPosts(e.target.value)}
                                    className="w-full h-9 px-2.5 rounded-[8px] border border-border-strong bg-surface text-xs font-mono tabular-nums text-text-primary"
                                  />
                                </div>
                                <div className="lg:col-span-2 flex items-center justify-end gap-1.5">
                                  <button
                                    type="button"
                                    data-testid="save-group-edit-btn"
                                    disabled={savingEdit}
                                    onClick={() => void handleSaveEdit(idx, group)}
                                    className="inline-flex items-center justify-center gap-1 px-3 h-9 rounded-[8px] bg-ink hover:bg-ink-hover text-white text-xs font-semibold transition-colors disabled:opacity-60 cursor-pointer"
                                  >
                                    <Check className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                                    <span>{savingEdit ? 'Salvando...' : 'Salvar'}</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={cancelEditGroup}
                                    disabled={savingEdit}
                                    aria-label="Cancelar edição do grupo"
                                    className="inline-flex items-center justify-center px-2.5 h-9 rounded-[8px] border border-border-strong bg-surface hover:bg-surface-hover text-text-secondary text-xs font-semibold transition-colors cursor-pointer"
                                  >
                                    <X className="w-3.5 h-3.5" aria-hidden="true" />
                                  </button>
                                </div>
                              </div>
                              {editError && (
                                <p role="alert" className="text-xs font-medium text-danger">
                                  {editError}
                                </p>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    }

                    return (
                      <tr
                        key={rowKey}
                        className="hover:bg-surface-hover/60 transition-colors"
                      >
                        <td className="py-4 px-6 max-w-md">
                          <div className="font-semibold text-text-primary break-words">
                            {group.name}
                          </div>
                          {isSafeHttpUrl(group.url) ? (
                            <a
                              href={group.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              title={group.url}
                              className="inline-flex items-center gap-1 text-xs text-text-secondary hover:text-text-primary font-mono mt-0.5 max-w-full"
                            >
                              <span className="truncate">{group.url}</span>
                              <ExternalLink className="w-3 h-3 shrink-0" aria-hidden="true" />
                            </a>
                          ) : (
                            <span className="text-xs text-text-secondary font-mono truncate block mt-0.5">
                              {group.url}
                            </span>
                          )}
                        </td>

                        <td className="py-4 px-4 whitespace-nowrap">
                          {renderMaxPostsSelect(idx, group)}
                        </td>

                        <td className="py-4 px-4 whitespace-nowrap">
                          {renderStatusSwitch(idx, group)}
                        </td>

                        <td className="py-4 px-6 text-right whitespace-nowrap">
                          <div className="inline-flex items-center justify-end gap-1">
                            <button
                              type="button"
                              data-testid={`edit-group-btn-${idx}`}
                              onClick={() => startEditGroup(rowKey, group)}
                              aria-label={`Editar grupo ${group.name}`}
                              className="inline-flex items-center justify-center gap-1.5 px-2.5 min-h-[36px] rounded-[8px] border border-transparent text-xs font-medium text-text-secondary hover:text-text-primary hover:bg-surface-hover hover:border-border-strong transition-colors cursor-pointer"
                            >
                              <Pencil className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                              <span>Editar</span>
                            </button>
                            {renderRemoveAction(idx, group, rowKey)}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Mobile cards */}
          <div className="md:hidden space-y-3">
            {groups.map((group, idx) => {
              const rowKey = `${group.id ?? group.url}-${idx}`;
              const isEditing = editingRowKey === rowKey;

              if (isEditing) {
                return (
                  <div
                    key={rowKey}
                    className="bg-surface border border-border-strong rounded-2xl p-4 space-y-3 shadow-[0_2px_8px_rgba(16,24,40,0.04)]"
                  >
                    <div>
                      <label
                        htmlFor={`mobile-edit-name-${idx}`}
                        className="block text-xs font-semibold text-text-primary mb-1"
                      >
                        Nome do grupo
                      </label>
                      <input
                        id={`mobile-edit-name-${idx}`}
                        type="text"
                        maxLength={120}
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                        className="w-full h-9 px-3 rounded-[8px] border border-border-strong bg-surface text-xs text-text-primary"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor={`mobile-edit-url-${idx}`}
                        className="block text-xs font-semibold text-text-primary mb-1"
                      >
                        URL do grupo no Facebook
                      </label>
                      <input
                        id={`mobile-edit-url-${idx}`}
                        type="url"
                        value={editUrl}
                        onChange={(e) => setEditUrl(e.target.value)}
                        className="w-full h-9 px-3 rounded-[8px] border border-border-strong bg-surface text-xs font-mono text-text-primary"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor={`mobile-edit-max-${idx}`}
                        className="block text-xs font-semibold text-text-primary mb-1"
                      >
                        Máx. posts por ciclo
                      </label>
                      <input
                        id={`mobile-edit-max-${idx}`}
                        type="number"
                        min={1}
                        max={150}
                        value={editMaxPosts}
                        onChange={(e) => setEditMaxPosts(e.target.value)}
                        className="w-full h-9 px-3 rounded-[8px] border border-border-strong bg-surface text-xs font-mono tabular-nums text-text-primary"
                      />
                    </div>
                    {editError && (
                      <p role="alert" className="text-xs font-medium text-danger">
                        {editError}
                      </p>
                    )}
                    <div className="flex items-center justify-end gap-2 pt-2 border-t border-border">
                      <button
                        type="button"
                        onClick={cancelEditGroup}
                        disabled={savingEdit}
                        className="inline-flex items-center justify-center px-3 h-9 rounded-[8px] border border-border-strong bg-surface hover:bg-surface-hover text-text-secondary text-xs font-semibold cursor-pointer"
                      >
                        Cancelar
                      </button>
                      <button
                        type="button"
                        disabled={savingEdit}
                        onClick={() => void handleSaveEdit(idx, group)}
                        className="inline-flex items-center justify-center gap-1 px-3.5 h-9 rounded-[8px] bg-ink hover:bg-ink-hover text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
                      >
                        <Check className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        <span>{savingEdit ? 'Salvando...' : 'Salvar'}</span>
                      </button>
                    </div>
                  </div>
                );
              }

              return (
                <div
                  key={rowKey}
                  className="bg-surface border border-border rounded-2xl p-4 space-y-3.5 shadow-[0_2px_8px_rgba(16,24,40,0.04)]"
                >
                  <div className="min-w-0">
                    <div className="font-semibold text-sm text-text-primary break-words">
                      {group.name}
                    </div>
                    {isSafeHttpUrl(group.url) ? (
                      <a
                        href={group.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-xs text-text-secondary hover:text-text-primary font-mono mt-1 break-all"
                      >
                        <span>{group.url}</span>
                        <ExternalLink className="w-3 h-3 shrink-0" aria-hidden="true" />
                      </a>
                    ) : (
                      <span className="text-xs text-text-secondary font-mono break-all block mt-1">
                        {group.url}
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-border">
                    {renderStatusSwitch(idx, group)}
                    <div className="flex flex-wrap items-center gap-1.5">
                      {renderMaxPostsSelect(idx, group)}
                      <button
                        type="button"
                        onClick={() => startEditGroup(rowKey, group)}
                        aria-label={`Editar grupo ${group.name}`}
                        className="inline-flex items-center justify-center gap-1 px-2.5 min-h-[36px] rounded-[8px] border border-border-strong bg-surface hover:bg-surface-hover text-xs font-medium text-text-primary transition-colors cursor-pointer"
                      >
                        <Pencil className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        <span>Editar</span>
                      </button>
                      {renderRemoveAction(idx, group, rowKey)}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}
