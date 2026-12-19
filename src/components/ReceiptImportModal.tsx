import React, { useMemo, useRef, useState } from 'react';
import {
  Barcode,
  ChevronDown,
  ChevronUp,
  FileCode2,
  FileText,
  Loader2,
  Plus,
  Scale,
  Store,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  DraftReceiptItem,
  ItemUnit,
  ListSource,
  ListStatus,
  ParsedSupermarketMeta,
  Supermarket,
} from '../types';
import { ALLOWED_UNITS } from '../types';
import {
  cnpjDigits,
  formatBRL,
  isWeightUnit,
  normalizeEan,
  normalizeSupermarketName,
  normalizeUnit,
  roundMoney,
  roundQty,
  sanitizeCnpj,
  todayISO,
} from '../utils/format';
import { fileToBase64 } from '../utils/imageThumb';
import { parseBrazilianReceiptXml, SAMPLE_NFCE_XML } from '../utils/xmlParser';

interface Props {
  open: boolean;
  supermarkets?: Supermarket[];
  onClose: () => void;
  onSaveReceipt: (payload: {
    title: string;
    supermarket: string;
    supermarketMeta?: ParsedSupermarketMeta;
    purchaseDate: string;
    source: ListSource;
    status: ListStatus;
    items: DraftReceiptItem[];
  }) => Promise<void>;
}

