import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Barcode,
  Building2,
  Camera,
  GitMerge,
  Image as ImageIcon,
  Loader2,
  Package,
  Pencil,
  Plus,
  RefreshCw,
  Scale,
  Search,
  ShoppingBasket,
  Sparkles,
  Store,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import type { CatalogItem, ItemUnit, ProductCategory, ShoppingItem, ShoppingList } from '../types';
import { ALLOWED_UNITS } from '../types';
import {
  formatBRL,
  formatWeightKg,
  normalizeCategoryName,
  normalizeEan,
  roundMoney,
  roundQty,
} from '../utils/format';
import { compressImageToThumbnail } from '../utils/imageThumb';
import { fetchProductPhotoFromWeb, lookupManufacturerByEan } from '../utils/productPhoto';
import {
  buildCatalogHistoryMap,
  detectDuplicateCatalogGroups,
} from '../utils/catalogDuplicates';
import { CatalogMergeModal, type MergeResult } from './CatalogMergeModal';

interface Props {
  catalogItems: CatalogItem[];
  allListItems: ShoppingItem[];
  lists: ShoppingList[];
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
    packQuantity?: number;
    weightKg?: number;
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
      packQuantity?: number;
      weightKg?: number;
      lastUnitPrice: number;
      photoThumb: string;
    },
    options?: { silent?: boolean },
  ) => Promise<number>;
  onDeleteItem: (catalogId: string) => Promise<void>;
  onMergeItems: (primary: CatalogItem, duplicates: CatalogItem[]) => Promise<MergeResult>;
  onSyncFromLists: () => Promise<{ created: number; updated: number }>;
  onQuickAddToActiveList?: (item: CatalogItem) => Promise<void>;
}

type FilterMode = 'all' | 'with_ean' | 'no_ean' | 'no_photo';

