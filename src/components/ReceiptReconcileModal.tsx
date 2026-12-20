import React, { useMemo, useRef, useState } from 'react';
import {
  ArrowDownRight,
  ArrowLeftRight,
  ArrowRight,
  ArrowUpRight,
  Check,
  CheckCircle2,
  FileCode2,
  FileText,
  Loader2,
  Store,
  Upload,
  X,
} from 'lucide-react';
import type {
  DraftReceiptItem,
  ItemUnit,
  ParsedSupermarketMeta,
  ShoppingItem,
  ShoppingList,
  Supermarket,
} from '../types';
import { ALLOWED_UNITS } from '../types';
import {
  formatBRL,
  formatQty,
  isUndefinedSupermarket,
  normalizeEan,
  normalizeProductKey,
  normalizeUnit,
  roundMoney,
  roundQty,
  todayISO,
} from '../utils/format';
import { fileToBase64 } from '../utils/imageThumb';
import { parseBrazilianReceiptXml, SAMPLE_NFCE_XML } from '../utils/xmlParser';

interface Props {
  open: boolean;
  list: ShoppingList | null;
  plannedItems: ShoppingItem[];
  supermarkets: Supermarket[];
  onClose: () => void;
  onConfirmReconciliation: (payload: {
    title: string;
    supermarket: string;
    supermarketMeta?: ParsedSupermarketMeta;
    purchaseDate: string;
    items: DraftReceiptItem[];
  }) => Promise<void>;
}

type MatchKind = 'matched' | 'extra' | 'missing';

interface ReconcileRow {
  rowId: string;
  kind: MatchKind;
  includeInFinal: boolean;
  plannedItem: ShoppingItem | null;
  receiptDescription: string;
  receiptEan: string;
  receiptQuantity: number;
  receiptUnit: ItemUnit;
  receiptUnitPrice: number;
  photoThumb: string;
}

const STOP_WORDS = new Set([
  'de',
  'da',
  'do',
  'dos',
  'das',
  'com',
  'sem',
  'para',
  'tipo',
  'un',
  'und',
  'pct',
  'cx',
  'kg',
  'ml',
  'lt',
]);

function tokenizeName(text: string): string[] {
  return normalizeProductKey(text)
    .split(/\s+/)
    .filter((tok) => tok.length >= 2 && !STOP_WORDS.has(tok));
}

function tokenSimilarity(a: string, b: string): number {
  const normA = normalizeProductKey(a);
  const normB = normalizeProductKey(b);
  if (!normA || !normB) return 0;
  if (normA === normB) return 1;
  if (normA.includes(normB) || normB.includes(normA)) return 0.78;

  const setA = new Set(tokenizeName(a));
  const setB = new Set(tokenizeName(b));
  if (setA.size === 0 || setB.size === 0) return 0;

  let overlap = 0;
  setA.forEach((tok) => {
    if (setB.has(tok)) {
      overlap += 1;
    } else {
      for (const other of setB) {
        if (tok.length >= 4 && other.length >= 4 && (other.startsWith(tok) || tok.startsWith(other))) {
          overlap += 0.75;
          break;
        }
      }
    }
  });

  return overlap / Math.max(setA.size, setB.size);
}