export const ReceiptImportModal: React.FC<Props> = ({
  open,
  supermarkets = [],
  onClose,
  onSaveReceipt,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [source, setSource] = useState<ListSource>('xml');
  const [supermarket, setSupermarket] = useState('');
  const [marketLegalName, setMarketLegalName] = useState('');
  const [marketCnpj, setMarketCnpj] = useState('');
  const [marketAddress, setMarketAddress] = useState('');
  const [marketCity, setMarketCity] = useState('');
  const [showMarketDetails, setShowMarketDetails] = useState(false);

  const [purchaseDate, setPurchaseDate] = useState(todayISO());
  const [title, setTitle] = useState('');
  const [status, setStatus] = useState<ListStatus>('completed');
  const [items, setItems] = useState<DraftReceiptItem[]>([]);

  const matchedSupermarket = useMemo(() => {
    const cleanName = supermarket.trim();
    const incomingDigits = cnpjDigits(marketCnpj);
    if (!cleanName && incomingDigits.length < 14) return null;
    const norm = cleanName ? normalizeSupermarketName(cleanName) : '';
    return (
      supermarkets.find((s) => {
        if (incomingDigits.length === 14 && cnpjDigits(s.cnpj) === incomingDigits) return true;
        return Boolean(norm && s.normalizedName === norm);
      }) ?? null
    );
  }, [supermarkets, supermarket, marketCnpj]);

  if (!open) return null;

  const resetAll = () => {
    setError(null);
    setSupermarket('');
    setMarketLegalName('');
    setMarketCnpj('');
    setMarketAddress('');
    setMarketCity('');
    setShowMarketDetails(false);
    setPurchaseDate(todayISO());
    setTitle('');
    setItems([]);
    setStatus('completed');
    setSource('xml');
  };

  const handleClose = () => {
    if (saving || loading) return;
    resetAll();
    onClose();
  };

  const applyMarketMeta = (name: string, meta?: ParsedSupermarketMeta) => {
    setSupermarket(name);
    const legal = meta?.legalName || '';
    const cnpj = sanitizeCnpj(meta?.cnpj);
    const addr = meta?.address || '';
    const city = meta?.city || '';
    setMarketLegalName(legal);
    setMarketCnpj(cnpj);
    setMarketAddress(addr);
    setMarketCity(city);
    setShowMarketDetails(Boolean(legal || cnpj || addr || city));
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
        setSource('xml');
        applyMarketMeta(parsed.supermarket, parsed.supermarketMeta);
        setPurchaseDate(parsed.purchaseDate);
        setTitle(`Cupom XML — ${parsed.supermarket}`);
        setItems(parsed.items);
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
            tempId: `pdf_${idx}_${Date.now()}`,
            description: item.description,
            ean: normalizeEan(item.ean),
            quantity,
            unit,
            unitPrice: roundMoney(item.unitPrice),
          };
        });
        if (extracted.length === 0) {
          throw new Error('Nenhum item foi reconhecido neste arquivo. Tente uma imagem ou PDF mais nítido.');
        }
        const market = data.supermarket || 'Supermercado';
        setSource('pdf');
        applyMarketMeta(market, data.supermarketMeta);
        setPurchaseDate(data.purchaseDate || todayISO());
        setTitle(`Cupom PDF — ${market}`);
        setItems(extracted);
      } else {
        throw new Error('Formato não suportado. Selecione um arquivo XML, PDF ou foto (JPG/PNG) do cupom.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao processar arquivo.');
    } finally {
      setLoading(false);
    }
  };

  const handleLoadSampleXml = () => {
    setError(null);
    try {
      const parsed = parseBrazilianReceiptXml(SAMPLE_NFCE_XML);
      setSource('xml');
      applyMarketMeta(parsed.supermarket, parsed.supermarketMeta);
      setPurchaseDate(parsed.purchaseDate);
      setTitle(`Cupom XML — ${parsed.supermarket}`);
      setItems(parsed.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar exemplo.');
    }
  };

  const updateRow = (tempId: string, patch: Partial<DraftReceiptItem>) => {
    setItems((prev) =>
      prev.map((row) => (row.tempId === tempId ? { ...row, ...patch } : row)),
    );
  };

  const removeRow = (tempId: string) => {
    setItems((prev) => prev.filter((row) => row.tempId !== tempId));
  };

  const addEmptyRow = () => {
    setItems((prev) => [
      ...prev,
      {
        tempId: `manual_${Date.now()}`,
        description: '',
        ean: '',
        quantity: 1,
        unit: 'un',
        unitPrice: 0,
      },
    ]);
  };

  const totalPreview = items.reduce(
    (sum, i) => sum + roundMoney(i.quantity * i.unitPrice),
    0,
  );

  const handleConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    const validItems = items
      .filter((i) => i.description.trim().length > 0)
      .map((i) => ({ ...i, ean: normalizeEan(i.ean) }));
    if (!supermarket.trim()) {
      setError('Informe o nome do supermercado.');
      return;
    }
    if (validItems.length === 0) {
      setError('Adicione pelo menos um item válido antes de salvar.');
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const cleanMarketName = supermarket.trim();
      await onSaveReceipt({
        title: title.trim() || `Compra — ${cleanMarketName}`,
        supermarket: cleanMarketName,
        supermarketMeta: {
          name: cleanMarketName,
          legalName: marketLegalName.trim(),
          cnpj: sanitizeCnpj(marketCnpj),
          address: marketAddress.trim(),
          city: marketCity.trim(),
        },
        purchaseDate,
        source,
        status,
        items: validItems,
      });
      resetAll();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar compra.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/50 backdrop-blur-xs p-0 sm:p-4"
      onClick={handleClose}
    >
      <div
        className="w-full sm:max-w-3xl max-h-[92vh] flex flex-col rounded-t-3xl sm:rounded-2xl bg-white border border-slate-200 overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="w-10 h-1.5 bg-slate-200 rounded-full mx-auto mt-3 sm:hidden" />

        {/* Header */}
        <div className="flex items-center justify-between gap-4 px-6 py-4 border-b border-slate-100">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">
              Importar cupom fiscal (XML ou PDF)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Lê automaticamente supermercado (CNPJ/endereço), data, itens, códigos EAN e preços unitários.
            </p>
          </div>
          <button
            type="button"
            onClick={handleClose}
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
            aria-label="Fechar"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
          <input
            ref={fileInputRef}
            type="file"
            accept=".xml,.pdf,application/xml,text/xml,application/pdf,image/jpeg,image/png,image/webp"
            onChange={handleFileChange}
            className="hidden"
          />

          {/* Drop / Upload Trigger */}
          {items.length === 0 ? (
            <div className="space-y-4">
              <div className="rounded-2xl border border-dashed border-slate-300 bg-slate-50/70 p-8 text-center">
                <div className="mx-auto w-12 h-12 rounded-xl bg-emerald-50 text-emerald-700 flex items-center justify-center mb-3">
                  {loading ? (
                    <Loader2 className="w-6 h-6 animate-spin" />
                  ) : (
                    <Upload className="w-6 h-6" />
                  )}
                </div>
                <p className="text-sm font-medium text-slate-900">
                  {loading
                    ? 'Lendo itens, códigos EAN e dados do supermercado...'
                    : 'Envie o XML (NFC-e / SAT), PDF ou foto do cupom'}
                </p>
                <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
                  Os itens e dados do supermercado são salvos automaticamente nos seus cadastros para facilitar listas futuras e o comparativo de preços.
                </p>
                <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-2 min-h-[44px] rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-60 transition-colors whitespace-nowrap"
                  >
                    <FileText className="w-4 h-4" />
                    Selecionar XML, PDF ou Foto
                  </button>
                  <button
                    type="button"
                    disabled={loading}
                    onClick={handleLoadSampleXml}
                    className="inline-flex items-center gap-2 min-h-[44px] rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60 transition-colors whitespace-nowrap"
                  >
                    <FileCode2 className="w-4 h-4" />
                    Testar com XML de exemplo
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <form id="receipt-review-form" onSubmit={handleConfirm} className="space-y-5">
              {/* Metadata inputs */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    Supermercado
                  </label>
                  <input
                    type="text"
                    required
                    list="receipt-supermarkets-list"
                    maxLength={80}
                    value={supermarket}
                    onChange={(e) => setSupermarket(e.target.value)}
                    className="w-full min-h-[42px] rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-emerald-500 focus:outline-none"
                  />
                  <datalist id="receipt-supermarkets-list">
                    {supermarkets.map((m) => (
                      <option key={m.id} value={m.name} />
                    ))}
                  </datalist>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    Data da compra
                  </label>
                  <input
                    type="date"
                    required
                    value={purchaseDate}
                    onChange={(e) => setPurchaseDate(e.target.value)}
                    className="w-full min-h-[42px] rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 tabular-nums focus:border-emerald-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    Salvar como
                  </label>
                  <select
                    value={status}
                    onChange={(e) => setStatus(e.target.value as ListStatus)}
                    className="w-full min-h-[42px] rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-emerald-500 focus:outline-none"
                  >
                    <option value="completed">Compra finalizada (histórico)</option>
                    <option value="active">Lista em andamento (editável)</option>
                  </select>
                </div>
              </div>

              {/* Collapsible supermarket registry details auto-filled from receipt */}
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 overflow-hidden">
                <button
                  type="button"
                  onClick={() => setShowMarketDetails((v) => !v)}
                  className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-slate-100/60 transition-colors"
                >
                  <div className="flex items-center gap-2 min-w-0 text-xs">
                    <Store className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span className="font-medium text-slate-800">
                      Dados do supermercado na nota
                    </span>
                    <span aria-hidden="true" className="text-slate-400">·</span>
                    <span className="text-slate-500 truncate">
                      {matchedSupermarket
                        ? `Vinculado a "${matchedSupermarket.name}"`
                        : 'Será cadastrado automaticamente'}
                    </span>
                  </div>
                  <span className="text-slate-400 shrink-0">
                    {showMarketDetails ? (
                      <ChevronUp className="w-4 h-4" />
                    ) : (
                      <ChevronDown className="w-4 h-4" />
                    )}
                  </span>
                </button>

                {showMarketDetails && (
                  <div className="px-3.5 pb-3.5 pt-1 grid grid-cols-1 sm:grid-cols-2 gap-2.5 border-t border-slate-200/70">
                    <div>
                      <label className="block text-[11px] font-medium text-slate-500 mb-1">
                        CNPJ
                      </label>
                      <input
                        type="text"
                        maxLength={20}
                        value={marketCnpj}
                        onChange={(e) => setMarketCnpj(e.target.value)}
                        onBlur={() => setMarketCnpj((v) => sanitizeCnpj(v))}
                        placeholder="00.000.000/0001-00"
                        className="w-full min-h-[38px] rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-mono tabular-nums text-slate-900 focus:border-emerald-500 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-500 mb-1">
                        Cidade / UF
                      </label>
                      <input
                        type="text"
                        maxLength={80}
                        value={marketCity}
                        onChange={(e) => setMarketCity(e.target.value)}
                        placeholder="Ex: São Paulo / SP"
                        className="w-full min-h-[38px] rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-900 focus:border-emerald-500 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-500 mb-1">
                        Razão social
                      </label>
                      <input
                        type="text"
                        maxLength={120}
                        value={marketLegalName}
                        onChange={(e) => setMarketLegalName(e.target.value)}
                        placeholder="Razão social da nota"
                        className="w-full min-h-[38px] rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-900 focus:border-emerald-500 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-500 mb-1">
                        Endereço
                      </label>
                      <input
                        type="text"
                        maxLength={180}
                        value={marketAddress}
                        onChange={(e) => setMarketAddress(e.target.value)}
                        placeholder="Logradouro, número e bairro"
                        className="w-full min-h-[38px] rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-900 focus:border-emerald-500 focus:outline-none"
                      />
                    </div>
                  </div>
                )}
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Nome da compra
                </label>
                <input
                  type="text"
                  maxLength={100}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Ex: Compra do Mês"
                  className="w-full min-h-[42px] rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-emerald-500 focus:outline-none"
                />
              </div>

              {/* Editable items list */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <div className="text-xs text-slate-500">
                    <span className="font-medium text-slate-800">{items.length} itens reconhecidos</span>
                    <span className="mx-1.5" aria-hidden="true">·</span>
                    <span>Confira descrição, EAN e valores antes de salvar</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="text-xs font-medium text-slate-600 hover:text-slate-900 underline underline-offset-2"
                    >
                      Trocar arquivo
                    </button>
                    <button
                      type="button"
                      onClick={addEmptyRow}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Linha
                    </button>
                  </div>
                </div>

                <div className="border border-slate-200 rounded-xl divide-y divide-slate-100 overflow-hidden">
                  {items.map((row) => {
                    const rowSubtotal = roundMoney(row.quantity * row.unitPrice);
                    const byWeight = isWeightUnit(row.unit);
                    return (
                      <div key={row.tempId} className="p-2.5 bg-white space-y-2">
                        <div className="grid grid-cols-12 gap-2 items-center">
                          <input
                            type="text"
                            value={row.description}
                            maxLength={120}
                            onChange={(e) => updateRow(row.tempId, { description: e.target.value })}
                            placeholder="Descrição do produto"
                            className="col-span-12 sm:col-span-5 min-h-[38px] rounded-lg border border-slate-200 px-2.5 text-sm text-slate-900 focus:border-emerald-500 focus:outline-none"
                          />
                          <input
                            type="number"
                            step="0.001"
                            min="0.001"
                            value={row.quantity}
                            onChange={(e) =>
                              updateRow(row.tempId, {
                                quantity: Number.parseFloat(e.target.value) || 0,
                              })
                            }
                            aria-label={byWeight ? `Peso (${row.unit})` : 'Quantidade'}
                            title={byWeight ? `Peso em ${row.unit}` : 'Quantidade'}
                            className="col-span-3 sm:col-span-2 min-h-[38px] rounded-lg border border-slate-200 px-2 text-sm text-right font-mono tabular-nums text-slate-900 focus:border-emerald-500 focus:outline-none"
                          />
                          <select
                            value={row.unit}
                            onChange={(e) =>
                              updateRow(row.tempId, { unit: e.target.value as ItemUnit })
                            }
                            aria-label="Unidade ou peso"
                            className={`col-span-3 sm:col-span-1 min-h-[38px] rounded-lg border px-1 text-xs font-medium focus:border-emerald-500 focus:outline-none ${
                              byWeight
                                ? 'border-amber-300 bg-amber-50/70 text-amber-900'
                                : 'border-slate-200 bg-white text-slate-700'
                            }`}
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
                            value={row.unitPrice}
                            onChange={(e) =>
                              updateRow(row.tempId, {
                                unitPrice: Number.parseFloat(e.target.value) || 0,
                              })
                            }
                            aria-label={byWeight ? `Preço por ${row.unit}` : 'Valor unitário'}
                            title={byWeight ? `Preço por ${row.unit} (R$)` : 'Valor unitário (R$)'}
                            className="col-span-4 sm:col-span-2 min-h-[38px] rounded-lg border border-slate-200 px-2 text-sm text-right font-mono tabular-nums text-slate-900 focus:border-emerald-500 focus:outline-none"
                          />
                          <div className="col-span-2 sm:col-span-2 flex items-center justify-end gap-1.5">
                            <span className="hidden sm:inline text-xs font-mono tabular-nums font-medium text-slate-700">
                              {formatBRL(rowSubtotal)}
                            </span>
                            <button
                              type="button"
                              onClick={() => removeRow(row.tempId)}
                              className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50"
                              aria-label="Remover item"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <div className="relative flex-1 max-w-xs">
                            <Barcode className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                            <input
                              type="text"
                              inputMode="numeric"
                              maxLength={32}
                              value={row.ean || ''}
                              onChange={(e) => updateRow(row.tempId, { ean: e.target.value })}
                              placeholder="Código EAN / Barras (opcional)"
                              aria-label="Código EAN"
                              className="w-full min-h-[32px] rounded-lg border border-slate-200/80 bg-slate-50/70 pl-8 pr-2.5 text-xs font-mono tabular-nums text-slate-700 placeholder:text-slate-400 focus:bg-white focus:border-emerald-500 focus:outline-none"
                            />
                          </div>
                          {byWeight && (
                            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-800">
                              <Scale className="w-3.5 h-3.5 text-amber-600" />
                              Por peso ({formatBRL(row.unitPrice)}/{row.unit})
                            </span>
                          )}
                          <span className="sm:hidden text-xs font-mono tabular-nums font-medium text-slate-700 ml-auto">
                            {formatBRL(rowSubtotal)}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </form>
          )}

          {error && (
            <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
              {error}
            </div>
          )}
        </div>

        {/* Footer */}
        {items.length > 0 && (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-6 py-4 border-t border-slate-100 bg-slate-50/70">
            <div className="flex items-baseline gap-2">
              <span className="text-xs text-slate-500">Total da compra:</span>
              <span className="text-lg font-bold font-mono tabular-nums text-slate-900">
                {formatBRL(totalPreview)}
              </span>
            </div>
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={handleClose}
                disabled={saving}
                className="min-h-[44px] rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancelar
              </button>
              <button
                type="submit"
                form="receipt-review-form"
                disabled={saving}
                className="min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 px-5 py-2 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-60 whitespace-nowrap"
              >
                {saving && <Loader2 className="w-4 h-4 animate-spin" />}
                Salvar compra ({items.length} itens)
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