export const CatalogItemsView: React.FC<Props> = ({
  catalogItems,
  allListItems,
  lists,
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
  onMergeItems,
  onSyncFromLists,
  onQuickAddToActiveList,
}) => {
  const [search, setSearch] = useState('');
  const [filterMode, setFilterMode] = useState<FilterMode>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>(initialCategoryFilter);
  const [syncing, setSyncing] = useState(false);
  const [addingId, setAddingId] = useState<string | null>(null);
  const [confirmDeleteItem, setConfirmDeleteItem] = useState<CatalogItem | null>(null);
  const [mergeModalOpen, setMergeModalOpen] = useState(false);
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
  const [packQuantity, setPackQuantity] = useState('');
  const [weightKg, setWeightKg] = useState('');
  const [lastUnitPrice, setLastUnitPrice] = useState('');
  const [photoThumb, setPhotoThumb] = useState('');
  const [saving, setSaving] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [fetchingSinglePhoto, setFetchingSinglePhoto] = useState(false);
  const [lookingUpEan, setLookingUpEan] = useState(false);
  const [discoveringEan, setDiscoveringEan] = useState(false);
  const [eanLookupHint, setEanLookupHint] = useState<string | null>(null);
  const [eanSourceUrl, setEanSourceUrl] = useState<string | null>(null);
  const lastAutoLookedEanRef = useRef<string>('');
  const brandRef = useRef<string>('');
  const photoInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    brandRef.current = brand;
  }, [brand]);

  // Inline quick-create category inside item modal
  const [showNewCategoryInput, setShowNewCategoryInput] = useState(false);
  const [newCategoryName, setNewCategoryName] = useState('');
  const [creatingCategory, setCreatingCategory] = useState(false);

  // Sync external category filter if navigated from CategoriesView
  useEffect(() => {
    if (initialCategoryFilter) {
      setCategoryFilter(initialCategoryFilter);
    }
  }, [initialCategoryFilter]);

  // Auto-fill manufacturer when user enters a valid 8-14 digit EAN in the item modal
  useEffect(() => {
    if (!modalOpen) return;
    const cleanEan = normalizeEan(ean);
    if (!/^\d{8,14}$/.test(cleanEan)) return;
    if (brand.trim()) return;
    if (lastAutoLookedEanRef.current === cleanEan) return;

    let cancelled = false;
    const timer = window.setTimeout(async () => {
      if (cancelled || brandRef.current.trim()) return;
      lastAutoLookedEanRef.current = cleanEan;
      setLookingUpEan(true);
      setEanLookupHint(null);
      try {
        const res = await lookupManufacturerByEan(cleanEan, description.trim());
        if (cancelled) return;
        if (res.brand && !brandRef.current.trim()) {
          setBrand(res.brand);
          setEanSourceUrl(res.sourceUrl);
          setEanLookupHint('Fabricante preenchido automaticamente pelo EAN.');
        }
      } finally {
        if (!cancelled) setLookingUpEan(false);
      }
    }, 550);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [modalOpen, ean, brand, description]);

  // Batch internet photo fetch state
  const [batchFetching, setBatchFetching] = useState(false);
  const [batchProgress, setBatchProgress] = useState<{
    done: number;
    total: number;
    found: number;
  } | null>(null);
  const [batchSummary, setBatchSummary] = useState<string | null>(null);
  const cancelBatchRef = useRef(false);

  // Batch manufacturer lookup by EAN state
  const [batchFetchingBrands, setBatchFetchingBrands] = useState(false);
  const [brandBatchProgress, setBrandBatchProgress] = useState<{
    done: number;
    total: number;
    found: number;
  } | null>(null);
  const cancelBrandBatchRef = useRef(false);

  // Batch EAN discovery by product description (Google + Bluesoft Cosmos)
  const [batchFetchingEans, setBatchFetchingEans] = useState(false);
  const [eanBatchProgress, setEanBatchProgress] = useState<{
    done: number;
    total: number;
    found: number;
  } | null>(null);
  const cancelEanBatchRef = useRef(false);

  const missingPhotoItems = useMemo(
    () => catalogItems.filter((c) => !c.photoThumb),
    [catalogItems],
  );

  const missingEanItems = useMemo(
    () => catalogItems.filter((c) => !/^\d{8,14}$/.test(c.ean)),
    [catalogItems],
  );

  const missingBrandWithEanItems = useMemo(
    () => catalogItems.filter((c) => /^\d{8,14}$/.test(c.ean) && !c.brand.trim()),
    [catalogItems],
  );

  const anyBatchRunning = batchFetching || batchFetchingBrands || batchFetchingEans;

  const stats = useMemo(() => {
    const withEan = catalogItems.filter((c) => c.ean.length >= 4).length;
    const withPhoto = catalogItems.filter((c) => Boolean(c.photoThumb)).length;
    return { total: catalogItems.length, withEan, withPhoto };
  }, [catalogItems]);

  const catalogHistoryMap = useMemo(
    () => buildCatalogHistoryMap(catalogItems, allListItems, lists),
    [catalogItems, allListItems, lists],
  );

  const duplicateGroups = useMemo(
    () => detectDuplicateCatalogGroups(catalogItems, catalogHistoryMap),
    [catalogItems, catalogHistoryMap],
  );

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
    setPackQuantity('');
    setWeightKg('');
    setLastUnitPrice('');
    setPhotoThumb('');
    setEanLookupHint(null);
    setEanSourceUrl(null);
    lastAutoLookedEanRef.current = '';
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
    setPackQuantity(
      item.defaultUnit === 'pct' && item.packQuantity && item.packQuantity >= 1
        ? String(item.packQuantity)
        : '',
    );
    setWeightKg(
      item.defaultUnit === 'kg' && item.weightKg && item.weightKg > 0
        ? String(item.weightKg)
        : '',
    );
    setLastUnitPrice(item.lastUnitPrice > 0 ? String(item.lastUnitPrice) : '');
    setPhotoThumb(item.photoThumb || '');
    setEanLookupHint(null);
    setEanSourceUrl(null);
    lastAutoLookedEanRef.current = item.brand.trim() ? normalizeEan(item.ean || '') : '';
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

    let parsedPackQty: number | undefined;
    if (defaultUnit === 'pct' && packQuantity.trim() !== '') {
      const n = Number.parseInt(packQuantity.trim(), 10);
      if (!Number.isFinite(n) || n < 1 || n > 10000) {
        setModalError('Informe uma quantidade válida no pacote (entre 1 e 10.000).');
        return;
      }
      parsedPackQty = n;
    }

    let parsedWeightKg: number | undefined;
    if (defaultUnit === 'kg' && weightKg.trim() !== '') {
      const w = Number.parseFloat(weightKg.replace(',', '.'));
      if (!Number.isFinite(w) || w <= 0 || w > 10000) {
        setModalError('Informe um peso válido em quilos (maior que 0 e até 10.000 kg).');
        return;
      }
      parsedWeightKg = roundQty(w);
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
          packQuantity: parsedPackQty,
          weightKg: parsedWeightKg,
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
          packQuantity: parsedPackQty,
          weightKg: parsedWeightKg,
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
      if (res.ean && !cleanEan) {
        setEan(res.ean);
        lastAutoLookedEanRef.current = res.ean;
      }
      if (!brand.trim() && res.brand) {
        setBrand(res.brand);
      }
      if (res.sourceUrl) {
        setEanSourceUrl(res.sourceUrl);
      }
      if (res.photoUrl) {
        setPhotoThumb(res.photoUrl);
      } else if (res.ean || res.brand) {
        setEanLookupHint(
          'EAN/fabricante localizados via Google/Cosmos, mas nenhuma foto disponível. Você pode enviar uma foto manualmente.',
        );
      } else {
        setModalError('Nenhuma foto encontrada automaticamente para este item. Você pode enviar uma foto manualmente.');
      }
    } catch {
      setModalError('Falha ao buscar foto na internet. Tente novamente.');
    } finally {
      setFetchingSinglePhoto(false);
    }
  };

  const handleDiscoverEanByDescription = async () => {
    const cleanDesc = description.trim();
    if (cleanDesc.length < 2) {
      setEanLookupHint('Digite a descrição do produto para buscar o EAN no Google e no Bluesoft Cosmos.');
      return;
    }
    setDiscoveringEan(true);
    setEanLookupHint(null);
    setEanSourceUrl(null);
    setModalError(null);
    try {
      const res = await fetchProductPhotoFromWeb({ description: cleanDesc });
      const parts: string[] = [];
      if (res.ean) {
        setEan(res.ean);
        lastAutoLookedEanRef.current = res.ean;
        parts.push(`EAN ${res.ean}`);
      }
      if (res.brand && !brand.trim()) {
        setBrand(res.brand);
        parts.push(`fabricante ${res.brand}`);
      }
      if (res.photoUrl && !photoThumb) {
        setPhotoThumb(res.photoUrl);
        parts.push('foto do produto');
      }
      if (res.sourceUrl) {
        setEanSourceUrl(res.sourceUrl);
      }
      if (parts.length > 0) {
        setEanLookupHint(`Encontrado via Google / Bluesoft Cosmos: ${parts.join(', ')}.`);
      } else {
        setEanLookupHint(
          'Não foi possível localizar um EAN específico para esta descrição (itens in natura/a granel normalmente não possuem EAN).',
        );
      }
    } catch {
      setEanLookupHint('Falha ao consultar Google/Bluesoft Cosmos. Tente novamente.');
    } finally {
      setDiscoveringEan(false);
    }
  };

  const handleLookupBrandByEanManual = async () => {
    const cleanEan = normalizeEan(ean);
    if (!/^\d{8,14}$/.test(cleanEan)) {
      setEanLookupHint('Informe um código EAN válido (8 a 14 dígitos) para identificar o fabricante.');
      return;
    }
    setLookingUpEan(true);
    setEanLookupHint(null);
    lastAutoLookedEanRef.current = cleanEan;
    try {
      const res = await lookupManufacturerByEan(cleanEan, description.trim());
      if (res.sourceUrl) setEanSourceUrl(res.sourceUrl);
      if (!photoThumb && res.photoUrl) {
        setPhotoThumb(res.photoUrl);
      }
      if (res.brand) {
        setBrand(res.brand);
        setEanLookupHint('Fabricante preenchido automaticamente via Bluesoft Cosmos / Google.');
      } else {
        setEanLookupHint('Fabricante não encontrado nas bases públicas para este EAN. Você pode digitar manualmente.');
      }
    } finally {
      setLookingUpEan(false);
    }
  };

  const handleBatchFetchEans = async () => {
    const targets = missingEanItems;
    if (targets.length === 0 || anyBatchRunning) return;

    cancelEanBatchRef.current = false;
    setBatchFetchingEans(true);
    setBatchSummary(null);
    setInlineError(null);
    setEanBatchProgress({ done: 0, total: targets.length, found: 0 });

    let done = 0;
    let found = 0;
    const CONCURRENCY = 2;

    try {
      for (let i = 0; i < targets.length; i += CONCURRENCY) {
        if (cancelEanBatchRef.current) break;
        const slice = targets.slice(i, i + CONCURRENCY);

        await Promise.all(
          slice.map(async (item) => {
            if (cancelEanBatchRef.current) return;
            try {
              const res = await fetchProductPhotoFromWeb({
                description: item.description,
              });
              const hasNewEan = Boolean(res.ean && /^\d{8,14}$/.test(res.ean));
              const hasNewBrand = Boolean(!item.brand.trim() && res.brand);
              const hasNewPhoto = Boolean(!item.photoThumb && res.photoUrl);

              if ((hasNewEan || hasNewBrand || hasNewPhoto) && !cancelEanBatchRef.current) {
                await onUpdateItem(
                  item,
                  {
                    description: item.description,
                    ean: hasNewEan ? res.ean : item.ean,
                    brand: item.brand || res.brand || '',
                    category: item.category,
                    defaultUnit: item.defaultUnit,
                    lastUnitPrice: item.lastUnitPrice,
                    // Never overwrite a photo the user already set
                    photoThumb: item.photoThumb || res.photoUrl || '',
                  },
                  { silent: true },
                );
                if (hasNewEan) found += 1;
              }
            } catch (err) {
              console.error('Batch EAN discovery failed for item:', item.description, err);
            } finally {
              done += 1;
              setEanBatchProgress({ done, total: targets.length, found });
            }
          }),
        );
      }

      const stoppedMsg = cancelEanBatchRef.current ? ' (interrompido)' : '';
      setBatchSummary(
        found > 0
          ? `${found} de ${done} código(s) EAN localizado(s) via Google/Bluesoft Cosmos e aplicados ao catálogo${stoppedMsg}.`
          : `Nenhum código EAN automático localizado para os ${done} itens verificados${stoppedMsg}.`,
      );
    } finally {
      setBatchFetchingEans(false);
      setEanBatchProgress(null);
    }
  };

  const handleBatchFetchBrandsByEan = async () => {
    const targets = missingBrandWithEanItems;
    if (targets.length === 0 || anyBatchRunning) return;

    cancelBrandBatchRef.current = false;
    setBatchFetchingBrands(true);
    setBatchSummary(null);
    setInlineError(null);
    setBrandBatchProgress({ done: 0, total: targets.length, found: 0 });

    let done = 0;
    let found = 0;
    const CONCURRENCY = 3;

    try {
      for (let i = 0; i < targets.length; i += CONCURRENCY) {
        if (cancelBrandBatchRef.current) break;
        const slice = targets.slice(i, i + CONCURRENCY);

        await Promise.all(
          slice.map(async (item) => {
            if (cancelBrandBatchRef.current) return;
            try {
              const res = await lookupManufacturerByEan(item.ean, item.description);
              if (res.brand && !cancelBrandBatchRef.current) {
                await onUpdateItem(
                  item,
                  {
                    description: item.description,
                    ean: item.ean,
                    brand: res.brand,
                    category: item.category,
                    defaultUnit: item.defaultUnit,
                    lastUnitPrice: item.lastUnitPrice,
                    photoThumb: item.photoThumb,
                  },
                  { silent: true },
                );
                found += 1;
              }
            } catch (err) {
              console.error('Batch EAN manufacturer lookup failed for item:', item.description, err);
            } finally {
              done += 1;
              setBrandBatchProgress({ done, total: targets.length, found });
            }
          }),
        );
      }

      const stoppedMsg = cancelBrandBatchRef.current ? ' (interrompido)' : '';
      setBatchSummary(
        found > 0
          ? `${found} de ${done} fabricante(s) identificado(s) pelo EAN e salvos no catálogo${stoppedMsg}.`
          : `Nenhum fabricante encontrado automaticamente para os ${done} itens com EAN verificados${stoppedMsg}.`,
      );
    } finally {
      setBatchFetchingBrands(false);
      setBrandBatchProgress(null);
    }
  };

  const handleBatchFetchPhotos = async () => {
    const targets = missingPhotoItems;
    if (targets.length === 0 || anyBatchRunning) return;

    cancelBatchRef.current = false;
    setBatchFetching(true);
    setBatchSummary(null);
    setInlineError(null);
    setBatchProgress({ done: 0, total: targets.length, found: 0 });

    let done = 0;
    let found = 0;
    const CONCURRENCY = 2;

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
              const hasPhoto = Boolean(res.photoUrl);
              const hasNewEan = Boolean(!item.ean && res.ean && /^\d{8,14}$/.test(res.ean));
              const hasNewBrand = Boolean(!item.brand.trim() && res.brand);
              if ((hasPhoto || hasNewEan || hasNewBrand) && !cancelBatchRef.current) {
                await onUpdateItem(
                  item,
                  {
                    description: item.description,
                    ean: item.ean || (hasNewEan ? res.ean : ''),
                    brand: item.brand || res.brand || '',
                    category: item.category,
                    defaultUnit: item.defaultUnit,
                    lastUnitPrice: item.lastUnitPrice,
                    photoThumb: res.photoUrl || item.photoThumb,
                  },
                  { silent: true },
                );
                if (hasPhoto) found += 1;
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
          ? `${found} de ${done} foto(s) encontrada(s) via Bluesoft Cosmos/Google e aplicada(s) ao catálogo e às compras${stoppedMsg}.`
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
          {missingEanItems.length > 0 && (
            <button
              type="button"
              disabled={anyBatchRunning}
              onClick={handleBatchFetchEans}
              title="Buscar códigos EAN, fabricantes e fotos pela descrição usando Google e Bluesoft Cosmos"
              className="min-h-[42px] inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white/90 px-3.5 text-xs font-semibold text-slate-800 hover:bg-white disabled:opacity-60 whitespace-nowrap"
            >
              {batchFetchingEans ? (
                <Loader2 className="w-4 h-4 animate-spin text-emerald-600" />
              ) : (
                <Barcode className="w-4 h-4 text-emerald-600" />
              )}
              {batchFetchingEans && eanBatchProgress
                ? `EANs (${eanBatchProgress.done}/${eanBatchProgress.total})`
                : `Buscar EANs (${missingEanItems.length})`}
            </button>
          )}
          {missingBrandWithEanItems.length > 0 && (
            <button
              type="button"
              disabled={anyBatchRunning}
              onClick={handleBatchFetchBrandsByEan}
              title="Preencher automaticamente o fabricante dos itens com EAN cadastrado"
              className="min-h-[42px] inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white/90 px-3.5 text-xs font-semibold text-slate-800 hover:bg-white disabled:opacity-60 whitespace-nowrap"
            >
              {batchFetchingBrands ? (
                <Loader2 className="w-4 h-4 animate-spin text-emerald-600" />
              ) : (
                <Building2 className="w-4 h-4 text-emerald-600" />
              )}
              {batchFetchingBrands && brandBatchProgress
                ? `Fabricantes (${brandBatchProgress.done}/${brandBatchProgress.total})`
                : `Fabricantes por EAN (${missingBrandWithEanItems.length})`}
            </button>
          )}
          {missingPhotoItems.length > 0 && (
            <button
              type="button"
              disabled={anyBatchRunning}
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
          {catalogItems.length >= 2 && (
            <button
              type="button"
              disabled={anyBatchRunning}
              onClick={() => setMergeModalOpen(true)}
              title="Combinar itens duplicados ou parecidos preservando todo o histórico de compras e comparativos"
              className={`min-h-[42px] inline-flex items-center gap-1.5 rounded-xl border px-3.5 text-xs font-semibold disabled:opacity-60 whitespace-nowrap transition-colors ${
                duplicateGroups.length > 0
                  ? 'border-amber-300 bg-amber-50/95 text-amber-900 hover:bg-amber-100'
                  : 'border-slate-200 bg-white/90 text-slate-800 hover:bg-white'
              }`}
            >
              <GitMerge
                className={`w-4 h-4 ${
                  duplicateGroups.length > 0 ? 'text-amber-600' : 'text-emerald-600'
                }`}
              />
              {duplicateGroups.length > 0
                ? `Combinar itens (${duplicateGroups.length})`
                : 'Combinar itens'}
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

      {/* Duplicate items suggestion banner */}
      {duplicateGroups.length > 0 && !anyBatchRunning && (
        <div className="rounded-2xl border border-amber-200 bg-amber-50/85 backdrop-blur-sm px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start sm:items-center gap-2.5 text-xs text-amber-950">
            <GitMerge className="w-4 h-4 text-amber-600 shrink-0 mt-0.5 sm:mt-0" />
            <span>
              Encontramos{' '}
              <strong>
                {duplicateGroups.length} grupo{duplicateGroups.length > 1 ? 's' : ''}
              </strong>{' '}
              de itens com mesmo EAN ou descrição parecida. Você pode combiná-los sem perder
              nenhum histórico ou comparativo entre mercados.
            </span>
          </div>
          <button
            type="button"
            onClick={() => setMergeModalOpen(true)}
            className="min-h-[36px] inline-flex items-center justify-center gap-1.5 rounded-xl bg-amber-600 px-3.5 text-xs font-semibold text-white hover:bg-amber-700 shrink-0 whitespace-nowrap"
          >
            <GitMerge className="w-3.5 h-3.5" />
            Revisar e combinar
          </button>
        </div>
      )}

      {/* Live Batch EAN Discovery Progress */}
      {batchFetchingEans && eanBatchProgress && (
        <div className="rounded-2xl bg-white/88 backdrop-blur-md border border-emerald-200 p-4 space-y-2.5">
          <div className="flex items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2 text-emerald-900 font-medium">
              <Loader2 className="w-4 h-4 animate-spin text-emerald-600 shrink-0" />
              <span>
                Pesquisando códigos EAN, fabricantes e fotos via Google e Bluesoft Cosmos...{' '}
                <strong className="font-mono tabular-nums">
                  {eanBatchProgress.done}/{eanBatchProgress.total}
                </strong>{' '}
                · {eanBatchProgress.found} EAN(s) encontrado(s)
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                cancelEanBatchRef.current = true;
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
                width: `${Math.round((eanBatchProgress.done / Math.max(1, eanBatchProgress.total)) * 100)}%`,
              }}
            />
          </div>
        </div>
      )}

      {/* Live Batch Manufacturer Lookup Progress */}
      {batchFetchingBrands && brandBatchProgress && (
        <div className="rounded-2xl bg-white/88 backdrop-blur-md border border-emerald-200 p-4 space-y-2.5">
          <div className="flex items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2 text-emerald-900 font-medium">
              <Loader2 className="w-4 h-4 animate-spin text-emerald-600 shrink-0" />
              <span>
                Identificando fabricantes pelo código EAN (Cosmos / Google)...{' '}
                <strong className="font-mono tabular-nums">
                  {brandBatchProgress.done}/{brandBatchProgress.total}
                </strong>{' '}
                · {brandBatchProgress.found} preenchido(s)
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                cancelBrandBatchRef.current = true;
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
                width: `${Math.round((brandBatchProgress.done / Math.max(1, brandBatchProgress.total)) * 100)}%`,
              }}
            />
          </div>
        </div>
      )}

      {/* Live Batch Photo Fetch Progress */}
      {batchFetching && batchProgress && (
        <div className="rounded-2xl bg-white/88 backdrop-blur-md border border-emerald-200 p-4 space-y-2.5">
          <div className="flex items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2 text-emerald-900 font-medium">
              <Loader2 className="w-4 h-4 animate-spin text-emerald-600 shrink-0" />
              <span>
                Capturando fotos no Bluesoft Cosmos e Google por EAN e descrição...{' '}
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

      {batchSummary && !anyBatchRunning && (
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
                      {item.defaultUnit === 'kg' && item.weightKg && item.weightKg > 0
                        ? item.lastUnitPrice > 0
                          ? `${formatWeightKg(item.weightKg)} × ${formatBRL(item.lastUnitPrice)}/kg = ${formatBRL(roundMoney(item.weightKg * item.lastUnitPrice))}`
                          : `Peso padrão: ${formatWeightKg(item.weightKg)}`
                        : item.lastUnitPrice > 0
                          ? item.defaultUnit === 'pct' && item.packQuantity && item.packQuantity > 1
                            ? `${formatBRL(item.lastUnitPrice)} / pct (${item.packQuantity} un · ${formatBRL(roundMoney(item.lastUnitPrice / item.packQuantity))}/un)`
                            : `${formatBRL(item.lastUnitPrice)} / ${item.defaultUnit}`
                          : item.defaultUnit === 'pct' && item.packQuantity && item.packQuantity > 1
                            ? `pct com ${item.packQuantity} un`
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
                  <div className="text-xs font-medium text-slate-800">Foto padrão do item</div>
                  <p className="text-[11px] text-slate-500">
                    A foto definida aqui fica salva como padrão deste item nas compras atuais e futuras.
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
                <div className="flex items-center justify-between gap-2 mb-1">
                  <label className="block text-xs font-medium text-slate-600">
                    Código EAN / Código de Barras do fabricante
                  </label>
                  <button
                    type="button"
                    disabled={discoveringEan || description.trim().length < 2}
                    onClick={handleDiscoverEanByDescription}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 hover:text-emerald-800 disabled:text-slate-400 disabled:cursor-not-allowed whitespace-nowrap"
                  >
                    {discoveringEan ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <Search className="w-3 h-3" />
                    )}
                    {discoveringEan ? 'Pesquisando...' : 'Buscar EAN pelo nome'}
                  </button>
                </div>
                <div className="relative">
                  <Barcode className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={32}
                    value={ean}
                    onChange={(e) => {
                      setEan(e.target.value);
                      setEanLookupHint(null);
                      setEanSourceUrl(null);
                    }}
                    placeholder="Ex: 7893500024996"
                    className="w-full min-h-[44px] rounded-xl border border-slate-200 pl-9 pr-3 text-sm font-mono tabular-nums text-slate-900 focus:border-emerald-500 focus:outline-none"
                  />
                </div>
                <p className="text-[11px] text-slate-500 mt-1">
                  Busca referência no Google e no Bluesoft Cosmos para preencher EAN, fabricante e foto automaticamente.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <label className="block text-xs font-medium text-slate-600">
                      Marca / Fabricante
                    </label>
                    <button
                      type="button"
                      disabled={lookingUpEan || !/^\d{8,14}$/.test(normalizeEan(ean))}
                      onClick={handleLookupBrandByEanManual}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 hover:text-emerald-800 disabled:text-slate-400 disabled:cursor-not-allowed whitespace-nowrap"
                    >
                      {lookingUpEan ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <Building2 className="w-3 h-3" />
                      )}
                      {lookingUpEan ? 'Buscando...' : 'Buscar pelo EAN'}
                    </button>
                  </div>
                  <input
                    type="text"
                    maxLength={80}
                    value={brand}
                    onChange={(e) => {
                      setBrand(e.target.value);
                      setEanLookupHint(null);
                    }}
                    placeholder="Ex: Tio João, Piracanjuba"
                    className="w-full min-h-[44px] rounded-xl border border-slate-200 px-3 text-sm text-slate-900 focus:border-emerald-500 focus:outline-none"
                  />
                  {eanLookupHint && (
                    <p className="text-[11px] text-emerald-700 mt-1 leading-snug">
                      {eanLookupHint}{' '}
                      {eanSourceUrl && (
                        <a
                          href={eanSourceUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="underline font-medium hover:text-emerald-900"
                        >
                          Ver referência
                        </a>
                      )}
                    </p>
                  )}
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
                    onChange={(e) => {
                      const nextUnit = e.target.value as ItemUnit;
                      setDefaultUnit(nextUnit);
                      if (nextUnit !== 'pct') {
                        setPackQuantity('');
                      }
                      if (nextUnit !== 'kg') {
                        setWeightKg('');
                      }
                    }}
                    className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-emerald-500 focus:outline-none"
                  >
                    {ALLOWED_UNITS.map((u) => (
                      <option key={u} value={u}>
                        {u}
                      </option>
                    ))}
                  </select>
                </div>
                {defaultUnit === 'kg' ? (
                  (() => {
                    const parsedW = Number.parseFloat(weightKg.replace(',', '.'));
                    const parsedP = Number.parseFloat(lastUnitPrice.replace(',', '.'));
                    const hasTotal =
                      Number.isFinite(parsedW) &&
                      parsedW > 0 &&
                      Number.isFinite(parsedP) &&
                      parsedP > 0;
                    const calcTotal = hasTotal ? roundMoney(parsedW * parsedP) : 0;
                    return (
                      <div>
                        <label className="block text-xs font-medium text-slate-600 mb-1">
                          Valor total calculado (R$)
                        </label>
                        <div
                          className={`w-full min-h-[44px] rounded-xl border px-3 flex items-center justify-end font-mono tabular-nums text-sm font-semibold ${
                            hasTotal
                              ? 'border-emerald-200 bg-emerald-50/70 text-emerald-900'
                              : 'border-slate-200 bg-slate-50 text-slate-400'
                          }`}
                          title="Calculado automaticamente: peso (kg) × valor unitário por quilo"
                        >
                          {hasTotal ? formatBRL(calcTotal) : 'R$ 0,00'}
                        </div>
                      </div>
                    );
                  })()
                ) : (
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">
                      {defaultUnit === 'pct'
                        ? 'Último preço do pacote (R$)'
                        : 'Último preço unitário (R$)'}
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
                )}
              </div>

              {defaultUnit === 'kg' &&
                (() => {
                  const parsedW = Number.parseFloat(weightKg.replace(',', '.'));
                  const parsedP = Number.parseFloat(lastUnitPrice.replace(',', '.'));
                  const validKgPreview =
                    Number.isFinite(parsedW) &&
                    parsedW > 0 &&
                    Number.isFinite(parsedP) &&
                    parsedP > 0;
                  return (
                    <div className="rounded-xl border border-emerald-200/80 bg-emerald-50/50 px-3.5 py-3 space-y-3">
                      <div className="flex items-start gap-2">
                        <Scale className="w-4 h-4 text-emerald-700 mt-0.5 shrink-0" />
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-emerald-950">
                            Peso e valor unitário por quilo (kg)
                          </div>
                          <p className="text-[11px] text-emerald-800/80 mt-0.5">
                            Informe o peso em quilos e o preço por kg para o sistema multiplicar automaticamente.
                          </p>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label
                            htmlFor="catalog-weight-kg"
                            className="block text-[11px] font-medium text-emerald-950 mb-1"
                          >
                            Peso (kg)
                          </label>
                          <div className="relative">
                            <input
                              id="catalog-weight-kg"
                              type="number"
                              inputMode="decimal"
                              min="0.001"
                              max="10000"
                              step="0.001"
                              value={weightKg}
                              onChange={(e) => setWeightKg(e.target.value)}
                              placeholder="Ex: 1,500"
                              className="w-full min-h-[42px] rounded-lg border border-emerald-300 bg-white pl-3 pr-9 text-sm text-right font-mono tabular-nums text-slate-900 focus:border-emerald-600 focus:outline-none"
                            />
                            <span className="text-xs font-medium text-emerald-900 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none">
                              kg
                            </span>
                          </div>
                        </div>

                        <div>
                          <label
                            htmlFor="catalog-price-per-kg"
                            className="block text-[11px] font-medium text-emerald-950 mb-1"
                          >
                            Valor unitário por quilo (R$/kg)
                          </label>
                          <div className="relative">
                            <span className="text-xs font-medium text-emerald-900 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none">
                              R$
                            </span>
                            <input
                              id="catalog-price-per-kg"
                              type="number"
                              inputMode="decimal"
                              min="0"
                              step="0.01"
                              value={lastUnitPrice}
                              onChange={(e) => setLastUnitPrice(e.target.value)}
                              placeholder="0,00"
                              className="w-full min-h-[42px] rounded-lg border border-emerald-300 bg-white pl-9 pr-3 text-sm text-right font-mono tabular-nums text-slate-900 focus:border-emerald-600 focus:outline-none"
                            />
                          </div>
                        </div>
                      </div>

                      {validKgPreview ? (
                        <div className="pt-2 border-t border-emerald-200/70 flex flex-wrap items-center justify-between gap-2 text-xs text-emerald-900">
                          <span className="font-mono tabular-nums">
                            {formatWeightKg(roundQty(parsedW))} × {formatBRL(roundMoney(parsedP))}/kg
                          </span>
                          <span className="font-mono tabular-nums font-bold text-emerald-950">
                            Total: {formatBRL(roundMoney(parsedW * parsedP))}
                          </span>
                        </div>
                      ) : (
                        <div className="pt-1.5 border-t border-emerald-200/70 text-[11px] text-emerald-800/80">
                          Preencha o peso (kg) e o valor por quilo para ver o valor total multiplicado.
                        </div>
                      )}
                    </div>
                  );
                })()}

              {defaultUnit === 'pct' && (() => {
                const parsedPack = Number.parseInt(packQuantity.trim(), 10);
                const parsedPrice = Number.parseFloat(lastUnitPrice.replace(',', '.'));
                const validPreview =
                  Number.isFinite(parsedPack) &&
                  parsedPack > 1 &&
                  Number.isFinite(parsedPrice) &&
                  parsedPrice > 0;
                return (
                  <div className="rounded-xl border border-emerald-200/80 bg-emerald-50/50 px-3.5 py-3 space-y-2">
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                      <div className="min-w-0">
                        <label
                          htmlFor="catalog-pack-qty"
                          className="block text-xs font-semibold text-emerald-950"
                        >
                          Quantidade de itens no pacote (PCT)
                        </label>
                        <p className="text-[11px] text-emerald-800/80 mt-0.5">
                          Informe quantas unidades vêm dentro de 1 pacote para calcular a média individual.
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <input
                          id="catalog-pack-qty"
                          type="number"
                          inputMode="numeric"
                          min="1"
                          max="10000"
                          step="1"
                          value={packQuantity}
                          onChange={(e) => setPackQuantity(e.target.value.replace(/[^\d]/g, ''))}
                          placeholder="Ex: 12"
                          className="w-24 min-h-[40px] rounded-lg border border-emerald-300 bg-white px-2.5 text-sm text-right font-mono tabular-nums text-slate-900 focus:border-emerald-600 focus:outline-none"
                        />
                        <span className="text-xs font-medium text-emerald-900">un</span>
                      </div>
                    </div>
                    {validPreview && (
                      <div className="pt-1.5 border-t border-emerald-200/70 flex items-center justify-between text-xs text-emerald-900">
                        <span>Média por unidade do pacote</span>
                        <span className="font-mono tabular-nums font-semibold">
                          {formatBRL(roundMoney(parsedPrice / parsedPack))} / un
                        </span>
                      </div>
                    )}
                  </div>
                );
              })()}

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
      {/* Merge Duplicate Items Modal */}
      <CatalogMergeModal
        open={mergeModalOpen}
        onClose={() => setMergeModalOpen(false)}
        catalogItems={catalogItems}
        groups={duplicateGroups}
        historyMap={catalogHistoryMap}
        onMergeGroup={onMergeItems}
      />
    </div>
  );
};