function buildInitialReconciliation(
  plannedItems: ShoppingItem[],
  receiptItems: DraftReceiptItem[],
): ReconcileRow[] {
  const usedPlannedIds = new Set<string>();
  const rows: ReconcileRow[] = [];

  for (let idx = 0; idx < receiptItems.length; idx++) {
    const rec = receiptItems[idx];
    const recEan = normalizeEan(rec.ean);
    const recNorm = normalizeProductKey(rec.description);

    let bestPlanned: ShoppingItem | null = null;
    let bestScore = 0;

    for (const planned of plannedItems) {
      if (usedPlannedIds.has(planned.id)) continue;
      const planEan = normalizeEan(planned.ean);

      if (recEan.length >= 8 && planEan === recEan) {
        bestPlanned = planned;
        bestScore = 10;
        break;
      }
      if (planned.normalizedKey === recNorm) {
        bestPlanned = planned;
        bestScore = 5;
        break;
      }

      const sim = tokenSimilarity(planned.description, rec.description);
      if (sim > bestScore && sim >= 0.42) {
        bestScore = sim;
        bestPlanned = planned;
      }
    }

    if (bestPlanned) {
      usedPlannedIds.add(bestPlanned.id);
      rows.push({
        rowId: `rec_${idx}_${Date.now()}`,
        kind: 'matched',
        includeInFinal: true,
        plannedItem: bestPlanned,
        receiptDescription: rec.description,
        receiptEan: recEan || normalizeEan(bestPlanned.ean),
        receiptQuantity: roundQty(rec.quantity),
        receiptUnit: normalizeUnit(rec.unit),
        receiptUnitPrice: roundMoney(rec.unitPrice),
        photoThumb: rec.photoThumb || bestPlanned.photoThumb || '',
      });
    } else {
      rows.push({
        rowId: `ext_${idx}_${Date.now()}`,
        kind: 'extra',
        includeInFinal: true,
        plannedItem: null,
        receiptDescription: rec.description,
        receiptEan: recEan,
        receiptQuantity: roundQty(rec.quantity),
        receiptUnit: normalizeUnit(rec.unit),
        receiptUnitPrice: roundMoney(rec.unitPrice),
        photoThumb: rec.photoThumb || '',
      });
    }
  }

  for (const planned of plannedItems) {
    if (usedPlannedIds.has(planned.id)) continue;
    rows.push({
      rowId: `mis_${planned.id}`,
      kind: 'missing',
      includeInFinal: false,
      plannedItem: planned,
      receiptDescription: planned.description,
      receiptEan: normalizeEan(planned.ean),
      receiptQuantity: planned.quantity,
      receiptUnit: planned.unit,
      receiptUnitPrice: planned.unitPrice,
      photoThumb: planned.photoThumb || '',
    });
  }

  return rows;
}

