import React, { useMemo, useRef, useState } from 'react';
import {
  Barcode,
  Camera,
  Image as ImageIcon,
  Loader2,
  Package,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  ShoppingBasket,
  Sparkles,
  Store,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import type { CatalogItem, ItemUnit, ProductCategory, ShoppingItem } from '../types';
import { ALLOWED_UNITS } from '../types';
import { formatBRL, normalizeCategoryName, normalizeEan, roundMoney } from '../utils/format';
import { compressImageToThumbnail } from '../utils/imageThumb';
import { fetchProductPhotoFromWeb } from '../utils/productPhoto';

interface Props {
  catalogItems: CatalogItem[];
  allListItems: ShoppingItem[];
  categoryOptions: string[];
  initialCategoryFilter?: string;
  onClearCategoryFilter?: () => void;
  loading: boolean;
  hasActiveList: boolean;
  activeListTitle?: string;
  onSwitchTab: (tab: 'catalog' | 'categories' | 'supermarkets') => void;
  onCreateCategory: (name: string) => Promise<ProductCategory>;
  onCreateItem: (input: {
    description: string;
    ean?: string;
    brand?: string;
    category?: string;
    defaultUnit: ItemUnit;
    lastUnitPrice: number;
    photoThumb?: string;
  }) => Promise<void>;
  onUpdateItem: (
    item: CatalogItem,
    updates: {
      description: string;
      ean: string;
      brand: string;
      category: string;
      defaultUnit: ItemUnit;
      lastUnitPrice: number;
      photoThumb: string;
    },
    options?: { silent?: boolean },
  ) => Promise<number>;
  onDeleteItem: (catalogId: string) => Promise<void>;
  onSyncFromLists: () => Promise<{ created: number; updated: number }>;
  onQuickAddToActiveList?: (item: CatalogItem) => Promise<void>;
}

type FilterMode = 'all' | 'with_ean' | 'no_ean' | 'no_photo';

export const CatalogItemsView: React.FC<Props> = ({
  catalogItems,
  allListItems,
  categoryOptions,
  initialCategoryFilter = '',
  onClearCategoryFilter,
  loading,
  hasActiveList,
  activeListTitle,
  onSwitchTab,
  onCreateCategory,
  onCreateItem,
  onUpdateItem,
  onDeleteItem,
  onSyncFromLists,
  onQuickAddToActiveList,
}) => {
  const [search, setSearch] = useState('');
  const [filterMode, setFilterMode] = useState<FilterMode>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>(initialCategoryFilter);
  const [syncing, setSyncing] = useState(false);
  const [addingId, setAddingId] = useState<string | null>(null);
  const [confirmDeleteItem, setConfirmDeleteItem] = useState<CatalogItem | null>(null);
  const [previewPhoto, setPreviewPhoto] = useState<{ src: string; title: string } | null>(null);
  const [inlineError, setInlineError] = useState<string | null>(null);

  // Create / Edit modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<CatalogItem | null>(null);
  const [description, setDescription] = useState('');
  const [ean, setEan] = useState('');
  const [brand, setBrand] = useState('');
  const [category, setCategory] = useState('');
  const [defaultUnit, setDefaultUnit] = useState<ItemUnit>('un');
  const [lastUnitPrice, setLastUnitPrice] = useState('');
  const [photoThumb, setPhotoThumb] = useState('');
  const [saving, setSaving] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [fetchingSinglePhoto, setFetchingSinglePhoto] = useState(false);
  const photoInputRef = useRef<HTMLInputElement | null>(null);

  // Inline quick-create category inside item modal
  const [showNewCategoryInput, setShowNewCategoryInput] = useState(false);
  const [newCategoryName, setNewCategoryName] = useState('');
  const [creatingCategory, setCreatingCategory] = useState(false);

  // Sync external category filter if navigated from CategoriesView
  React.useEffect(() => {
    if (initialCategoryFilter) {
      setCategoryFilter(initialCategoryFilter);
    }
  }, [initialCategoryFilter]);

  // Batch internet photo fetch state
  const [batchFetching, setBatchFetching] = useState(false);
  const [batchProgress, setBatchProgress] = useState<{
    done: number;
    total: number;
    found: number;
  } | null>(null);
  const [batchSummary, setBatchSummary] = useState<string | null>(null);
  const cancelBatchRef = useRef(false);

  const missingPhotoItems = useMemo(
    () => catalogItems.filter((c) => !c.photoThumb),
    [catalogItems],
  );

  const stats = useMemo(() => {
    const withEan = catalogItems.filter((c) => c.ean.length >= 4).length;
    const withPhoto = catalogItems.filter((c) => Boolean(c.photoThumb)).length;
    return { total: catalogItems.length, withEan, withPhoto };
  }, [catalogItems]);

  // Check if there are items in shopping lists not yet registered in catalog
  const unsyncedCount = useMemo(() => {
    const knownKeys = new Set(catalogItems.map((c) => c.normalizedKey));
    const knownEans = new Set(catalogItems.map((c) => c.ean).filter(Boolean));
    const missing = new Set<string>();
    allListItems.forEach((it) => {
      const cleanEan = normalizeEan(it.ean);
      if (cleanEan && knownEans.has(cleanEan)) return;
      if (knownKeys.has(it.normalizedKey)) return;
      missing.add(cleanEan ? `ean:${cleanEan}` : `name:${it.normalizedKey}`);
    });
    return missing.size;
  }, [allListItems, catalogItems]);

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return catalogItems.filter((item) => {
      if (filterMode === 'with_ean' && item.ean.length < 4) return false;
      if (filterMode === 'no_ean' && item.ean.length >= 4) return false;
      if (filterMode === 'no_photo' && Boolean(item.photoThumb)) return false;
      if (categoryFilter === '__none__') {
        if (item.category.trim()) return false;
      } else if (categoryFilter) {
        if (
          !item.category.trim() ||
          normalizeCategoryName(item.category) !== normalizeCategoryName(categoryFilter)
        ) {
          return false;
        }
      }
      if (!q) return true;
      return (
        item.description.toLowerCase().includes(q) ||
        item.ean.toLowerCase().includes(q) ||
        item.brand.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q)
      );
    });
  }, [catalogItems, search, filterMode, categoryFilter]);

  const modalCategoryOptions = useMemo(() => {
    const list = [...categoryOptions];
    const current = category.trim();
    if (
      current &&
      !list.some((c) => normalizeCategoryName(c) === normalizeCategoryName(current))
    ) {
      list.push(current);
      list.sort((a, b) => a.localeCompare(b, 'pt-BR'));
    }
    return list;
  }, [categoryOptions, category]);

  const openCreateModal = () => {
    setEditingItem(null);
    setDescription('');
    setEan('');
    setBrand('');
    setCategory(categoryFilter && categoryFilter !== '__none__' ? categoryFilter : '');
    setDefaultUnit('un');
    setLastUnitPrice('');
    setPhotoThumb('');
    setShowNewCategoryInput(false);
    setNewCategoryName('');
    setModalError(null);
    setModalOpen(true);
  };

  const openEditModal = (item: CatalogItem) => {
    setEditingItem(item);
    setDescription(item.description);
    setEan(item.ean || '');
    setBrand(item.brand || '');
    setCategory(item.category || '');
    setDefaultUnit(item.defaultUnit);
    setLastUnitPrice(item.lastUnitPrice > 0 ? String(item.lastUnitPrice) : '');
    setPhotoThumb(item.photoThumb || '');
    setShowNewCategoryInput(false);
    setNewCategoryName('');
    setModalError(null);
    setModalOpen(true);
  };

  const handleQuickCreateCategory = async () => {
    const clean = newCategoryName.trim();
    if (!clean) {
      setModalError('Digite o nome da nova categoria.');
      return;
    }
    setCreatingCategory(true);
    setModalError(null);
    try {
      const created = await onCreateCategory(clean);
      setCategory(created.name);
      setNewCategoryName('');
      setShowNewCategoryInput(false);
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Não foi possível criar a categoria.');
    } finally {
      setCreatingCategory(false);
    }
  };

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setModalError(null);
    try {
      const thumb = await compressImageToThumbnail(file);
      setPhotoThumb(thumb);
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Não foi possível processar a foto.');
    }
  };

  const handleQuickRowPhoto = async (
    item: CatalogItem,
    e: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setInlineError(null);
    try {
      const thumb = await compressImageToThumbnail(file);
      await onUpdateItem(item, {
        description: item.description,
        ean: item.ean,
        brand: item.brand,
        category: item.category,
        defaultUnit: item.defaultUnit,
        lastUnitPrice: item.lastUnitPrice,
        photoThumb: thumb,
      });
    } catch (err) {
      setInlineError(err instanceof Error ? err.message : 'Erro ao salvar miniatura.');
    }
  };

  const handleSaveModal = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanDesc = description.trim();
    if (!cleanDesc) {
      setModalError('Informe a descrição do item.');
      return;
    }
    const priceNum = Number.parseFloat(lastUnitPrice.replace(',', '.')) || 0;
    if (priceNum < 0) {
      setModalError('O preço unitário não pode ser negativo.');
      return;
    }

    setSaving(true);
    setModalError(null);
    try {
      if (editingItem) {
        await onUpdateItem(editingItem, {
          description: cleanDesc,
          ean: normalizeEan(ean),
          brand: brand.trim(),
          category: category.trim(),
          defaultUnit,
          lastUnitPrice: roundMoney(priceNum),
          photoThumb,
        });
      } else {
        await onCreateItem({
          description: cleanDesc,
          ean: normalizeEan(ean),
          brand: brand.trim(),
          category: category.trim(),
          defaultUnit,
          lastUnitPrice: roundMoney(priceNum),
          photoThumb,
        });
      }
      setModalOpen(false);
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Não foi possível salvar o item.');
    } finally {
      setSaving(false);
    }
  };

  const handleSync = async () => {
    setSyncing(true);
    setInlineError(null);
    try {
      await onSyncFromLists();
    } catch (err) {
      setInlineError(err instanceof Error ? err.message : 'Falha ao sincronizar itens.');
    } finally {
      setSyncing(false);
    }
  };

  const handleQuickAdd = async (item: CatalogItem) => {
    if (!onQuickAddToActiveList) return;
    setAddingId(item.id);
    try {
      await onQuickAddToActiveList(item);
    } finally {
      setAddingId(null);
    }
  };

  const handleFetchSingleModalPhoto = async () => {
    const cleanDesc = description.trim();
    const cleanEan = normalizeEan(ean);
    if (!cleanDesc && !cleanEan) {
      setModalError('Informe o nome ou o código EAN do produto para buscar a foto.');
      return;
    }
    setFetchingSinglePhoto(true);
    setModalError(null);
    try {
      const res = await fetchProductPhotoFromWeb({ description: cleanDesc, ean: cleanEan });
      if (res.photoUrl) {
        setPhotoThumb(res.photoUrl);
        if (!brand.trim() && res.brand) {
          setBrand(res.brand);
        }
      } else {
        setModalError('Nenhuma foto encontrada automaticamente para este item. Você pode enviar uma foto manualmente.');
      }
    } catch {
      setModalError('Falha ao buscar foto na internet. Tente novamente.');
    } finally {
      setFetchingSinglePhoto(false);
    }
  };

  const handleBatchFetchPhotos = async () => {
    const targets = missingPhotoItems;
    if (targets.length === 0 || batchFetching) return;

    cancelBatchRef.current = false;
    setBatchFetching(true);
    setBatchSummary(null);
    setInlineError(null);
    setBatchProgress({ done: 0, total: targets.length, found: 0 });

    let done = 0;
    let found = 0;
    const CONCURRENCY = 3;

    try {
      for (let i = 0; i < targets.length; i += CONCURRENCY) {
        if (cancelBatchRef.current) break;
        const slice = targets.slice(i, i + CONCURRENCY);

        await Promise.all(
          slice.map(async (item) => {
            if (cancelBatchRef.current) return;
            try {
              const res = await fetchProductPhotoFromWeb({
                description: item.description,
                ean: item.ean,
              });
              if (res.photoUrl && !cancelBatchRef.current) {
                await onUpdateItem(
                  item,
                  {
                    description: item.description,
                    ean: item.ean,
                    brand: item.brand || res.brand || '',
                    category: item.category,
                    defaultUnit: item.defaultUnit,
                    lastUnitPrice: item.lastUnitPrice,
                    photoThumb: res.photoUrl,
                  },
                  { silent: true },
                );
                found += 1;
              }
            } catch (err) {
              console.error('Batch photo lookup failed for item:', item.description, err);
            } finally {
              done += 1;
              setBatchProgress({ done, total: targets.length, found });
            }
          }),
        );
      }

      const stoppedMsg = cancelBatchRef.current ? ' (interrompido)' : '';
      setBatchSummary(
        found > 0
          ? `${found} de ${done} foto(s) encontrada(s) e aplicada(s) automaticamente ao catálogo e às compras${stoppedMsg}.`
          : `Nenhuma foto automática encontrada para os ${done} itens verificados${stoppedMsg}.`,
      );
    } finally {
      setBatchFetching(false);
      setBatchProgress(null);
    }
  };

  return (
    <div className="space-y-5">
      {/* Mobile Sub-navigation between Itens, Categorias & Supermercados */}
      <div className="lg:hidden grid grid-cols-3 gap-1 p-1 rounded-xl bg-slate-200/70">
        <button
          type="button"
          onClick={() => onSwitchTab('catalog')}
          className="min-h-[40px] inline-flex items-center justify-center gap-1 rounded-lg bg-white text-slate-900 shadow-xs text-xs font-semibold whitespace-nowrap"
        >
          <Package className="w-4 h-4 text-emerald-600 shrink-0" />
          Itens
        </button>
        <button
          type="button"
          onClick={() => onSwitchTab('categories')}
          className="min-h-[40px] inline-flex items-center justify-center gap-1 rounded-lg text-slate-600 text-xs font-medium whitespace-nowrap"
        >
          <Tag className="w-4 h-4 shrink-0" />
          Categorias
        </button>
        <button
          type="button"
          onClick={() => onSwitchTab('supermarkets')}
          className="min-h-[40px] inline-flex items-center justify-center gap-1 rounded-lg text-slate-600 text-xs font-medium whitespace-nowrap"
        >
          <Store className="w-4 h-4 shrink-0" />
          Mercados
        </button>
      </div>

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-slate-900 tracking-tight">
            Cadastro de Itens
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Atualize foto em miniatura e código EAN/barras do fabricante para identificar com precisão o mesmo produto entre compras.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {missingPhotoItems.length > 0 && (
            <button
              type="button"
              disabled={batchFetching}
              onClick={handleBatchFetchPhotos}
              className="min-h-[42px] inline-flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50/90 px-3.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-60 whitespace-nowrap"
            >
              {batchFetching ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Sparkles className="w-4 h-4 text-emerald-600" />
              )}
              {batchFetching && batchProgress
                ? `Buscando (${batchProgress.done}/${batchProgress.total})`
                : `Buscar fotos (${missingPhotoItems.length})`}
            </button>
          )}
          {allListItems.length > 0 && (
            <button
              type="button"
              disabled={syncing}
              onClick={handleSync}
              className="min-h-[42px] inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white/90 px-3.5 text-xs font-medium text-slate-700 hover:bg-white disabled:opacity-60 whitespace-nowrap"
            >
              {syncing ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <RefreshCw className="w-4 h-4 text-emerald-600" />
              )}
              {unsyncedCount > 0
                ? `Importar ${unsyncedCount} das compras`
                : 'Sincronizar das compras'}
            </button>
          )}
          <button
            type="button"
            onClick={openCreateModal}
            className="min-h-[42px] inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 text-xs font-semibold text-white hover:bg-emerald-700 transition-colors whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            Novo item
          </button>
        </div>
      </div>

      {/* Live Batch Photo Fetch Progress */}
      {batchFetching && batchProgress && (
        <div className="rounded-2xl bg-white/88 backdrop-blur-md border border-emerald-200 p-4 space-y-2.5">
          <div className="flex items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2 text-emerald-900 font-medium">
              <Loader2 className="w-4 h-4 animate-spin text-emerald-600 shrink-0" />
              <span>
                Capturando fotos na internet por EAN e descrição...{' '}
                <strong className="font-mono tabular-nums">
                  {batchProgress.done}/{batchProgress.total}
                </strong>{' '}
                · {batchProgress.found} encontrada(s)
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                cancelBatchRef.current = true;
              }}
              className="text-xs font-medium text-slate-600 hover:text-red-600 underline underline-offset-2 shrink-0"
            >
              Parar
            </button>
          </div>
          <div className="h-1.5 w-full rounded-full bg-emerald-100 overflow-hidden">
            <div
              className="h-full bg-emerald-600 transition-all duration-300"
              style={{
                width: `${Math.round((batchProgress.done / Math.max(1, batchProgress.total)) * 100)}%`,
              }}
            />
          </div>
        </div>
      )}

      {batchSummary && !batchFetching && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50/90 backdrop-blur-sm px-4 py-3 flex items-center justify-between gap-3 text-xs text-emerald-900">
          <span>{batchSummary}</span>
          <button
            type="button"
            onClick={() => setBatchSummary(null)}
            className="text-emerald-700 hover:text-emerald-950 shrink-0"
            aria-label="Fechar aviso"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Clean KPI strip */}
      <div className="rounded-2xl bg-white/82 backdrop-blur-md border border-slate-200/80 shadow-xs p-4 sm:p-5 grid grid-cols-3 gap-4">
        <div>
          <div className="text-xs text-slate-500">Itens cadastrados</div>
          <div className="mt-1 text-xl font-bold font-mono tabular-nums text-slate-900">
            {stats.total}
          </div>
        </div>
        <div>
          <div className="text-xs text-slate-500">Com código EAN</div>
          <div className="mt-1 text-xl font-bold font-mono tabular-nums text-emerald-700">
            {stats.withEan}
          </div>
        </div>
        <div>
          <div className="text-xs text-slate-500">Com miniatura</div>
          <div className="mt-1 text-xl font-bold font-mono tabular-nums text-slate-900">
            {stats.withPhoto}
          </div>
        </div>
      </div>

      {inlineError && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">
          {inlineError}
        </div>
      )}

      {/* Search & Filters + List */}
      <div className="rounded-2xl bg-white/82 backdrop-blur-md border border-slate-200/80 shadow-xs overflow-hidden">
        <div className="p-4 sm:p-5 border-b border-slate-100 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 flex-1">
            <div className="relative flex-1 max-w-md">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar por nome, código EAN, marca ou categoria..."
                className="w-full min-h-[42px] rounded-xl border border-slate-200 bg-white pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none"
              />
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <select
                value={categoryFilter}
                onChange={(e) => {
                  const val = e.target.value;
                  setCategoryFilter(val);
                  if (!val && onClearCategoryFilter) onClearCategoryFilter();
                }}
                aria-label="Filtrar por categoria"
                className="min-h-[42px] rounded-xl border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 focus:border-emerald-500 focus:outline-none"
              >
                <option value="">Todas as categorias</option>
                <option value="__none__">Sem categoria</option>
                {categoryOptions.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
              {categoryFilter && (
                <button
                  type="button"
                  onClick={() => {
                    setCategoryFilter('');
                    onClearCategoryFilter?.();
                  }}
                  title="Limpar filtro de categoria"
                  className="min-h-[42px] min-w-[38px] flex items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-500 hover:text-slate-800"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>

          <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-xl overflow-x-auto self-start lg:self-auto">
            {(
              [
                { id: 'all', label: 'Todos' },
                { id: 'with_ean', label: 'Com EAN' },
                { id: 'no_ean', label: 'Sem EAN' },
                { id: 'no_photo', label: 'Sem foto' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setFilterMode(opt.id)}
                className={`min-h-[34px] px-3 text-xs font-medium rounded-lg transition-colors whitespace-nowrap ${
                  filterMode === opt.id
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {loading ? (
          <div className="p-6 space-y-3">
            {[1, 2, 3, 4].map((n) => (
              <div key={n} className="h-14 rounded-xl bg-slate-100 animate-pulse" />
            ))}
          </div>
        ) : filteredItems.length === 0 ? (
          <div className="p-10 text-center space-y-3">
            <div className="mx-auto w-12 h-12 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center">
              <Package className="w-6 h-6" />
            </div>
            <p className="text-sm font-medium text-slate-800">
              {catalogItems.length === 0
                ? 'Nenhum item no catálogo ainda'
                : 'Nenhum item encontrado com os filtros atuais'}
            </p>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              {catalogItems.length === 0
                ? 'Cadastre seus produtos manualmente ou importe um cupom XML/PDF para preencher o catálogo automaticamente.'
                : 'Tente buscar outro nome ou código de barras.'}
            </p>
            {catalogItems.length === 0 && (
              <div className="pt-2 flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={openCreateModal}
                  className="min-h-[42px] inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 text-xs font-semibold text-white hover:bg-emerald-700"
                >
                  <Plus className="w-4 h-4" />
                  Cadastrar primeiro item
                </button>
                {unsyncedCount > 0 && (
                  <button
                    type="button"
                    disabled={syncing}
                    onClick={handleSync}
                    className="min-h-[42px] inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    <RefreshCw className="w-4 h-4 text-emerald-600" />
                    Importar {unsyncedCount} itens das compras
                  </button>
                )}
              </div>
            )}
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {filteredItems.map((item) => (
              <div
                key={item.id}
                className="px-4 sm:px-5 py-3.5 flex items-center gap-3.5 hover:bg-slate-50/50 transition-colors"
              >
                {/* Photo thumbnail slot with instant click-to-zoom or click-to-upload */}
                {item.photoThumb ? (
                  <button
                    type="button"
                    onClick={() =>
                      setPreviewPhoto({ src: item.photoThumb, title: item.description })
                    }
                    className="w-12 h-12 rounded-xl border border-slate-200 overflow-hidden shrink-0 bg-slate-100 hover:opacity-90"
                    title="Ampliar miniatura"
                  >
                    <img
                      src={item.photoThumb}
                      alt={item.description}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                  </button>
                ) : (
                  <label
                    className="w-12 h-12 rounded-xl border border-dashed border-slate-300 flex items-center justify-center text-slate-400 hover:border-emerald-500 hover:text-emerald-600 cursor-pointer shrink-0 transition-colors"
                    title="Adicionar foto em miniatura"
                  >
                    <Camera className="w-4 h-4" />
                    <input
                      type="file"
                      accept="image/*"
                      capture="environment"
                      onChange={(e) => handleQuickRowPhoto(item, e)}
                      className="hidden"
                    />
                  </label>
                )}

                {/* Product info */}
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-semibold text-slate-900 truncate">
                    {item.description}
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
                    {item.ean ? (
                      <span className="inline-flex items-center gap-1 font-mono tabular-nums text-emerald-800">
                        <Barcode className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                        {item.ean}
                      </span>
                    ) : (
                      <span className="text-slate-400">Sem EAN cadastrado</span>
                    )}
                    {item.brand && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="truncate max-w-[140px]">{item.brand}</span>
                      </>
                    )}
                    {item.category && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{item.category}</span>
                      </>
                    )}
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums text-slate-700">
                      {item.lastUnitPrice > 0
                        ? `${formatBRL(item.lastUnitPrice)} / ${item.defaultUnit}`
                        : `Unid. padrão: ${item.defaultUnit}`}
                    </span>
                  </div>
                </div>

                {/* Row actions */}
                <div className="flex items-center gap-1 shrink-0">
                  {hasActiveList && onQuickAddToActiveList && (
                    <button
                      type="button"
                      disabled={addingId === item.id}
                      onClick={() => handleQuickAdd(item)}
                      title={
                        activeListTitle
                          ? `Adicionar à lista "${activeListTitle}"`
                          : 'Adicionar à lista ativa'
                      }
                      className="min-h-[38px] inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50/70 px-2.5 text-xs font-medium text-emerald-800 hover:bg-emerald-100 disabled:opacity-60 whitespace-nowrap"
                    >
                      {addingId === item.id ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <ShoppingBasket className="w-3.5 h-3.5" />
                      )}
                      <span className="hidden sm:inline">+ Lista</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => openEditModal(item)}
                    aria-label="Editar item"
                    title="Editar foto, EAN e detalhes"
                    className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100"
                  >
                    <Pencil className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteItem(item)}
                    aria-label="Excluir item do catálogo"
                    title="Excluir item do catálogo"
                    className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Create / Edit Catalog Item Modal */}
      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/50 backdrop-blur-xs p-0 sm:p-4"
          onClick={() => !saving && setModalOpen(false)}
        >
          <form
            onSubmit={handleSaveModal}
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-lg max-h-[92vh] flex flex-col rounded-t-3xl sm:rounded-2xl bg-white border border-slate-200 overflow-hidden"
          >
            <div className="w-10 h-1.5 bg-slate-200 rounded-full mx-auto mt-3 sm:hidden" />
            <div className="flex items-center justify-between gap-3 px-6 py-4 border-b border-slate-100">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  {editingItem ? 'Atualizar item cadastrado' : 'Cadastrar novo item'}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Foto em miniatura e EAN são aplicados automaticamente às compras deste produto.
                </p>
              </div>
              <button
                type="button"
                onClick={() => !saving && setModalOpen(false)}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
                aria-label="Fechar"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-6 py-5 space-y-4">
              {/* Photo thumbnail picker */}
              <div className="flex items-center gap-4">
                <div className="w-20 h-20 rounded-2xl border border-slate-200 bg-slate-50 overflow-hidden flex items-center justify-center shrink-0">
                  {photoThumb ? (
                    <img
                      src={photoThumb}
                      alt="Miniatura do produto"
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <ImageIcon className="w-7 h-7 text-slate-300" />
                  )}
                </div>
                <div className="space-y-1.5 min-w-0">
                  <div className="text-xs font-medium text-slate-800">Foto em miniatura</div>
                  <p className="text-[11px] text-slate-500">
                    Busque automaticamente na internet pelo EAN/nome ou envie uma foto da embalagem.
                  </p>
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <input
                      ref={photoInputRef}
                      type="file"
                      accept="image/*"
                      capture="environment"
                      onChange={handlePhotoUpload}
                      className="hidden"
                    />
                    <button
                      type="button"
                      disabled={fetchingSinglePhoto}
                      onClick={handleFetchSingleModalPhoto}
                      className="min-h-[36px] inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 text-xs font-medium text-emerald-800 hover:bg-emerald-100 disabled:opacity-60"
                    >
                      {fetchingSinglePhoto ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="w-3.5 h-3.5 text-emerald-600" />
                      )}
                      {fetchingSinglePhoto ? 'Buscando...' : 'Buscar na internet'}
                    </button>
                    <button
                      type="button"
                      onClick={() => photoInputRef.current?.click()}
                      className="min-h-[36px] inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      <Camera className="w-3.5 h-3.5" />
                      {photoThumb ? 'Trocar foto' : 'Enviar foto'}
                    </button>
                    {photoThumb && (
                      <button
                        type="button"
                        onClick={() => setPhotoThumb('')}
                        className="text-xs text-red-600 hover:underline px-1"
                      >
                        Remover
                      </button>
                    )}
                  </div>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Descrição do produto *
                </label>
                <input
                  type="text"
                  required
                  maxLength={120}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Ex: Arroz Tio João Tipo 1 5kg"
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 px-3 text-sm text-slate-900 focus:border-emerald-500 focus:outline-none"
                />
              </div>

              {/* Dedicated EAN / Manufacturer Barcode line */}
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Código EAN / Código de Barras do fabricante
                </label>
                <div className="relative">
                  <Barcode className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={32}
                    value={ean}
                    onChange={(e) => setEan(e.target.value)}
                    placeholder="Ex: 7893500024996"
                    className="w-full min-h-[44px] rounded-xl border border-slate-200 pl-9 pr-3 text-sm font-mono tabular-nums text-slate-900 focus:border-emerald-500 focus:outline-none"
                  />
                </div>
                <p className="text-[11px] text-slate-500 mt-1">
                  Com o EAN cadastrado, o comparativo reconhece o produto exato mesmo que o cupom de outro supermercado abrevie o nome.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    Marca / Fabricante
                  </label>
                  <input
                    type="text"
                    maxLength={80}
                    value={brand}
                    onChange={(e) => setBrand(e.target.value)}
                    placeholder="Ex: Tio João, Piracanjuba"
                    className="w-full min-h-[44px] rounded-xl border border-slate-200 px-3 text-sm text-slate-900 focus:border-emerald-500 focus:outline-none"
                  />
                </div>
                <div>
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <label className="block text-xs font-medium text-slate-600">
                      Categoria
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setShowNewCategoryInput((prev) => !prev);
                        setModalError(null);
                      }}
                      className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-emerald-700 hover:text-emerald-800 whitespace-nowrap"
                    >
                      <Plus className="w-3 h-3" />
                      {showNewCategoryInput ? 'Fechar' : 'Nova categoria'}
                    </button>
                  </div>
                  <select
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-emerald-500 focus:outline-none"
                  >
                    <option value="">Sem categoria</option>
                    {modalCategoryOptions.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {showNewCategoryInput && (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3 space-y-2">
                  <div className="text-xs font-medium text-emerald-900">
                    Cadastrar nova categoria
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      maxLength={60}
                      value={newCategoryName}
                      onChange={(e) => setNewCategoryName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void handleQuickCreateCategory();
                        }
                      }}
                      placeholder="Ex: Orgânicos, Churrasco, Bebê..."
                      className="flex-1 min-h-[40px] rounded-lg border border-emerald-200 bg-white px-3 text-sm text-slate-900 focus:border-emerald-500 focus:outline-none"
                    />
                    <button
                      type="button"
                      disabled={creatingCategory}
                      onClick={handleQuickCreateCategory}
                      className="min-h-[40px] inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60 whitespace-nowrap"
                    >
                      {creatingCategory ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Plus className="w-3.5 h-3.5" />
                      )}
                      Criar
                    </button>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    Unidade padrão
                  </label>
                  <select
                    value={defaultUnit}
                    onChange={(e) => setDefaultUnit(e.target.value as ItemUnit)}
                    className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-emerald-500 focus:outline-none"
                  >
                    {ALLOWED_UNITS.map((u) => (
                      <option key={u} value={u}>
                        {u}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    Último preço unitário (R$)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={lastUnitPrice}
                    onChange={(e) => setLastUnitPrice(e.target.value)}
                    placeholder="0,00"
                    className="w-full min-h-[44px] rounded-xl border border-slate-200 px-3 text-sm text-right font-mono tabular-nums text-slate-900 focus:border-emerald-500 focus:outline-none"
                  />
                </div>
              </div>

              {modalError && (
                <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700">
                  {modalError}
                </div>
              )}
            </div>

            <div className="px-6 py-4 border-t border-slate-100 bg-slate-50/70 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={saving}
                onClick={() => setModalOpen(false)}
                className="min-h-[44px] rounded-xl border border-slate-200 bg-white px-4 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={saving}
                className="min-h-[44px] inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60 whitespace-nowrap"
              >
                {saving && <Loader2 className="w-4 h-4 animate-spin" />}
                {editingItem ? 'Salvar alterações' : 'Cadastrar item'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Confirm Delete Modal */}
      {confirmDeleteItem && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4"
          onClick={() => setConfirmDeleteItem(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-2xl bg-white border border-slate-200 p-6 space-y-4"
          >
            <h3 className="text-base font-semibold text-slate-900">
              Remover item do catálogo?
            </h3>
            <p className="text-sm text-slate-600 leading-relaxed">
              O item <strong className="text-slate-900">{confirmDeleteItem.description}</strong> será removido do cadastro. As compras anteriores já registradas no histórico permanecem intactas.
            </p>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDeleteItem(null)}
                className="min-h-[42px] rounded-xl border border-slate-200 px-4 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={async () => {
                  const targetId = confirmDeleteItem.id;
                  setConfirmDeleteItem(null);
                  await onDeleteItem(targetId);
                }}
                className="min-h-[42px] rounded-xl bg-red-600 px-4 text-sm font-medium text-white hover:bg-red-700"
              >
                Remover
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Photo Lightbox */}
      {previewPhoto && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/75 p-4"
          onClick={() => setPreviewPhoto(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-xs rounded-2xl bg-white p-4 space-y-3"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-semibold text-slate-900 truncate">
                {previewPhoto.title}
              </span>
              <button
                type="button"
                onClick={() => setPreviewPhoto(null)}
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <img
              src={previewPhoto.src}
              alt={previewPhoto.title}
              referrerPolicy="no-referrer"
              className="w-full aspect-square object-cover rounded-xl border border-slate-100"
            />
          </div>
        </div>
      )}
    </div>
  );
};
