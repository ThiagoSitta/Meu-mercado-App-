import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownRight,
  ArrowLeftRight,
  ArrowUpRight,
  Barcode,
  Calculator,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FileUp,
  Image as ImageIcon,
  Loader2,
  Mic,
  MicOff,
  Package,
  Pencil,
  Plus,
  RotateCcw,
  Scale,
  Search,
  ShoppingBasket,
  SlidersHorizontal,
  Sparkles,
  Store,
  Tag,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import type {
  CatalogItem,
  DraftReceiptItem,
  ItemUnit,
  ParsedSupermarketMeta,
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
  isUndefinedSupermarket,
  isWeightUnit,
  normalizeEan,
  normalizeProductKey,
  normalizeUnit,
  roundMoney,
  roundQty,
  todayISO,
} from '../utils/format';
import { compressImageToThumbnail } from '../utils/imageThumb';
import { fetchProductPhotoFromWeb } from '../utils/productPhoto';
import { buildProductAverageLookup } from '../utils/productAverages';
import {
  parseVoicePhraseLocal,
  resolveVoiceItemsWithCatalog,
  searchCatalogMatches,
} from '../utils/catalogMatcher';
import { ReceiptReconcileModal } from './ReceiptReconcileModal';

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  0: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((e: SpeechRecognitionEventLike) => void) | null;
  onerror: ((e: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

interface Props {
  lists: ShoppingList[];
  selectedListId: string | null;
  onSelectList: (listId: string) => void;
  items: ShoppingItem[];
  allItems: ShoppingItem[];
  catalogItems: CatalogItem[];
  categoryOptions: string[];
  registeredSupermarkets: Supermarket[];
  loadingItems: boolean;
  knownProductSuggestions: string[];
  onCreateCategory: (name: string) => Promise<ProductCategory>;
  onCreateList: (input: { title: string; supermarket: string; purchaseDate: string }) => Promise<void>;
  onUpdateListDetails: (listId: string, input: { title: string; supermarket: string; purchaseDate: string }) => Promise<void>;
  onFinalizeList: (
    listId: string,
    finalMeta?: { title: string; supermarket: string; purchaseDate: string },
  ) => Promise<void>;
  onReconcileWithReceipt: (
    list: ShoppingList,
    payload: {
      title: string;
      supermarket: string;
      supermarketMeta?: ParsedSupermarketMeta;
      purchaseDate: string;
      items: DraftReceiptItem[];
    },
  ) => Promise<void>;
  onDeleteList: (listId: string) => Promise<void>;
  onAddItem: (input: {
    description: string;
    ean?: string;
    brand?: string;
    category?: string;
    quantity: number;
    unit: ItemUnit;
    unitPrice: number;
    photoThumb?: string;
    saveToCatalog?: boolean;
  }) => Promise<void>;
  onAddVoiceItems: (
    items: Array<{
      description: string;
      ean?: string;
      quantity: number;
      unit: ItemUnit;
      unitPrice: number;
      photoThumb?: string;
    }>,
  ) => Promise<string[]>;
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
  onDeleteItems: (itemIds: string[]) => Promise<void>;
  onOpenImportModal: () => void;
  onLoadDemoPurchases: () => Promise<void>;
  autoOpenVoice?: boolean;
  onAutoVoiceHandled?: () => void;
}

export const ShoppingListView: React.FC<Props> = ({
  lists,
  selectedListId,
  onSelectList,
  items,
  allItems,
  catalogItems,
  categoryOptions,
  registeredSupermarkets,
  loadingItems,
  knownProductSuggestions: _knownProductSuggestions,
  onCreateCategory,
  onCreateList,
  onUpdateListDetails,
  onFinalizeList,
  onReconcileWithReceipt,
  onDeleteList,
  onAddItem,
  onAddVoiceItems,
  onUpdateItem,
  onToggleItemChecked,
  onDeleteItem,
  onDeleteItems,
  onOpenImportModal,
  onLoadDemoPurchases,
  autoOpenVoice = false,
  onAutoVoiceHandled,
}) => {
  const selectedList = useMemo(
    () => lists.find((l) => l.id === selectedListId) ?? lists[0] ?? null,
    [lists, selectedListId],
  );
  const firstActiveList = useMemo(
    () => lists.find((l) => l.status === 'active') ?? null,
    [lists],
  );

  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'completed'>('all');
  const [marketFilter, setMarketFilter] = useState<string>('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [showNewListForm, setShowNewListForm] = useState(false);
  const [editingListMeta, setEditingListMeta] = useState(false);
  const [reconcileOpen, setReconcileOpen] = useState(false);
  const [finalizeSupermarket, setFinalizeSupermarket] = useState('');
  const [finalizeError, setFinalizeError] = useState<string | null>(null);

  // Unified quick-add & optional panels
  const [showCatalogDrawer, setShowCatalogDrawer] = useState(false);
  const [showExtraFields, setShowExtraFields] = useState(false);
  const [catalogSearch, setCatalogSearch] = useState('');
  const [catalogQtyById, setCatalogQtyById] = useState<Record<string, string>>({});
  const [addingCatalogId, setAddingCatalogId] = useState<string | null>(null);
  const [descFocused, setDescFocused] = useState(false);
  const [selectedCatalogMatch, setSelectedCatalogMatch] = useState<CatalogItem | null>(null);

  // Direct hands-free voice dictation inside active list
  const [voiceListening, setVoiceListening] = useState(false);
  const [voiceProcessing, setVoiceProcessing] = useState(false);
  const [voiceContinuous, setVoiceContinuous] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [voiceFeedback, setVoiceFeedback] = useState<{
    phrase: string;
    addedIds: string[];
    matchedCount: number;
    newCount: number;
    summary: string;
  } | null>(null);
  const [undoingVoice, setUndoingVoice] = useState(false);
  const [voiceShortcutPrompt, setVoiceShortcutPrompt] = useState(false);
  const voiceRecognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const voiceContinuousRef = useRef(false);
  const quickInputRef = useRef<HTMLInputElement | null>(null);

  // New / Edit list form state
  const [listTitle, setListTitle] = useState('');
  const [listSupermarket, setListSupermarket] = useState('');
  const [listDate, setListDate] = useState(todayISO());
  const [submittingList, setSubmittingList] = useState(false);

  // Manual item form state
  const [description, setDescription] = useState('');
  const [ean, setEan] = useState('');
  const [itemBrand, setItemBrand] = useState('');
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
  const [editBrand, setEditBrand] = useState('');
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
    lists.forEach((l) => {
      if (!isUndefinedSupermarket(l.supermarket)) set.add(l.supermarket);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [lists]);

  const supermarketOptions = useMemo(() => {
    const set = new Set<string>();
    registeredSupermarkets.forEach((s) => set.add(s.name));
    lists.forEach((l) => {
      if (!isUndefinedSupermarket(l.supermarket)) set.add(l.supermarket);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [registeredSupermarkets, lists]);

  const statusCounts = useMemo(() => {
    let active = 0;
    let completed = 0;
    lists.forEach((l) => {
      if (l.status === 'active') active += 1;
      else completed += 1;
    });
    return { active, completed };
  }, [lists]);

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
    const q = catalogSearch.trim();
    if (!q) return catalogItems.slice(0, 30);
    return searchCatalogMatches(q, catalogItems, 30).map((m) => m.item);
  }, [catalogItems, catalogSearch]);

  const liveCatalogMatches = useMemo(() => {
    if (description.trim().length < 2) return [];
    return searchCatalogMatches(description, catalogItems, 6);
  }, [description, catalogItems]);

  const exactCatalogMatch = useMemo(() => {
    if (selectedCatalogMatch) return selectedCatalogMatch;
    const key = normalizeProductKey(description);
    if (!key) return null;
    return catalogLookups.byKey.get(key) ?? null;
  }, [selectedCatalogMatch, description, catalogLookups]);

  const speechSupported = useMemo(() => {
    if (typeof window === 'undefined') return false;
    const win = window as unknown as Record<string, unknown>;
    return Boolean(win.SpeechRecognition || win.webkitSpeechRecognition);
  }, []);

  useEffect(() => {
    voiceContinuousRef.current = voiceContinuous;
  }, [voiceContinuous]);

  useEffect(() => {
    return () => {
      voiceContinuousRef.current = false;
      try {
        voiceRecognitionRef.current?.stop();
      } catch {
        // ignore stop errors on unmount
      }
    };
  }, [selectedList?.id]);

  const filteredLists = useMemo(() => {
    return lists.filter((l) => {
      if (statusFilter !== 'all' && l.status !== statusFilter) return false;
      if (marketFilter !== 'all' && l.supermarket !== marketFilter) return false;
      return true;
    });
  }, [lists, statusFilter, marketFilter]);

  const filteredItems = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (i) =>
        i.description.toLowerCase().includes(q) ||
        (i.ean || '').toLowerCase().includes(q),
    );
  }, [items, searchTerm]);

  const averageLookup = useMemo(
    () =>
      buildProductAverageLookup(
        allItems,
        lists,
        catalogItems,
        selectedList?.status === 'active' ? selectedList.id : null,
      ),
    [allItems, lists, catalogItems, selectedList],
  );

  const liveTotals = useMemo(() => {
    const totalAmount = roundMoney(items.reduce((acc, i) => acc + i.totalPrice, 0));
    let countableUnits = 0;
    let weightKg = 0;
    let weightItemCount = 0;
    let provisionedTotal = 0;
    let itemsWithAverageCount = 0;
    let comparedActualTotal = 0;
    let comparedAverageTotal = 0;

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

      const matchedCat =
        (item.ean ? catalogLookups.byEan.get(item.ean) : undefined) ??
        catalogLookups.byKey.get(item.normalizedKey);
      const effectiveEan = item.ean || matchedCat?.ean || '';
      const avg = averageLookup.find({
        ean: effectiveEan,
        normalizedKey: item.normalizedKey,
      });

      if (avg && avg.avgBoughtUnit > 0) {
        const expectedLine = roundMoney(item.quantity * avg.avgBoughtUnit);
        provisionedTotal += expectedLine;
        itemsWithAverageCount += 1;
        if (item.unitPrice > 0) {
          comparedActualTotal += item.totalPrice;
          comparedAverageTotal += expectedLine;
        }
      } else {
        provisionedTotal += item.totalPrice;
      }
    }

    const checkedCount = items.filter((i) => i.checked).length;
    const checkedAmount = roundMoney(
      items.filter((i) => i.checked).reduce((acc, i) => acc + i.totalPrice, 0),
    );
    const roundedProvisioned = roundMoney(provisionedTotal);
    const comparedDiffAmount = roundMoney(comparedActualTotal - comparedAverageTotal);
    const comparedDiffPct =
      comparedAverageTotal > 0 ? (comparedDiffAmount / comparedAverageTotal) * 100 : 0;

    return {
      itemCount: items.length,
      countableUnits: roundQty(countableUnits),
      weightKg: roundQty(weightKg),
      weightItemCount,
      totalAmount,
      checkedCount,
      checkedAmount,
      provisionedTotal: roundedProvisioned,
      itemsWithAverageCount,
      comparedActualTotal: roundMoney(comparedActualTotal),
      comparedAverageTotal: roundMoney(comparedAverageTotal),
      comparedDiffAmount,
      comparedDiffPct,
    };
  }, [items, catalogLookups, averageLookup]);

  const draftSubtotal = roundMoney(
    (Number.parseFloat(quantity.replace(',', '.')) || 0) *
      (Number.parseFloat(unitPrice.replace(',', '.')) || 0),
  );

  const draftAverageInfo = useMemo(() => {
    const cleanEan = normalizeEan(ean);
    const cleanDesc = description.trim();
    if (!cleanEan && cleanDesc.length < 2) return null;
    return averageLookup.find({
      ean: cleanEan,
      normalizedKey: normalizeProductKey(cleanDesc),
    });
  }, [ean, description, averageLookup]);

  const handleOpenNewList = () => {
    setListTitle('Compra da Semana');
    setListSupermarket('');
    setListDate(todayISO());
    setEditingListMeta(false);
    setShowNewListForm(true);
  };

  const handleOpenEditList = () => {
    if (!selectedList || selectedList.status !== 'active') return;
    setListTitle(selectedList.title);
    setListSupermarket(
      isUndefinedSupermarket(selectedList.supermarket) ? '' : selectedList.supermarket,
    );
    setListDate(selectedList.purchaseDate);
    setEditingListMeta(true);
    setShowNewListForm(true);
  };

  const handleSubmitListForm = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanMarket = listSupermarket.trim();
    const cleanTitle =
      listTitle.trim() || (cleanMarket ? `Compra — ${cleanMarket}` : 'Lista de Compras');
    setSubmittingList(true);
    try {
      if (editingListMeta && selectedList) {
        await onUpdateListDetails(selectedList.id, {
          title: cleanTitle,
          supermarket: cleanMarket,
          purchaseDate: listDate,
        });
      } else {
        await onCreateList({
          title: cleanTitle,
          supermarket: cleanMarket,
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

  const resetQuickAddForm = () => {
    setDescription('');
    setEan('');
    setItemBrand('');
    setItemCategory('');
    setShowAddNewCategory(false);
    setNewAddCategoryName('');
    setQuantity('1');
    setUnit('un');
    setUnitPrice('');
    setPhotoThumb('');
    setSelectedCatalogMatch(null);
    setDescFocused(false);
  };

  const handleDescriptionChange = (val: string) => {
    setDescription(val);
    setFormError(null);
    const key = normalizeProductKey(val);
    const matched = catalogLookups.byKey.get(key) ?? null;

    if (selectedCatalogMatch && selectedCatalogMatch.normalizedKey !== key) {
      setSelectedCatalogMatch(null);
      setEan('');
      setItemBrand('');
      setItemCategory('');
      setPhotoThumb('');
      setUnitPrice('');
    }

    if (matched) {
      setSelectedCatalogMatch(matched);
      const avg = averageLookup.find({ ean: matched.ean, normalizedKey: matched.normalizedKey });
      const suggestedPrice = avg?.avgBoughtUnit || matched.lastUnitPrice || 0;
      if (matched.ean) setEan(matched.ean);
      if (matched.brand) setItemBrand(matched.brand);
      if (matched.category) setItemCategory(matched.category);
      if (suggestedPrice > 0) setUnitPrice(String(suggestedPrice));
      if (matched.photoThumb) setPhotoThumb(matched.photoThumb);
      setUnit(matched.defaultUnit);
      if (
        matched.defaultUnit === 'kg' &&
        matched.weightKg &&
        matched.weightKg > 0 &&
        quantity === '1'
      ) {
        setQuantity(String(matched.weightKg));
      }
    }
  };

  const handleLoadCatalogSuggestion = (cat: CatalogItem) => {
    const avg = averageLookup.find({ ean: cat.ean, normalizedKey: cat.normalizedKey });
    const suggestedPrice = avg?.avgBoughtUnit || cat.lastUnitPrice || 0;
    setSelectedCatalogMatch(cat);
    setDescription(cat.description);
    setEan(cat.ean || '');
    setItemBrand(cat.brand || '');
    setItemCategory(cat.category || '');
    setUnit(cat.defaultUnit);
    if (cat.defaultUnit === 'kg' && cat.weightKg && cat.weightKg > 0) {
      setQuantity(String(cat.weightKg));
    }
    setUnitPrice(suggestedPrice > 0 ? String(suggestedPrice) : '');
    setPhotoThumb(cat.photoThumb || '');
    setDescFocused(false);
    setShowExtraFields(true);
  };

  const handlePickCatalogSuggestionImmediate = async (cat: CatalogItem) => {
    if (!selectedList || selectedList.status !== 'active') return;
    const qtyNum = Number.parseFloat(quantity.replace(',', '.'));
    const defaultCatQty =
      cat.defaultUnit === 'kg' && cat.weightKg && cat.weightKg > 0 ? cat.weightKg : 1;
    const safeQty =
      quantity !== '1' && Number.isFinite(qtyNum) && qtyNum > 0
        ? roundQty(qtyNum)
        : roundQty(defaultCatQty);
    const avg = averageLookup.find({ ean: cat.ean, normalizedKey: cat.normalizedKey });
    const provisionedPrice =
      avg && avg.avgBoughtUnit > 0 ? avg.avgBoughtUnit : roundMoney(cat.lastUnitPrice);

    setAddingItem(true);
    setFormError(null);
    try {
      await onAddItem({
        description: cat.description,
        ean: cat.ean,
        brand: cat.brand || undefined,
        category: cat.category || undefined,
        quantity: safeQty,
        unit: cat.defaultUnit,
        unitPrice: provisionedPrice,
        photoThumb: cat.photoThumb,
        saveToCatalog: false,
      });
      resetQuickAddForm();
      quickInputRef.current?.focus();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Erro ao incluir item do catálogo.');
    } finally {
      setAddingItem(false);
    }
  };

  const handleAddManualItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedList || selectedList.status !== 'active') return;
    const desc = description.trim();
    const qtyNum = Number.parseFloat(quantity.replace(',', '.'));
    const priceNum = Number.parseFloat(unitPrice.replace(',', '.')) || 0;

    if (!desc) {
      setFormError('Digite a descrição do item ou toque no microfone para ditar.');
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

    const cleanEan = normalizeEan(ean);
    const cleanBrand = itemBrand.trim();
    const cleanCategory = itemCategory.trim();
    const matched = exactCatalogMatch;
    // Only register into catalog automatically if user filled extra details (brand, EAN, category, photo, or price)
    // Otherwise, keep it as a fast planned-list item so the user can complete manufacturer & price later
    const hasEnrichedDetails = Boolean(
      cleanEan || cleanBrand || cleanCategory || photoThumb || priceNum > 0,
    );

    const avg = matched
      ? averageLookup.find({ ean: matched.ean, normalizedKey: matched.normalizedKey })
      : null;
    const finalPrice =
      priceNum > 0
        ? roundMoney(priceNum)
        : matched
          ? avg && avg.avgBoughtUnit > 0
            ? avg.avgBoughtUnit
            : roundMoney(matched.lastUnitPrice)
          : 0;

    setAddingItem(true);
    setFormError(null);
    try {
      await onAddItem({
        description: matched ? matched.description : desc,
        ean: cleanEan || matched?.ean || '',
        brand: cleanBrand || matched?.brand || undefined,
        category: cleanCategory || matched?.category || undefined,
        quantity: roundQty(qtyNum),
        unit: matched && unit === 'un' ? matched.defaultUnit : unit,
        unitPrice: finalPrice,
        photoThumb: photoThumb || matched?.photoThumb || '',
        saveToCatalog: hasEnrichedDetails && !matched,
      });
      resetQuickAddForm();
      quickInputRef.current?.focus();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Erro ao adicionar item.');
    } finally {
      setAddingItem(false);
    }
  };

  const speakShortFeedback = (text: string) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = 'pt-BR';
      utter.rate = 1.15;
      utter.volume = 0.85;
      window.speechSynthesis.speak(utter);
    } catch {
      // Ignore synthesis errors in restricted environments
    }
  };

  const processSpokenPhraseDirect = async (spokenText: string) => {
    const clean = spokenText.trim();
    if (!clean) return;

    setVoiceProcessing(true);
    setVoiceError(null);
    setFormError(null);

    try {
      let parsedRaw: Array<{
        description: string;
        quantity: number;
        unit: ItemUnit;
        unitPrice: number;
      }> = [];

      try {
        const res = await fetch('/api/parse-voice', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ phrase: clean }),
        });
        if (res.ok) {
          const data = (await res.json()) as {
            items?: Array<{
              description: string;
              quantity: number;
              unit: string;
              unitPrice: number;
            }>;
          };
          parsedRaw = (data.items || []).map((i) => ({
            description: i.description,
            quantity: roundQty(i.quantity),
            unit: normalizeUnit(i.unit),
            unitPrice: roundMoney(i.unitPrice),
          }));
        }
      } catch {
        // Fallback to local parser when offline or API unavailable
      }

      if (parsedRaw.length === 0) {
        parsedRaw = parseVoicePhraseLocal(clean);
      }

      if (parsedRaw.length === 0) {
        setVoiceError(`Não consegui identificar itens em "${clean}". Diga apenas o nome do produto.`);
        return;
      }

      const resolved = resolveVoiceItemsWithCatalog(parsedRaw, catalogItems, averageLookup);
      const addedIds = await onAddVoiceItems(
        resolved.map((r) => ({
          description: r.description,
          ean: r.ean,
          quantity: r.quantity,
          unit: r.unit,
          unitPrice: r.unitPrice,
          photoThumb: r.photoThumb,
        })),
      );

      const matchedCount = resolved.filter((r) => r.matchedCatalog !== null).length;
      const newCount = resolved.length - matchedCount;
      const namesPreview = resolved
        .slice(0, 3)
        .map((r) => (r.quantity !== 1 ? `${formatQty(r.quantity, r.unit)} ${r.description}` : r.description))
        .join(', ');
      const extraSuffix = resolved.length > 3 ? ` +${resolved.length - 3}` : '';

      setVoiceFeedback({
        phrase: clean,
        addedIds,
        matchedCount,
        newCount,
        summary: `${namesPreview}${extraSuffix}`,
      });

      if (voiceContinuousRef.current) {
        speakShortFeedback(
          resolved.length === 1
            ? `${resolved[0].description} incluído.`
            : `${resolved.length} itens incluídos.`,
        );
      }
    } catch (err) {
      setVoiceError(err instanceof Error ? err.message : 'Erro ao incluir item por voz.');
    } finally {
      setVoiceProcessing(false);
    }
  };

  const stopVoiceCapture = () => {
    voiceContinuousRef.current = false;
    setVoiceContinuous(false);
    try {
      voiceRecognitionRef.current?.stop();
    } catch {
      // ignore
    }
    setVoiceListening(false);
  };

  const startVoiceCapture = (isAutoRestart = false) => {
    setVoiceShortcutPrompt(false);
    if (selectedList?.status !== 'active' && firstActiveList && firstActiveList.id !== selectedList?.id) {
      onSelectList(firstActiveList.id);
    }
    setVoiceError(null);
    setFormError(null);

    const win = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    const Recognition = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!Recognition) {
      setVoiceError(
        'Microfone de voz indisponível neste navegador. Use o Chrome no celular/PC ou digite o item.',
      );
      return;
    }

    if (!isAutoRestart && voiceListening && voiceRecognitionRef.current) {
      stopVoiceCapture();
      return;
    }

    const rec = new Recognition();
    rec.lang = 'pt-BR';
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    voiceRecognitionRef.current = rec;

    let gotResult = false;

    rec.onresult = (event) => {
      const transcript = event.results?.[0]?.[0]?.transcript?.trim() || '';
      if (transcript) {
        gotResult = true;
        void processSpokenPhraseDirect(transcript).then(() => {
          if (voiceContinuousRef.current) {
            window.setTimeout(() => {
              if (voiceContinuousRef.current) {
                startVoiceCapture(true);
              }
            }, 650);
          }
        });
      }
    };

    rec.onerror = (event) => {
      setVoiceListening(false);
      if (event.error === 'not-allowed') {
        voiceContinuousRef.current = false;
        setVoiceContinuous(false);
        setVoiceError('Permissão de microfone negada. Libere o microfone no navegador para ditar itens.');
      } else if (event.error === 'no-speech') {
        if (voiceContinuousRef.current) {
          window.setTimeout(() => {
            if (voiceContinuousRef.current) startVoiceCapture(true);
          }, 400);
        } else {
          setVoiceError('Nenhuma fala detectada. Toque no microfone e diga o nome do item.');
        }
      } else if (event.error !== 'aborted') {
        setVoiceError('Não consegui ouvir o item. Tente falar novamente mais perto do microfone.');
      }
    };

    rec.onend = () => {
      setVoiceListening(false);
      if (!gotResult && voiceContinuousRef.current) {
        window.setTimeout(() => {
          if (voiceContinuousRef.current) {
            startVoiceCapture(true);
          }
        }, 500);
      }
    };

    try {
      setVoiceListening(true);
      rec.start();
    } catch {
      setVoiceListening(false);
    }
  };

  const handleUndoVoiceFeedback = async () => {
    if (!voiceFeedback || voiceFeedback.addedIds.length === 0 || undoingVoice) return;
    setUndoingVoice(true);
    try {
      await onDeleteItems(voiceFeedback.addedIds);
      setVoiceFeedback(null);
    } finally {
      setUndoingVoice(false);
    }
  };

  // Handle Android PWA home-screen shortcut ("/?tab=lists&voice=1")
  useEffect(() => {
    if (!autoOpenVoice || loadingItems) return;
    if (firstActiveList && selectedList?.id !== firstActiveList.id) {
      onSelectList(firstActiveList.id);
    }
    setVoiceShortcutPrompt(true);
    onAutoVoiceHandled?.();
    try {
      startVoiceCapture(false);
    } catch {
      // Mobile browsers may require an explicit tap; keep voiceShortcutPrompt visible
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoOpenVoice, loadingItems]);

  // Stop voice capture cleanly on unmount
  useEffect(() => {
    return () => {
      voiceContinuousRef.current = false;
      try {
        voiceRecognitionRef.current?.stop();
      } catch {
        // ignore
      }
    };
  }, []);

  const floatingVoiceDock = (
    <div className="fixed bottom-20 right-4 lg:bottom-6 lg:right-6 z-40 flex flex-col items-end gap-2 max-w-[calc(100vw-2rem)]">
      {(voiceListening || voiceProcessing || voiceShortcutPrompt || voiceError || voiceFeedback) && (
        <div className="w-80 max-w-full rounded-2xl bg-white/95 backdrop-blur-md border border-slate-200 shadow-lg p-3.5 space-y-2 text-xs">
          {voiceListening && (
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2 text-red-700 font-semibold">
                <span className="w-2.5 h-2.5 rounded-full bg-red-600 animate-pulse shrink-0" />
                <span>Ouvindo... fale os itens agora</span>
              </div>
              <button
                type="button"
                onClick={stopVoiceCapture}
                className="text-slate-400 hover:text-slate-700 shrink-0"
                aria-label="Parar gravação"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {voiceProcessing && (
            <div className="flex items-center gap-2 text-emerald-800 font-medium">
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
              <span>Entendendo e adicionando à lista...</span>
            </div>
          )}

          {voiceShortcutPrompt && !voiceListening && !voiceProcessing && (
            <div className="flex items-start justify-between gap-2 text-emerald-900">
              <span>
                Atalho de voz pronto! Toque em <strong>Falar agora</strong> e dite todos os produtos de uma vez.
              </span>
              <button
                type="button"
                onClick={() => setVoiceShortcutPrompt(false)}
                className="text-slate-400 hover:text-slate-700 shrink-0"
                aria-label="Fechar aviso"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {voiceError && (
            <div className="flex items-start justify-between gap-2 text-red-700">
              <span>{voiceError}</span>
              <button
                type="button"
                onClick={() => setVoiceError(null)}
                className="text-red-400 hover:text-red-700 shrink-0"
                aria-label="Fechar erro"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {voiceFeedback && !voiceListening && !voiceProcessing && (
            <div className="space-y-1.5">
              <div className="flex items-start justify-between gap-2 text-emerald-900">
                <div className="flex items-start gap-1.5 min-w-0">
                  <Volume2 className="w-3.5 h-3.5 text-emerald-600 mt-0.5 shrink-0" />
                  <span className="font-medium break-words">
                    Incluído: {voiceFeedback.summary}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setVoiceFeedback(null)}
                  className="text-slate-400 hover:text-slate-700 shrink-0"
                  aria-label="Fechar confirmação"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              {voiceFeedback.addedIds.length > 0 && (
                <button
                  type="button"
                  disabled={undoingVoice}
                  onClick={handleUndoVoiceFeedback}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-600 hover:text-red-600 underline underline-offset-2 disabled:opacity-50"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>{undoingVoice ? 'Desfazendo...' : 'Desfazer inclusão'}</span>
                </button>
              )}
            </div>
          )}

          <div className="pt-1.5 border-t border-slate-100 flex items-center justify-between gap-2">
            <span className="text-[11px] text-slate-500 truncate">
              {selectedList?.status === 'active'
                ? `Em: ${selectedList.title}`
                : firstActiveList
                  ? `Em: ${firstActiveList.title}`
                  : 'Cria "Lista por Voz"'}
            </span>
            <button
              type="button"
              onClick={() => {
                const next = !voiceContinuous;
                voiceContinuousRef.current = next;
                setVoiceContinuous(next);
                if (next && !voiceListening) {
                  startVoiceCapture(false);
                }
              }}
              className={`px-2 py-1 rounded-lg text-[11px] font-semibold transition-colors whitespace-nowrap ${
                voiceContinuous
                  ? 'bg-emerald-600 text-white'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              {voiceContinuous ? 'Contínuo: ON' : 'Modo contínuo'}
            </button>
          </div>
        </div>
      )}

      <button
        type="button"
        disabled={voiceProcessing}
        onClick={() => startVoiceCapture(false)}
        aria-label={voiceListening ? 'Parar gravação de voz' : 'Falar agora para adicionar itens'}
        className={`min-h-[50px] inline-flex items-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold shadow-lg transition-all whitespace-nowrap disabled:opacity-60 ${
          voiceListening
            ? 'bg-red-600 text-white hover:bg-red-700 ring-4 ring-red-200'
            : 'bg-emerald-600 text-white hover:bg-emerald-700'
        }`}
      >
        {voiceProcessing ? (
          <Loader2 className="w-4 h-4 animate-spin shrink-0" />
        ) : voiceListening ? (
          <MicOff className="w-4 h-4 shrink-0" />
        ) : (
          <Mic className="w-4 h-4 shrink-0" />
        )}
        <span>
          {voiceProcessing ? 'Incluindo...' : voiceListening ? 'Parar voz' : 'Falar agora'}
        </span>
      </button>
    </div>
  );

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
    const defaultCatQty =
      cat.defaultUnit === 'kg' && cat.weightKg && cat.weightKg > 0 ? String(cat.weightKg) : '1';
    const rawQty = catalogQtyById[cat.id] ?? defaultCatQty;
    const qtyNum = Number.parseFloat(rawQty.replace(',', '.'));
    const safeQty = Number.isFinite(qtyNum) && qtyNum > 0 ? roundQty(qtyNum) : 1;
    const avg = averageLookup.find({ ean: cat.ean, normalizedKey: cat.normalizedKey });
    const provisionedUnitPrice =
      avg && avg.avgBoughtUnit > 0 ? avg.avgBoughtUnit : cat.lastUnitPrice;

    setAddingCatalogId(cat.id);
    setFormError(null);
    try {
      await onAddItem({
        description: cat.description,
        ean: cat.ean,
        brand: cat.brand || undefined,
        category: cat.category || undefined,
        quantity: safeQty,
        unit: cat.defaultUnit,
        unitPrice: provisionedUnitPrice,
        photoThumb: cat.photoThumb,
        saveToCatalog: false,
      });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Erro ao incluir item cadastrado.');
    } finally {
      setAddingCatalogId(null);
    }
  };

  const startEditItem = (
    item: ShoppingItem,
    currentCategory = '',
    currentPhoto = '',
    currentBrand = '',
  ) => {
    setEditingItemId(item.id);
    setEditDesc(item.description);
    setEditEan(item.ean || '');
    setEditBrand(currentBrand);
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
        brand: editBrand.trim() || undefined,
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
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Supermercado <span className="text-slate-400 font-normal">(opcional — pode definir depois)</span>
                </label>
                {registeredSupermarkets.length > 0 && (
                  <select
                    value={
                      registeredSupermarkets.some((m) => m.name === listSupermarket)
                        ? listSupermarket
                        : ''
                    }
                    onChange={(e) => setListSupermarket(e.target.value)}
                    className="w-full min-h-[42px] rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs text-slate-700 mb-2 focus:border-emerald-500 focus:outline-none"
                  >
                    <option value="">Definir depois (deixar em branco)</option>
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
                  list="empty-list-supermarkets"
                  maxLength={80}
                  value={listSupermarket}
                  onChange={(e) => setListSupermarket(e.target.value)}
                  placeholder="Deixe em branco se ainda não sabe onde vai comprar..."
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
        {floatingVoiceDock}
      </div>
    );
  }

  const isActiveList = selectedList?.status === 'active';

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Left column: Shopping Trips selector */}
      <aside className="lg:col-span-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900">Listas & Compras</h2>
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

        {/* Status Segmented Filter: Planned Lists vs Completed Purchases */}
        <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-white/80 backdrop-blur-md border border-slate-200/80">
          {(
            [
              { id: 'all', label: `Todas (${lists.length})` },
              { id: 'active', label: `Listas (${statusCounts.active})` },
              { id: 'completed', label: `Efetivadas (${statusCounts.completed})` },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setStatusFilter(opt.id)}
              className={`min-h-[34px] rounded-lg text-[11px] font-semibold transition-colors whitespace-nowrap px-1.5 ${
                statusFilter === opt.id
                  ? 'bg-emerald-600 text-white'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {opt.label}
            </button>
          ))}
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
              Todos mercados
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
          {filteredLists.length === 0 ? (
            <div className="px-4 py-6 text-center text-xs text-slate-500">
              {statusFilter === 'active'
                ? 'Nenhuma lista planejada em aberto.'
                : statusFilter === 'completed'
                  ? 'Nenhuma compra efetivada ainda.'
                  : 'Nenhum registro encontrado com este filtro.'}
            </div>
          ) : (
            filteredLists.map((list) => {
              const isSelected = selectedList?.id === list.id;
              const marketPending = isUndefinedSupermarket(list.supermarket);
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
                      <span
                        className={`truncate ${
                          marketPending ? 'text-slate-400 italic' : 'font-medium text-slate-700'
                        }`}
                      >
                        {marketPending ? 'Mercado a definir' : list.supermarket}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">{formatDateBR(list.purchaseDate)}</span>
                      <span aria-hidden="true">·</span>
                      <span
                        className={
                          list.status === 'active'
                            ? 'text-emerald-700 font-medium'
                            : 'text-slate-600'
                        }
                      >
                        {list.status === 'active' ? 'Lista planejada' : 'Efetivada'}
                      </span>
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
            })
          )}
        </div>
      </aside>

      {/* Right column: Selected list details, totals & items */}
      <section className="lg:col-span-8 space-y-5">
        {selectedList && (
          <div className="rounded-2xl bg-white/82 backdrop-blur-md border border-slate-200/80 shadow-xs">
            {/* List header & KPI summary */}
            <div className="p-5 sm:p-6 border-b border-slate-100">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 mb-1">
                    <Store
                      className={`w-3.5 h-3.5 shrink-0 ${
                        isUndefinedSupermarket(selectedList.supermarket)
                          ? 'text-slate-400'
                          : 'text-emerald-600'
                      }`}
                    />
                    <span
                      className={
                        isUndefinedSupermarket(selectedList.supermarket)
                          ? 'text-slate-500 italic'
                          : 'font-medium text-slate-700'
                      }
                    >
                      {isUndefinedSupermarket(selectedList.supermarket)
                        ? 'Supermercado a definir'
                        : selectedList.supermarket}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">{formatDateBR(selectedList.purchaseDate)}</span>
                    <span aria-hidden="true">·</span>
                    <span className={isActiveList ? 'text-emerald-700 font-semibold' : 'text-slate-600 font-medium'}>
                      {isActiveList ? 'Lista planejada (não efetivada)' : 'Compra efetivada no banco'}
                    </span>
                  </div>
                  <h2 className="text-xl font-bold text-slate-900 tracking-tight truncate">
                    {selectedList.title}
                  </h2>
                  {isActiveList && (
                    <p className="text-xs text-slate-500 mt-0.5">
                      Planejamento — só entra no Dashboard e nas médias após conferir na nota (De → Para) ou efetivar a compra.
                    </p>
                  )}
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
                        title="Editar nome, supermercado ou data"
                        aria-label="Editar detalhes da lista"
                      >
                        <Pencil className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setReconcileOpen(true)}
                        title="Subir nota XML ou PDF para comparar De → Para com esta lista antes de efetivar"
                        className="min-h-[40px] inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700 whitespace-nowrap"
                      >
                        <ArrowLeftRight className="w-4 h-4" />
                        De → Para (Nota)
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setFinalizeSupermarket(
                            isUndefinedSupermarket(selectedList.supermarket)
                              ? ''
                              : selectedList.supermarket,
                          );
                          setFinalizeError(null);
                          setConfirmFinalize(true);
                        }}
                        disabled={items.length === 0}
                        className="min-h-[40px] inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap"
                      >
                        <CheckCircle2 className="w-4 h-4" />
                        Efetivar compra
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteListId(selectedList.id)}
                    className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl border border-slate-200 text-slate-500 hover:text-red-600 hover:border-red-200 hover:bg-red-50"
                    title="Excluir"
                    aria-label="Excluir lista"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {/* Clean unboxed KPI row */}
              <div className="mt-5 pt-4 border-t border-slate-100 grid grid-cols-2 sm:grid-cols-4 gap-4">
                <div>
                  <div className="text-xs text-slate-500">
                    {isActiveList ? 'Total atual da lista' : 'Valor total da compra'}
                  </div>
                  <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-emerald-700">
                    {formatBRL(liveTotals.totalAmount)}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-slate-500 inline-flex items-center gap-1">
                    <Calculator className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    <span>Previsão (valor médio)</span>
                  </div>
                  <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-slate-900">
                    {liveTotals.itemsWithAverageCount > 0
                      ? formatBRL(liveTotals.provisionedTotal)
                      : '—'}
                  </div>
                  {liveTotals.itemsWithAverageCount > 0 ? (
                    liveTotals.comparedAverageTotal > 0 ? (
                      <div className="mt-0.5 text-[11px] font-mono tabular-nums">
                        {liveTotals.comparedDiffPct <= -1 ? (
                          <span className="inline-flex items-center gap-0.5 text-emerald-700 font-medium">
                            <ArrowDownRight className="w-3 h-3 shrink-0" />
                            {formatBRL(Math.abs(liveTotals.comparedDiffAmount))} abaixo ({Math.abs(liveTotals.comparedDiffPct).toFixed(1)}%)
                          </span>
                        ) : liveTotals.comparedDiffPct >= 1 ? (
                          <span className="inline-flex items-center gap-0.5 text-red-600 font-medium">
                            <ArrowUpRight className="w-3 h-3 shrink-0" />
                            +{formatBRL(liveTotals.comparedDiffAmount)} acima (+{liveTotals.comparedDiffPct.toFixed(1)}%)
                          </span>
                        ) : (
                          <span className="text-emerald-700 font-medium">Dentro da média</span>
                        )}
                      </div>
                    ) : (
                      <div className="mt-0.5 text-[11px] text-slate-500 tabular-nums">
                        Base: {liveTotals.itemsWithAverageCount}/{liveTotals.itemCount}{' '}
                        {liveTotals.itemsWithAverageCount === 1 ? 'item' : 'itens'}
                      </div>
                    )
                  ) : (
                    <div className="mt-0.5 text-[11px] text-slate-400">
                      Sem histórico médio
                    </div>
                  )}
                </div>
                <div>
                  <div className="text-xs text-slate-500">
                    {liveTotals.weightItemCount > 0 && liveTotals.countableUnits > 0
                      ? 'Unidades e peso'
                      : liveTotals.weightItemCount > 0
                        ? 'Peso total'
                        : 'Itens e unidades'}
                  </div>
                  <div className="mt-1 text-lg font-semibold font-mono tabular-nums text-slate-900">
                    {liveTotals.countableUnits > 0 ? (
                      <>
                        {formatQty(liveTotals.countableUnits, 'un')}
                        {liveTotals.weightItemCount > 0 && (
                          <span className="block text-xs font-normal text-amber-800">
                            + {formatWeightKg(liveTotals.weightKg)}
                          </span>
                        )}
                      </>
                    ) : liveTotals.weightItemCount > 0 ? (
                      formatWeightKg(liveTotals.weightKg)
                    ) : (
                      '0 un'
                    )}
                    <span className="block text-[11px] font-normal text-slate-500">
                      {liveTotals.itemCount} {liveTotals.itemCount === 1 ? 'item' : 'itens'} na lista
                    </span>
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

            {/* Unified Smart Quick-Add & Direct Voice Bar (only for active lists) */}
            {isActiveList && (
              <div className="p-4 sm:p-5 bg-slate-50/75 border-b border-slate-100 space-y-3">
                <form onSubmit={handleAddManualItem} className="space-y-2.5">
                  <div className="grid grid-cols-12 gap-2 items-end">
                    {/* Unified Smart Input + Direct Hands-Free Mic */}
                    <div className="col-span-12 md:col-span-6 relative">
                      <label className="block text-xs font-medium text-slate-600 mb-1">
                        Adicionar item (busca no cadastro ou entra como novo)
                      </label>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={voiceProcessing}
                          onClick={() => startVoiceCapture(false)}
                          title={
                            voiceListening
                              ? 'Parar gravação de voz'
                              : 'Ditar item por voz — inclusão direta sem confirmação'
                          }
                          aria-label={voiceListening ? 'Parar gravação de voz' : 'Ditar item por voz'}
                          className={`w-11 h-11 rounded-xl border flex items-center justify-center shrink-0 transition-colors ${
                            voiceListening
                              ? 'bg-red-600 border-red-600 text-white hover:bg-red-700'
                              : 'bg-emerald-50 border-emerald-200 text-emerald-800 hover:bg-emerald-100'
                          } disabled:opacity-60`}
                        >
                          {voiceProcessing ? (
                            <Loader2 className="w-4 h-4 animate-spin" />
                          ) : voiceListening ? (
                            <MicOff className="w-4 h-4" />
                          ) : (
                            <Mic className="w-4 h-4" />
                          )}
                        </button>

                        <div className="relative flex-1 min-w-0">
                          <input
                            ref={quickInputRef}
                            type="text"
                            maxLength={120}
                            value={description}
                            onFocus={() => setDescFocused(true)}
                            onBlur={() => {
                              window.setTimeout(() => setDescFocused(false), 180);
                            }}
                            onChange={(e) => handleDescriptionChange(e.target.value)}
                            placeholder={
                              voiceListening
                                ? 'Ouvindo... fale o produto agora'
                                : 'Digite ou dite o item (ex: Arroz, Leite...)'
                            }
                            className={`w-full h-11 rounded-xl border bg-white px-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none ${
                              voiceListening ? 'border-red-300 bg-red-50/30' : 'border-slate-200'
                            }`}
                          />

                          {/* Live Catalog Autocomplete Dropdown */}
                          {descFocused && description.trim().length >= 2 && (
                            <div className="absolute left-0 right-0 top-full mt-1.5 z-30 rounded-xl border border-slate-200 bg-white shadow-lg overflow-hidden">
                              {liveCatalogMatches.length > 0 && (
                                <div className="divide-y divide-slate-100 max-h-60 overflow-y-auto">
                                  <div className="px-3 py-1.5 bg-slate-50 text-[11px] font-medium text-slate-500 flex items-center justify-between">
                                    <span>Encontrados no seu cadastro</span>
                                    <span>Toque para incluir direto</span>
                                  </div>
                                  {liveCatalogMatches.map(({ item: cat }) => {
                                    const catAvg = averageLookup.find({
                                      ean: cat.ean,
                                      normalizedKey: cat.normalizedKey,
                                    });
                                    const refPrice =
                                      catAvg && catAvg.avgBoughtUnit > 0
                                        ? catAvg.avgBoughtUnit
                                        : cat.lastUnitPrice;
                                    return (
                                      <div
                                        key={cat.id}
                                        className="px-3 py-2 flex items-center gap-2.5 hover:bg-emerald-50/60 transition-colors"
                                      >
                                        <button
                                          type="button"
                                          onMouseDown={(e) => {
                                            e.preventDefault();
                                            void handlePickCatalogSuggestionImmediate(cat);
                                          }}
                                          className="flex items-center gap-2.5 flex-1 min-w-0 text-left"
                                        >
                                          {cat.photoThumb ? (
                                            <img
                                              src={cat.photoThumb}
                                              alt={cat.description}
                                              referrerPolicy="no-referrer"
                                              className="w-8 h-8 rounded-lg object-cover border border-slate-200 shrink-0"
                                            />
                                          ) : (
                                            <div className="w-8 h-8 rounded-lg border border-slate-200 bg-slate-50 text-slate-300 flex items-center justify-center shrink-0">
                                              <Package className="w-3.5 h-3.5" />
                                            </div>
                                          )}
                                          <div className="min-w-0 flex-1">
                                            <div className="text-xs font-semibold text-slate-900 truncate">
                                              {cat.description}
                                            </div>
                                            <div className="text-[11px] text-slate-500 truncate">
                                              {cat.brand ? `${cat.brand} · ` : ''}
                                              {refPrice > 0
                                                ? `${catAvg?.source === 'history' ? 'Média' : 'Ref.'} ${formatBRL(refPrice)}/${cat.defaultUnit}`
                                                : cat.defaultUnit}
                                            </div>
                                          </div>
                                        </button>
                                        <button
                                          type="button"
                                          onMouseDown={(e) => {
                                            e.preventDefault();
                                            handleLoadCatalogSuggestion(cat);
                                          }}
                                          className="min-h-[30px] px-2 rounded-lg text-[11px] font-medium text-slate-500 hover:text-slate-900 hover:bg-slate-100 whitespace-nowrap shrink-0"
                                        >
                                          Ajustar
                                        </button>
                                      </div>
                                    );
                                  })}
                                </div>
                              )}

                              {!exactCatalogMatch && (
                                <button
                                  type="submit"
                                  onMouseDown={(e) => {
                                    e.preventDefault();
                                    const form = e.currentTarget.closest('form');
                                    form?.requestSubmit();
                                  }}
                                  className="w-full px-3 py-2.5 bg-emerald-50/70 hover:bg-emerald-100/80 border-t border-slate-100 flex items-center justify-between gap-2 text-left transition-colors"
                                >
                                  <div className="min-w-0">
                                    <div className="text-xs font-semibold text-emerald-900 truncate">
                                      Incluir &ldquo;{description.trim()}&rdquo; como novo item
                                    </div>
                                    <div className="text-[11px] text-emerald-700">
                                      Entra na lista agora · complete fabricante e preço depois
                                    </div>
                                  </div>
                                  <span className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white whitespace-nowrap shrink-0">
                                    <Plus className="w-3 h-3" />
                                    Incluir
                                  </span>
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Quantity */}
                    <div className="col-span-4 sm:col-span-3 md:col-span-2">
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
                        className="w-full h-11 rounded-xl border border-slate-200 bg-white px-2.5 text-sm text-right font-mono tabular-nums text-slate-900 focus:border-emerald-500 focus:outline-none"
                      />
                    </div>

                    {/* Unit */}
                    <div className="col-span-3 sm:col-span-3 md:col-span-1">
                      <label className="block text-xs font-medium text-slate-600 mb-1">
                        Un.
                      </label>
                      <select
                        value={unit}
                        onChange={(e) => setUnit(e.target.value as ItemUnit)}
                        className={`w-full h-11 rounded-xl border px-1.5 text-xs font-medium focus:border-emerald-500 focus:outline-none ${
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

                    {/* Always-visible Primary Submit Button (never clipped!) */}
                    <div className="col-span-5 sm:col-span-6 md:col-span-3">
                      <button
                        type="submit"
                        disabled={addingItem || !description.trim()}
                        className="w-full h-11 inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-4 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 transition-colors whitespace-nowrap"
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

                  {/* Quiet Contextual Status & Optional Toggles Row */}
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 pt-0.5">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0">
                      {exactCatalogMatch ? (
                        <div className="inline-flex items-center gap-2 min-w-0">
                          {exactCatalogMatch.photoThumb && (
                            <img
                              src={exactCatalogMatch.photoThumb}
                              alt={exactCatalogMatch.description}
                              referrerPolicy="no-referrer"
                              className="w-6 h-6 rounded-md object-cover border border-slate-200 shrink-0"
                            />
                          )}
                          <span className="text-emerald-800 font-medium truncate">
                            Do cadastro
                            {draftAverageInfo && draftAverageInfo.avgBoughtUnit > 0
                              ? ` · Média ${formatBRL(draftAverageInfo.avgBoughtUnit)}/${unit}`
                              : exactCatalogMatch.lastUnitPrice > 0
                                ? ` · Ref. ${formatBRL(exactCatalogMatch.lastUnitPrice)}/${unit}`
                                : ''}
                          </span>
                          <button
                            type="button"
                            onClick={resetQuickAddForm}
                            className="text-slate-400 hover:text-slate-700"
                            title="Limpar seleção"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ) : description.trim().length >= 2 ? (
                        <span className="text-slate-600">
                          Item novo · entra direto na lista e você pode completar fabricante e preço depois.
                        </span>
                      ) : voiceListening ? (
                        <span className="text-red-600 font-medium inline-flex items-center gap-1.5">
                          <Volume2 className="w-3.5 h-3.5 shrink-0" />
                          {voiceContinuous
                            ? 'Ditado contínuo ativo — fale os itens e o app inclui automaticamente'
                            : 'Ouvindo — fale um ou mais itens (ex: "2 litros de leite e pão de forma")'}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-2">
                          {speechSupported && (
                            <label className="inline-flex items-center gap-1.5 cursor-pointer select-none text-slate-600 hover:text-slate-900">
                              <input
                                type="checkbox"
                                checked={voiceContinuous}
                                onChange={(e) => {
                                  const next = e.target.checked;
                                  setVoiceContinuous(next);
                                  voiceContinuousRef.current = next;
                                  if (next && !voiceListening) {
                                    startVoiceCapture(false);
                                  } else if (!next && voiceListening) {
                                    stopVoiceCapture();
                                  }
                                }}
                                className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                              />
                              <span>Ditado contínuo (sem confirmação)</span>
                            </label>
                          )}
                          {!speechSupported && (
                            <span>Digite para buscar no cadastro ou incluir item novo.</span>
                          )}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => setShowExtraFields((v) => !v)}
                        className={`min-h-[32px] inline-flex items-center gap-1 rounded-lg border px-2.5 text-xs font-medium transition-colors whitespace-nowrap ${
                          showExtraFields
                            ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                            : 'border-slate-200 bg-white text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        <SlidersHorizontal className="w-3.5 h-3.5" />
                        <span>Detalhes</span>
                        {showExtraFields ? (
                          <ChevronUp className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5" />
                        )}
                      </button>

                      {catalogItems.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setShowCatalogDrawer((v) => !v)}
                          className={`min-h-[32px] inline-flex items-center gap-1 rounded-lg border px-2.5 text-xs font-medium transition-colors whitespace-nowrap ${
                            showCatalogDrawer
                              ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                              : 'border-slate-200 bg-white text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          <Package className="w-3.5 h-3.5 text-emerald-600" />
                          <span>Catálogo ({catalogItems.length})</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Collapsible Optional Details (Price, Brand, EAN, Category, Strictly-Sized Photo) */}
                  {showExtraFields && (
                    <div className="pt-2.5 border-t border-slate-200/70 space-y-2.5">
                      <div className="grid grid-cols-12 gap-2.5 items-end">
                        <div className="col-span-6 sm:col-span-3">
                          <label className="block text-[11px] font-medium text-slate-500 mb-1">
                            {isWeightUnit(unit) ? `Preço / ${unit} (R$)` : 'Valor unit. (R$)'}
                          </label>
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            value={unitPrice}
                            onChange={(e) => setUnitPrice(e.target.value)}
                            placeholder="Opcional (0,00)"
                            className="w-full h-10 rounded-xl border border-slate-200 bg-white px-2.5 text-xs text-right font-mono tabular-nums text-slate-900 focus:border-emerald-500 focus:outline-none"
                          />
                        </div>

                        <div className="col-span-6 sm:col-span-3">
                          <label className="block text-[11px] font-medium text-slate-500 mb-1">
                            Fabricante / Marca
                          </label>
                          <input
                            type="text"
                            maxLength={80}
                            value={itemBrand}
                            onChange={(e) => setItemBrand(e.target.value)}
                            placeholder="Opcional"
                            className="w-full h-10 rounded-xl border border-slate-200 bg-white px-2.5 text-xs text-slate-900 focus:border-emerald-500 focus:outline-none"
                          />
                        </div>

                        <div className="col-span-6 sm:col-span-3">
                          <label className="block text-[11px] font-medium text-slate-500 mb-1">
                            EAN / Cód. Barras
                          </label>
                          <div className="relative">
                            <Barcode className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                            <input
                              type="text"
                              inputMode="numeric"
                              maxLength={32}
                              value={ean}
                              onChange={(e) => setEan(e.target.value)}
                              placeholder="Opcional"
                              className="w-full h-10 rounded-xl border border-slate-200 bg-white pl-8 pr-2.5 text-xs font-mono tabular-nums text-slate-800 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none"
                            />
                          </div>
                        </div>

                        <div className="col-span-6 sm:col-span-3">
                          <label className="block text-[11px] font-medium text-slate-500 mb-1">
                            Foto &amp; Subtotal
                          </label>
                          <div className="flex items-center gap-2">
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
                              className="w-10 h-10 flex items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 overflow-hidden shrink-0"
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
                            <div className="min-w-0 text-xs text-slate-600">
                              <div className="font-mono tabular-nums font-semibold text-slate-800 truncate">
                                {formatBRL(draftSubtotal)}
                              </div>
                              {photoThumb && (
                                <button
                                  type="button"
                                  onClick={() => setPhotoThumb('')}
                                  className="text-[11px] text-red-600 hover:underline"
                                >
                                  Remover foto
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                        <div className="inline-flex items-center gap-1">
                          <select
                            value={itemCategory}
                            onChange={(e) => setItemCategory(e.target.value)}
                            aria-label="Categoria do item"
                            className="h-9 rounded-lg border border-slate-200 bg-white px-2 text-xs text-slate-700 focus:border-emerald-500 focus:outline-none"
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
                            className="h-9 inline-flex items-center gap-0.5 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-100 whitespace-nowrap"
                          >
                            <Plus className="w-3 h-3" />
                            Nova
                          </button>
                        </div>

                        {draftAverageInfo && draftAverageInfo.avgBoughtUnit > 0 && (
                          <div className="inline-flex items-center gap-1.5 text-emerald-800">
                            <span aria-hidden="true" className="text-slate-300">
                              ·
                            </span>
                            <span className="font-mono tabular-nums">
                              Média: {formatBRL(draftAverageInfo.avgBoughtUnit)}/{unit}
                              {draftAverageInfo.supermarketCount >= 2 &&
                                ` (${draftAverageInfo.supermarketCount} mercados)`}
                            </span>
                            {roundMoney(Number.parseFloat(unitPrice.replace(',', '.')) || 0) !==
                              draftAverageInfo.avgBoughtUnit && (
                              <button
                                type="button"
                                onClick={() => setUnitPrice(String(draftAverageInfo.avgBoughtUnit))}
                                className="font-semibold text-emerald-700 hover:text-emerald-900 underline underline-offset-2"
                              >
                                Usar média
                              </button>
                            )}
                          </div>
                        )}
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
                            className="flex-1 min-w-[160px] h-9 rounded-lg border border-emerald-200 bg-white px-2.5 text-xs text-slate-900 focus:border-emerald-500 focus:outline-none"
                          />
                          <button
                            type="button"
                            disabled={creatingAddCategory}
                            onClick={handleCreateCategoryForAdd}
                            className="h-9 inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60 whitespace-nowrap"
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
                            className="h-9 px-2 text-xs text-slate-500 hover:text-slate-800"
                          >
                            Cancelar
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </form>

                {/* Non-blocking Voice Feedback Banner with 1-tap Undo */}
                {voiceFeedback && (
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50/90 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-emerald-900">
                    <div className="min-w-0 flex items-center gap-2">
                      <Volume2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      <span className="truncate">
                        <strong>Incluído por voz:</strong> {voiceFeedback.summary}
                        {voiceFeedback.newCount > 0 && (
                          <span className="text-emerald-700">
                            {' '}
                            · {voiceFeedback.newCount}{' '}
                            {voiceFeedback.newCount === 1
                              ? 'novo (complete marca/preço depois)'
                              : 'novos (complete marca/preço depois)'}
                          </span>
                        )}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={undoingVoice}
                        onClick={handleUndoVoiceFeedback}
                        className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-50 whitespace-nowrap"
                      >
                        {undoingVoice ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <RotateCcw className="w-3 h-3" />
                        )}
                        Desfazer
                      </button>
                      <button
                        type="button"
                        onClick={() => setVoiceFeedback(null)}
                        aria-label="Fechar aviso de voz"
                        className="text-emerald-700 hover:text-emerald-950"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                )}

                {(voiceError || formError) && (
                  <div className="text-xs text-red-600 font-medium">{voiceError || formError}</div>
                )}

                {/* Optional Quick Catalog Browser Drawer */}
                {showCatalogDrawer && (
                  <div className="pt-2.5 border-t border-slate-200/70 space-y-2.5">
                    <div className="flex items-center gap-2">
                      <div className="relative flex-1">
                        <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          value={catalogSearch}
                          onChange={(e) => setCatalogSearch(e.target.value)}
                          placeholder="Filtrar itens do catálogo por nome, EAN ou fabricante..."
                          className="w-full h-10 rounded-xl border border-slate-200 bg-white pl-9 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none"
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() => setShowCatalogDrawer(false)}
                        className="h-10 px-3 rounded-xl border border-slate-200 bg-white text-xs font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap"
                      >
                        Fechar
                      </button>
                    </div>

                    {filteredCatalogItems.length === 0 ? (
                      <div className="rounded-xl border border-slate-200 bg-white px-3.5 py-3 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                        <span>Nenhum item cadastrado encontrado para &ldquo;{catalogSearch}&rdquo;.</span>
                        {catalogSearch.trim() && (
                          <button
                            type="button"
                            onClick={() => {
                              setDescription(catalogSearch.trim());
                              setShowCatalogDrawer(false);
                              quickInputRef.current?.focus();
                            }}
                            className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 whitespace-nowrap"
                          >
                            <Plus className="w-3.5 h-3.5" />
                            Usar na barra acima
                          </button>
                        )}
                      </div>
                    ) : (
                      <div className="max-h-56 overflow-y-auto rounded-xl border border-slate-200 bg-white divide-y divide-slate-100">
                        {filteredCatalogItems.map((cat) => {
                          const key = getProductMatchKey({
                            ean: cat.ean,
                            normalizedKey: cat.normalizedKey,
                          });
                          const alreadyInList =
                            currentListMatchKeys.has(key) ||
                            currentListMatchKeys.has(`name:${cat.normalizedKey}`);
                          const defaultCatQty =
                            cat.defaultUnit === 'kg' && cat.weightKg && cat.weightKg > 0
                              ? String(cat.weightKg)
                              : '1';
                          const qtyVal = catalogQtyById[cat.id] ?? defaultCatQty;
                          const catAvg = averageLookup.find({
                            ean: cat.ean,
                            normalizedKey: cat.normalizedKey,
                          });

                          return (
                            <div
                              key={cat.id}
                              className="px-3 py-2 flex items-center gap-2.5 hover:bg-slate-50/70 transition-colors"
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
                                <div className="text-xs font-medium text-slate-900 truncate">
                                  {cat.description}
                                </div>
                                <div className="flex flex-wrap items-center gap-x-1.5 text-[11px] text-slate-500">
                                  {cat.brand && <span>{cat.brand}</span>}
                                  {cat.brand && <span aria-hidden="true">·</span>}
                                  <span className="font-mono tabular-nums text-slate-700">
                                    {catAvg && catAvg.avgBoughtUnit > 0
                                      ? `${catAvg.source === 'history' ? 'Média' : 'Ref.'} ${formatBRL(catAvg.avgBoughtUnit)} / ${cat.defaultUnit}`
                                      : cat.lastUnitPrice > 0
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
                                  className="w-14 h-9 rounded-lg border border-slate-200 bg-white px-2 text-xs text-right font-mono tabular-nums text-slate-900 focus:border-emerald-500 focus:outline-none"
                                />
                                <button
                                  type="button"
                                  disabled={addingCatalogId === cat.id}
                                  onClick={() => handleQuickAddFromCatalog(cat)}
                                  className="h-9 inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60 whitespace-nowrap"
                                >
                                  {addingCatalogId === cat.id ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  ) : (
                                    <Plus className="w-3.5 h-3.5" />
                                  )}
                                  Incluir
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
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
                  const itemAvg = averageLookup.find({
                    ean: displayEan,
                    normalizedKey: item.normalizedKey,
                  });

                  const itemByWeight = isWeightUnit(item.unit);

                  if (isEditing) {
                    const editingByWeight = isWeightUnit(editUnit);
                    const editPriceNum = Number.parseFloat(editPrice.replace(',', '.')) || 0;
                    const editSubtotal = roundMoney(
                      (Number.parseFloat(editQty.replace(',', '.')) || 0) * editPriceNum,
                    );
                    const editDiffPct =
                      itemAvg && itemAvg.avgBoughtUnit > 0 && editPriceNum > 0
                        ? ((editPriceNum - itemAvg.avgBoughtUnit) / itemAvg.avgBoughtUnit) * 100
                        : null;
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

                        {itemAvg && itemAvg.avgBoughtUnit > 0 && (
                          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200/80 bg-white/85 px-3 py-2 text-xs">
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-slate-600">
                              <span className="inline-flex items-center gap-1 font-medium text-slate-800">
                                <Calculator className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                                {itemAvg.source === 'history' ? 'Média histórica:' : 'Preço de referência:'}{' '}
                                <span className="font-mono tabular-nums">
                                  {formatBRL(itemAvg.avgBoughtUnit)} / {editUnit}
                                </span>
                              </span>
                              {itemAvg.supermarketCount >= 2 && (
                                <span className="text-slate-500">
                                  ({itemAvg.supermarketCount} supermercados)
                                </span>
                              )}
                              {editDiffPct !== null && (
                                <>
                                  <span aria-hidden="true" className="text-slate-300">
                                    ·
                                  </span>
                                  {editDiffPct <= -3 ? (
                                    <span className="inline-flex items-center gap-0.5 font-mono tabular-nums font-semibold text-emerald-700">
                                      <ArrowDownRight className="w-3.5 h-3.5" />
                                      {Math.abs(editDiffPct).toFixed(1)}% abaixo da média
                                    </span>
                                  ) : editDiffPct >= 3 ? (
                                    <span className="inline-flex items-center gap-0.5 font-mono tabular-nums font-semibold text-red-600">
                                      <ArrowUpRight className="w-3.5 h-3.5" />
                                      +{editDiffPct.toFixed(1)}% acima da média
                                    </span>
                                  ) : (
                                    <span className="font-semibold text-emerald-700">
                                      Preço dentro da média
                                    </span>
                                  )}
                                </>
                              )}
                            </div>
                            {roundMoney(editPriceNum) !== itemAvg.avgBoughtUnit && (
                              <button
                                type="button"
                                onClick={() => setEditPrice(String(itemAvg.avgBoughtUnit))}
                                className="text-[11px] font-semibold text-emerald-700 hover:text-emerald-900 underline underline-offset-2 whitespace-nowrap"
                              >
                                Aplicar média
                              </button>
                            )}
                          </div>
                        )}

                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <input
                              type="text"
                              maxLength={80}
                              value={editBrand}
                              onChange={(e) => setEditBrand(e.target.value)}
                              placeholder="Fabricante / Marca"
                              className="w-40 min-h-[36px] rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-800 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none"
                            />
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
                                    if (res.brand && !editBrand.trim()) {
                                      setEditBrand(res.brand);
                                    }
                                    if (res.photoUrl && !editPhoto) {
                                      setEditPhoto(res.photoUrl);
                                    }
                                  } finally {
                                    setLookingUpEditEan(false);
                                  }
                                }}
                                title="Buscar EAN, fabricante e foto pela descrição no Google / Bluesoft Cosmos"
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
                              className="min-h-[36px] inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3.5 text-xs font-medium text-white hover:bg-emerald-700 whitespace-nowrap"
                            >
                              {savingItemId === item.id ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Check className="w-3.5 h-3.5" />
                              )}
                              {!matchedCatalog ? 'Salvar e cadastrar' : 'Salvar'}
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
                          {itemAvg && itemAvg.avgBoughtUnit > 0 && (() => {
                            const diffPct =
                              item.unitPrice > 0
                                ? ((item.unitPrice - itemAvg.avgBoughtUnit) /
                                    itemAvg.avgBoughtUnit) *
                                  100
                                : null;
                            return (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono tabular-nums text-slate-600">
                                  Média {formatBRL(itemAvg.avgBoughtUnit)}/{item.unit}
                                  {item.unit === 'pct' &&
                                    itemAvg.packQuantity &&
                                    itemAvg.packQuantity > 1 &&
                                    ` (${formatBRL(itemAvg.avgIndividualUnit)}/un)`}
                                </span>
                                {diffPct !== null && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    {diffPct <= -3 ? (
                                      <span className="inline-flex items-center gap-0.5 font-mono tabular-nums font-medium text-emerald-700">
                                        <ArrowDownRight className="w-3 h-3 shrink-0" />
                                        {Math.abs(diffPct).toFixed(0)}% abaixo
                                      </span>
                                    ) : diffPct >= 3 ? (
                                      <span className="inline-flex items-center gap-0.5 font-mono tabular-nums font-medium text-red-600">
                                        <ArrowUpRight className="w-3 h-3 shrink-0" />
                                        +{diffPct.toFixed(0)}% acima
                                      </span>
                                    ) : (
                                      <span className="font-medium text-emerald-700">
                                        Na média
                                      </span>
                                    )}
                                  </>
                                )}
                              </>
                            );
                          })()}
                          {displayEan && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="inline-flex items-center gap-0.5 font-mono tabular-nums text-emerald-800">
                                <Barcode className="w-3 h-3 text-emerald-600 shrink-0" />
                                {displayEan}
                              </span>
                            </>
                          )}
                          {matchedCatalog?.brand && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-slate-600">{matchedCatalog.brand}</span>
                            </>
                          )}
                          {matchedCatalog?.category && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-slate-600">{matchedCatalog.category}</span>
                            </>
                          )}
                          {!matchedCatalog && (
                            <>
                              <span aria-hidden="true">·</span>
                              <button
                                type="button"
                                onClick={() =>
                                  startEditItem(item, '', displayPhoto, '')
                                }
                                className="text-amber-700 font-medium hover:text-amber-900 underline underline-offset-2"
                              >
                                Acertar cadastro
                              </button>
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
                          {itemAvg && itemAvg.avgBoughtUnit > 0 && (() => {
                            const expectedLine = roundMoney(item.quantity * itemAvg.avgBoughtUnit);
                            if (item.unitPrice === 0) {
                              return (
                                <div className="text-[11px] font-mono tabular-nums text-slate-500">
                                  Prev. {formatBRL(expectedLine)}
                                </div>
                              );
                            }
                            if (Math.abs(item.totalPrice - expectedLine) >= 0.05) {
                              return (
                                <div className="text-[11px] font-mono tabular-nums text-slate-400">
                                  Média {formatBRL(expectedLine)}
                                </div>
                              );
                            }
                            return null;
                          })()}
                        </div>

                        <button
                          type="button"
                          onClick={() =>
                            startEditItem(
                              item,
                              matchedCatalog?.category || '',
                              displayPhoto,
                              matchedCatalog?.brand || '',
                            )
                          }
                          title="Editar item, fabricante, categoria, unidade (kg/un), preço, EAN ou foto padrão"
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
              <label className="block text-xs font-medium text-slate-600 mb-1">
                Supermercado <span className="text-slate-400 font-normal">(opcional — pode definir depois)</span>
              </label>
              {registeredSupermarkets.length > 0 && (
                <select
                  value={
                    registeredSupermarkets.some((m) => m.name === listSupermarket)
                      ? listSupermarket
                      : ''
                  }
                  onChange={(e) => setListSupermarket(e.target.value)}
                  className="w-full min-h-[42px] rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs text-slate-700 mb-2 focus:border-emerald-500 focus:outline-none"
                >
                  <option value="">Definir depois (deixar em branco)</option>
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
                list="modal-list-supermarkets"
                maxLength={80}
                value={listSupermarket}
                onChange={(e) => setListSupermarket(e.target.value)}
                placeholder="Deixe em branco se ainda não sabe onde vai comprar..."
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
              <label className="block text-xs font-medium text-slate-600 mb-1">Data prevista</label>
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
            className="w-full max-w-md rounded-2xl bg-white border border-slate-200 p-6 space-y-4"
          >
            <h3 className="text-base font-semibold text-slate-900">Efetivar esta compra no banco?</h3>
            <p className="text-sm text-slate-600 leading-relaxed">
              O total de <strong className="font-mono">{formatBRL(liveTotals.totalAmount)}</strong> passará de <strong>lista planejada</strong> para <strong>compra efetivada</strong> e entrará no Dashboard e nas médias de preço.
            </p>

            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                Supermercado onde a compra foi realizada *
              </label>
              {registeredSupermarkets.length > 0 && (
                <select
                  value={
                    registeredSupermarkets.some((m) => m.name === finalizeSupermarket)
                      ? finalizeSupermarket
                      : ''
                  }
                  onChange={(e) => {
                    if (e.target.value) {
                      setFinalizeSupermarket(e.target.value);
                      setFinalizeError(null);
                    }
                  }}
                  className="w-full min-h-[40px] rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs text-slate-700 mb-2 focus:border-emerald-500 focus:outline-none"
                >
                  <option value="">Selecionar supermercado cadastrado...</option>
                  {registeredSupermarkets.map((m) => (
                    <option key={m.id} value={m.name}>
                      {m.name}
                    </option>
                  ))}
                </select>
              )}
              <input
                type="text"
                maxLength={80}
                value={finalizeSupermarket}
                onChange={(e) => {
                  setFinalizeSupermarket(e.target.value);
                  setFinalizeError(null);
                }}
                placeholder="Informe o nome do supermercado..."
                className="w-full min-h-[42px] rounded-xl border border-slate-200 px-3 text-sm text-slate-900 focus:border-emerald-500 focus:outline-none"
              />
              {finalizeError && (
                <p className="text-xs text-red-600 mt-1">{finalizeError}</p>
              )}
            </div>

            <div className="rounded-xl border border-emerald-200/80 bg-emerald-50/60 px-3.5 py-2.5 flex items-center justify-between gap-2">
              <span className="text-xs text-emerald-900">
                Tem o XML ou PDF da nota fiscal?
              </span>
              <button
                type="button"
                onClick={() => {
                  setConfirmFinalize(false);
                  setReconcileOpen(true);
                }}
                className="text-xs font-semibold text-emerald-700 hover:text-emerald-900 underline underline-offset-2 whitespace-nowrap"
              >
                Fazer De → Para
              </button>
            </div>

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
                  const cleanMarket = finalizeSupermarket.trim();
                  if (!cleanMarket || isUndefinedSupermarket(cleanMarket)) {
                    setFinalizeError('Informe o supermercado antes de efetivar a compra.');
                    return;
                  }
                  setConfirmFinalize(false);
                  await onFinalizeList(
                    selectedList.id,
                    cleanMarket !== selectedList.supermarket
                      ? {
                          title: selectedList.title,
                          supermarket: cleanMarket,
                          purchaseDate: selectedList.purchaseDate,
                        }
                      : undefined,
                  );
                }}
                className="min-h-[42px] rounded-xl bg-emerald-600 px-4 text-sm font-medium text-white hover:bg-emerald-700"
              >
                Efetivar compra
              </button>
            </div>
          </div>
        </div>
      )}

      {/* De -> Para XML/PDF Reconciliation Modal */}
      <ReceiptReconcileModal
        open={reconcileOpen}
        list={selectedList}
        plannedItems={items}
        supermarkets={registeredSupermarkets}
        onClose={() => setReconcileOpen(false)}
        onConfirmReconciliation={async (payload) => {
          if (!selectedList) return;
          await onReconcileWithReceipt(selectedList, payload);
        }}
      />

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

      {/* Fixed Quick Voice Dictation Dock */}
      {floatingVoiceDock}
    </div>
  );
};