export const ReceiptReconcileModal: React.FC<Props> = ({
  open,
  list,
  plannedItems,
  supermarkets,
  onClose,
  onConfirmReconciliation,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasReceipt, setHasReceipt] = useState(false);
  const [filterKind, setFilterKind] = useState<'all' | MatchKind>('all');

  const [supermarket, setSupermarket] = useState('');
  const [supermarketMeta, setSupermarketMeta] = useState<ParsedSupermarketMeta | undefined>(
    undefined,
  );
  const [purchaseDate, setPurchaseDate] = useState(todayISO());
  const [title, setTitle] = useState('');
  const [rows, setRows] = useState<ReconcileRow[]>([]);

  const plannedTotal = useMemo(
    () => roundMoney(plannedItems.reduce((sum, i) => sum + i.totalPrice, 0)),
    [plannedItems],
  );

  const summary = useMemo(() => {
    let matchedCount = 0;
    let extraCount = 0;
    let missingCount = 0;
    let selectedCount = 0;
    let finalTotal = 0;

    for (const r of rows) {
      if (r.kind === 'matched') matchedCount += 1;
      else if (r.kind === 'extra') extraCount += 1;
      else missingCount += 1;

      if (r.includeInFinal && r.receiptDescription.trim()) {
        selectedCount += 1;
        finalTotal += roundMoney(r.receiptQuantity * r.receiptUnitPrice);
      }
    }

    const roundedFinal = roundMoney(finalTotal);
    const diffAmount = roundMoney(roundedFinal - plannedTotal);
    const diffPct = plannedTotal > 0 ? (diffAmount / plannedTotal) * 100 : null;

    return {
      matchedCount,
      extraCount,
      missingCount,
      selectedCount,
      finalTotal: roundedFinal,
      diffAmount,
      diffPct,
    };
  }, [rows, plannedTotal]);

  const missingPlannedRows = useMemo(
    () => rows.filter((r) => r.kind === 'missing' && r.plannedItem),
    [rows],
  );

  const filteredRows = useMemo(() => {
    if (filterKind === 'all') return rows;
    return rows.filter((r) => r.kind === filterKind);
  }, [rows, filterKind]);

  if (!open || !list) return null;

  const resetAll = () => {
    setError(null);
    setHasReceipt(false);
    setFilterKind('all');
    setSupermarket('');
    setSupermarketMeta(undefined);
    setPurchaseDate(list.purchaseDate || todayISO());
    setTitle(list.title);
    setRows([]);
  };

  const handleClose = () => {
    if (loading || saving) return;
    resetAll();
    onClose();
  };

  const applyParsedReceipt = (parsed: {
    supermarket: string;
    supermarketMeta?: ParsedSupermarketMeta;
    purchaseDate: string;
    items: DraftReceiptItem[];
  }) => {
    const cleanMarket =
      parsed.supermarket.trim() ||
      (!isUndefinedSupermarket(list.supermarket) ? list.supermarket : '');
    setSupermarket(cleanMarket);
    setSupermarketMeta(parsed.supermarketMeta);
    setPurchaseDate(parsed.purchaseDate || list.purchaseDate || todayISO());
    setTitle(list.title);
    setRows(buildInitialReconciliation(plannedItems, parsed.items));
    setFilterKind('all');
    setHasReceipt(true);
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setError(null);
    setLoading(true);
    try {
      const lowerName = file.name.toLowerCase();
      if (lowerName.endsWith('.xml') || file.type.includes('xml')) {
        const xmlText = await file.text();
        const parsed = parseBrazilianReceiptXml(xmlText);
        applyParsedReceipt(parsed);
      } else if (
        lowerName.endsWith('.pdf') ||
        file.type === 'application/pdf' ||
        file.type.startsWith('image/')
      ) {
        if (file.size > 10 * 1024 * 1024) {
          throw new Error('O arquivo excede o limite de 10 MB.');
        }
        const base64 = await fileToBase64(file);
        const mimeType =
          file.type || (lowerName.endsWith('.pdf') ? 'application/pdf' : 'image/jpeg');
        const response = await fetch('/api/parse-receipt', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fileBase64: base64, mimeType }),
        });
        const data = (await response.json()) as {
          error?: string;
          supermarket?: string;
          supermarketMeta?: ParsedSupermarketMeta;
          purchaseDate?: string;
          items?: Array<{
            description: string;
            ean?: string;
            quantity: number;
            unit: string;
            unitPrice: number;
          }>;
        };
        if (!response.ok) {
          throw new Error(data.error || 'Não foi possível ler este cupom.');
        }
        const extracted: DraftReceiptItem[] = (data.items || []).map((item, idx) => {
          const quantity = roundQty(item.quantity);
          let unit = normalizeUnit(item.unit);
          if (unit === 'un' && !Number.isInteger(quantity) && quantity < 50) {
            unit = 'kg';
          }
          return {
            tempId: `rec_pdf_${idx}_${Date.now()}`,
            description: item.description,
            ean: normalizeEan(item.ean),
            quantity,
            unit,
            unitPrice: roundMoney(item.unitPrice),
          };
        });
        if (extracted.length === 0) {
          throw new Error(
            'Nenhum item foi reconhecido neste arquivo. Tente um PDF ou foto mais nítida.',
          );
        }
        applyParsedReceipt({
          supermarket: data.supermarket || '',
          supermarketMeta: data.supermarketMeta,
          purchaseDate: data.purchaseDate || todayISO(),
          items: extracted,
        });
      } else {
        throw new Error(
          'Formato não suportado. Envie um XML (NFC-e/SAT), PDF ou foto (JPG/PNG) da nota.',
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao ler o cupom fiscal.');
    } finally {
      setLoading(false);
    }
  };

  const handleLoadSampleXml = () => {
    setError(null);
    try {
      const parsed = parseBrazilianReceiptXml(SAMPLE_NFCE_XML);
      applyParsedReceipt(parsed);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar XML de exemplo.');
    }
  };

  const updateRow = (rowId: string, patch: Partial<ReconcileRow>) => {
    setRows((prev) => prev.map((r) => (r.rowId === rowId ? { ...r, ...patch } : r)));
  };

  const linkExtraToMissing = (extraRowId: string, missingRowId: string) => {
    setRows((prev) => {
      const missingRow = prev.find((r) => r.rowId === missingRowId);
      if (!missingRow || !missingRow.plannedItem) return prev;
      return prev
        .filter((r) => r.rowId !== missingRowId)
        .map((r) =>
          r.rowId === extraRowId
            ? {
                ...r,
                kind: 'matched' as const,
                plannedItem: missingRow.plannedItem,
                photoThumb: r.photoThumb || missingRow.plannedItem?.photoThumb || '',
                receiptEan: r.receiptEan || normalizeEan(missingRow.plannedItem?.ean),
              }
            : r,
        );
    });
  };

  const unlinkMatchedRow = (matchedRowId: string) => {
    setRows((prev) => {
      const target = prev.find((r) => r.rowId === matchedRowId);
      if (!target || !target.plannedItem) return prev;
      const restoredMissing: ReconcileRow = {
        rowId: `mis_${target.plannedItem.id}`,
        kind: 'missing',
        includeInFinal: false,
        plannedItem: target.plannedItem,
        receiptDescription: target.plannedItem.description,
        receiptEan: normalizeEan(target.plannedItem.ean),
        receiptQuantity: target.plannedItem.quantity,
        receiptUnit: target.plannedItem.unit,
        receiptUnitPrice: target.plannedItem.unitPrice,
        photoThumb: target.plannedItem.photoThumb || '',
      };
      return [
        ...prev.map((r) =>
          r.rowId === matchedRowId ? { ...r, kind: 'extra' as const, plannedItem: null } : r,
        ),
        restoredMissing,
      ];
    });
  };

  const handleConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanMarket = supermarket.trim();
    if (!cleanMarket || isUndefinedSupermarket(cleanMarket)) {
      setError('Informe o nome do supermercado real antes de efetivar a compra.');
      return;
    }

    const selectedItems: DraftReceiptItem[] = rows
      .filter((r) => r.includeInFinal && r.receiptDescription.trim().length > 0)
      .map((r, idx) => ({
        tempId: `eff_${idx}_${Date.now()}`,
        description: r.receiptDescription.trim(),
        ean: normalizeEan(r.receiptEan),
        quantity: roundQty(r.receiptQuantity),
        unit: normalizeUnit(r.receiptUnit),
        unitPrice: roundMoney(r.receiptUnitPrice),
        photoThumb: r.photoThumb || undefined,
      }));

    if (selectedItems.length === 0) {
      setError('Marque ao menos 1 item para efetivar a compra.');
      return;
    }

    setSaving(true);
    setError(null);
    try {
      await onConfirmReconciliation({
        title: title.trim() || list.title,
        supermarket: cleanMarket,
        supermarketMeta,
        purchaseDate: purchaseDate || todayISO(),
        items: selectedItems,
      });
      resetAll();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível efetivar a compra.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/55 backdrop-blur-xs p-0 sm:p-4"
      onClick={handleClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-4xl max-h-[92vh] flex flex-col rounded-t-3xl sm:rounded-2xl bg-white border border-slate-200 overflow-hidden"
      >
        <div className="w-10 h-1.5 bg-slate-200 rounded-full mx-auto mt-3 sm:hidden" />

        {/* Modal Header */}
        <div className="flex items-center justify-between gap-3 px-5 sm:px-6 py-4 border-b border-slate-100">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
              <ArrowLeftRight className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>Conferência De → Para com Nota Fiscal (XML / PDF)</span>
            </h2>
            <p className="text-xs text-slate-500 mt-0.5 truncate">
              Compare o que foi planejado em <strong className="text-slate-700">{list.title}</strong> com o cupom real antes de efetivar a compra no banco.
            </p>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Fechar conferência"
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        {!hasReceipt ? (
          <div className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-5">
            {/* Planned list snapshot */}
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-3.5 flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  DE — Lista planejada
                </div>
                <div className="text-sm font-semibold text-slate-900 mt-0.5">{list.title}</div>
                <div className="text-xs text-slate-500 mt-0.5">
                  {plannedItems.length} {plannedItems.length === 1 ? 'item planejado' : 'itens planejados'}
                  {' · '}
                  {isUndefinedSupermarket(list.supermarket)
                    ? 'Supermercado a definir pela nota'
                    : list.supermarket}
                </div>
              </div>
              <div className="text-right">
                <div className="text-[11px] text-slate-500">Previsto na lista</div>
                <div className="text-lg font-bold font-mono tabular-nums text-slate-900">
                  {formatBRL(plannedTotal)}
                </div>
              </div>
            </div>

            {/* Upload Dropzone */}
            <div className="rounded-2xl border-2 border-dashed border-slate-300 bg-white p-7 sm:p-10 text-center space-y-4">
              <input
                ref={fileInputRef}
                type="file"
                accept=".xml,application/xml,text/xml,.pdf,application/pdf,image/*"
                onChange={handleFileChange}
                className="hidden"
              />
              <div className="mx-auto w-12 h-12 rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
                {loading ? (
                  <Loader2 className="w-6 h-6 animate-spin" />
                ) : (
                  <Upload className="w-6 h-6" />
                )}
              </div>
              <div className="space-y-1 max-w-md mx-auto">
                <h3 className="text-sm font-semibold text-slate-900">
                  {loading
                    ? 'Lendo itens e preços da nota fiscal...'
                    : 'Envie o XML, PDF ou foto do cupom fiscal'}
                </h3>
                <p className="text-xs text-slate-500 leading-relaxed">
                  O sistema faz o pareamento automático entre sua lista planejada e a nota real, preenche o supermercado e mostra as diferenças de preço antes de efetivar no Dashboard e nas médias.
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => fileInputRef.current?.click()}
                  className="min-h-[44px] inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60 whitespace-nowrap"
                >
                  <FileText className="w-4 h-4" />
                  Selecionar PDF / XML / Foto
                </button>
                <button
                  type="button"
                  disabled={loading}
                  onClick={handleLoadSampleXml}
                  className="min-h-[44px] inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60 whitespace-nowrap"
                >
                  <FileCode2 className="w-4 h-4 text-emerald-600" />
                  Testar com XML de exemplo
                </button>
              </div>
            </div>

            {error && (
              <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">
                {error}
              </div>
            )}
          </div>
        ) : (
          <form onSubmit={handleConfirm} className="flex-1 flex flex-col min-h-0">
            <div className="flex-1 overflow-y-auto px-5 sm:px-6 py-4 space-y-5">
              {/* Receipt Metadata (Supermarket + Date + Title) */}
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                <div className="sm:col-span-5">
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    Supermercado real (da nota) *
                  </label>
                  <div className="relative">
                    <Store className="w-4 h-4 text-emerald-600 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      required
                      list="reconcile-supermarkets"
                      maxLength={80}
                      value={supermarket}
                      onChange={(e) => setSupermarket(e.target.value)}
                      placeholder="Nome do supermercado..."
                      className="w-full min-h-[42px] rounded-xl border border-slate-200 pl-9 pr-3 text-sm text-slate-900 focus:border-emerald-500 focus:outline-none"
                    />
                    <datalist id="reconcile-supermarkets">
                      {supermarkets.map((s) => (
                        <option key={s.id} value={s.name} />
                      ))}
                    </datalist>
                  </div>
                </div>
                <div className="sm:col-span-4">
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    Nome da compra
                  </label>
                  <input
                    type="text"
                    maxLength={100}
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    className="w-full min-h-[42px] rounded-xl border border-slate-200 px-3 text-sm text-slate-900 focus:border-emerald-500 focus:outline-none"
                  />
                </div>
                <div className="sm:col-span-3">
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    Data da nota
                  </label>
                  <input
                    type="date"
                    required
                    value={purchaseDate}
                    onChange={(e) => setPurchaseDate(e.target.value)}
                    className="w-full min-h-[42px] rounded-xl border border-slate-200 px-3 text-sm font-mono tabular-nums text-slate-900 focus:border-emerald-500 focus:outline-none"
                  />
                </div>
              </div>

              {/* Comparison KPI Strip */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 pt-3 border-t border-slate-100">
                <div>
                  <div className="text-[11px] font-medium text-slate-500">Previsto (DE)</div>
                  <div className="mt-0.5 text-lg font-bold font-mono tabular-nums text-slate-900">
                    {formatBRL(plannedTotal)}
                  </div>
                  <div className="text-[11px] text-slate-500 tabular-nums">
                    {plannedItems.length} itens na lista
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-medium text-slate-500">Efetivado (PARA)</div>
                  <div className="mt-0.5 text-lg font-bold font-mono tabular-nums text-emerald-700">
                    {formatBRL(summary.finalTotal)}
                  </div>
                  <div className="text-[11px] text-slate-500 tabular-nums">
                    {summary.selectedCount} itens confirmados
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-medium text-slate-500">Diferença</div>
                  <div
                    className={`mt-0.5 text-lg font-bold font-mono tabular-nums ${
                      summary.diffAmount < -0.05
                        ? 'text-emerald-700'
                        : summary.diffAmount > 0.05
                          ? 'text-red-600'
                          : 'text-slate-800'
                    }`}
                  >
                    {summary.diffAmount > 0.05
                      ? `+${formatBRL(summary.diffAmount)}`
                      : summary.diffAmount < -0.05
                        ? `-${formatBRL(Math.abs(summary.diffAmount))}`
                        : formatBRL(0)}
                  </div>
                  <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                    {summary.diffPct !== null
                      ? summary.diffAmount < -0.05
                        ? `${Math.abs(summary.diffPct).toFixed(1)}% de economia`
                        : summary.diffAmount > 0.05
                          ? `+${summary.diffPct.toFixed(1)}% acima`
                          : 'Igual ao previsto'
                      : 'Sem previsão anterior'}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-medium text-slate-500">Conferência</div>
                  <div className="mt-1 text-xs text-slate-700 space-y-0.5 font-mono tabular-nums">
                    <div className="text-emerald-700 font-semibold">
                      {summary.matchedCount} conferido(s)
                    </div>
                    <div className="text-slate-600">
                      {summary.extraCount} extra(s) · {summary.missingCount} não veio
                    </div>
                  </div>
                </div>
              </div>

              {/* Filter Tabs */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
                <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-xl overflow-x-auto">
                  {(
                    [
                      { id: 'all', label: `Todos (${rows.length})` },
                      { id: 'matched', label: `Conferidos (${summary.matchedCount})` },
                      { id: 'extra', label: `Extras na nota (${summary.extraCount})` },
                      { id: 'missing', label: `Não vieram (${summary.missingCount})` },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setFilterKind(tab.id)}
                      className={`min-h-[32px] px-2.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap ${
                        filterKind === tab.id
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
                <span className="text-[11px] text-slate-500">
                  Apenas os itens marcados serão gravados como compra efetivada.
                </span>
              </div>

              {/* De -> Para Comparison List */}
              <div className="rounded-xl border border-slate-200 divide-y divide-slate-100 overflow-hidden">
                {filteredRows.map((row) => {
                  const recTotal = roundMoney(row.receiptQuantity * row.receiptUnitPrice);
                  const planTotal = row.plannedItem ? row.plannedItem.totalPrice : 0;
                  const delta = row.plannedItem ? roundMoney(recTotal - planTotal) : 0;

                  return (
                    <div
                      key={row.rowId}
                      className={`p-3.5 space-y-2.5 transition-colors ${
                        row.includeInFinal ? 'bg-white' : 'bg-slate-50/75 opacity-75'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <button
                            type="button"
                            onClick={() =>
                              updateRow(row.rowId, { includeInFinal: !row.includeInFinal })
                            }
                            aria-label={
                              row.includeInFinal
                                ? 'Remover item da compra efetivada'
                                : 'Incluir item na compra efetivada'
                            }
                            className="min-h-[34px] min-w-[34px] flex items-center justify-center shrink-0"
                          >
                            <span
                              className={`w-5 h-5 rounded-md border flex items-center justify-center transition-colors ${
                                row.includeInFinal
                                  ? 'bg-emerald-600 border-emerald-600 text-white'
                                  : 'border-slate-300 bg-white'
                              }`}
                            >
                              {row.includeInFinal && <Check className="w-3.5 h-3.5 stroke-[2.5]" />}
                            </span>
                          </button>

                          {/* Status text (unboxed, high-contrast) */}
                          <div className="text-xs flex flex-wrap items-center gap-x-2 gap-y-0.5">
                            {row.kind === 'matched' && (
                              <span className="font-semibold text-emerald-700">
                                Conferido (DE → PARA)
                              </span>
                            )}
                            {row.kind === 'extra' && (
                              <span className="font-semibold text-amber-800">
                                Extra na nota (não estava na lista)
                              </span>
                            )}
                            {row.kind === 'missing' && (
                              <span className="font-semibold text-slate-600">
                                Não veio na nota fiscal
                              </span>
                            )}

                            {row.kind === 'matched' && row.plannedItem && planTotal > 0 && (
                              <>
                                <span aria-hidden="true" className="text-slate-300">
                                  ·
                                </span>
                                {delta < -0.05 ? (
                                  <span className="inline-flex items-center gap-0.5 font-mono tabular-nums font-medium text-emerald-700">
                                    <ArrowDownRight className="w-3.5 h-3.5" />
                                    Economia de {formatBRL(Math.abs(delta))}
                                  </span>
                                ) : delta > 0.05 ? (
                                  <span className="inline-flex items-center gap-0.5 font-mono tabular-nums font-medium text-red-600">
                                    <ArrowUpRight className="w-3.5 h-3.5" />
                                    +{formatBRL(delta)} acima do previsto
                                  </span>
                                ) : (
                                  <span className="text-emerald-700">No valor previsto</span>
                                )}
                              </>
                            )}
                          </div>
                        </div>

                        {/* Manual link / unlink controls */}
                        <div className="flex items-center gap-2">
                          {row.kind === 'matched' && (
                            <button
                              type="button"
                              onClick={() => unlinkMatchedRow(row.rowId)}
                              className="text-[11px] font-medium text-slate-500 hover:text-slate-800 underline underline-offset-2"
                            >
                              Desvincular
                            </button>
                          )}
                          {row.kind === 'extra' && missingPlannedRows.length > 0 && (
                            <select
                              aria-label="Vincular com item da lista"
                              defaultValue=""
                              onChange={(e) => {
                                if (e.target.value) {
                                  linkExtraToMissing(row.rowId, e.target.value);
                                }
                              }}
                              className="min-h-[30px] rounded-lg border border-slate-200 bg-slate-50 px-2 text-[11px] text-slate-700 focus:border-emerald-500 focus:outline-none"
                            >
                              <option value="">Vincular com item da lista...</option>
                              {missingPlannedRows.map((m) => (
                                <option key={m.rowId} value={m.rowId}>
                                  {m.plannedItem?.description}
                                </option>
                              ))}
                            </select>
                          )}
                        </div>
                      </div>

                      {/* DE -> PARA Grid */}
                      <div className="grid grid-cols-1 lg:grid-cols-12 gap-2.5 items-center pl-1">
                        {/* DE: Planned item */}
                        <div className="lg:col-span-4 text-xs">
                          <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                            DE (Lista planejada)
                          </div>
                          {row.plannedItem ? (
                            <div className="mt-0.5">
                              <div className="font-medium text-slate-800 truncate">
                                {row.plannedItem.description}
                              </div>
                              <div className="font-mono tabular-nums text-slate-500">
                                {formatQty(row.plannedItem.quantity, row.plannedItem.unit)} ×{' '}
                                {formatBRL(row.plannedItem.unitPrice)} ={' '}
                                <strong className="text-slate-700">
                                  {formatBRL(row.plannedItem.totalPrice)}
                                </strong>
                              </div>
                            </div>
                          ) : (
                            <div className="mt-0.5 text-slate-400 italic">
                              Item não planejado
                            </div>
                          )}
                        </div>

                        <div className="hidden lg:flex lg:col-span-1 justify-center text-slate-300">
                          <ArrowRight className="w-4 h-4" />
                        </div>

                        {/* PARA: Editable receipt item */}
                        <div className="lg:col-span-7">
                          <div className="text-[10px] font-semibold uppercase tracking-wider text-emerald-700 mb-1">
                            PARA (Compra real a efetivar)
                          </div>
                          <div className="grid grid-cols-12 gap-1.5 items-center">
                            <input
                              type="text"
                              maxLength={120}
                              value={row.receiptDescription}
                              onChange={(e) =>
                                updateRow(row.rowId, { receiptDescription: e.target.value })
                              }
                              aria-label="Descrição na nota"
                              className="col-span-12 sm:col-span-5 min-h-[36px] rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-900 focus:border-emerald-500 focus:outline-none"
                            />
                            <input
                              type="number"
                              step="0.001"
                              min="0.001"
                              value={row.receiptQuantity}
                              onChange={(e) =>
                                updateRow(row.rowId, {
                                  receiptQuantity:
                                    Number.parseFloat(e.target.value.replace(',', '.')) || 0,
                                })
                              }
                              aria-label="Quantidade real"
                              className="col-span-4 sm:col-span-2 min-h-[36px] rounded-lg border border-slate-200 bg-white px-2 text-xs text-right font-mono tabular-nums text-slate-900 focus:border-emerald-500 focus:outline-none"
                            />
                            <select
                              value={row.receiptUnit}
                              onChange={(e) =>
                                updateRow(row.rowId, { receiptUnit: e.target.value as ItemUnit })
                              }
                              aria-label="Unidade real"
                              className="col-span-3 sm:col-span-2 min-h-[36px] rounded-lg border border-slate-200 bg-white px-1.5 text-xs text-slate-700 focus:border-emerald-500 focus:outline-none"
                            >
                              {ALLOWED_UNITS.map((u) => (
                                <option key={u} value={u}>
                                  {u}
                                </option>
                              ))}
                            </select>
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              value={row.receiptUnitPrice}
                              onChange={(e) =>
                                updateRow(row.rowId, {
                                  receiptUnitPrice:
                                    Number.parseFloat(e.target.value.replace(',', '.')) || 0,
                                })
                              }
                              aria-label="Preço unitário real"
                              className="col-span-5 sm:col-span-3 min-h-[36px] rounded-lg border border-slate-200 bg-white px-2 text-xs text-right font-mono tabular-nums text-slate-900 focus:border-emerald-500 focus:outline-none"
                            />
                          </div>
                          <div className="mt-1 flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-500">
                            <span>{row.receiptEan ? `EAN ${row.receiptEan}` : 'Sem EAN'}</span>
                            <span className="font-semibold text-slate-900">
                              Subtotal: {formatBRL(recTotal)}
                            </span>
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {error && (
                <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">
                  {error}
                </div>
              )}
            </div>

            {/* Footer Actions */}
            <div className="px-5 sm:px-6 py-4 border-t border-slate-100 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                disabled={saving}
                onClick={resetAll}
                className="min-h-[42px] rounded-xl border border-slate-200 bg-white px-3.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
              >
                Trocar nota XML/PDF
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={saving}
                  onClick={handleClose}
                  className="min-h-[42px] rounded-xl border border-slate-200 bg-white px-4 text-sm font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={saving || summary.selectedCount === 0}
                  className="min-h-[42px] inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60 whitespace-nowrap"
                >
                  {saving ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <CheckCircle2 className="w-4 h-4" />
                  )}
                  Efetivar compra ({formatBRL(summary.finalTotal)})
                </button>
              </div>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
