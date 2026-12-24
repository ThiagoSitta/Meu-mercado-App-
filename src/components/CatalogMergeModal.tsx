import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Barcode,
  Building2,
  Check,
  CheckCircle2,
  GitMerge,
  Loader2,
  Package,
  Search,
  ShieldCheck,
  Sparkles,
  Store,
  X,
} from 'lucide-react';
import type { CatalogItem } from '../types';
import {
  buildMergedCatalogPreview,
  type CatalogHistorySummary,
  type DuplicateCatalogGroup,
} from '../utils/catalogDuplicates';
import { formatBRL, normalizeEan } from '../utils/format';

export interface MergeResult {
  mergedCount: number;
  updatedHistoryItems: number;
  mergedDescription: string;
}

interface Props {
  open: boolean;
  onClose: () => void;
  catalogItems: CatalogItem[];
  groups: DuplicateCatalogGroup[];
  historyMap: Map<string, CatalogHistorySummary>;
  onMergeGroup: (primary: CatalogItem, duplicates: CatalogItem[]) => Promise<MergeResult>;
}

type ModalTab = 'suggestions' | 'manual';

export const CatalogMergeModal: React.FC<Props> = ({
  open,
  onClose,
  catalogItems,
  groups,
  historyMap,
  onMergeGroup,
}) => {
  const [tab, setTab] = useState<ModalTab>('suggestions');
  const [dismissedGroupIds, setDismissedGroupIds] = useState<Set<string>>(new Set());
  const [primaryByGroup, setPrimaryByGroup] = useState<Record<string, string>>({});
  const [includedByGroup, setIncludedByGroup] = useState<Record<string, Set<string>>>({});
  const [mergingGroupId, setMergingGroupId] = useState<string | null>(null);
  const [batchMergingExact, setBatchMergingExact] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [modalNotice, setModalNotice] = useState<string | null>(null);

  // Manual merge state
  const [manualSearch, setManualSearch] = useState('');
  const [manualSelectedIds, setManualSelectedIds] = useState<string[]>([]);
  const [manualPrimaryId, setManualPrimaryId] = useState<string>('');
  const [mergingManual, setMergingManual] = useState(false);

  // Reset transient feedback when opening modal
  useEffect(() => {
    if (!open) return;
    setModalError(null);
    setModalNotice(null);
    setDismissedGroupIds(new Set());
    setManualSearch('');
    setManualSelectedIds([]);
    setManualPrimaryId('');
    setTab(groups.length > 0 ? 'suggestions' : 'manual');
  }, [open]);

  // Keep per-group selections initialized as groups update
  useEffect(() => {
    setPrimaryByGroup((prev) => {
      const next = { ...prev };
      for (const g of groups) {
        if (!next[g.id] || !g.items.some((i) => i.id === next[g.id])) {
          next[g.id] = g.recommendedPrimaryId;
        }
      }
      return next;
    });
    setIncludedByGroup((prev) => {
      const next = { ...prev };
      for (const g of groups) {
        const existing = next[g.id];
        if (!existing) {
          next[g.id] = new Set(g.items.map((i) => i.id));
        } else {
          // Prune removed IDs while preserving user choices
          const validIds = new Set(g.items.map((i) => i.id));
          const pruned = new Set<string>();
          existing.forEach((id) => {
            if (validIds.has(id)) pruned.add(id);
          });
          next[g.id] = pruned;
        }
      }
      return next;
    });
  }, [groups]);

  const visibleGroups = useMemo(
    () => groups.filter((g) => !dismissedGroupIds.has(g.id)),
    [groups, dismissedGroupIds],
  );

  const exactGroups = useMemo(
    () => visibleGroups.filter((g) => g.reason === 'same_ean' || g.reason === 'same_description'),
    [visibleGroups],
  );

  const catalogById = useMemo(() => {
    const map = new Map<string, CatalogItem>();
    catalogItems.forEach((c) => map.set(c.id, c));
    return map;
  }, [catalogItems]);

  const manualSelectedItems = useMemo(
    () =>
      manualSelectedIds
        .map((id) => catalogById.get(id))
        .filter((item): item is CatalogItem => Boolean(item)),
    [manualSelectedIds, catalogById],
  );

  useEffect(() => {
    if (manualSelectedItems.length === 0) {
      if (manualPrimaryId) setManualPrimaryId('');
      return;
    }
    if (!manualSelectedItems.some((i) => i.id === manualPrimaryId)) {
      setManualPrimaryId(manualSelectedItems[0].id);
    }
  }, [manualSelectedItems, manualPrimaryId]);

  const manualFilteredCatalog = useMemo(() => {
    const q = manualSearch.trim().toLowerCase();
    const list = catalogItems.filter((item) => {
      if (!q) return true;
      return (
        item.description.toLowerCase().includes(q) ||
        (item.ean || '').toLowerCase().includes(q) ||
        (item.brand || '').toLowerCase().includes(q) ||
        (item.category || '').toLowerCase().includes(q)
      );
    });
    return list.slice(0, 80);
  }, [catalogItems, manualSearch]);

  const manualConflictingEans = useMemo(() => {
    const valid = new Set(
      manualSelectedItems
        .map((i) => normalizeEan(i.ean))
        .filter((e) => /^\d{8,14}$/.test(e)),
    );
    return valid.size > 1 ? Array.from(valid) : [];
  }, [manualSelectedItems]);

  const manualPreview = useMemo(() => {
    if (manualSelectedItems.length < 2) return null;
    const primary =
      manualSelectedItems.find((i) => i.id === manualPrimaryId) ?? manualSelectedItems[0];
    const duplicates = manualSelectedItems.filter((i) => i.id !== primary.id);
    return {
      primary,
      duplicates,
      merged: buildMergedCatalogPreview(primary, duplicates),
    };
  }, [manualSelectedItems, manualPrimaryId]);

  if (!open) return null;

  const isBusy = mergingGroupId !== null || batchMergingExact || mergingManual;

  const toggleGroupItem = (group: DuplicateCatalogGroup, itemId: string) => {
    setIncludedByGroup((prev) => {
      const current = new Set(prev[group.id] ?? group.items.map((i) => i.id));
      if (current.has(itemId)) {
        current.delete(itemId);
      } else {
        current.add(itemId);
      }
      // If unchecked item was primary, pick another checked item as primary
      if (!current.has(primaryByGroup[group.id] ?? group.recommendedPrimaryId)) {
        const fallback = group.items.find((i) => current.has(i.id));
        if (fallback) {
          setPrimaryByGroup((p) => ({ ...p, [group.id]: fallback.id }));
        }
      }
      return { ...prev, [group.id]: current };
    });
  };

  const selectGroupPrimary = (group: DuplicateCatalogGroup, itemId: string) => {
    setPrimaryByGroup((prev) => ({ ...prev, [group.id]: itemId }));
    setIncludedByGroup((prev) => {
      const current = new Set(prev[group.id] ?? group.items.map((i) => i.id));
      current.add(itemId);
      return { ...prev, [group.id]: current };
    });
  };

  const describeInheritedFields = (primary: CatalogItem, duplicates: CatalogItem[]): string[] => {
    const merged = buildMergedCatalogPreview(primary, duplicates);
    const notes: string[] = [];
    if (!normalizeEan(primary.ean) && merged.ean) notes.push(`EAN ${merged.ean}`);
    if (!primary.photoThumb && merged.photoThumb) notes.push('foto em miniatura');
    if (!primary.brand && merged.brand) notes.push(`fabricante ${merged.brand}`);
    if (!primary.category && merged.category) notes.push(`categoria ${merged.category}`);
    if (primary.packQuantity === undefined && merged.packQuantity !== undefined) {
      notes.push(`pacote (${merged.packQuantity} un.)`);
    }
    if (primary.weightKg === undefined && merged.weightKg !== undefined) {
      notes.push(`peso (${merged.weightKg} kg)`);
    }
    return notes;
  };

  const handleMergeSingleGroup = async (group: DuplicateCatalogGroup) => {
    const includedSet = includedByGroup[group.id] ?? new Set(group.items.map((i) => i.id));
    const selected = group.items.filter((i) => includedSet.has(i.id));
    if (selected.length < 2) return;

    const primaryId = primaryByGroup[group.id] ?? group.recommendedPrimaryId;
    const primary = selected.find((i) => i.id === primaryId) ?? selected[0];
    const duplicates = selected.filter((i) => i.id !== primary.id);

    setMergingGroupId(group.id);
    setModalError(null);
    setModalNotice(null);
    try {
      const res = await onMergeGroup(primary, duplicates);
      setModalNotice(
        `${res.mergedCount + 1} itens combinados em "${res.mergedDescription}". ${
          res.updatedHistoryItems > 0
            ? `${res.updatedHistoryItems} registro(s) de compras unificados no histórico.`
            : 'Todo o histórico e comparativos entre mercados foram preservados.'
        }`,
      );
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Não foi possível combinar os itens.');
    } finally {
      setMergingGroupId(null);
    }
  };

  const handleMergeAllExact = async () => {
    if (exactGroups.length === 0) return;
    setBatchMergingExact(true);
    setModalError(null);
    setModalNotice(null);
    let totalRemoved = 0;
    let totalHistory = 0;
    let groupsDone = 0;
    try {
      for (const group of exactGroups) {
        const includedSet = includedByGroup[group.id] ?? new Set(group.items.map((i) => i.id));
        const selected = group.items.filter((i) => includedSet.has(i.id));
        if (selected.length < 2) continue;
        const primaryId = primaryByGroup[group.id] ?? group.recommendedPrimaryId;
        const primary = selected.find((i) => i.id === primaryId) ?? selected[0];
        const duplicates = selected.filter((i) => i.id !== primary.id);
        if (duplicates.length === 0) continue;

        const res = await onMergeGroup(primary, duplicates);
        totalRemoved += res.mergedCount;
        totalHistory += res.updatedHistoryItems;
        groupsDone += 1;
      }
      if (groupsDone > 0) {
        setModalNotice(
          `${groupsDone} grupo(s) idênticos combinados (${totalRemoved} duplicado(s) removidos e ${totalHistory} registro(s) de compras unificados).`,
        );
      }
    } catch (err) {
      setModalError(
        err instanceof Error ? err.message : 'Ocorreu um erro ao combinar os grupos idênticos.',
      );
    } finally {
      setBatchMergingExact(false);
    }
  };

  const toggleManualSelection = (itemId: string) => {
    setManualSelectedIds((prev) =>
      prev.includes(itemId) ? prev.filter((id) => id !== itemId) : [...prev, itemId],
    );
  };

  const handleMergeManual = async () => {
    if (!manualPreview) return;
    setMergingManual(true);
    setModalError(null);
    setModalNotice(null);
    try {
      const res = await onMergeGroup(manualPreview.primary, manualPreview.duplicates);
      setManualSelectedIds([]);
      setManualPrimaryId('');
      setModalNotice(
        `${res.mergedCount + 1} itens combinados em "${res.mergedDescription}". ${
          res.updatedHistoryItems > 0
            ? `${res.updatedHistoryItems} registro(s) de compras unificados.`
            : 'Histórico de compras preservado.'
        }`,
      );
    } catch (err) {
      setModalError(
        err instanceof Error ? err.message : 'Não foi possível combinar os itens selecionados.',
      );
    } finally {
      setMergingManual(false);
    }
  };

  const renderHistoryBadge = (itemId: string) => {
    const info = historyMap.get(itemId);
    if (!info || info.purchaseCount === 0) {
      return (
        <span className="inline-flex items-center gap-1 text-[11px] text-slate-400">
          Sem compras registradas
        </span>
      );
    }
    const marketPreview =
      info.supermarkets.length > 0
        ? ` (${info.supermarkets.slice(0, 2).join(', ')}${info.supermarkets.length > 2 ? ` +${info.supermarkets.length - 2}` : ''})`
        : '';
    return (
      <span
        className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700"
        title={info.supermarkets.join(', ')}
      >
        <Store className="w-3 h-3 shrink-0" />
        {info.purchaseCount} compra{info.purchaseCount > 1 ? 's' : ''} · {info.supermarketCount}{' '}
        mercado{info.supermarketCount !== 1 ? 's' : ''}
        <span className="text-slate-500 font-normal truncate max-w-[180px]">{marketPreview}</span>
      </span>
    );
  };

  const reasonBadge = (group: DuplicateCatalogGroup) => {
    if (group.reason === 'same_ean') {
      return (
        <span className="inline-flex items-center gap-1 rounded-lg bg-emerald-100 text-emerald-800 px-2 py-0.5 text-[11px] font-semibold">
          <Barcode className="w-3 h-3" />
          {group.label}
        </span>
      );
    }
    if (group.reason === 'same_description') {
      return (
        <span className="inline-flex items-center gap-1 rounded-lg bg-sky-100 text-sky-800 px-2 py-0.5 text-[11px] font-semibold">
          <CheckCircle2 className="w-3 h-3" />
          Mesma descrição
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 rounded-lg bg-amber-100 text-amber-800 px-2 py-0.5 text-[11px] font-semibold">
        <Sparkles className="w-3 h-3" />
        {group.label}
      </span>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 backdrop-blur-xs p-3 sm:p-4"
      onClick={() => {
        if (!isBusy) onClose();
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-3xl max-h-[90vh] flex flex-col rounded-2xl bg-white border border-slate-200 shadow-2xl overflow-hidden"
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-100 flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-50 border border-emerald-100 flex items-center justify-center shrink-0">
              <GitMerge className="w-5 h-5 text-emerald-600" />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900">Combinar itens duplicados</h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Unifique itens com mesmo EAN ou descrição parecida mantendo um único cadastro limpo.
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isBusy}
            onClick={onClose}
            aria-label="Fechar"
            className="min-h-[36px] min-w-[36px] rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 disabled:opacity-40"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* History safety guarantee */}
        <div className="px-5 py-3 bg-emerald-50/75 border-b border-emerald-100 flex items-start gap-2.5 text-xs text-emerald-900">
          <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
          <p className="leading-relaxed">
            <strong>Histórico e comparativos preservados:</strong> nenhuma compra anterior é
            apagada. Os registros de todos os supermercados continuam intactos e passam a ser
            comparados sob o item principal escolhido.
          </p>
        </div>

        {/* Tabs */}
        <div className="px-5 pt-3 border-b border-slate-100 flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setTab('suggestions')}
              className={`px-3.5 py-2 text-xs font-semibold border-b-2 transition-colors ${
                tab === 'suggestions'
                  ? 'border-emerald-600 text-emerald-700'
                  : 'border-transparent text-slate-500 hover:text-slate-800'
              }`}
            >
              Sugestões automáticas ({visibleGroups.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('manual')}
              className={`px-3.5 py-2 text-xs font-semibold border-b-2 transition-colors ${
                tab === 'manual'
                  ? 'border-emerald-600 text-emerald-700'
                  : 'border-transparent text-slate-500 hover:text-slate-800'
              }`}
            >
              Combinar manualmente
            </button>
          </div>

          {tab === 'suggestions' && exactGroups.length > 0 && (
            <button
              type="button"
              disabled={isBusy}
              onClick={handleMergeAllExact}
              className="mb-2 min-h-[34px] inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              {batchMergingExact ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <GitMerge className="w-3.5 h-3.5" />
              )}
              Combinar todos os idênticos ({exactGroups.length})
            </button>
          )}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {modalError && (
            <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700 flex items-center justify-between gap-2">
              <span>{modalError}</span>
              <button
                type="button"
                onClick={() => setModalError(null)}
                className="text-red-500 hover:text-red-800"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {modalNotice && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-900 flex items-center justify-between gap-2">
              <span className="flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                {modalNotice}
              </span>
              <button
                type="button"
                onClick={() => setModalNotice(null)}
                className="text-emerald-600 hover:text-emerald-900"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {tab === 'suggestions' ? (
            visibleGroups.length === 0 ? (
              <div className="py-12 text-center space-y-3">
                <div className="w-12 h-12 rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center mx-auto">
                  <CheckCircle2 className="w-6 h-6" />
                </div>
                <div>
                  <h4 className="text-sm font-semibold text-slate-900">
                    Nenhuma duplicidade detectada automaticamente
                  </h4>
                  <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
                    Seu cadastro não possui itens com o mesmo EAN ou descrições muito parecidas no
                    momento. Se preferir, você ainda pode selecionar itens manualmente para combinar.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setTab('manual')}
                  className="min-h-[38px] inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Combinar manualmente
                </button>
              </div>
            ) : (
              <div className="space-y-4">
                {visibleGroups.map((group) => {
                  const includedSet =
                    includedByGroup[group.id] ?? new Set(group.items.map((i) => i.id));
                  const selectedItems = group.items.filter((i) => includedSet.has(i.id));
                  const primaryId = primaryByGroup[group.id] ?? group.recommendedPrimaryId;
                  const primaryItem =
                    selectedItems.find((i) => i.id === primaryId) ?? selectedItems[0];
                  const dupItems = primaryItem
                    ? selectedItems.filter((i) => i.id !== primaryItem.id)
                    : [];
                  const inherited =
                    primaryItem && dupItems.length > 0
                      ? describeInheritedFields(primaryItem, dupItems)
                      : [];
                  const isGroupMerging = mergingGroupId === group.id;

                  return (
                    <div
                      key={group.id}
                      className="rounded-2xl border border-slate-200 bg-slate-50/50 overflow-hidden"
                    >
                      <div className="px-4 py-3 bg-white border-b border-slate-100 flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-2 flex-wrap">
                          {reasonBadge(group)}
                          <span className="text-xs text-slate-500">
                            {group.items.length} itens encontrados
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              setDismissedGroupIds((prev) => new Set(prev).add(group.id))
                            }
                            className="min-h-[32px] rounded-lg px-2.5 text-xs font-medium text-slate-500 hover:text-slate-800 hover:bg-slate-100 disabled:opacity-40"
                          >
                            Ignorar
                          </button>
                          <button
                            type="button"
                            disabled={isBusy || selectedItems.length < 2}
                            onClick={() => handleMergeSingleGroup(group)}
                            className="min-h-[34px] inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-45"
                          >
                            {isGroupMerging ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <GitMerge className="w-3.5 h-3.5" />
                            )}
                            Combinar ({selectedItems.length})
                          </button>
                        </div>
                      </div>

                      <div className="divide-y divide-slate-100">
                        {group.items.map((item) => {
                          const isIncluded = includedSet.has(item.id);
                          const isPrimary = isIncluded && primaryItem?.id === item.id;
                          return (
                            <div
                              key={item.id}
                              className={`px-4 py-3 flex items-start gap-3 transition-colors ${
                                isPrimary
                                  ? 'bg-emerald-50/60'
                                  : isIncluded
                                    ? 'bg-white'
                                    : 'bg-slate-50/80 opacity-55'
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={isIncluded}
                                disabled={isBusy}
                                onChange={() => toggleGroupItem(group, item.id)}
                                aria-label={`Incluir ${item.description}`}
                                className="mt-1 h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                              />

                              <div className="w-10 h-10 rounded-lg border border-slate-200 bg-slate-50 flex items-center justify-center overflow-hidden shrink-0">
                                {item.photoThumb ? (
                                  <img
                                    src={item.photoThumb}
                                    alt={item.description}
                                    referrerPolicy="no-referrer"
                                    className="w-full h-full object-cover"
                                  />
                                ) : (
                                  <Package className="w-4 h-4 text-slate-400" />
                                )}
                              </div>

                              <div className="flex-1 min-w-0 space-y-1">
                                <div className="flex items-center justify-between gap-2 flex-wrap">
                                  <div className="font-semibold text-sm text-slate-900 truncate">
                                    {item.description}
                                  </div>
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => selectGroupPrimary(group, item.id)}
                                    className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold transition-colors ${
                                      isPrimary
                                        ? 'bg-emerald-600 text-white'
                                        : 'border border-slate-200 bg-white text-slate-600 hover:border-emerald-300 hover:text-emerald-700'
                                    }`}
                                  >
                                    {isPrimary && <Check className="w-3 h-3" />}
                                    {isPrimary ? 'Principal (manter)' : 'Definir como principal'}
                                  </button>
                                </div>

                                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500">
                                  {item.ean ? (
                                    <span className="inline-flex items-center gap-1 font-mono text-slate-700">
                                      <Barcode className="w-3 h-3 text-slate-400" />
                                      {item.ean}
                                    </span>
                                  ) : (
                                    <span className="text-slate-400">Sem EAN</span>
                                  )}
                                  {item.brand && (
                                    <span className="inline-flex items-center gap-1">
                                      <Building2 className="w-3 h-3 text-slate-400" />
                                      {item.brand}
                                    </span>
                                  )}
                                  {item.category && <span>{item.category}</span>}
                                  <span className="font-mono tabular-nums text-slate-700">
                                    {formatBRL(item.lastUnitPrice)} / {item.defaultUnit}
                                  </span>
                                </div>

                                <div>{renderHistoryBadge(item.id)}</div>
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      {primaryItem && dupItems.length > 0 && (
                        <div className="px-4 py-2.5 bg-slate-100/70 border-t border-slate-100 text-[11px] text-slate-600">
                          <strong className="text-slate-800">Resultado:</strong> permanece{' '}
                          <span className="font-semibold text-slate-900">
                            {primaryItem.description}
                          </span>
                          {inherited.length > 0
                            ? ` (herdando automaticamente: ${inherited.join(', ')})`
                            : ' (dados completos mantidos)'}{' '}
                          e {dupItems.length} cadastro{dupItems.length > 1 ? 's duplicados são' : ' duplicado é'}{' '}
                          unificado{dupItems.length > 1 ? 's' : ''}.
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )
          ) : (
            /* Manual merge tab */
            <div className="space-y-4">
              {manualSelectedItems.length > 0 && (
                <div className="rounded-2xl border border-emerald-200 bg-emerald-50/40 p-4 space-y-3">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="text-xs font-semibold text-emerald-950">
                      Itens selecionados para combinar ({manualSelectedItems.length})
                    </div>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => {
                        setManualSelectedIds([]);
                        setManualPrimaryId('');
                      }}
                      className="text-xs font-medium text-slate-500 hover:text-slate-800"
                    >
                      Limpar seleção
                    </button>
                  </div>

                  <div className="space-y-2">
                    {manualSelectedItems.map((item) => {
                      const isPrimary = item.id === manualPrimaryId;
                      return (
                        <div
                          key={item.id}
                          className="rounded-xl bg-white border border-slate-200 px-3 py-2 flex items-center justify-between gap-2 flex-wrap"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-semibold text-slate-900 truncate">
                              {item.description}
                            </div>
                            <div className="text-[11px] text-slate-500 flex items-center gap-2 flex-wrap">
                              <span className="font-mono">{item.ean || 'Sem EAN'}</span>
                              <span>·</span>
                              <span>{formatBRL(item.lastUnitPrice)}</span>
                              <span>·</span>
                              {renderHistoryBadge(item.id)}
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => setManualPrimaryId(item.id)}
                              className={`rounded-lg px-2 py-1 text-[11px] font-semibold ${
                                isPrimary
                                  ? 'bg-emerald-600 text-white'
                                  : 'border border-slate-200 text-slate-600 hover:border-emerald-300'
                              }`}
                            >
                              {isPrimary ? 'Principal' : 'Tornar principal'}
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => toggleManualSelection(item.id)}
                              aria-label="Remover da seleção"
                              className="p-1 text-slate-400 hover:text-red-600"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {manualConflictingEans.length > 0 && (
                    <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 flex items-start gap-2 text-xs text-amber-900">
                      <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                      <span>
                        Atenção: os itens selecionados têm códigos EAN diferentes (
                        <span className="font-mono">{manualConflictingEans.join(' e ')}</span>).
                        Confirme que se tratam realmente do mesmo produto; o EAN do item principal
                        será mantido.
                      </span>
                    </div>
                  )}

                  {manualPreview && (
                    <div className="flex items-center justify-between gap-3 flex-wrap pt-1">
                      <div className="text-[11px] text-slate-600">
                        Mantém <strong className="text-slate-900">{manualPreview.merged.description}</strong>
                        {manualPreview.merged.ean ? ` · EAN ${manualPreview.merged.ean}` : ''} e
                        unifica {manualPreview.duplicates.length} item(ns).
                      </div>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={handleMergeManual}
                        className="min-h-[38px] inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                      >
                        {mergingManual ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <GitMerge className="w-3.5 h-3.5" />
                        )}
                        Combinar selecionados ({manualSelectedItems.length})
                      </button>
                    </div>
                  )}
                </div>
              )}

              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={manualSearch}
                  onChange={(e) => setManualSearch(e.target.value)}
                  placeholder="Buscar por descrição, código EAN, fabricante ou categoria..."
                  className="w-full min-h-[42px] rounded-xl border border-slate-200 bg-white pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/15"
                />
              </div>

              <div className="rounded-xl border border-slate-200 divide-y divide-slate-100 max-h-[340px] overflow-y-auto">
                {manualFilteredCatalog.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-500">
                    Nenhum item encontrado para essa busca.
                  </div>
                ) : (
                  manualFilteredCatalog.map((item) => {
                    const checked = manualSelectedIds.includes(item.id);
                    return (
                      <label
                        key={item.id}
                        className={`px-3.5 py-2.5 flex items-center gap-3 cursor-pointer transition-colors ${
                          checked ? 'bg-emerald-50/60' : 'hover:bg-slate-50'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={isBusy}
                          onChange={() => toggleManualSelection(item.id)}
                          className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                        />
                        <div className="w-8 h-8 rounded-lg border border-slate-200 bg-slate-50 flex items-center justify-center overflow-hidden shrink-0">
                          {item.photoThumb ? (
                            <img
                              src={item.photoThumb}
                              alt={item.description}
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <Package className="w-3.5 h-3.5 text-slate-400" />
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-semibold text-slate-900 truncate">
                            {item.description}
                          </div>
                          <div className="text-[11px] text-slate-500 flex items-center gap-2 flex-wrap">
                            <span className="font-mono">{item.ean || 'Sem EAN'}</span>
                            {item.brand && (
                              <>
                                <span>·</span>
                                <span>{item.brand}</span>
                              </>
                            )}
                            <span>·</span>
                            {renderHistoryBadge(item.id)}
                          </div>
                        </div>
                        <div className="text-xs font-mono tabular-nums text-slate-700 shrink-0">
                          {formatBRL(item.lastUnitPrice)}
                        </div>
                      </label>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-slate-100 bg-slate-50/70 flex items-center justify-end">
          <button
            type="button"
            disabled={isBusy}
            onClick={onClose}
            className="min-h-[38px] rounded-xl border border-slate-200 bg-white px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            Fechar
          </button>
        </div>
      </div>
    </div>
  );
};
