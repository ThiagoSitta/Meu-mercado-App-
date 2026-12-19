import React, { useMemo, useRef, useState } from 'react';
import {
  Barcode,
  Camera,
  Check,
  CheckCircle2,
  FileUp,
  Image as ImageIcon,
  Loader2,
  Package,
  Pencil,
  Plus,
  Scale,
  Search,
  ShoppingBasket,
  Sparkles,
  Store,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import type {
  CatalogItem,
  ItemUnit,
  ProductCategory,
  ShoppingItem,
  ShoppingList,
  Supermarket,
} from '../types';
import { ALLOWED_UNITS } from '../types';
import {
  formatBRL,
  formatDateBR,
  formatQty,
  formatWeightKg,
  getProductMatchKey,
  isWeightUnit,
  normalizeEan,
  normalizeProductKey,
  roundMoney,
  roundQty,
  todayISO,
} from '../utils/format';
import { compressImageToThumbnail } from '../utils/imageThumb';
import { fetchProductPhotoFromWeb } from '../utils/productPhoto';

interface Props {
  lists: ShoppingList[];
  selectedListId: string | null;
  onSelectList: (listId: string) => void;
  items: ShoppingItem[];
  catalogItems: CatalogItem[];
  categoryOptions: string[];
  registeredSupermarkets: Supermarket[];
  loadingItems: boolean;
  knownProductSuggestions: string[];
  onCreateCategory: (name: string) => Promise<ProductCategory>;
  onCreateList: (input: { title: string; supermarket: string; purchaseDate: string }) => Promise<void>;
  onUpdateListDetails: (listId: string, input: { title: string; supermarket: string; purchaseDate: string }) => Promise<void>;
  onFinalizeList: (listId: string) => Promise<void>;
  onDeleteList: (listId: string) => Promise<void>;
  onAddItem: (input: {
    description: string;
    ean?: string;
    category?: string;
    quantity: number;
    unit: ItemUnit;
    unitPrice: number;
    photoThumb?: string;
  }) => Promise<void>;
  onUpdateItem: (
    item: ShoppingItem,
    updates: {
      description: string;
      ean?: string;
      brand?: string;
      category?: string;
      quantity: number;
      unit: ItemUnit;
      unitPrice: number;
      photoThumb: string;
    },
    options?: { silent?: boolean },
  ) => Promise<void>;
  onToggleItemChecked: (itemId: string, checked: boolean) => Promise<void>;
  onDeleteItem: (itemId: string) => Promise<void>;
  onOpenImportModal: () => void;
  onLoadDemoPurchases: () => Promise<void>;
}

export const ShoppingListView: React.FC<Props> = ({
  lists,
  selectedListId,
  onSelectList,
  items,
  catalogItems,
  categoryOptions,
  registeredSupermarkets,
  loadingItems,
  knownProductSuggestions,
  onCreateCategory,
  onCreateList,
  onUpdateListDetails,
  onFinalizeList,
  onDeleteList,
  onAddItem,
  onUpdateItem,
  onToggleItemChecked,
  onDeleteItem,
  onOpenImportModal,
  onLoadDemoPurchases,
}) => {
  const selectedList = useMemo(
    () => lists.find((l) => l.id === selectedListId) ?? lists[0] ?? null,
    [lists, selectedListId],
  );

  const [marketFilter, setMarketFilter] = useState<string>('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [showNewListForm, setShowNewListForm] = useState(false);
  const [editingListMeta, setEditingListMeta] = useState(false);

  // Add mode: pick from registered catalog vs add a new manual item
  const [addMode, setAddMode] = useState<'catalog' | 'new'>('new');
  const [catalogSearch, setCatalogSearch] = useState('');
  const [catalogQtyById, setCatalogQtyById] = useState<Record<string, string>>({});
  const [addingCatalogId, setAddingCatalogId] = useState<string | null>(null);

  // New / Edit list form state
  const [listTitle, setListTitle] = useState('');
  const [listSupermarket, setListSupermarket] = useState('');
  const [listDate, setListDate] = useState(todayISO());
  const [submittingList, setSubmittingList] = useState(false);

  // Manual item form state
  const [description, setDescription] = useState('');
  const [ean, setEan] = useState('');
  const [itemCategory, setItemCategory] = useState('');
  const [showAddNewCategory, setShowAddNewCategory] = useState(false);
  const [newAddCategoryName, setNewAddCategoryName] = useState('');
  const [creatingAddCategory, setCreatingAddCategory] = useState(false);
  const [quantity, setQuantity] = useState('1');
  const [unit, setUnit] = useState<ItemUnit>('un');
  const [unitPrice, setUnitPrice] = useState('');
  const [photoThumb, setPhotoThumb] = useState('');
  const [addingItem, setAddingItem] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const newItemPhotoRef = useRef<HTMLInputElement | null>(null);

  // Inline item edit state
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [editDesc, setEditDesc] = useState('');
  const [editEan, setEditEan] = useState('');
  const [editCategory, setEditCategory] = useState('');
  const [showEditNewCategory, setShowEditNewCategory] = useState(false);
  const [newEditCategoryName, setNewEditCategoryName] = useState('');
  const [creatingEditCategory, setCreatingEditCategory] = useState(false);
  const [editQty, setEditQty] = useState('1');
  const [editUnit, setEditUnit] = useState<ItemUnit>('un');
  const [editPrice, setEditPrice] = useState('0');
  const [editPhoto, setEditPhoto] = useState('');
  const [savingItemId, setSavingItemId] = useState<string | null>(null);
  const [lookingUpEditEan, setLookingUpEditEan] = useState(false);
  const editItemPhotoRef = useRef<HTMLInputElement | null>(null);

  // Lightbox + confirm states
  const [previewPhoto, setPreviewPhoto] = useState<{ src: string; title: string } | null>(null);
  const [confirmFinalize, setConfirmFinalize] = useState(false);
  const [confirmDeleteListId, setConfirmDeleteListId] = useState<string | null>(null);
  const [seedingDemo, setSeedingDemo] = useState(false);

  // Batch internet photo fetch for current list
  const [fetchingListPhotos, setFetchingListPhotos] = useState(false);
  const [listPhotoProgress, setListPhotoProgress] = useState<{
    done: number;
    total: number;
    found: number;
  } | null>(null);
  const [listPhotoNotice, setListPhotoNotice] = useState<string | null>(null);
  const cancelListPhotosRef = useRef(false);

  const supermarkets = useMemo(() => {
    const set = new Set<string>();
    lists.forEach((l) => set.add(l.supermarket));
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [lists]);

  const supermarketOptions = useMemo(() => {
    const set = new Set<string>();
    registeredSupermarkets.forEach((s) => set.add(s.name));
    lists.forEach((l) => set.add(l.supermarket));
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [registeredSupermarkets, lists]);

  const catalogLookups = useMemo(() => {
    const byEan = new Map<string, CatalogItem>();
    const byKey = new Map<string, CatalogItem>();
    catalogItems.forEach((c) => {
      if (c.ean) byEan.set(c.ean, c);
      byKey.set(c.normalizedKey, c);
    });
    return { byEan, byKey };
  }, [catalogItems]);

  const currentListMatchKeys = useMemo(() => {
    const set = new Set<string>();
    items.forEach((it) => {
      set.add(getProductMatchKey({ ean: it.ean, normalizedKey: it.normalizedKey }));
      set.add(`name:${it.normalizedKey}`);
    });
    return set;
  }, [items]);

  const filteredCatalogItems = useMemo(() => {
    const q = catalogSearch.trim().toLowerCase();
    const matched = q
      ? catalogItems.filter(
          (c) =>
            c.description.toLowerCase().includes(q) ||
            c.ean.toLowerCase().includes(q) ||
            c.brand.toLowerCase().includes(q) ||
            c.category.toLowerCase().includes(q),
        )
      : catalogItems;
    return matched.slice(0, 30);
  }, [catalogItems, catalogSearch]);

  const filteredLists = useMemo(() => {
    if (marketFilter === 'all') return lists;
    return lists.filter((l) => l.supermarket === marketFilter);
  }, [lists, marketFilter]);

  const filteredItems = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (i) =>
        i.description.toLowerCase().includes(q) ||
        (i.ean || '').toLowerCase().includes(q),
    );
  }, [items, searchTerm]);

  const liveTotals = useMemo(() => {
    const totalAmount = roundMoney(items.reduce((acc, i) => acc + i.totalPrice, 0));
    let countableUnits = 0;
    let weightKg = 0;
    let weightItemCount = 0;

    for (const item of items) {
      if (item.unit === 'kg') {
        weightKg += item.quantity;
        weightItemCount += 1;
      } else if (item.unit === 'g') {
        weightKg += item.quantity / 1000;
        weightItemCount += 1;
      } else {
        countableUnits += item.quantity;
      }
    }

    const checkedCount = items.filter((i) => i.checked).length;
    const checkedAmount = roundMoney(
      items.filter((i) => i.checked).reduce((acc, i) => acc + i.totalPrice, 0),
    );
    return {
      itemCount: items.length,
      countableUnits: roundQty(countableUnits),
      weightKg: roundQty(weightKg),
      weightItemCount,
      totalAmount,
      checkedCount,
      checkedAmount,
    };
  }, [items]);

  const draftSubtotal = roundMoney(
    (Number.parseFloat(quantity.replace(',', '.')) || 0) *
      (Number.parseFloat(unitPrice.replace(',', '.')) || 0),
  );

  const handleOpenNewList = () => {
    setListTitle('Compra da Semana');
    setListSupermarket(supermarketOptions[0] || '');
    setListDate(todayISO());
    setEditingListMeta(false);
    setShowNewListForm(true);
  };

  const handleOpenEditList = () => {
    if (!selectedList || selectedList.status !== 'active') return;
    setListTitle(selectedList.title);
    setListSupermarket(selectedList.supermarket);
    setListDate(selectedList.purchaseDate);
    setEditingListMeta(true);
    setShowNewListForm(true);
  };

  const handleSubmitListForm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!listSupermarket.trim()) return;
    setSubmittingList(true);
    try {
      if (editingListMeta && selectedList) {
        await onUpdateListDetails(selectedList.id, {
          title: listTitle.trim() || `Compra — ${listSupermarket.trim()}`,
          supermarket: listSupermarket.trim(),
          purchaseDate: listDate,
        });
      } else {
        await onCreateList({
          title: listTitle.trim() || `Compra — ${listSupermarket.trim()}`,
          supermarket: listSupermarket.trim(),
          purchaseDate: listDate,
        });
      }
      setShowNewListForm(false);
    } finally {
      setSubmittingList(false);
    }
  };

  const handlePickPhoto = async (
    e: React.ChangeEvent<HTMLInputElement>,
    setter: (val: string) => void,
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setFormError(null);
    try {
      const thumb = await compressImageToThumbnail(file);
      setter(thumb);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Erro ao processar foto.');
    }
  };

  const handleDescriptionChange = (val: string) => {
    setDescription(val);
    const key = normalizeProductKey(val);
    const matched = catalogLookups.byKey.get(key);
    if (matched) {
      if (!ean && matched.ean) setEan(matched.ean);
      if (!unitPrice && matched.lastUnitPrice > 0) setUnitPrice(String(matched.lastUnitPrice));
      if (!photoThumb && matched.photoThumb) setPhotoThumb(matched.photoThumb);
      setUnit(matched.defaultUnit);
    }
  };

  const handleAddManualItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedList || selectedList.status !== 'active') return;
    const desc = description.trim();
    const qtyNum = Number.parseFloat(quantity.replace(',', '.'));
    const priceNum = Number.parseFloat(unitPrice.replace(',', '.')) || 0;

    if (!desc) {
      setFormError('Digite a descrição do item.');
      return;
    }
    if (!Number.isFinite(qtyNum) || qtyNum <= 0) {
      setFormError('Informe uma quantidade maior que zero.');
      return;
    }
    if (priceNum < 0) {
      setFormError('O valor unitário não pode ser negativo.');
      return;
    }

    setAddingItem(true);
    setFormError(null);
    try {
      await onAddItem({
        description: desc,
        ean: normalizeEan(ean),
        category: itemCategory.trim() || undefined,
        quantity: roundQty(qtyNum),
        unit,
        unitPrice: roundMoney(priceNum),
        photoThumb,
      });
      setDescription('');
      setEan('');
      setItemCategory('');
      setShowAddNewCategory(false);
      setNewAddCategoryName('');
      setQuantity('1');
      setUnitPrice('');
      setPhotoThumb('');
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Erro ao adicionar item.');
    } finally {
      setAddingItem(false);
    }
  };

  const handleCreateCategoryForAdd = async () => {
    const clean = newAddCategoryName.trim();
    if (!clean) return;
    setCreatingAddCategory(true);
    setFormError(null);
    try {
      const created = await onCreateCategory(clean);
      setItemCategory(created.name);
      setNewAddCategoryName('');
      setShowAddNewCategory(false);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Erro ao criar categoria.');
    } finally {
      setCreatingAddCategory(false);
    }
  };

  const handleCreateCategoryForEdit = async () => {
    const clean = newEditCategoryName.trim();
    if (!clean) return;
    setCreatingEditCategory(true);
    setFormError(null);
    try {
      const created = await onCreateCategory(clean);
      setEditCategory(created.name);
      setNewEditCategoryName('');
      setShowEditNewCategory(false);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Erro ao criar categoria.');
    } finally {
      setCreatingEditCategory(false);
    }
  };

  const handleQuickAddFromCatalog = async (cat: CatalogItem) => {
    if (!selectedList || selectedList.status !== 'active') return;
    const rawQty = catalogQtyById[cat.id] ?? '1';
    const qtyNum = Number.parseFloat(rawQty.replace(',', '.'));
    const safeQty = Number.isFinite(qtyNum) && qtyNum > 0 ? roundQty(qtyNum) : 1;

    setAddingCatalogId(cat.id);
    setFormError(null);
    try {
      await onAddItem({
        description: cat.description,
        ean: cat.ean,
        quantity: safeQty,
        unit: cat.defaultUnit,
        unitPrice: cat.lastUnitPrice,
        photoThumb: cat.photoThumb,
      });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Erro ao incluir item cadastrado.');
    } finally {
      setAddingCatalogId(null);
    }
  };

  const startEditItem = (item: ShoppingItem, currentCategory = '', currentPhoto = '') => {
    setEditingItemId(item.id);
    setEditDesc(item.description);
    setEditEan(item.ean || '');
    setEditCategory(currentCategory);
    setShowEditNewCategory(false);
    setNewEditCategoryName('');
    setEditQty(String(item.quantity));
    setEditUnit(item.unit);
    setEditPrice(String(item.unitPrice));
    setEditPhoto(currentPhoto || item.photoThumb || '');
  };

  const handleSaveEditItem = async (item: ShoppingItem) => {
    const qtyNum = Number.parseFloat(editQty.replace(',', '.'));
    const priceNum = Number.parseFloat(editPrice.replace(',', '.')) || 0;
    if (!editDesc.trim() || !Number.isFinite(qtyNum) || qtyNum <= 0) return;

    setSavingItemId(item.id);
    try {
      await onUpdateItem(item, {
        description: editDesc.trim(),
        ean: normalizeEan(editEan),
        category: editCategory.trim(),
        quantity: roundQty(qtyNum),
        unit: editUnit,
        unitPrice: roundMoney(priceNum),
        photoThumb: editPhoto,
      });
      setEditingItemId(null);
    } finally {
      setSavingItemId(null);
    }
  };

  const handleQuickItemPhoto = async (
    item: ShoppingItem,
    e: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const thumb = await compressImageToThumbnail(file);
      await onUpdateItem(item, {
        description: item.description,
        ean: item.ean,
        quantity: item.quantity,
        unit: item.unit,
        unitPrice: item.unitPrice,
        photoThumb: thumb,
      });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Erro ao anexar foto.');
    }
  };

  const handleLoadDemo = async () => {
    setSeedingDemo(true);
    try {
      await onLoadDemoPurchases();
    } finally {
      setSeedingDemo(false);
    }
  };

  const itemsMissingPhoto = useMemo(
    () =>
      items.filter((it) => {
        const matchedCat =
          (it.ean ? catalogLookups.byEan.get(it.ean) : undefined) ??
          catalogLookups.byKey.get(it.normalizedKey);
        return !(it.photoThumb || matchedCat?.photoThumb);
      }),
    [items, catalogLookups],
  );

  const handleFetchListPhotos = async () => {
    const targets = itemsMissingPhoto;
    if (targets.length === 0 || fetchingListPhotos) return;

    cancelListPhotosRef.current = false;
    setFetchingListPhotos(true);
    setListPhotoNotice(null);
    setListPhotoProgress({ done: 0, total: targets.length, found: 0 });

    let done = 0;
    let found = 0;
    const CONCURRENCY = 2;

    try {
      for (let i = 0; i < targets.length; i += CONCURRENCY) {
        if (cancelListPhotosRef.current) break;
        const slice = targets.slice(i, i + CONCURRENCY);

        await Promise.all(
          slice.map(async (item) => {
            if (cancelListPhotosRef.current) return;
            try {
              const matchedCat =
                (item.ean ? catalogLookups.byEan.get(item.ean) : undefined) ??
                catalogLookups.byKey.get(item.normalizedKey);
              const lookupEan = item.ean || matchedCat?.ean || '';
              const res = await fetchProductPhotoFromWeb({
                description: item.description,
                ean: lookupEan,
              });
              const resolvedEan = lookupEan || res.ean || '';
              if ((res.photoUrl || (!lookupEan && res.ean)) && !cancelListPhotosRef.current) {
                await onUpdateItem(
                  item,
                  {
                    description: item.description,
                    ean: resolvedEan,
                    brand: res.brand || undefined,
                    quantity: item.quantity,
                    unit: item.unit,
                    unitPrice: item.unitPrice,
                    photoThumb: res.photoUrl || item.photoThumb || '',
                  },
                  { silent: true },
                );
                if (res.photoUrl) found += 1;
              }
            } catch (err) {
              console.error('List item photo lookup failed:', item.description, err);
            } finally {
              done += 1;
              setListPhotoProgress({ done, total: targets.length, found });
            }
          }),
        );
      }

      setListPhotoNotice(
        found > 0
          ? `${found} de ${done} foto(s) encontrada(s) via Bluesoft Cosmos/Google e salva(s) automaticamente.`
          : `Nenhuma foto automática encontrada para os ${done} itens verificados.`,
      );
    } finally {
      setFetchingListPhotos(false);
      setListPhotoProgress(null);
    }
  };

  // Empty state when household has zero lists yet
  if (lists.length === 0) {
    return (
      <div className="rounded-2xl bg-white/84 backdrop-blur-md border border-slate-200/80 shadow-xs p-8 sm:p-12 text-center max-w-2xl mx-auto">
        <div className="mx-auto w-14 h-14 rounded-2xl bg-emerald-50 text-emerald-700 flex items-center justify-center mb-4">
          <ShoppingBasket className="w-7 h-7" />
        </div>
        <h2 className="text-xl font-semibold text-slate-900">
          Comece sua primeira lista de mercado
        </h2>
        <p className="text-sm text-slate-600 mt-2 max-w-md mx-auto leading-relaxed">
          Crie uma lista manual, suba o XML ou PDF do cupom fiscal ou carregue 4 compras de exemplo para testar o comparativo de preços agora mesmo.
        </p>

        <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            onClick={handleOpenNewList}
            className="min-h-[44px] inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-medium text-white hover:bg-emerald-700 transition-colors whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            Nova lista manual
          </button>
          <button
            type="button"
            onClick={onOpenImportModal}
            className="min-h-[44px] inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap"
          >
            <FileUp className="w-4 h-4" />
            Importar XML / PDF
          </button>
          <button
            type="button"
            disabled={seedingDemo}
            onClick={handleLoadDemo}
            className="min-h-[44px] inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-60 transition-colors whitespace-nowrap"
          >
            {seedingDemo ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Sparkles className="w-4 h-4 text-emerald-600" />
            )}
            Carregar 4 compras de exemplo
          </button>
        </div>

        {/* New List Modal */}
        {showNewListForm && (
          <div
            className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/50 backdrop-blur-xs p-0 sm:p-4 text-left"
            onClick={() => setShowNewListForm(false)}
          >
            <form
              onSubmit={handleSubmitListForm}
              onClick={(e) => e.stopPropagation()}
              className="w-full sm:max-w-md rounded-t-3xl sm:rounded-2xl bg-white border border-slate-200 p-6 space-y-4"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-base font-semibold text-slate-900">Nova lista de mercado</h3>
                <button
                  type="button"
                  onClick={() => setShowNewListForm(false)}
                  className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Supermercado</label>
                {registeredSupermarkets.length > 0 && (
                  <select
                    value={
                      registeredSupermarkets.some((m) => m.name === listSupermarket)
                        ? listSupermarket
                        : ''
                    }
                    onChange={(e) => {
                      if (e.target.value) setListSupermarket(e.target.value);
                    }}
                    className="w-full min-h-[42px] rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs text-slate-700 mb-2 focus:border-emerald-500 focus:outline-none"
                  >
                    <option value="">Selecionar supermercado cadastrado...</option>
                    {registeredSupermarkets.map((m) => (
                      <option key={m.id} value={m.name}>
                        {m.name}
                        {m.city ? ` — ${m.city}` : ''}
                      </option>
                    ))}
                  </select>
                )}
                <input
                  type="text"
                  required
                  list="empty-list-supermarkets"
                  maxLength={80}
                  value={listSupermarket}
                  onChange={(e) => setListSupermarket(e.target.value)}
                  placeholder="Ou digite um novo supermercado..."
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 px-3 text-sm focus:border-emerald-500 focus:outline-none"
                />
                <datalist id="empty-list-supermarkets">
                  {supermarketOptions.map((m) => (
                    <option key={m} value={m} />
                  ))}
                </datalist>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Nome da lista</label>
                <input
                  type="text"
                  required
                  maxLength={100}
                  value={listTitle}
                  onChange={(e) => setListTitle(e.target.value)}
                  placeholder="Ex: Compra do Mês"
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 px-3 text-sm focus:border-emerald-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Data</label>
                <input
                  type="date"
                  required
                  value={listDate}
                  onChange={(e) => setListDate(e.target.value)}
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 px-3 text-sm tabular-nums focus:border-emerald-500 focus:outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={submittingList}
                className="w-full min-h-[44px] rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-60"
              >
                {submittingList ? 'Criando...' : 'Criar lista'}
              </button>
            </form>
          </div>
        )}
      </div>
    );
  }

  const isActiveList = selectedList?.status === 'active';

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Left column: Shopping Trips selector */}
      <aside className="lg:col-span-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900">Minhas compras</h2>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onOpenImportModal}
              className="min-h-[38px] inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              <FileUp className="w-3.5 h-3.5" />
              XML/PDF
            </button>
            <button
              type="button"
              onClick={handleOpenNewList}
              className="min-h-[38px] inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              Nova lista
            </button>
          </div>
        </div>

        {/* Filter by supermarket */}
        {supermarkets.length > 1 && (
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
            <button
              type="button"
              onClick={() => setMarketFilter('all')}
              className={`min-h-[34px] px-3 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                marketFilter === 'all'
                  ? 'bg-slate-900 text-white'
                  : 'bg-white border border-slate-200 text-slate-600 hover:text-slate-900'
              }`}
            >
              Todos ({lists.length})
            </button>
            {supermarkets.map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMarketFilter(m)}
                className={`min-h-[34px] px-3 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  marketFilter === m
                    ? 'bg-slate-900 text-white'
                    : 'bg-white border border-slate-200 text-slate-600 hover:text-slate-900'
                }`}
              >
                {m}
              </button>
            ))}
          </div>
        )}

        {/* List selector items */}
        <div className="rounded-2xl bg-white/82 backdrop-blur-md border border-slate-200/80 shadow-xs divide-y divide-slate-100/90 overflow-hidden">
          {filteredLists.map((list) => {
            const isSelected = selectedList?.id === list.id;
            return (
              <button
                key={list.id}
                type="button"
                onClick={() => onSelectList(list.id)}
                className={`w-full text-left px-4 py-3.5 transition-colors flex items-center justify-between gap-3 ${
                  isSelected ? 'bg-emerald-50/80' : 'hover:bg-white/60'
                }`}
              >
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-slate-900 truncate">
                    {list.title}
                  </div>
                  <div className="mt-0.5 flex items-center gap-1.5 text-xs text-slate-500 truncate">
                    <span className="font-medium text-slate-700 truncate">{list.supermarket}</span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">{formatDateBR(list.purchaseDate)}</span>
                    <span aria-hidden="true">·</span>
                    <span>{list.status === 'active' ? 'Em aberto' : 'Finalizada'}</span>
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <div className="text-sm font-semibold font-mono tabular-nums text-slate-900">
                    {formatBRL(list.totalAmount)}
                  </div>
                  <div className="text-[11px] text-slate-500 tabular-nums">
                    {list.itemCount} {list.itemCount === 1 ? 'item' : 'itens'}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </aside>

      {/* Right column: Selected list details, totals & items */}
      <section className="lg:col-span-8 space-y-5">
        {selectedList && (
          <div className="rounded-2xl bg-white/82 backdrop-blur-md border border-slate-200/80 shadow-xs overflow-hidden">
            {/* List header & KPI summary */}
            <div className="p-5 sm:p-6 border-b border-slate-100">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-xs text-slate-500 mb-1">
                    <Store className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                    <span className="font-medium text-slate-700">{selectedList.supermarket}</span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">{formatDateBR(selectedList.purchaseDate)}</span>
                    <span aria-hidden="true">·</span>
                    <span className={isActiveList ? 'text-emerald-700 font-medium' : 'text-slate-600'}>
                      {isActiveList ? 'Lista em andamento' : 'Compra finalizada'}
                    </span>
                  </div>
                  <h2 className="text-xl font-bold text-slate-900 tracking-tight truncate">
                    {selectedList.title}
                  </h2>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {itemsMissingPhoto.length > 0 && (
                    <button
                      type="button"
                      disabled={fetchingListPhotos}
                      onClick={handleFetchListPhotos}
                      title="Buscar fotos dos produtos na internet pelo EAN e descrição"
                      className="min-h-[40px] inline-flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50/90 px-3 py-2 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-60 whitespace-nowrap"
                    >
                      {fetchingListPhotos ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="w-3.5 h-3.5 text-emerald-600" />
                      )}
                      {fetchingListPhotos && listPhotoProgress
                        ? `Fotos ${listPhotoProgress.done}/${listPhotoProgress.total}`
                        : `Buscar fotos (${itemsMissingPhoto.length})`}
                    </button>
                  )}
                  {isActiveList && (
                    <>
                      <button
                        type="button"
                        onClick={handleOpenEditList}
                        className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50"
                        title="Editar mercado ou data"
                        aria-label="Editar detalhes da lista"
                      >
                        <Pencil className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmFinalize(true)}
                        disabled={items.length === 0}
                        className="min-h-[40px] inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap"
                      >
                        <CheckCircle2 className="w-4 h-4" />
                        Finalizar compra
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteListId(selectedList.id)}
                    className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl border border-slate-200 text-slate-500 hover:text-red-600 hover:border-red-200 hover:bg-red-50"
                    title="Excluir compra"
                    aria-label="Excluir lista"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {/* Clean unboxed KPI row */}
              <div className="mt-5 pt-4 border-t border-slate-100 grid grid-cols-2 sm:grid-cols-4 gap-4">
                <div>
                  <div className="text-xs text-slate-500">Valor total da compra</div>
                  <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-emerald-700">
                    {formatBRL(liveTotals.totalAmount)}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-slate-500">
                    {liveTotals.weightItemCount > 0 && liveTotals.countableUnits > 0
                      ? 'Unidades e peso'
                      : liveTotals.weightItemCount > 0
                        ? 'Peso total'
                        : 'Unidades'}
                  </div>
                  <div className="mt-1 text-lg font-semibold font-mono tabular-nums text-slate-900">
                    {liveTotals.countableUnits > 0 ? (
                      <>
                        {formatQty(liveTotals.countableUnits, 'un')}
                        {liveTotals.weightItemCount > 0 && (
                          <span className="block text-xs font-normal text-amber-800">
                            + {formatWeightKg(liveTotals.weightKg)} ({liveTotals.weightItemCount}{' '}
                            {liveTotals.weightItemCount === 1 ? 'item por peso' : 'itens por peso'})
                          </span>
                        )}
                      </>
                    ) : liveTotals.weightItemCount > 0 ? (
                      <>
                        {formatWeightKg(liveTotals.weightKg)}
                        <span className="block text-xs font-normal text-amber-800">
                          {liveTotals.weightItemCount}{' '}
                          {liveTotals.weightItemCount === 1 ? 'item por peso' : 'itens por peso'}
                        </span>
                      </>
                    ) : (
                      '0 un'
                    )}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-slate-500">Itens na lista</div>
                  <div className="mt-1 text-lg font-semibold font-mono tabular-nums text-slate-900">
                    {liveTotals.itemCount}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-slate-500">No carrinho</div>
                  <div className="mt-1 text-lg font-semibold font-mono tabular-nums text-slate-900">
                    {liveTotals.checkedCount}/{liveTotals.itemCount}
                    {liveTotals.checkedCount > 0 && (
                      <span className="block text-xs font-normal text-slate-500">
                        {formatBRL(liveTotals.checkedAmount)}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {fetchingListPhotos && listPhotoProgress && (
                <div className="mt-4 pt-3 border-t border-slate-100 space-y-2">
                  <div className="flex items-center justify-between gap-2 text-xs text-emerald-900">
                    <span className="inline-flex items-center gap-1.5">
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-600" />
                      Capturando fotos na internet ({listPhotoProgress.done}/{listPhotoProgress.total}) ·{' '}
                      {listPhotoProgress.found} encontrada(s)
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        cancelListPhotosRef.current = true;
                      }}
                      className="text-xs font-medium text-slate-600 hover:text-red-600 underline underline-offset-2"
                    >
                      Parar
                    </button>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-emerald-100 overflow-hidden">
                    <div
                      className="h-full bg-emerald-600 transition-all duration-300"
                      style={{
                        width: `${Math.round((listPhotoProgress.done / Math.max(1, listPhotoProgress.total)) * 100)}%`,
                      }}
                    />
                  </div>
                </div>
              )}

              {listPhotoNotice && !fetchingListPhotos && (
                <div className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50/90 px-3.5 py-2 flex items-center justify-between gap-2 text-xs text-emerald-900">
                  <span>{listPhotoNotice}</span>
                  <button
                    type="button"
                    onClick={() => setListPhotoNotice(null)}
                    aria-label="Fechar aviso"
                    className="text-emerald-700 hover:text-emerald-950"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </div>

            {/* Quick Manual Add Item Bar (only for active lists): Choose Registered Item vs Include New */}
            {isActiveList && (
              <div className="p-4 sm:p-5 bg-slate-50/70 border-b border-slate-100 space-y-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="inline-flex items-center gap-1 p-1 bg-slate-200/70 rounded-xl">
                    <button
                      type="button"
                      onClick={() => setAddMode('catalog')}
                      className={`min-h-[36px] inline-flex items-center gap-1.5 px-3 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap ${
                        addMode === 'catalog'
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <Package className="w-3.5 h-3.5 text-emerald-600" />
                      Selecionar cadastrados ({catalogItems.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setAddMode('new')}
                      className={`min-h-[36px] inline-flex items-center gap-1.5 px-3 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap ${
                        addMode === 'new'
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <Plus className="w-3.5 h-3.5 text-emerald-600" />
                      Incluir novo
                    </button>
                  </div>
                </div>

                {addMode === 'catalog' ? (
                  <div className="space-y-3">
                    <div className="relative">
                      <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={catalogSearch}
                        onChange={(e) => setCatalogSearch(e.target.value)}
                        placeholder="Buscar item cadastrado por nome, EAN ou marca..."
                        className="w-full min-h-[42px] rounded-xl border border-slate-200 bg-white pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none"
                      />
                    </div>

                    {catalogItems.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-slate-300 bg-white p-5 text-center space-y-2">
                        <p className="text-xs text-slate-600">
                          Nenhum item cadastrado ainda. Cadastre itens no menu <strong>Cadastro de Itens</strong> ou inclua um novo item agora.
                        </p>
                        <button
                          type="button"
                          onClick={() => setAddMode('new')}
                          className="min-h-[38px] inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 text-xs font-semibold text-white hover:bg-emerald-700"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          Incluir novo item
                        </button>
                      </div>
                    ) : filteredCatalogItems.length === 0 ? (
                      <div className="rounded-xl border border-slate-200 bg-white p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                        <span className="text-xs text-slate-600">
                          Nenhum item cadastrado encontrado para &ldquo;{catalogSearch}&rdquo;.
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setDescription(catalogSearch.trim());
                            setAddMode('new');
                          }}
                          className="min-h-[36px] inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 text-xs font-semibold text-white hover:bg-emerald-700 whitespace-nowrap self-start sm:self-auto"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          Cadastrar &ldquo;{catalogSearch.trim().slice(0, 24)}&rdquo;
                        </button>
                      </div>
                    ) : (
                      <div className="max-h-64 overflow-y-auto rounded-xl border border-slate-200 bg-white divide-y divide-slate-100">
                        {filteredCatalogItems.map((cat) => {
                          const key = getProductMatchKey({
                            ean: cat.ean,
                            normalizedKey: cat.normalizedKey,
                          });
                          const alreadyInList =
                            currentListMatchKeys.has(key) ||
                            currentListMatchKeys.has(`name:${cat.normalizedKey}`);
                          const qtyVal = catalogQtyById[cat.id] ?? '1';

                          return (
                            <div
                              key={cat.id}
                              className="px-3 py-2.5 flex items-center gap-2.5 hover:bg-slate-50/70 transition-colors"
                            >
                              {cat.photoThumb ? (
                                <img
                                  src={cat.photoThumb}
                                  alt={cat.description}
                                  referrerPolicy="no-referrer"
                                  className="w-9 h-9 rounded-lg object-cover border border-slate-200 shrink-0"
                                />
                              ) : (
                                <div className="w-9 h-9 rounded-lg border border-slate-200 bg-slate-50 text-slate-300 flex items-center justify-center shrink-0">
                                  <Package className="w-4 h-4" />
                                </div>
                              )}

                              <div className="min-w-0 flex-1">
                                <div className="text-xs sm:text-sm font-medium text-slate-900 truncate">
                                  {cat.description}
                                </div>
                                <div className="flex flex-wrap items-center gap-x-1.5 text-[11px] text-slate-500">
                                  {cat.ean && (
                                    <span className="font-mono tabular-nums text-emerald-800">
                                      EAN {cat.ean}
                                    </span>
                                  )}
                                  {cat.ean && <span aria-hidden="true">·</span>}
                                  <span className="font-mono tabular-nums text-slate-700">
                                    {cat.lastUnitPrice > 0
                                      ? `${formatBRL(cat.lastUnitPrice)} / ${cat.defaultUnit}`
                                      : cat.defaultUnit}
                                  </span>
                                  {alreadyInList && (
                                    <>
                                      <span aria-hidden="true">·</span>
                                      <span className="text-emerald-700 font-medium">Na lista</span>
                                    </>
                                  )}
                                </div>
                              </div>

                              <div className="flex items-center gap-1.5 shrink-0">
                                <input
                                  type="number"
                                  step="0.001"
                                  min="0.001"
                                  value={qtyVal}
                                  onChange={(e) =>
                                    setCatalogQtyById((prev) => ({
                                      ...prev,
                                      [cat.id]: e.target.value,
                                    }))
                                  }
                                  aria-label={`Quantidade de ${cat.description}`}
                                  className="w-16 min-h-[36px] rounded-lg border border-slate-200 bg-white px-2 text-xs text-right font-mono tabular-nums text-slate-900 focus:border-emerald-500 focus:outline-none"
                                />
                                <button
                                  type="button"
                                  disabled={addingCatalogId === cat.id}
                                  onClick={() => handleQuickAddFromCatalog(cat)}
                                  className="min-h-[36px] inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60 whitespace-nowrap"
                                >
                                  {addingCatalogId === cat.id ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  ) : (
                                    <Plus className="w-3.5 h-3.5" />
                                  )}
                                  Adicionar
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {formError && <div className="text-xs text-red-600 font-medium">{formError}</div>}
                  </div>
                ) : (
                  <form onSubmit={handleAddManualItem} className="space-y-3">
                    <div className="grid grid-cols-12 gap-2.5 items-end">
                      <div className="col-span-12 sm:col-span-5">
                        <label className="block text-xs font-medium text-slate-600 mb-1">
                          Descrição do item
                        </label>
                        <input
                          type="text"
                          list="known-products-list"
                          maxLength={120}
                          value={description}
                          onChange={(e) => handleDescriptionChange(e.target.value)}
                          placeholder="Ex: Arroz Tio João 5kg"
                          className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-emerald-500 focus:outline-none"
                        />
                        <datalist id="known-products-list">
                          {knownProductSuggestions.map((s) => (
                            <option key={s} value={s} />
                          ))}
                        </datalist>
                      </div>

                      <div className="col-span-4 sm:col-span-2">
                        <label className="block text-xs font-medium text-slate-600 mb-1">
                          {isWeightUnit(unit) ? `Peso (${unit})` : 'Qtd'}
                        </label>
                        <input
                          type="number"
                          step="0.001"
                          min="0.001"
                          value={quantity}
                          onChange={(e) => setQuantity(e.target.value)}
                          placeholder={isWeightUnit(unit) ? '0,500' : '1'}
                          className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-white px-2.5 text-sm text-right font-mono tabular-nums text-slate-900 focus:border-emerald-500 focus:outline-none"
                        />
                      </div>

                      <div className="col-span-3 sm:col-span-1">
                        <label className="block text-xs font-medium text-slate-600 mb-1">
                          Un.
                        </label>
                        <select
                          value={unit}
                          onChange={(e) => setUnit(e.target.value as ItemUnit)}
                          className={`w-full min-h-[44px] rounded-xl border px-1.5 text-xs font-medium focus:border-emerald-500 focus:outline-none ${
                            isWeightUnit(unit)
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
                      </div>

                      <div className="col-span-5 sm:col-span-2">
                        <label className="block text-xs font-medium text-slate-600 mb-1">
                          {isWeightUnit(unit) ? `Preço / ${unit} (R$)` : 'Valor unit. (R$)'}
                        </label>
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          value={unitPrice}
                          onChange={(e) => setUnitPrice(e.target.value)}
                          placeholder="0,00"
                          className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-white px-2.5 text-sm text-right font-mono tabular-nums text-slate-900 focus:border-emerald-500 focus:outline-none"
                        />
                      </div>

                      <div className="col-span-12 sm:col-span-2 flex items-center gap-2">
                        <input
                          ref={newItemPhotoRef}
                          type="file"
                          accept="image/*"
                          capture="environment"
                          onChange={(e) => handlePickPhoto(e, setPhotoThumb)}
                          className="hidden"
                        />
                        <button
                          type="button"
                          onClick={() => newItemPhotoRef.current?.click()}
                          title="Anexar miniatura de foto"
                          className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 overflow-hidden shrink-0"
                        >
                          {photoThumb ? (
                            <img
                              src={photoThumb}
                              alt="Miniatura do produto"
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <Camera className="w-4 h-4" />
                          )}
                        </button>
                        <button
                          type="submit"
                          disabled={addingItem}
                          className="flex-1 min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-60 whitespace-nowrap"
                        >
                          {addingItem ? (
                            <Loader2 className="w-4 h-4 animate-spin" />
                          ) : (
                            <Plus className="w-4 h-4" />
                          )}
                          <span>Incluir</span>
                        </button>
                      </div>
                    </div>

                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-slate-500">
                      <div className="flex flex-wrap items-center gap-2">
                        <div className="relative w-48">
                          <Barcode className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                          <input
                            type="text"
                            inputMode="numeric"
                            maxLength={32}
                            value={ean}
                            onChange={(e) => setEan(e.target.value)}
                            placeholder="EAN / Cód. Barras (opcional)"
                            className="w-full min-h-[34px] rounded-lg border border-slate-200 bg-white pl-8 pr-2.5 text-xs font-mono tabular-nums text-slate-800 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none"
                          />
                        </div>
                        <div className="inline-flex items-center gap-1">
                          <select
                            value={itemCategory}
                            onChange={(e) => setItemCategory(e.target.value)}
                            aria-label="Categoria do item"
                            className="min-h-[34px] rounded-lg border border-slate-200 bg-white px-2 text-xs text-slate-700 focus:border-emerald-500 focus:outline-none"
                          >
                            <option value="">Categoria (opcional)</option>
                            {categoryOptions.map((cat) => (
                              <option key={cat} value={cat}>
                                {cat}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            onClick={() => setShowAddNewCategory((v) => !v)}
                            title="Cadastrar nova categoria"
                            className="min-h-[34px] inline-flex items-center gap-0.5 rounded-lg border border-emerald-200 bg-emerald-50 px-2 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-100 whitespace-nowrap"
                          >
                            <Plus className="w-3 h-3" />
                            Nova
                          </button>
                        </div>
                        <div>
                          Subtotal:{' '}
                          <span className="font-mono tabular-nums font-semibold text-slate-800">
                            {formatBRL(draftSubtotal)}
                          </span>
                        </div>
                        {photoThumb && (
                          <button
                            type="button"
                            onClick={() => setPhotoThumb('')}
                            className="text-red-600 hover:underline"
                          >
                            Remover foto
                          </button>
                        )}
                      </div>
                      {formError && <span className="text-red-600 font-medium">{formError}</span>}
                    </div>

                    {showAddNewCategory && (
                      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50/70 px-3 py-2">
                        <Tag className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                        <input
                          type="text"
                          maxLength={60}
                          value={newAddCategoryName}
                          onChange={(e) => setNewAddCategoryName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              void handleCreateCategoryForAdd();
                            }
                          }}
                          placeholder="Nome da nova categoria..."
                          className="flex-1 min-w-[160px] min-h-[34px] rounded-lg border border-emerald-200 bg-white px-2.5 text-xs text-slate-900 focus:border-emerald-500 focus:outline-none"
                        />
                        <button
                          type="button"
                          disabled={creatingAddCategory}
                          onClick={handleCreateCategoryForAdd}
                          className="min-h-[34px] inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60 whitespace-nowrap"
                        >
                          {creatingAddCategory ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <Plus className="w-3 h-3" />
                          )}
                          Criar categoria
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowAddNewCategory(false)}
                          className="min-h-[34px] px-2 text-xs text-slate-500 hover:text-slate-800"
                        >
                          Cancelar
                        </button>
                      </div>
                    )}
                  </form>
                )}
              </div>
            )}

            {/* Filter items bar */}
            {items.length > 4 && (
              <div className="px-4 sm:px-5 py-3 border-b border-slate-100 flex items-center gap-2">
                <Search className="w-4 h-4 text-slate-400 shrink-0" />
                <input
                  type="text"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="Filtrar itens nesta lista..."
                  className="w-full text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none"
                />
                {searchTerm && (
                  <button
                    type="button"
                    onClick={() => setSearchTerm('')}
                    className="text-xs text-slate-500 hover:text-slate-900"
                  >
                    Limpar
                  </button>
                )}
              </div>
            )}

            {/* Items list */}
            {loadingItems ? (
              <div className="p-6 space-y-3">
                {[1, 2, 3, 4].map((n) => (
                  <div key={n} className="h-12 rounded-xl bg-slate-100 animate-pulse" />
                ))}
              </div>
            ) : filteredItems.length === 0 ? (
              <div className="p-10 text-center text-sm text-slate-500">
                {items.length === 0
                  ? 'Nenhum item adicionado ainda. Use o campo acima para incluir manualmente ou o comando de voz.'
                  : 'Nenhum item corresponde à busca.'}
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {filteredItems.map((item) => {
                  const isEditing = editingItemId === item.id;
                  const matchedCatalog =
                    (item.ean ? catalogLookups.byEan.get(item.ean) : undefined) ??
                    catalogLookups.byKey.get(item.normalizedKey);
                  const displayPhoto = item.photoThumb || matchedCatalog?.photoThumb || '';
                  const displayEan = item.ean || matchedCatalog?.ean || '';

                  const itemByWeight = isWeightUnit(item.unit);

                  if (isEditing) {
                    const editingByWeight = isWeightUnit(editUnit);
                    const editSubtotal = roundMoney(
                      (Number.parseFloat(editQty.replace(',', '.')) || 0) *
                        (Number.parseFloat(editPrice.replace(',', '.')) || 0),
                    );
                    return (
                      <div key={item.id} className="p-4 bg-emerald-50/50 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[11px] font-medium text-slate-600">
                            Tipo de cobrança do item:
                          </span>
                          <div className="inline-flex items-center gap-1 p-0.5 bg-slate-200/80 rounded-lg">
                            <button
                              type="button"
                              onClick={() => setEditUnit('un')}
                              className={`min-h-[30px] px-2.5 rounded-md text-xs font-medium transition-colors ${
                                !editingByWeight
                                  ? 'bg-white text-slate-900 shadow-xs'
                                  : 'text-slate-600 hover:text-slate-900'
                              }`}
                            >
                              Por unidade (un)
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditUnit('kg')}
                              className={`min-h-[30px] inline-flex items-center gap-1 px-2.5 rounded-md text-xs font-medium transition-colors ${
                                editingByWeight
                                  ? 'bg-amber-50 text-amber-900 shadow-xs'
                                  : 'text-slate-600 hover:text-slate-900'
                              }`}
                            >
                              <Scale className="w-3.5 h-3.5 text-amber-600" />
                              Por peso (kg)
                            </button>
                          </div>
                        </div>

                        <div className="grid grid-cols-12 gap-2 items-end">
                          <div className="col-span-12 sm:col-span-5">
                            <label className="block text-[11px] font-medium text-slate-500 mb-1">
                              Descrição
                            </label>
                            <input
                              type="text"
                              maxLength={120}
                              value={editDesc}
                              onChange={(e) => setEditDesc(e.target.value)}
                              className="w-full min-h-[40px] rounded-lg border border-slate-200 bg-white px-2.5 text-sm"
                            />
                          </div>
                          <div className="col-span-4 sm:col-span-2">
                            <label className="block text-[11px] font-medium text-slate-500 mb-1">
                              {editingByWeight ? `Peso (${editUnit})` : 'Qtd'}
                            </label>
                            <input
                              type="number"
                              step="0.001"
                              min="0.001"
                              value={editQty}
                              onChange={(e) => setEditQty(e.target.value)}
                              className="w-full min-h-[40px] rounded-lg border border-slate-200 bg-white px-2 text-sm text-right font-mono tabular-nums"
                            />
                          </div>
                          <div className="col-span-3 sm:col-span-2">
                            <label className="block text-[11px] font-medium text-slate-500 mb-1">
                              Unidade
                            </label>
                            <select
                              value={editUnit}
                              onChange={(e) => setEditUnit(e.target.value as ItemUnit)}
                              className={`w-full min-h-[40px] rounded-lg border px-1.5 text-xs font-medium ${
                                editingByWeight
                                  ? 'border-amber-300 bg-amber-50/70 text-amber-900'
                                  : 'border-slate-200 bg-white text-slate-800'
                              }`}
                            >
                              {ALLOWED_UNITS.map((u) => (
                                <option key={u} value={u}>
                                  {u === 'kg'
                                    ? 'kg (peso)'
                                    : u === 'g'
                                      ? 'g (peso)'
                                      : u}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div className="col-span-5 sm:col-span-3">
                            <label className="block text-[11px] font-medium text-slate-500 mb-1">
                              {editingByWeight ? `Preço / ${editUnit} (R$)` : 'Valor unit. (R$)'}
                            </label>
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              value={editPrice}
                              onChange={(e) => setEditPrice(e.target.value)}
                              className="w-full min-h-[40px] rounded-lg border border-slate-200 bg-white px-2 text-sm text-right font-mono tabular-nums"
                            />
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <div className="inline-flex items-center gap-1">
                              <div className="relative w-40">
                                <Barcode className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                                <input
                                  type="text"
                                  inputMode="numeric"
                                  maxLength={32}
                                  value={editEan}
                                  onChange={(e) => setEditEan(e.target.value)}
                                  placeholder="EAN / Barras"
                                  className="w-full min-h-[36px] rounded-lg border border-slate-200 bg-white pl-8 pr-2 text-xs font-mono tabular-nums text-slate-800"
                                />
                              </div>
                              <button
                                type="button"
                                disabled={lookingUpEditEan || editDesc.trim().length < 2}
                                onClick={async () => {
                                  setLookingUpEditEan(true);
                                  try {
                                    const res = await fetchProductPhotoFromWeb({
                                      description: editDesc.trim(),
                                      ean: normalizeEan(editEan),
                                    });
                                    if (res.ean && !normalizeEan(editEan)) {
                                      setEditEan(res.ean);
                                    }
                                    if (res.photoUrl && !editPhoto) {
                                      setEditPhoto(res.photoUrl);
                                    }
                                  } finally {
                                    setLookingUpEditEan(false);
                                  }
                                }}
                                title="Buscar EAN e foto pela descrição no Google / Bluesoft Cosmos"
                                className="min-h-[36px] inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-50 whitespace-nowrap"
                              >
                                {lookingUpEditEan ? (
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                ) : (
                                  <Search className="w-3 h-3" />
                                )}
                                Buscar EAN
                              </button>
                            </div>
                            <div className="inline-flex items-center gap-1">
                              <select
                                value={editCategory}
                                onChange={(e) => setEditCategory(e.target.value)}
                                aria-label="Categoria do item"
                                className="min-h-[36px] rounded-lg border border-slate-200 bg-white px-2 text-xs text-slate-700"
                              >
                                <option value="">Sem categoria</option>
                                {categoryOptions.map((cat) => (
                                  <option key={cat} value={cat}>
                                    {cat}
                                  </option>
                                ))}
                                {editCategory &&
                                  !categoryOptions.includes(editCategory) && (
                                    <option value={editCategory}>{editCategory}</option>
                                  )}
                              </select>
                              <button
                                type="button"
                                onClick={() => setShowEditNewCategory((v) => !v)}
                                title="Cadastrar nova categoria"
                                className="min-h-[36px] inline-flex items-center gap-0.5 rounded-lg border border-emerald-200 bg-emerald-50 px-2 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-100 whitespace-nowrap"
                              >
                                <Plus className="w-3 h-3" />
                                Nova
                              </button>
                            </div>
                            <input
                              ref={editItemPhotoRef}
                              type="file"
                              accept="image/*"
                              capture="environment"
                              onChange={(e) => handlePickPhoto(e, setEditPhoto)}
                              className="hidden"
                            />
                            <button
                              type="button"
                              onClick={() => editItemPhotoRef.current?.click()}
                              title="A foto escolhida fica salva como padrão deste item nas compras atuais e futuras"
                              className="min-h-[36px] inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50"
                            >
                              <Camera className="w-3.5 h-3.5" />
                              {editPhoto ? 'Trocar foto padrão' : 'Definir foto padrão'}
                            </button>
                            {editPhoto && (
                              <button
                                type="button"
                                onClick={() => setEditPhoto('')}
                                className="text-xs text-red-600 hover:underline"
                              >
                                Remover foto
                              </button>
                            )}
                            <span className="text-xs text-slate-500">
                              Total:{' '}
                              <strong className="font-mono tabular-nums text-slate-900">
                                {formatBRL(editSubtotal)}
                              </strong>
                            </span>
                          </div>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => setEditingItemId(null)}
                              className="min-h-[36px] rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-600"
                            >
                              Cancelar
                            </button>
                            <button
                              type="button"
                              disabled={savingItemId === item.id}
                              onClick={() => handleSaveEditItem(item)}
                              className="min-h-[36px] inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3.5 text-xs font-medium text-white hover:bg-emerald-700"
                            >
                              {savingItemId === item.id ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Check className="w-3.5 h-3.5" />
                              )}
                              Salvar
                            </button>
                          </div>
                        </div>

                        {showEditNewCategory && (
                          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-emerald-200 bg-white/90 px-3 py-2">
                            <Tag className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                            <input
                              type="text"
                              maxLength={60}
                              value={newEditCategoryName}
                              onChange={(e) => setNewEditCategoryName(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  void handleCreateCategoryForEdit();
                                }
                              }}
                              placeholder="Nome da nova categoria..."
                              className="flex-1 min-w-[160px] min-h-[34px] rounded-lg border border-emerald-200 bg-white px-2.5 text-xs text-slate-900 focus:border-emerald-500 focus:outline-none"
                            />
                            <button
                              type="button"
                              disabled={creatingEditCategory}
                              onClick={handleCreateCategoryForEdit}
                              className="min-h-[34px] inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60 whitespace-nowrap"
                            >
                              {creatingEditCategory ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <Plus className="w-3 h-3" />
                              )}
                              Criar categoria
                            </button>
                            <button
                              type="button"
                              onClick={() => setShowEditNewCategory(false)}
                              className="min-h-[34px] px-2 text-xs text-slate-500 hover:text-slate-800"
                            >
                              Cancelar
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  }

                  return (
                    <div
                      key={item.id}
                      className={`px-4 sm:px-5 py-3 flex items-center gap-3 transition-colors ${
                        item.checked ? 'bg-slate-50/55' : 'bg-transparent hover:bg-white/60'
                      }`}
                    >
                      {/* Check toggle */}
                      <button
                        type="button"
                        onClick={() => onToggleItemChecked(item.id, !item.checked)}
                        aria-label={item.checked ? 'Desmarcar item' : 'Marcar item no carrinho'}
                        className="min-h-[44px] min-w-[44px] -ml-2 flex items-center justify-center shrink-0"
                      >
                        <span
                          className={`w-5 h-5 rounded-md border flex items-center justify-center transition-colors ${
                            item.checked
                              ? 'bg-emerald-600 border-emerald-600 text-white'
                              : 'border-slate-300 bg-white'
                          }`}
                        >
                          {item.checked && <Check className="w-3.5 h-3.5 stroke-[2.5]" />}
                        </span>
                      </button>

                      {/* Thumbnail photo slot */}
                      {displayPhoto ? (
                        <button
                          type="button"
                          onClick={() =>
                            setPreviewPhoto({ src: displayPhoto, title: item.description })
                          }
                          className="w-10 h-10 rounded-lg border border-slate-200 overflow-hidden shrink-0 bg-slate-100 hover:opacity-90"
                          title="Ampliar miniatura"
                        >
                          <img
                            src={displayPhoto}
                            alt={item.description}
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover"
                          />
                        </button>
                      ) : (
                        <label
                          className="w-10 h-10 rounded-lg border border-dashed border-slate-200 flex items-center justify-center text-slate-400 shrink-0 cursor-pointer hover:border-emerald-400 hover:text-emerald-600"
                          title="Adicionar foto padrão do item (salva para compras atuais e futuras)"
                        >
                          <ImageIcon className="w-4 h-4" />
                          <input
                            type="file"
                            accept="image/*"
                            capture="environment"
                            onChange={(e) => handleQuickItemPhoto(item, e)}
                            className="hidden"
                          />
                        </label>
                      )}

                      {/* Description & unit/weight details */}
                      <div className="min-w-0 flex-1">
                        <div
                          className={`text-sm font-medium truncate ${
                            item.checked ? 'line-through text-slate-400' : 'text-slate-900'
                          }`}
                        >
                          {item.description}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-slate-500">
                          {itemByWeight ? (
                            <span className="inline-flex items-center gap-1 font-mono tabular-nums text-amber-900 font-medium">
                              <Scale className="w-3 h-3 text-amber-600 shrink-0" />
                              Peso: {formatQty(item.quantity, item.unit)}
                            </span>
                          ) : (
                            <span className="font-mono tabular-nums text-slate-700">
                              {formatQty(item.quantity, item.unit)}
                            </span>
                          )}
                          <span aria-hidden="true">×</span>
                          <span className="font-mono tabular-nums">
                            {formatBRL(item.unitPrice)}/{item.unit}
                          </span>
                          {displayEan && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="inline-flex items-center gap-0.5 font-mono tabular-nums text-emerald-800">
                                <Barcode className="w-3 h-3 text-emerald-600 shrink-0" />
                                {displayEan}
                              </span>
                            </>
                          )}
                          {matchedCatalog?.category && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-slate-600">{matchedCatalog.category}</span>
                            </>
                          )}
                          <span aria-hidden="true">·</span>
                          <span className="truncate max-w-[120px]">{item.addedByName}</span>
                        </div>
                      </div>

                      {/* Subtotal & row actions */}
                      <div className="flex items-center gap-1.5 shrink-0">
                        <div className="text-right mr-1">
                          <div className="text-sm font-semibold font-mono tabular-nums text-slate-900">
                            {formatBRL(item.totalPrice)}
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() =>
                            startEditItem(item, matchedCatalog?.category || '', displayPhoto)
                          }
                          title="Editar item, categoria, unidade (kg/un), preço, EAN ou foto padrão"
                          aria-label="Editar item"
                          className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-800 hover:bg-slate-100"
                        >
                          <Pencil className="w-4 h-4" />
                        </button>
                        {isActiveList && (
                          <button
                            type="button"
                            onClick={() => onDeleteItem(item.id)}
                            aria-label="Excluir item"
                            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </section>

      {/* New / Edit List Modal */}
      {showNewListForm && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/50 backdrop-blur-xs p-0 sm:p-4"
          onClick={() => setShowNewListForm(false)}
        >
          <form
            onSubmit={handleSubmitListForm}
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-md rounded-t-3xl sm:rounded-2xl bg-white border border-slate-200 p-6 space-y-4"
          >
            <div className="w-10 h-1.5 bg-slate-200 rounded-full mx-auto sm:hidden" />
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">
                {editingListMeta ? 'Editar detalhes da compra' : 'Nova lista de mercado'}
              </h3>
              <button
                type="button"
                onClick={() => setShowNewListForm(false)}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Supermercado</label>
              {registeredSupermarkets.length > 0 && (
                <select
                  value={
                    registeredSupermarkets.some((m) => m.name === listSupermarket)
                      ? listSupermarket
                      : ''
                  }
                  onChange={(e) => {
                    if (e.target.value) setListSupermarket(e.target.value);
                  }}
                  className="w-full min-h-[42px] rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs text-slate-700 mb-2 focus:border-emerald-500 focus:outline-none"
                >
                  <option value="">Selecionar supermercado cadastrado...</option>
                  {registeredSupermarkets.map((m) => (
                    <option key={m.id} value={m.name}>
                      {m.name}
                      {m.city ? ` — ${m.city}` : ''}
                    </option>
                  ))}
                </select>
              )}
              <input
                type="text"
                required
                list="modal-list-supermarkets"
                maxLength={80}
                value={listSupermarket}
                onChange={(e) => setListSupermarket(e.target.value)}
                placeholder="Ou digite um novo supermercado..."
                className="w-full min-h-[44px] rounded-xl border border-slate-200 px-3 text-sm focus:border-emerald-500 focus:outline-none"
              />
              <datalist id="modal-list-supermarkets">
                {supermarketOptions.map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Nome da lista</label>
              <input
                type="text"
                required
                maxLength={100}
                value={listTitle}
                onChange={(e) => setListTitle(e.target.value)}
                placeholder="Ex: Compra do Mês"
                className="w-full min-h-[44px] rounded-xl border border-slate-200 px-3 text-sm focus:border-emerald-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Data da compra</label>
              <input
                type="date"
                required
                value={listDate}
                onChange={(e) => setListDate(e.target.value)}
                className="w-full min-h-[44px] rounded-xl border border-slate-200 px-3 text-sm tabular-nums focus:border-emerald-500 focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={submittingList}
              className="w-full min-h-[44px] rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-60"
            >
              {submittingList ? 'Salvando...' : editingListMeta ? 'Salvar alterações' : 'Criar lista'}
            </button>
          </form>
        </div>
      )}

      {/* Confirm Finalize Modal */}
      {confirmFinalize && selectedList && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4"
          onClick={() => setConfirmFinalize(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-2xl bg-white border border-slate-200 p-6 space-y-4"
          >
            <h3 className="text-base font-semibold text-slate-900">Finalizar esta compra?</h3>
            <p className="text-sm text-slate-600 leading-relaxed">
              O total de <strong className="font-mono">{formatBRL(liveTotals.totalAmount)}</strong> no{' '}
              <strong>{selectedList.supermarket}</strong> será registrado no histórico comparativo do Dashboard.
            </p>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmFinalize(false)}
                className="min-h-[42px] rounded-xl border border-slate-200 px-4 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={async () => {
                  setConfirmFinalize(false);
                  await onFinalizeList(selectedList.id);
                }}
                className="min-h-[42px] rounded-xl bg-emerald-600 px-4 text-sm font-medium text-white hover:bg-emerald-700"
              >
                Confirmar fechamento
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirm Delete List Modal */}
      {confirmDeleteListId && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4"
          onClick={() => setConfirmDeleteListId(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-2xl bg-white border border-slate-200 p-6 space-y-4"
          >
            <h3 className="text-base font-semibold text-slate-900">Excluir lista e itens?</h3>
            <p className="text-sm text-slate-600">
              Esta ação remove permanentemente a lista selecionada e todos os itens dela para todos os familiares.
            </p>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDeleteListId(null)}
                className="min-h-[42px] rounded-xl border border-slate-200 px-4 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={async () => {
                  const id = confirmDeleteListId;
                  setConfirmDeleteListId(null);
                  await onDeleteList(id);
                }}
                className="min-h-[42px] rounded-xl bg-red-600 px-4 text-sm font-medium text-white hover:bg-red-700"
              >
                Excluir
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Photo Preview Lightbox */}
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
