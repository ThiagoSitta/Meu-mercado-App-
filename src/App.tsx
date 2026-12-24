import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  getRedirectResult,
  onAuthStateChanged,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type User,
} from 'firebase/auth';
import { collection, doc, limit, onSnapshot, query } from 'firebase/firestore';
import {
  BarChart3,
  Calculator,
  FileUp,
  Loader2,
  LogOut,
  Mic,
  Package,
  ShoppingBasket,
  Store,
  Tag,
  Users,
} from 'lucide-react';
import { auth, db, googleProvider, handleFirestoreError, OperationType } from './firebase';
import type {
  AppTab,
  CatalogItem,
  DraftReceiptItem,
  Household,
  HouseholdMember,
  ItemUnit,
  ListSource,
  ListStatus,
  ParsedSupermarketMeta,
  ProductCategory,
  ShoppingItem,
  ShoppingList,
  Supermarket,
  UserProfile,
} from './types';
import { ITEM_CATEGORIES } from './types';
import {
  addItemToActiveList,
  addManyItemsToActiveList,
  addManyItemsToActiveListWithIds,
  createCatalogItem,
  createCategory,
  createFamilyInvite,
  createShoppingList,
  createShoppingListWithItems,
  createSupermarket,
  deleteCatalogItem,
  deleteCategory,
  deleteItemFromList,
  deleteManyItemsFromList,
  deleteShoppingListAndItems,
  deleteSupermarket,
  ensureUserAndHousehold,
  finalizeShoppingList,
  joinFamilyByInviteCode,
  loadSampleFourPurchases,
  mergeCatalogItems,
  readLocalPackQuantities,
  readLocalWeightKgMap,
  reconcileAndFinalizeShoppingList,
  regenerateHouseholdVoiceKey,
  removeFamilyMember,
  renameHousehold,
  seedDefaultCategories,
  switchActiveHousehold,
  syncCategoriesFromCatalog,
  toggleItemChecked,
  updateCatalogItem,
  updateCategory,
  updateItemInList,
  updateShoppingListDetails,
  updateSupermarket,
  upsertCatalogItemsFromEntries,
  upsertSupermarketFromReceipt,
} from './services/groceryService';
import { ShoppingListView } from './components/ShoppingListView';
import { CatalogItemsView } from './components/CatalogItemsView';
import { CategoriesView } from './components/CategoriesView';
import { SupermarketsView } from './components/SupermarketsView';
import { DashboardView } from './components/DashboardView';
import { ProductAveragesView } from './components/ProductAveragesView';
import { VoiceIntegrationView, type VoiceWebhookEvent } from './components/VoiceIntegrationView';
import { FamilyView } from './components/FamilyView';
import { ReceiptImportModal } from './components/ReceiptImportModal';
import { PWAInstallButton } from './components/PWAInstallButton';
import { OfflineIndicator } from './components/OfflineIndicator';
import { MarketBackdrop } from './components/MarketBackdrop';
import { APP_VERSION, VersionNotesModal } from './components/VersionNotesModal';
import {
  generateSafeId,
  isUndefinedSupermarket,
  normalizeCategoryName,
  normalizeEan,
  normalizeSupermarketName,
  todayISO,
  UNDEFINED_SUPERMARKET_LABEL,
} from './utils/format';
import { lookupManufacturerByEan } from './utils/productPhoto';
import { buildProductAverageLookup } from './utils/productAverages';
import { resolveVoiceItemsWithCatalog } from './utils/catalogMatcher';

function isPermissionDeniedError(err: unknown): boolean {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code || '')
      : '';
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return (
    code === 'permission-denied' ||
    msg.toLowerCase().includes('permission-denied') ||
    msg.toLowerCase().includes('missing or insufficient permissions')
  );
}

function getLocalCategoriesKey(householdId: string): string {
  return `meu_app_mercado_categories_${householdId}`;
}

function readLocalCategories(householdId: string): ProductCategory[] {
  try {
    const raw = window.localStorage.getItem(getLocalCategoriesKey(householdId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return (parsed as ProductCategory[])
      .filter((c) => c && typeof c.id === 'string' && typeof c.name === 'string')
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  } catch {
    return [];
  }
}

function writeLocalCategories(householdId: string, list: ProductCategory[]): void {
  try {
    window.localStorage.setItem(getLocalCategoriesKey(householdId), JSON.stringify(list));
  } catch {
    // Ignore storage quota errors
  }
}

function getInitialUrlParams(): { tab: AppTab; inviteCode: string; autoVoice: boolean } {
  if (typeof window === 'undefined') return { tab: 'lists', inviteCode: '', autoVoice: false };
  const params = new URLSearchParams(window.location.search);
  const inviteCode = (params.get('convite') || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  const autoVoice = params.get('voice') === '1';
  const tabParam = params.get('tab');
  if (inviteCode) return { tab: 'family', inviteCode, autoVoice: false };
  if (
    tabParam === 'catalog' ||
    tabParam === 'categories' ||
    tabParam === 'supermarkets' ||
    tabParam === 'dashboard' ||
    tabParam === 'averages' ||
    tabParam === 'voice' ||
    tabParam === 'family'
  ) {
    return { tab: tabParam, inviteCode: '', autoVoice };
  }
  return { tab: 'lists', inviteCode: '', autoVoice };
}

function formatFirebaseAuthError(err: unknown): { message: string; suggestRedirect: boolean } {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code || '')
      : '';
  const hostname = typeof window !== 'undefined' ? window.location.hostname : '';

  switch (code) {
    case 'auth/unauthorized-domain':
      return {
        message: `O domínio "${hostname}" ainda não está autorizado no Firebase. Adicione exatamente "${hostname}" em Firebase Console → Authentication → Settings → Authorized domains.`,
        suggestRedirect: false,
      };
    case 'auth/popup-blocked':
      return {
        message:
          'O navegador bloqueou a janela de login (pop-up). Permita pop-ups para este site ou use a opção "Entrar na mesma aba" abaixo.',
        suggestRedirect: true,
      };
    case 'auth/operation-not-supported-in-this-environment':
    case 'auth/web-storage-unsupported':
      return {
        message:
          'Este navegador não suporta login por pop-up. Use a opção "Entrar na mesma aba" abaixo.',
        suggestRedirect: true,
      };
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return {
        message: 'A janela de login foi fechada antes de concluir. Tente novamente.',
        suggestRedirect: false,
      };
    case 'auth/network-request-failed':
      return {
        message: 'Falha de rede ao conectar com o Google. Verifique sua conexão e tente novamente.',
        suggestRedirect: false,
      };
    case 'auth/operation-not-allowed':
      return {
        message:
          'O provedor de login Google não está habilitado no projeto Firebase (auth/operation-not-allowed).',
        suggestRedirect: false,
      };
    default: {
      const detail = code
        ? ` (${code})`
        : err instanceof Error && err.message
          ? ` (${err.message})`
          : '';
      return {
        message: `Não foi possível concluir o login com Google${detail}. Tente novamente ou use "Entrar na mesma aba".`,
        suggestRedirect: true,
      };
    }
  }
}

export default function App() {
  const initialParams = useMemo(() => getInitialUrlParams(), []);

  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [suggestRedirectLogin, setSuggestRedirectLogin] = useState(false);

  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [household, setHousehold] = useState<Household | null>(null);
  const [members, setMembers] = useState<HouseholdMember[]>([]);
  const [lists, setLists] = useState<ShoppingList[]>([]);
  const [allItems, setAllItems] = useState<ShoppingItem[]>([]);
  const [catalogItems, setCatalogItems] = useState<CatalogItem[]>([]);
  const [packQtyVersion, setPackQtyVersion] = useState(0);
  const [categories, setCategories] = useState<ProductCategory[]>([]);
  const [categoriesPermissionBlocked, setCategoriesPermissionBlocked] = useState(false);
  const [supermarkets, setSupermarkets] = useState<Supermarket[]>([]);
  const [loadingData, setLoadingData] = useState(true);

  const [activeTab, setActiveTab] = useState<AppTab>(initialParams.tab);
  const [autoOpenVoice, setAutoOpenVoice] = useState<boolean>(initialParams.autoVoice);
  const [catalogCategoryFilter, setCatalogCategoryFilter] = useState<string>('');
  const [pendingInviteCode, setPendingInviteCode] = useState<string>(initialParams.inviteCode);
  const [selectedListId, setSelectedListId] = useState<string | null>(null);
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [versionNotesOpen, setVersionNotesOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [voiceWebhookEvents, setVoiceWebhookEvents] = useState<VoiceWebhookEvent[]>([]);
  const [voiceSyncing, setVoiceSyncing] = useState(false);
  const syncingVoiceRef = useRef(false);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((curr) => (curr === msg ? null : curr));
    }, 3200);
  }, []);

  const bootstrapProfile = useCallback(async (firebaseUser: User) => {
    try {
      setAuthError(null);
      setLoadingData(true);
      const ensured = await ensureUserAndHousehold(firebaseUser);
      setProfile(ensured);
    } catch (err) {
      console.error('Failed to bootstrap profile:', err);
      let detail = '';
      if (err instanceof Error && err.message) {
        try {
          const parsed = JSON.parse(err.message) as {
            error?: string;
            operationType?: string;
            path?: string;
          };
          if (parsed && typeof parsed.error === 'string') {
            const ctx = [parsed.operationType, parsed.path].filter(Boolean).join(' em ');
            detail = ctx ? ` [${ctx}: ${parsed.error}]` : ` [${parsed.error}]`;
          } else {
            detail = ` [${err.message}]`;
          }
        } catch {
          detail = ` [${err.message}]`;
        }
      }
      setAuthError(`Não foi possível carregar seu espaço familiar.${detail}`);
      setLoadingData(false);
    }
  }, []);

  // 1. Auth subscription (+ finalize redirect login if user returned from same-tab Google sign-in)
  useEffect(() => {
    void getRedirectResult(auth).catch((err) => {
      console.error('Redirect sign-in error:', err);
      const formatted = formatFirebaseAuthError(err);
      setAuthError(formatted.message);
      setSuggestRedirectLogin(formatted.suggestRedirect);
    });

    const unsub = onAuthStateChanged(auth, async (firebaseUser) => {
      setUser(firebaseUser);
      setAuthReady(true);
      if (!firebaseUser) {
        setProfile(null);
        setHousehold(null);
        setMembers([]);
        setLists([]);
        setAllItems([]);
        setCatalogItems([]);
        setCategories([]);
        setCategoriesPermissionBlocked(false);
        setSupermarkets([]);
        setLoadingData(false);
        return;
      }

      await bootstrapProfile(firebaseUser);
    });
    return unsub;
  }, [bootstrapProfile]);

  // 2. Live UserProfile listener (only attach after initial bootstrap succeeds)
  const uid = user?.uid ?? null;
  const hasBootstrappedProfile = Boolean(profile?.uid && uid && profile.uid === uid);
  useEffect(() => {
    if (!authReady || !uid || !hasBootstrappedProfile) return;
    const path = `users/${uid}`;
    const unsub = onSnapshot(
      doc(db, 'users', uid),
      (snap) => {
        if (snap.exists()) {
          setProfile(snap.data() as UserProfile);
        }
      },
      (err) => handleFirestoreError(err, OperationType.GET, path),
    );
    return unsub;
  }, [authReady, uid, hasBootstrappedProfile]);

  // 3. Live Household, Members, Lists, and Items listeners
  const activeHouseholdId = profile?.activeHouseholdId ?? null;
  useEffect(() => {
    if (!authReady || !uid || !activeHouseholdId) return;

    setLoadingData(true);

    const householdPath = `households/${activeHouseholdId}`;
    const unsubHousehold = onSnapshot(
      doc(db, 'households', activeHouseholdId),
      (snap) => {
        if (snap.exists()) {
          setHousehold({ id: snap.id, ...(snap.data() as Omit<Household, 'id'>) });
        } else {
          setHousehold(null);
        }
      },
      (err) => handleFirestoreError(err, OperationType.GET, householdPath),
    );

    const membersPath = `households/${activeHouseholdId}/members`;
    const unsubMembers = onSnapshot(
      query(collection(db, 'households', activeHouseholdId, 'members'), limit(20)),
      (snap) => {
        setMembers(snap.docs.map((d) => d.data() as HouseholdMember));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, membersPath),
    );

    const listsPath = `households/${activeHouseholdId}/lists`;
    const unsubLists = onSnapshot(
      query(collection(db, 'households', activeHouseholdId, 'lists'), limit(50)),
      (snap) => {
        const fetched = snap.docs
          .map((d) => ({ id: d.id, ...(d.data() as Omit<ShoppingList, 'id'>) }))
          .sort((a, b) => {
            // Active lists first, then newest purchaseDate
            if (a.status !== b.status) return a.status === 'active' ? -1 : 1;
            if (b.purchaseDate !== a.purchaseDate) {
              return b.purchaseDate.localeCompare(a.purchaseDate);
            }
            return (b.createdAt?.seconds ?? 0) - (a.createdAt?.seconds ?? 0);
          });
        setLists(fetched);
        setLoadingData(false);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, listsPath),
    );

    const itemsPath = `households/${activeHouseholdId}/items`;
    const unsubItems = onSnapshot(
      query(collection(db, 'households', activeHouseholdId, 'items'), limit(400)),
      (snap) => {
        const fetched = snap.docs
          .map((d) => ({ id: d.id, ...(d.data() as Omit<ShoppingItem, 'id'>) }))
          .sort((a, b) => (a.createdAt?.seconds ?? 0) - (b.createdAt?.seconds ?? 0));
        setAllItems(fetched);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, itemsPath),
    );

    const catalogPath = `households/${activeHouseholdId}/catalogItems`;
    const unsubCatalog = onSnapshot(
      query(collection(db, 'households', activeHouseholdId, 'catalogItems'), limit(300)),
      (snap) => {
        const fetched = snap.docs
          .map((d) => ({ id: d.id, ...(d.data() as Omit<CatalogItem, 'id'>) }))
          .sort((a, b) => a.description.localeCompare(b.description, 'pt-BR'));
        setCatalogItems(fetched);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, catalogPath),
    );

    const supermarketsPath = `households/${activeHouseholdId}/supermarkets`;
    const unsubSupermarkets = onSnapshot(
      query(collection(db, 'households', activeHouseholdId, 'supermarkets'), limit(100)),
      (snap) => {
        const fetched = snap.docs
          .map((d) => ({ id: d.id, ...(d.data() as Omit<Supermarket, 'id'>) }))
          .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
        setSupermarkets(fetched);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, supermarketsPath),
    );

    const categoriesPath = `households/${activeHouseholdId}/categories`;
    const unsubCategories = onSnapshot(
      query(collection(db, 'households', activeHouseholdId, 'categories'), limit(150)),
      (snap) => {
        setCategoriesPermissionBlocked(false);
        const fetched = snap.docs
          .map((d) => ({ id: d.id, ...(d.data() as Omit<ProductCategory, 'id'>) }))
          .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
        setCategories(fetched);
      },
      (err) => {
        if (isPermissionDeniedError(err)) {
          setCategoriesPermissionBlocked(true);
          setCategories(readLocalCategories(activeHouseholdId));
          return;
        }
        handleFirestoreError(err, OperationType.LIST, categoriesPath);
      },
    );

    return () => {
      unsubHousehold();
      unsubMembers();
      unsubLists();
      unsubItems();
      unsubCatalog();
      unsubSupermarkets();
      unsubCategories();
    };
  }, [authReady, uid, activeHouseholdId]);

  // Maintain valid selectedListId
  useEffect(() => {
    if (lists.length === 0) {
      setSelectedListId(null);
      return;
    }
    if (!selectedListId || !lists.some((l) => l.id === selectedListId)) {
      setSelectedListId(lists[0].id);
    }
  }, [lists, selectedListId]);

  const selectedList = useMemo(
    () => lists.find((l) => l.id === selectedListId) ?? lists[0] ?? null,
    [lists, selectedListId],
  );

  const activeEditableList = useMemo(() => {
    if (selectedList?.status === 'active') return selectedList;
    return lists.find((l) => l.status === 'active') ?? null;
  }, [lists, selectedList]);

  const selectedListItems = useMemo(() => {
    if (!selectedList) return [];
    return allItems.filter((i) => i.listId === selectedList.id);
  }, [allItems, selectedList]);

  // Only completed (efetivadas) purchases feed Dashboard, Product Averages, and Supermarket history
  const completedLists = useMemo(
    () => lists.filter((l) => l.status === 'completed'),
    [lists],
  );

  const completedItems = useMemo(() => {
    const completedIds = new Set(completedLists.map((l) => l.id));
    return allItems.filter((i) => completedIds.has(i.listId));
  }, [allItems, completedLists]);

  const effectiveCatalogItems = useMemo(() => {
    if (!activeHouseholdId) return catalogItems;
    const localPackMap = readLocalPackQuantities(activeHouseholdId);
    const localWeightMap = readLocalWeightKgMap(activeHouseholdId);
    return catalogItems.map((item) => {
      if (item.defaultUnit === 'pct') {
        const mergedPack = item.packQuantity ?? localPackMap[item.id];
        if (mergedPack && mergedPack >= 1) {
          return { ...item, packQuantity: mergedPack };
        }
      }
      if (item.defaultUnit === 'kg') {
        const mergedWeight = item.weightKg ?? localWeightMap[item.id];
        if (mergedWeight && mergedWeight > 0) {
          return { ...item, weightKg: mergedWeight };
        }
      }
      return item;
    });
  }, [catalogItems, activeHouseholdId, packQtyVersion]);

  const knownProductSuggestions = useMemo(() => {
    const map = new Map<string, string>();
    effectiveCatalogItems.forEach((c) => {
      if (!map.has(c.normalizedKey)) map.set(c.normalizedKey, c.description);
    });
    allItems.forEach((i) => {
      if (!map.has(i.normalizedKey)) map.set(i.normalizedKey, i.description);
    });
    return Array.from(map.values()).slice(0, 100);
  }, [effectiveCatalogItems, allItems]);

  const categoryOptions = useMemo(() => {
    const map = new Map<string, string>();
    const baseList =
      categories.length > 0 ? categories.map((c) => c.name) : ITEM_CATEGORIES;
    baseList.forEach((name) => {
      const clean = name.trim();
      if (!clean) return;
      const norm = normalizeCategoryName(clean);
      if (!map.has(norm)) map.set(norm, clean);
    });
    catalogItems.forEach((item) => {
      const clean = (item.category || '').trim();
      if (!clean) return;
      const norm = normalizeCategoryName(clean);
      if (!map.has(norm)) map.set(norm, clean);
    });
    return Array.from(map.values()).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  }, [categories, catalogItems]);

  const isOwner = Boolean(household && uid && household.ownerId === uid);

  const voiceAverageLookup = useMemo(
    () => buildProductAverageLookup(completedItems, completedLists, effectiveCatalogItems),
    [completedItems, completedLists, effectiveCatalogItems],
  );

  // Sync queued Google Home / Alexa webhook commands into the active editable list
  // Uses non-destructive peek -> Firestore write -> ack so items are never lost if saving fails.
  const syncVoiceQueue = useCallback(async (): Promise<number> => {
    if (!household?.voiceWebhookKey || !activeHouseholdId || !uid || !profile) return 0;
    if (syncingVoiceRef.current) return 0;
    syncingVoiceRef.current = true;
    setVoiceSyncing(true);

    const token = household.voiceWebhookKey;
    const prodOrigin = 'https://meu-mercado-app-five.vercel.app';
    const currentOrigin = typeof window !== 'undefined' ? window.location.origin : '';
    const originsToCheck =
      currentOrigin && currentOrigin !== prodOrigin ? ['', prodOrigin] : [''];

    let totalAdded = 0;
    const mergedEvents = new Map<string, VoiceWebhookEvent>();
    const pendingByOrigin: Array<{
      origin: string;
      entryIds: string[];
      usedLegacyConsume: boolean;
      items: Array<{ description: string; quantity: number; unit: ItemUnit; unitPrice: number }>;
    }> = [];

    try {
      for (const origin of originsToCheck) {
        let entries: Array<{
          id: string;
          items: Array<{ description: string; quantity: number; unit: ItemUnit; unitPrice: number }>;
        }> = [];
        let usedLegacyConsume = false;

        try {
          const peekRes = await fetch(`${origin}/api/integrations/voice-queue/peek`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token }),
          });
          if (peekRes.ok) {
            const data = (await peekRes.json()) as {
              entries?: Array<{
                id: string;
                items: Array<{ description: string; quantity: number; unit: ItemUnit; unitPrice: number }>;
              }>;
              recentEvents?: VoiceWebhookEvent[];
            };
            entries = data.entries || [];
            for (const evt of data.recentEvents || []) {
              if (evt?.id) mergedEvents.set(evt.id, evt);
            }
          } else if (peekRes.status === 404) {
            // Backwards compatibility with older backend deployments that only expose /consume
            const consumeRes = await fetch(`${origin}/api/integrations/voice-queue/consume`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ token }),
            });
            if (consumeRes.ok) {
              usedLegacyConsume = true;
              const data = (await consumeRes.json()) as {
                entries?: Array<{
                  id: string;
                  items: Array<{ description: string; quantity: number; unit: ItemUnit; unitPrice: number }>;
                }>;
              };
              entries = data.entries || [];
            }
          }
        } catch {
          continue;
        }

        const flatItems = entries.flatMap((e) => e.items || []);
        if (flatItems.length > 0) {
          pendingByOrigin.push({
            origin,
            entryIds: entries.map((e) => e.id).filter(Boolean),
            usedLegacyConsume,
            items: flatItems,
          });
        }
      }

      const allFlatItems = pendingByOrigin.flatMap((p) => p.items);
      if (allFlatItems.length > 0) {
        const resolved = resolveVoiceItemsWithCatalog(
          allFlatItems,
          effectiveCatalogItems,
          voiceAverageLookup,
        );
        if (resolved.length > 0) {
          const mappedItems = resolved.map((r) => ({
            description: r.description,
            ean: r.ean,
            quantity: r.quantity,
            unit: r.unit,
            unitPrice: r.unitPrice,
            photoThumb: r.photoThumb,
          }));

          if (activeEditableList) {
            const existingForTarget = allItems.filter((i) => i.listId === activeEditableList.id);
            totalAdded = await addManyItemsToActiveList(
              activeHouseholdId,
              activeEditableList,
              uid,
              `${profile.displayName} (Voz)`,
              mappedItems,
              existingForTarget,
              effectiveCatalogItems,
            );
          } else {
            const newListId = await createShoppingListWithItems(
              activeHouseholdId,
              uid,
              `${profile.displayName} (Voz)`,
              {
                title: 'Lista por Voz',
                supermarket: UNDEFINED_SUPERMARKET_LABEL,
                purchaseDate: todayISO(),
                source: 'voice',
                status: 'active',
              },
              mappedItems.map((m) => ({ ...m, tempId: generateSafeId('vitem') })),
              effectiveCatalogItems,
            );
            setSelectedListId(newListId);
            totalAdded = mappedItems.length;
          }

          for (const batch of pendingByOrigin) {
            if (batch.usedLegacyConsume || batch.entryIds.length === 0) continue;
            try {
              const ackRes = await fetch(`${batch.origin}/api/integrations/voice-queue/ack`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  token,
                  entryIds: batch.entryIds,
                }),
              });
              if (ackRes.ok) {
                const ackData = (await ackRes.json()) as { recentEvents?: VoiceWebhookEvent[] };
                for (const evt of ackData.recentEvents || []) {
                  if (evt?.id) mergedEvents.set(evt.id, evt);
                }
              }
            } catch {
              // Non-fatal: items are already persisted in Firestore
            }
          }
        }
      }

      if (mergedEvents.size > 0) {
        const sortedEvents = Array.from(mergedEvents.values()).sort((a, b) =>
          (b.receivedAt || '').localeCompare(a.receivedAt || ''),
        );
        setVoiceWebhookEvents(sortedEvents.slice(0, 15));
      }

      if (totalAdded > 0) {
        showToast(
          activeEditableList
            ? `${totalAdded} item(ns) recebidos por comando de voz.`
            : `Nova "Lista por Voz" criada com ${totalAdded} item(ns).`,
        );
      }
      return totalAdded;
    } catch (err) {
      console.error('Voice queue sync failed:', err);
      return totalAdded;
    } finally {
      syncingVoiceRef.current = false;
      setVoiceSyncing(false);
    }
  }, [
    household?.voiceWebhookKey,
    activeHouseholdId,
    uid,
    profile,
    activeEditableList,
    allItems,
    effectiveCatalogItems,
    voiceAverageLookup,
    showToast,
  ]);

  // Automatically sync voice webhook queue on load, on focus/visibility return, and every 10s while visible
  useEffect(() => {
    if (!household?.voiceWebhookKey || !activeHouseholdId || !uid || !profile || loadingData) return;

    void syncVoiceQueue();

    const onFocus = () => {
      void syncVoiceQueue();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void syncVoiceQueue();
      }
    };

    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    const intervalId = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void syncVoiceQueue();
      }
    }, 10000);

    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
      window.clearInterval(intervalId);
    };
  }, [household?.voiceWebhookKey, activeHouseholdId, uid, profile, loadingData, syncVoiceQueue]);

  const handleGoogleSignIn = async () => {
    setSigningIn(true);
    setAuthError(null);
    setSuggestRedirectLogin(false);
    try {
      if (user) {
        await bootstrapProfile(user);
      } else {
        await signInWithPopup(auth, googleProvider);
      }
    } catch (err) {
      console.error('Sign-in error:', err);
      const formatted = formatFirebaseAuthError(err);
      setAuthError(formatted.message);
      setSuggestRedirectLogin(formatted.suggestRedirect);
    } finally {
      setSigningIn(false);
    }
  };

  const handleGoogleRedirectSignIn = async () => {
    setSigningIn(true);
    setAuthError(null);
    try {
      await signInWithRedirect(auth, googleProvider);
    } catch (err) {
      console.error('Redirect sign-in start error:', err);
      const formatted = formatFirebaseAuthError(err);
      setAuthError(formatted.message);
      setSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    await signOut(auth);
  };

  // Loading auth or bootstrapping user profile
  if (!authReady || (user && !profile && loadingData && !authError)) {
    return (
      <div className="relative min-h-screen flex items-center justify-center">
        <MarketBackdrop />
        <Loader2 className="relative z-10 w-6 h-6 text-emerald-600 animate-spin" />
      </div>
    );
  }

  // Signed-out login screen
  if (!user || !profile) {
    return (
      <div className="relative min-h-screen flex flex-col">
        <MarketBackdrop />
        <header className="relative z-10 w-full max-w-6xl mx-auto px-6 py-5 flex items-center justify-between gap-8">
          <div className="flex items-center gap-2.5 whitespace-nowrap shrink-0">
            <span className="w-8 h-8 rounded-xl bg-emerald-600 text-white flex items-center justify-center">
              <ShoppingBasket className="w-4 h-4" />
            </span>
            <span className="text-lg font-bold tracking-tight text-slate-900">
              Meu App Mercado
            </span>
            <button
              type="button"
              onClick={() => setVersionNotesOpen(true)}
              title="Ver notas da versão"
              className="rounded-md bg-emerald-50 border border-emerald-200/80 px-1.5 py-0.5 text-[11px] font-mono font-semibold tabular-nums text-emerald-700 hover:bg-emerald-100 transition-colors"
            >
              v{APP_VERSION}
            </button>
          </div>
          <PWAInstallButton compact />
        </header>

        <main className="relative z-10 flex-1 w-full max-w-6xl mx-auto px-6 py-10 lg:py-16 grid grid-cols-1 lg:grid-cols-12 gap-10 items-center">
          <div className="lg:col-span-7 space-y-6">
            <h1
              className="text-3xl sm:text-5xl font-bold text-slate-900 tracking-tight leading-[1.12]"
              style={{ textWrap: 'balance' }}
            >
              Controle simples de gastos e listas de mercado para toda a família.
            </h1>
            <p className="text-base text-slate-600 max-w-xl leading-relaxed">
              Calcule o total da compra automaticamente por supermercado, importe cupons fiscais em XML ou PDF, compare variações de preço nas últimas compras e atualize a mesma lista em tempo real no Android e na Web.
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 max-w-xl">
              <div className="border-t border-slate-200 pt-3">
                <div className="text-sm font-semibold text-slate-900">
                  Cupom XML, PDF e inclusão manual
                </div>
                <p className="text-xs text-slate-600 mt-1">
                  Importe notas NFC-e/PDF automaticamente ou adicione itens com miniatura de foto.
                </p>
              </div>
              <div className="border-t border-slate-200 pt-3">
                <div className="text-sm font-semibold text-slate-900">
                  Comparativo das últimas 4+ compras
                </div>
                <p className="text-xs text-slate-600 mt-1">
                  Identificação automática de produtos iguais com variação de preço entre mercados.
                </p>
              </div>
              <div className="border-t border-slate-200 pt-3">
                <div className="text-sm font-semibold text-slate-900">
                  Sincronização familiar em tempo real
                </div>
                <p className="text-xs text-slate-600 mt-1">
                  Compartilhe um código com familiares para marcarem itens juntos no corredor.
                </p>
              </div>
              <div className="border-t border-slate-200 pt-3">
                <div className="text-sm font-semibold text-slate-900">
                  Voz, Google Home e Alexa
                </div>
                <p className="text-xs text-slate-600 mt-1">
                  Dite produtos pelo microfone ou conecte rotinas da Alexa e Google Assistente.
                </p>
              </div>
            </div>
          </div>

          <div className="lg:col-span-5">
            <div className="rounded-2xl bg-white border border-slate-200 p-7 sm:p-8 space-y-5">
              <div>
                <h2 className="text-xl font-bold text-slate-900">
                  Entrar no Meu App Mercado
                </h2>
                <p className="text-sm text-slate-500 mt-1">
                  Use sua conta Google para sincronizar suas listas entre o celular Android e o computador.
                </p>
              </div>

              {pendingInviteCode && (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-800">
                  Convite familiar detectado: <strong className="font-mono">{pendingInviteCode}</strong>. Entre abaixo para aceitar.
                </div>
              )}

              <button
                type="button"
                disabled={signingIn}
                onClick={handleGoogleSignIn}
                className="w-full min-h-[48px] inline-flex items-center justify-center gap-3 rounded-xl bg-emerald-600 px-5 py-3 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60 transition-colors"
              >
                {signingIn ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <svg className="w-4 h-4" viewBox="0 0 24 24" aria-hidden="true">
                    <path
                      fill="currentColor"
                      d="M21.35 11.1h-9.18v2.98h5.27c-.23 1.49-1.71 4.38-5.27 4.38-3.17 0-5.76-2.63-5.76-5.86s2.59-5.86 5.76-5.86c1.81 0 3.02.77 3.71 1.43l2.53-2.44C16.78 4.21 14.68 3.3 12.17 3.3 7.1 3.3 3 7.4 3 12.47s4.1 9.17 9.17 9.17c5.29 0 8.8-3.72 8.8-8.95 0-.6-.06-1.06-.15-1.59Z"
                    />
                  </svg>
                )}
                <span>
                  {signingIn
                    ? 'Conectando...'
                    : user
                      ? 'Tentar carregar novamente'
                      : 'Continuar com Google'}
                </span>
              </button>

              {authError && (
                <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700 space-y-2 break-words">
                  <p>{authError}</p>
                  <div className="flex flex-wrap items-center gap-2">
                    {suggestRedirectLogin && !user && (
                      <button
                        type="button"
                        disabled={signingIn}
                        onClick={handleGoogleRedirectSignIn}
                        className="inline-flex items-center justify-center rounded-lg border border-red-300 bg-white px-3 py-1.5 text-xs font-semibold text-red-800 hover:bg-red-100 disabled:opacity-60 transition-colors"
                      >
                        Entrar na mesma aba (sem pop-up)
                      </button>
                    )}
                    {user && (
                      <button
                        type="button"
                        onClick={handleSignOut}
                        className="inline-flex items-center justify-center rounded-lg border border-red-300 bg-white px-3 py-1.5 text-xs font-semibold text-red-800 hover:bg-red-100 transition-colors"
                      >
                        Sair desta conta ({user.email || 'Google'})
                      </button>
                    )}
                  </div>
                </div>
              )}

              <p className="text-[11px] text-slate-400 leading-relaxed">
                Seus dados e histórico de compras ficam protegidos na sua conta familiar e sincronizados em tempo real.
              </p>
            </div>
          </div>
        </main>

        <footer className="relative z-10 w-full max-w-6xl mx-auto px-6 py-4 flex items-center justify-between text-xs text-slate-500">
          <span>Meu App Mercado</span>
          <button
            type="button"
            onClick={() => setVersionNotesOpen(true)}
            className="font-mono tabular-nums text-slate-500 hover:text-emerald-700 underline underline-offset-4 transition-colors"
          >
            Versão {APP_VERSION} · Notas da versão
          </button>
        </footer>

        <VersionNotesModal
          open={versionNotesOpen}
          onClose={() => setVersionNotesOpen(false)}
        />
        <OfflineIndicator />
      </div>
    );
  }

  const navItems: Array<{ id: AppTab; label: string; shortLabel: string; icon: React.ReactNode }> = [
    { id: 'lists', label: 'Listas de Compras', shortLabel: 'Compras', icon: <ShoppingBasket className="w-5 h-5" /> },
    { id: 'catalog', label: 'Cadastro de Itens', shortLabel: 'Itens', icon: <Package className="w-5 h-5" /> },
    { id: 'categories', label: 'Categorias', shortLabel: 'Categorias', icon: <Tag className="w-5 h-5" /> },
    { id: 'supermarkets', label: 'Supermercados', shortLabel: 'Mercados', icon: <Store className="w-5 h-5" /> },
    { id: 'dashboard', label: 'Dashboard', shortLabel: 'Dashboard', icon: <BarChart3 className="w-5 h-5" /> },
    { id: 'averages', label: 'Valor médio produtos', shortLabel: 'Médias', icon: <Calculator className="w-5 h-5" /> },
    { id: 'voice', label: 'Voz & Assistentes', shortLabel: 'Voz', icon: <Mic className="w-5 h-5" /> },
    { id: 'family', label: 'Família & App', shortLabel: 'Família', icon: <Users className="w-5 h-5" /> },
  ];

  const mobileNavItems: Array<{
    id: AppTab;
    matchTabs: AppTab[];
    shortLabel: string;
    icon: React.ReactNode;
  }> = [
    { id: 'lists', matchTabs: ['lists'], shortLabel: 'Compras', icon: <ShoppingBasket className="w-5 h-5" /> },
    { id: 'catalog', matchTabs: ['catalog', 'categories', 'supermarkets'], shortLabel: 'Cadastros', icon: <Package className="w-5 h-5" /> },
    { id: 'dashboard', matchTabs: ['dashboard', 'averages'], shortLabel: 'Dashboard', icon: <BarChart3 className="w-5 h-5" /> },
    { id: 'voice', matchTabs: ['voice'], shortLabel: 'Voz', icon: <Mic className="w-5 h-5" /> },
    { id: 'family', matchTabs: ['family'], shortLabel: 'Família', icon: <Users className="w-5 h-5" /> },
  ];

  const handleCreateCategory = async (
    input: { name: string; description?: string },
    options?: { returnExistingIfDuplicate?: boolean },
  ): Promise<ProductCategory> => {
    if (!activeHouseholdId || !uid) {
      throw new Error('Espaço familiar indisponível.');
    }
    const saveLocal = () => {
      const cleanName = input.name.trim().slice(0, 60);
      if (!cleanName) throw new Error('Informe o nome da categoria.');
      const norm = normalizeCategoryName(cleanName);
      const existing = categories.find((c) => c.normalizedName === norm);
      if (existing) {
        if (options?.returnExistingIfDuplicate) return existing;
        throw new Error(`A categoria "${existing.name}" já está cadastrada.`);
      }
      const next: ProductCategory = {
        id: generateSafeId('ctg'),
        householdId: activeHouseholdId,
        name: cleanName,
        normalizedName: norm,
        description: (input.description || '').trim().slice(0, 160),
        createdBy: uid,
      };
      const updated = [...categories, next].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
      setCategories(updated);
      writeLocalCategories(activeHouseholdId, updated);
      return next;
    };

    if (categoriesPermissionBlocked) {
      const created = saveLocal();
      showToast(`Categoria "${created.name}" cadastrada.`);
      return created;
    }

    try {
      const created = await createCategory(activeHouseholdId, uid, input, categories, options);
      showToast(`Categoria "${created.name}" cadastrada.`);
      return created;
    } catch (err) {
      if (isPermissionDeniedError(err)) {
        setCategoriesPermissionBlocked(true);
        const created = saveLocal();
        showToast(`Categoria "${created.name}" salva neste aparelho.`);
        return created;
      }
      throw err;
    }
  };

  const handleUpdateCategory = async (
    category: ProductCategory,
    updates: { name: string; description: string },
  ): Promise<number> => {
    if (!activeHouseholdId) return 0;

    const saveLocal = async () => {
      const cleanName = updates.name.trim().slice(0, 60);
      if (!cleanName) throw new Error('Informe o nome da categoria.');
      const norm = normalizeCategoryName(cleanName);
      const dup = categories.find((c) => c.id !== category.id && c.normalizedName === norm);
      if (dup) throw new Error(`Já existe outra categoria chamada "${dup.name}".`);

      const updatedList = categories
        .map((c) =>
          c.id === category.id
            ? { ...c, name: cleanName, normalizedName: norm, description: updates.description.trim().slice(0, 160) }
            : c,
        )
        .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
      setCategories(updatedList);
      writeLocalCategories(activeHouseholdId, updatedList);

      let syncedItems = 0;
      if (cleanName !== category.name) {
        const affected = catalogItems.filter(
          (item) => item.category && normalizeCategoryName(item.category) === category.normalizedName,
        );
        for (const item of affected) {
          await updateCatalogItem(activeHouseholdId, item, {
            description: item.description,
            ean: item.ean,
            brand: item.brand,
            category: cleanName,
            defaultUnit: item.defaultUnit,
            lastUnitPrice: item.lastUnitPrice,
            photoThumb: item.photoThumb,
          });
          syncedItems += 1;
        }
      }
      return syncedItems;
    };

    if (categoriesPermissionBlocked) {
      const synced = await saveLocal();
      showToast(
        synced > 0
          ? `Categoria atualizada e aplicada em ${synced} item(ns).`
          : 'Categoria atualizada.',
      );
      return synced;
    }

    try {
      const synced = await updateCategory(
        activeHouseholdId,
        category,
        updates,
        categories,
        catalogItems,
      );
      showToast(
        synced > 0
          ? `Categoria atualizada e aplicada em ${synced} item(ns).`
          : 'Categoria atualizada.',
      );
      return synced;
    } catch (err) {
      if (isPermissionDeniedError(err)) {
        setCategoriesPermissionBlocked(true);
        const synced = await saveLocal();
        showToast(
          synced > 0
            ? `Categoria atualizada e aplicada em ${synced} item(ns).`
            : 'Categoria atualizada.',
        );
        return synced;
      }
      throw err;
    }
  };

  const handleDeleteCategory = async (category: ProductCategory): Promise<number> => {
    if (!activeHouseholdId) return 0;

    const deleteLocal = async () => {
      const next = categories.filter((c) => c.id !== category.id);
      setCategories(next);
      writeLocalCategories(activeHouseholdId, next);
      let cleared = 0;
      const affected = catalogItems.filter(
        (item) => item.category && normalizeCategoryName(item.category) === category.normalizedName,
      );
      for (const item of affected) {
        await updateCatalogItem(activeHouseholdId, item, {
          description: item.description,
          ean: item.ean,
          brand: item.brand,
          category: '',
          defaultUnit: item.defaultUnit,
          lastUnitPrice: item.lastUnitPrice,
          photoThumb: item.photoThumb,
        });
        cleared += 1;
      }
      return cleared;
    };

    if (categoriesPermissionBlocked) {
      const cleared = await deleteLocal();
      showToast(
        cleared > 0
          ? `Categoria removida e desvinculada de ${cleared} item(ns).`
          : 'Categoria removida.',
      );
      return cleared;
    }

    try {
      const cleared = await deleteCategory(activeHouseholdId, category, catalogItems);
      showToast(
        cleared > 0
          ? `Categoria removida e desvinculada de ${cleared} item(ns).`
          : 'Categoria removida.',
      );
      return cleared;
    } catch (err) {
      if (isPermissionDeniedError(err)) {
        setCategoriesPermissionBlocked(true);
        const cleared = await deleteLocal();
        showToast(
          cleared > 0
            ? `Categoria removida e desvinculada de ${cleared} item(ns).`
            : 'Categoria removida.',
        );
        return cleared;
      }
      throw err;
    }
  };

  const handleSeedDefaultCategories = async (): Promise<number> => {
    if (!activeHouseholdId || !uid) return 0;
    const seedLocal = () => {
      const seen = new Set(categories.map((c) => c.normalizedName));
      const added: ProductCategory[] = [];
      for (const name of ITEM_CATEGORIES) {
        const norm = normalizeCategoryName(name);
        if (seen.has(norm)) continue;
        seen.add(norm);
        added.push({
          id: generateSafeId('ctg'),
          householdId: activeHouseholdId,
          name,
          normalizedName: norm,
          description: '',
          createdBy: uid,
        });
      }
      if (added.length > 0) {
        const next = [...categories, ...added].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
        setCategories(next);
        writeLocalCategories(activeHouseholdId, next);
      }
      return added.length;
    };

    if (categoriesPermissionBlocked) {
      const added = seedLocal();
      showToast(
        added > 0
          ? `${added} categorias padrão carregadas.`
          : 'Todas as categorias padrão já estão cadastradas.',
      );
      return added;
    }

    try {
      const added = await seedDefaultCategories(activeHouseholdId, uid, categories);
      showToast(
        added > 0
          ? `${added} categorias padrão carregadas.`
          : 'Todas as categorias padrão já estão cadastradas.',
      );
      return added;
    } catch (err) {
      if (isPermissionDeniedError(err)) {
        setCategoriesPermissionBlocked(true);
        const added = seedLocal();
        showToast(`${added} categorias padrão carregadas neste aparelho.`);
        return added;
      }
      throw err;
    }
  };

  const handleSyncCategoriesFromCatalog = async (): Promise<number> => {
    if (!activeHouseholdId || !uid) return 0;
    const syncLocal = () => {
      const seen = new Set(categories.map((c) => c.normalizedName));
      const added: ProductCategory[] = [];
      for (const item of catalogItems) {
        const clean = (item.category || '').trim().slice(0, 60);
        if (!clean) continue;
        const norm = normalizeCategoryName(clean);
        if (seen.has(norm)) continue;
        seen.add(norm);
        added.push({
          id: generateSafeId('ctg'),
          householdId: activeHouseholdId,
          name: clean,
          normalizedName: norm,
          description: '',
          createdBy: uid,
        });
      }
      if (added.length > 0) {
        const next = [...categories, ...added].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
        setCategories(next);
        writeLocalCategories(activeHouseholdId, next);
      }
      return added.length;
    };

    if (categoriesPermissionBlocked) {
      const added = syncLocal();
      showToast(
        added > 0
          ? `${added} categoria(s) importada(s) dos itens.`
          : 'Todas as categorias dos itens já estão cadastradas.',
      );
      return added;
    }

    try {
      const added = await syncCategoriesFromCatalog(
        activeHouseholdId,
        uid,
        categories,
        catalogItems,
      );
      showToast(
        added > 0
          ? `${added} categoria(s) importada(s) dos itens.`
          : 'Todas as categorias dos itens já estão cadastradas.',
      );
      return added;
    } catch (err) {
      if (isPermissionDeniedError(err)) {
        setCategoriesPermissionBlocked(true);
        const added = syncLocal();
        showToast(`${added} categoria(s) importada(s) dos itens.`);
        return added;
      }
      throw err;
    }
  };

  const handleSaveReceipt = async (payload: {
    title: string;
    supermarket: string;
    supermarketMeta?: ParsedSupermarketMeta;
    purchaseDate: string;
    source: ListSource;
    status: ListStatus;
    items: DraftReceiptItem[];
  }) => {
    if (!activeHouseholdId || !uid) return;

    await upsertSupermarketFromReceipt(
      activeHouseholdId,
      uid,
      supermarkets,
      payload.supermarketMeta ?? { name: payload.supermarket },
    );

    const newId = await createShoppingListWithItems(
      activeHouseholdId,
      uid,
      profile.displayName,
      {
        title: payload.title,
        supermarket: payload.supermarket,
        purchaseDate: payload.purchaseDate,
        source: payload.source,
        status: payload.status,
      },
      payload.items,
      catalogItems,
    );

    // Resolve manufacturers (and Cosmos photos when missing) automatically by EAN for items in the receipt
    const existingBrandByEan = new Map<string, string>();
    const existingPhotoByEan = new Map<string, string>();
    catalogItems.forEach((c) => {
      if (c.ean && c.brand.trim()) existingBrandByEan.set(c.ean, c.brand.trim());
      if (c.ean && c.photoThumb) existingPhotoByEan.set(c.ean, c.photoThumb);
    });
    const descByEan = new Map<string, string>();
    payload.items.forEach((i) => {
      const code = normalizeEan(i.ean);
      if (/^\d{8,14}$/.test(code) && !descByEan.has(code)) {
        if (!existingBrandByEan.has(code) || !existingPhotoByEan.has(code)) {
          descByEan.set(code, i.description);
        }
      }
    });
    const eanEntriesToLookup = Array.from(descByEan.entries()).slice(0, 20);

    const resolvedBrands = new Map<string, string>();
    const resolvedPhotos = new Map<string, string>();
    if (eanEntriesToLookup.length > 0) {
      const lookupTask = (async () => {
        const CONCURRENCY = 4;
        for (let i = 0; i < eanEntriesToLookup.length; i += CONCURRENCY) {
          const slice = eanEntriesToLookup.slice(i, i + CONCURRENCY);
          await Promise.all(
            slice.map(async ([code, desc]) => {
              const res = await lookupManufacturerByEan(code, desc);
              if (res.brand) resolvedBrands.set(code, res.brand);
              if (res.photoUrl) resolvedPhotos.set(code, res.photoUrl);
            }),
          );
        }
      })();
      await Promise.race([
        lookupTask,
        new Promise<void>((resolve) => window.setTimeout(resolve, 3200)),
      ]);
    }

    await upsertCatalogItemsFromEntries(
      activeHouseholdId,
      uid,
      catalogItems,
      payload.items.map((i) => {
        const cleanCode = normalizeEan(i.ean);
        return {
          description: i.description,
          ean: i.ean,
          brand: cleanCode ? resolvedBrands.get(cleanCode) || '' : '',
          unit: i.unit,
          unitPrice: i.unitPrice,
          photoThumb: i.photoThumb || (cleanCode ? resolvedPhotos.get(cleanCode) || '' : ''),
        };
      }),
    );

    setSelectedListId(newId);
    setActiveTab('lists');
    showToast(`Cupom de ${payload.supermarket} importado com ${payload.items.length} itens.`);
  };

  const handleLoadDemo = async () => {
    if (!activeHouseholdId || !uid) return;
    await loadSampleFourPurchases(
      activeHouseholdId,
      uid,
      profile.displayName,
      catalogItems,
      supermarkets,
    );
    showToast('4 compras de exemplo, itens e supermercados adicionados.');
  };

  return (
    <div className="relative min-h-screen text-slate-900 flex flex-col lg:flex-row">
      <MarketBackdrop />

      {/* Desktop Sidebar (240px) */}
      <aside className="hidden lg:flex lg:flex-col lg:w-60 lg:fixed lg:inset-y-0 bg-white/78 backdrop-blur-md border-r border-slate-200/80 z-30">
        <div className="h-16 px-5 flex items-center gap-2.5 border-b border-slate-100">
          <span className="w-8 h-8 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0">
            <ShoppingBasket className="w-4 h-4" />
          </span>
          <span className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap">
            Meu App Mercado
          </span>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1">
          {navItems.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`w-full min-h-[44px] flex items-center gap-3 px-3.5 rounded-xl text-sm font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-emerald-50 text-emerald-800'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                <span className={active ? 'text-emerald-600' : 'text-slate-400'}>
                  {item.icon}
                </span>
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-100 space-y-3">
          <PWAInstallButton />
          <div className="flex items-center justify-between gap-2 pt-1">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-slate-900 truncate">
                {profile.displayName}
              </div>
              <div className="text-[11px] text-slate-500 truncate">
                {household?.name || 'Minha Casa'}
              </div>
            </div>
            <button
              type="button"
              onClick={handleSignOut}
              title="Sair"
              aria-label="Sair da conta"
              className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-800 hover:bg-slate-100 shrink-0"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
          <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-500">
            <span className="font-mono tabular-nums">Versão {APP_VERSION}</span>
            <button
              type="button"
              onClick={() => setVersionNotesOpen(true)}
              className="text-slate-500 hover:text-emerald-700 underline underline-offset-2 transition-colors whitespace-nowrap"
            >
              Notas da versão
            </button>
          </div>
        </div>
      </aside>

      {/* Main Column */}
      <div className="relative z-10 flex-1 lg:pl-60 flex flex-col min-w-0">
        {/* Top Bar (56px mobile / 64px desktop) */}
        <header className="sticky top-0 z-20 h-14 lg:h-16 bg-white/78 backdrop-blur-md border-b border-slate-200/80 px-3 sm:px-6 flex items-center justify-between gap-2 sm:gap-4">
          <div className="flex items-center gap-2 sm:gap-2.5 min-w-0">
            <span className="lg:hidden w-7 h-7 rounded-lg bg-emerald-600 text-white flex items-center justify-center shrink-0">
              <ShoppingBasket className="w-4 h-4" />
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 min-w-0">
                <h1 className="text-sm sm:text-base font-bold text-slate-900 truncate">
                  <span className="lg:hidden">Meu App Mercado</span>
                  <span className="hidden lg:inline">
                    {navItems.find((n) => n.id === activeTab)?.label}
                  </span>
                </h1>
                <button
                  type="button"
                  onClick={() => setVersionNotesOpen(true)}
                  title="Ver notas da versão"
                  aria-label={`Versão ${APP_VERSION} — ver notas da versão`}
                  className="lg:hidden shrink-0 rounded-md bg-emerald-50 border border-emerald-200/80 px-1.5 py-0.5 text-[10px] font-mono font-semibold tabular-nums text-emerald-700 hover:bg-emerald-100 transition-colors"
                >
                  v{APP_VERSION}
                </button>
              </div>
              <p className="hidden sm:block text-[11px] text-slate-500 truncate">
                {household?.name || 'Minha Casa'} · {members.length}{' '}
                {members.length === 1 ? 'membro' : 'membros'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setImportModalOpen(true)}
              className="min-h-[38px] sm:min-h-[40px] inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-2.5 sm:px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700 transition-colors whitespace-nowrap"
            >
              <FileUp className="w-4 h-4" />
              <span className="hidden sm:inline">Importar XML/PDF</span>
              <span className="sm:hidden">XML/PDF</span>
            </button>
            <button
              type="button"
              onClick={handleSignOut}
              aria-label="Sair"
              className="lg:hidden min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </header>

        {/* Main Viewport */}
        <main className="flex-1 w-full max-w-6xl mx-auto px-4 sm:px-6 py-5 sm:py-7 pb-24 lg:pb-10">
          {activeTab === 'lists' && (
            <ShoppingListView
              lists={lists}
              selectedListId={selectedList?.id ?? null}
              onSelectList={setSelectedListId}
              items={selectedListItems}
              allItems={allItems}
              catalogItems={effectiveCatalogItems}
              categoryOptions={categoryOptions}
              registeredSupermarkets={supermarkets}
              loadingItems={loadingData}
              knownProductSuggestions={knownProductSuggestions}
              autoOpenVoice={autoOpenVoice}
              onAutoVoiceHandled={() => {
                setAutoOpenVoice(false);
                if (typeof window !== 'undefined' && window.location.search.includes('voice=')) {
                  window.history.replaceState({}, '', '/');
                }
              }}
              onCreateCategory={(name) =>
                handleCreateCategory({ name }, { returnExistingIfDuplicate: true })
              }
              onCreateList={async (input) => {
                if (!activeHouseholdId || !uid) return;
                const id = await createShoppingList(activeHouseholdId, uid, input);
                if (!isUndefinedSupermarket(input.supermarket)) {
                  await upsertSupermarketFromReceipt(activeHouseholdId, uid, supermarkets, {
                    name: input.supermarket,
                  });
                }
                setSelectedListId(id);
                showToast(`Lista "${input.title}" criada.`);
              }}
              onUpdateListDetails={async (listId, input) => {
                if (!activeHouseholdId || !uid) return;
                await updateShoppingListDetails(activeHouseholdId, listId, input);
                if (!isUndefinedSupermarket(input.supermarket)) {
                  await upsertSupermarketFromReceipt(activeHouseholdId, uid, supermarkets, {
                    name: input.supermarket,
                  });
                }
                showToast('Detalhes da lista atualizados.');
              }}
              onFinalizeList={async (listId, finalMeta) => {
                if (!activeHouseholdId || !uid) return;
                await finalizeShoppingList(
                  activeHouseholdId,
                  listId,
                  selectedListItems,
                  finalMeta,
                );
                const effectiveMarket = finalMeta?.supermarket || selectedList?.supermarket || '';
                if (!isUndefinedSupermarket(effectiveMarket)) {
                  await upsertSupermarketFromReceipt(activeHouseholdId, uid, supermarkets, {
                    name: effectiveMarket,
                  });
                }
                await upsertCatalogItemsFromEntries(
                  activeHouseholdId,
                  uid,
                  effectiveCatalogItems,
                  selectedListItems.map((i) => ({
                    description: i.description,
                    ean: i.ean,
                    unit: i.unit,
                    unitPrice: i.unitPrice,
                    photoThumb: i.photoThumb,
                  })),
                );
                showToast('Compra efetivada e registrada no Dashboard e nas médias!');
              }}
              onReconcileWithReceipt={async (list, payload) => {
                if (!activeHouseholdId || !uid) return;
                await reconcileAndFinalizeShoppingList(
                  activeHouseholdId,
                  list,
                  uid,
                  profile.displayName,
                  {
                    title: payload.title,
                    supermarket: payload.supermarket,
                    purchaseDate: payload.purchaseDate,
                    items: payload.items,
                  },
                  selectedListItems,
                  effectiveCatalogItems,
                );
                if (!isUndefinedSupermarket(payload.supermarket)) {
                  await upsertSupermarketFromReceipt(
                    activeHouseholdId,
                    uid,
                    supermarkets,
                    payload.supermarketMeta ?? { name: payload.supermarket },
                  );
                }
                await upsertCatalogItemsFromEntries(
                  activeHouseholdId,
                  uid,
                  effectiveCatalogItems,
                  payload.items.map((i) => ({
                    description: i.description,
                    ean: i.ean,
                    unit: i.unit,
                    unitPrice: i.unitPrice,
                    photoThumb: i.photoThumb,
                  })),
                );
                showToast(
                  `Compra conferida e efetivada em ${payload.supermarket} com ${payload.items.length} itens!`,
                );
              }}
              onDeleteList={async (listId) => {
                if (!activeHouseholdId) return;
                await deleteShoppingListAndItems(activeHouseholdId, listId);
                showToast('Lista excluída.');
              }}
              onAddItem={async (input) => {
                if (!activeHouseholdId || !uid || !selectedList) return;
                await addItemToActiveList(
                  activeHouseholdId,
                  selectedList,
                  uid,
                  profile.displayName,
                  input,
                  selectedListItems,
                  effectiveCatalogItems,
                );
                if (input.saveToCatalog === false) {
                  return;
                }
                const cleanEan = normalizeEan(input.ean);
                let resolvedBrand = (input.brand || '').trim();
                if (!resolvedBrand && /^\d{8,14}$/.test(cleanEan)) {
                  const existingCat = effectiveCatalogItems.find((c) => c.ean === cleanEan);
                  if (!existingCat?.brand.trim()) {
                    const res = await lookupManufacturerByEan(cleanEan, input.description);
                    if (res.brand) resolvedBrand = res.brand;
                  }
                }
                await upsertCatalogItemsFromEntries(
                  activeHouseholdId,
                  uid,
                  effectiveCatalogItems,
                  [{ ...input, brand: resolvedBrand || undefined }],
                  {
                    overwritePhotoWithIncoming: Boolean(input.photoThumb),
                    allListItems: allItems,
                  },
                );
              }}
              onAddVoiceItems={async (voiceItems) => {
                if (!activeHouseholdId || !uid || !profile) return [];
                const targetActive =
                  selectedList?.status === 'active' ? selectedList : activeEditableList;
                if (targetActive) {
                  if (selectedList?.id !== targetActive.id) {
                    setSelectedListId(targetActive.id);
                  }
                  const targetItems = allItems.filter((i) => i.listId === targetActive.id);
                  return addManyItemsToActiveListWithIds(
                    activeHouseholdId,
                    targetActive,
                    uid,
                    `${profile.displayName} (Voz)`,
                    voiceItems,
                    targetItems,
                    effectiveCatalogItems,
                  );
                }
                const newListId = await createShoppingListWithItems(
                  activeHouseholdId,
                  uid,
                  `${profile.displayName} (Voz)`,
                  {
                    title: 'Lista por Voz',
                    supermarket: UNDEFINED_SUPERMARKET_LABEL,
                    purchaseDate: todayISO(),
                    source: 'voice',
                    status: 'active',
                  },
                  voiceItems.map((m) => ({
                    ...m,
                    tempId: generateSafeId('vitem'),
                  })),
                  effectiveCatalogItems,
                );
                setSelectedListId(newListId);
                showToast(`Nova "Lista por Voz" criada com ${voiceItems.length} item(ns).`);
                return [];
              }}
              onUpdateItem={async (item, updates, options) => {
                if (!activeHouseholdId || !uid || !selectedList) return;
                await updateItemInList(
                  activeHouseholdId,
                  selectedList,
                  item,
                  updates,
                  selectedListItems,
                );
                const cleanEan = normalizeEan(updates.ean);
                let resolvedBrand = updates.brand || '';
                if (!resolvedBrand && /^\d{8,14}$/.test(cleanEan)) {
                  const existingCat = effectiveCatalogItems.find((c) => c.ean === cleanEan);
                  if (!existingCat?.brand.trim()) {
                    const res = await lookupManufacturerByEan(cleanEan, updates.description);
                    if (res.brand) resolvedBrand = res.brand;
                  }
                }
                const photoWasSet = Boolean(updates.photoThumb);
                const photoChanged = photoWasSet && updates.photoThumb !== item.photoThumb;
                await upsertCatalogItemsFromEntries(
                  activeHouseholdId,
                  uid,
                  effectiveCatalogItems,
                  [{ ...updates, brand: resolvedBrand || undefined }],
                  {
                    overwritePhotoWithIncoming: photoWasSet,
                    allListItems: allItems,
                  },
                );
                if (!options?.silent && photoChanged) {
                  showToast('Foto salva como padrão deste item para compras atuais e futuras.');
                }
              }}
              onToggleItemChecked={async (itemId, checked) => {
                if (!activeHouseholdId) return;
                await toggleItemChecked(activeHouseholdId, itemId, checked);
              }}
              onDeleteItem={async (itemId) => {
                if (!activeHouseholdId || !selectedList) return;
                await deleteItemFromList(activeHouseholdId, selectedList, itemId, selectedListItems);
              }}
              onDeleteItems={async (itemIds) => {
                if (!activeHouseholdId || !selectedList || itemIds.length === 0) return;
                await deleteManyItemsFromList(
                  activeHouseholdId,
                  selectedList,
                  itemIds,
                  selectedListItems,
                );
                showToast('Inclusão por voz desfeita.');
              }}
              onOpenImportModal={() => setImportModalOpen(true)}
              onLoadDemoPurchases={handleLoadDemo}
            />
          )}

          {activeTab === 'catalog' && (
            <CatalogItemsView
              catalogItems={effectiveCatalogItems}
              allListItems={allItems}
              lists={lists}
              categoryOptions={categoryOptions}
              initialCategoryFilter={catalogCategoryFilter}
              onClearCategoryFilter={() => setCatalogCategoryFilter('')}
              loading={loadingData}
              hasActiveList={Boolean(activeEditableList)}
              activeListTitle={activeEditableList?.title}
              onSwitchTab={(tab) => setActiveTab(tab)}
              onCreateCategory={(name) =>
                handleCreateCategory({ name }, { returnExistingIfDuplicate: true })
              }
              onCreateItem={async (input) => {
                if (!activeHouseholdId || !uid) return;
                await createCatalogItem(activeHouseholdId, uid, input);
                setPackQtyVersion((v) => v + 1);
                showToast(`Item "${input.description}" cadastrado.`);
              }}
              onUpdateItem={async (item, updates, options) => {
                if (!activeHouseholdId) return 0;
                const synced = await updateCatalogItem(
                  activeHouseholdId,
                  item,
                  updates,
                  allItems,
                );
                setPackQtyVersion((v) => v + 1);
                if (!options?.silent) {
                  showToast(
                    synced > 0
                      ? `Item atualizado e sincronizado em ${synced} registro(s) de compras.`
                      : 'Item atualizado no cadastro.',
                  );
                }
                return synced;
              }}
              onDeleteItem={async (catalogId) => {
                if (!activeHouseholdId) return;
                await deleteCatalogItem(activeHouseholdId, catalogId);
                setPackQtyVersion((v) => v + 1);
                showToast('Item removido do cadastro.');
              }}
              onMergeItems={async (primary, duplicates) => {
                if (!activeHouseholdId) {
                  return {
                    mergedCount: 0,
                    updatedHistoryItems: 0,
                    mergedDescription: primary.description,
                  };
                }
                const res = await mergeCatalogItems(
                  activeHouseholdId,
                  primary,
                  duplicates,
                  allItems,
                );
                setPackQtyVersion((v) => v + 1);
                showToast(
                  res.updatedHistoryItems > 0
                    ? `${res.mergedCount + 1} itens combinados em "${res.mergedDescription}" (${res.updatedHistoryItems} registro(s) de compras unificados).`
                    : `${res.mergedCount + 1} itens combinados em "${res.mergedDescription}".`,
                );
                return res;
              }}
              onSyncFromLists={async () => {
                if (!activeHouseholdId || !uid) return { created: 0, updated: 0 };
                const res = await upsertCatalogItemsFromEntries(
                  activeHouseholdId,
                  uid,
                  catalogItems,
                  allItems.map((i) => ({
                    description: i.description,
                    ean: i.ean,
                    unit: i.unit,
                    unitPrice: i.unitPrice,
                    photoThumb: i.photoThumb,
                  })),
                );
                if (res.created > 0 || res.updated > 0) {
                  showToast(
                    `Catálogo sincronizado: ${res.created} novo(s), ${res.updated} atualizado(s).`,
                  );
                } else {
                  showToast('Todos os itens das compras já estão no cadastro.');
                }
                return res;
              }}
              onQuickAddToActiveList={async (catItem) => {
                if (!activeHouseholdId || !uid || !activeEditableList) return;
                const currentTargetItems = allItems.filter(
                  (i) => i.listId === activeEditableList.id,
                );
                await addItemToActiveList(
                  activeHouseholdId,
                  activeEditableList,
                  uid,
                  profile.displayName,
                  {
                    description: catItem.description,
                    ean: catItem.ean,
                    quantity:
                      catItem.defaultUnit === 'kg' && catItem.weightKg && catItem.weightKg > 0
                        ? catItem.weightKg
                        : 1,
                    unit: catItem.defaultUnit,
                    unitPrice: catItem.lastUnitPrice,
                    photoThumb: catItem.photoThumb,
                  },
                  currentTargetItems,
                  catalogItems,
                );
                showToast(`"${catItem.description}" incluído em "${activeEditableList.title}".`);
              }}
            />
          )}

          {activeTab === 'categories' && (
            <CategoriesView
              categories={categories}
              catalogItems={catalogItems}
              loading={loadingData}
              firestorePermissionBlocked={categoriesPermissionBlocked}
              onSwitchTab={(tab) => setActiveTab(tab)}
              onOpenCatalogWithCategory={(catName) => {
                setCatalogCategoryFilter(catName);
                setActiveTab('catalog');
              }}
              onCreateCategory={(input) => handleCreateCategory(input)}
              onUpdateCategory={handleUpdateCategory}
              onDeleteCategory={handleDeleteCategory}
              onSeedDefaults={handleSeedDefaultCategories}
              onSyncFromCatalog={handleSyncCategoriesFromCatalog}
            />
          )}

          {activeTab === 'supermarkets' && (
            <SupermarketsView
              supermarkets={supermarkets}
              lists={completedLists}
              loading={loadingData}
              onSwitchTab={(tab) => setActiveTab(tab)}
              onCreateSupermarket={async (input) => {
                if (!activeHouseholdId || !uid) return;
                await createSupermarket(activeHouseholdId, uid, input);
                showToast(`Supermercado "${input.name}" cadastrado.`);
              }}
              onUpdateSupermarket={async (supermarketId, updates) => {
                if (!activeHouseholdId) return;
                await updateSupermarket(activeHouseholdId, supermarketId, updates);
                showToast('Supermercado atualizado.');
              }}
              onDeleteSupermarket={async (supermarketId) => {
                if (!activeHouseholdId) return;
                await deleteSupermarket(activeHouseholdId, supermarketId);
                showToast('Supermercado removido do cadastro.');
              }}
              onSyncFromLists={async () => {
                if (!activeHouseholdId || !uid) return 0;
                const seen = new Set<string>(supermarkets.map((s) => s.normalizedName));
                let added = 0;
                for (const l of completedLists) {
                  const clean = l.supermarket.trim();
                  if (!clean || isUndefinedSupermarket(clean)) continue;
                  const norm = normalizeSupermarketName(clean);
                  if (seen.has(norm)) continue;
                  seen.add(norm);
                  await upsertSupermarketFromReceipt(activeHouseholdId, uid, supermarkets, {
                    name: clean,
                  });
                  added += 1;
                }
                showToast(
                  added > 0
                    ? `${added} supermercado(s) importado(s) das compras efetivadas.`
                    : 'Todos os supermercados das compras efetivadas já estão cadastrados.',
                );
                return added;
              }}
            />
          )}

          {activeTab === 'dashboard' && (
            <DashboardView
              lists={completedLists}
              allItems={completedItems}
              catalogItems={effectiveCatalogItems}
              loading={loadingData}
              onSwitchTab={(tab) => setActiveTab(tab)}
              onOpenImportModal={() => setImportModalOpen(true)}
              onLoadDemoPurchases={handleLoadDemo}
            />
          )}

          {activeTab === 'averages' && (
            <ProductAveragesView
              lists={completedLists}
              allItems={completedItems}
              catalogItems={effectiveCatalogItems}
              categoryOptions={categoryOptions}
              loading={loadingData}
              onSwitchTab={(tab) => setActiveTab(tab)}
              onOpenImportModal={() => setImportModalOpen(true)}
              onLoadDemoPurchases={handleLoadDemo}
              onSavePackQuantity={async ({
                catalogItem,
                description,
                ean,
                lastUnitPrice,
                photoThumb,
                packQuantity,
              }) => {
                if (!activeHouseholdId || !uid) return;
                if (catalogItem) {
                  await updateCatalogItem(
                    activeHouseholdId,
                    catalogItem,
                    {
                      description: catalogItem.description,
                      ean: catalogItem.ean,
                      brand: catalogItem.brand,
                      category: catalogItem.category,
                      defaultUnit: 'pct',
                      packQuantity,
                      lastUnitPrice: catalogItem.lastUnitPrice || lastUnitPrice,
                      photoThumb: catalogItem.photoThumb,
                    },
                    allItems,
                  );
                } else {
                  await createCatalogItem(activeHouseholdId, uid, {
                    description,
                    ean,
                    defaultUnit: 'pct',
                    packQuantity,
                    lastUnitPrice,
                    photoThumb,
                  });
                }
                setPackQtyVersion((v) => v + 1);
                showToast(`Pacote atualizado para ${packQuantity} un em "${description}".`);
              }}
            />
          )}

          {activeTab === 'voice' && (
            <VoiceIntegrationView
              household={household}
              isOwner={isOwner}
              activeList={activeEditableList}
              recentWebhookEvents={voiceWebhookEvents}
              syncingQueue={voiceSyncing}
              onAddParsedItems={async (items) => {
                if (!activeHouseholdId || !uid || !profile) return;
                const resolved = resolveVoiceItemsWithCatalog(
                  items,
                  effectiveCatalogItems,
                  voiceAverageLookup,
                );
                const mapped = resolved.map((r) => ({
                  description: r.description,
                  ean: r.ean,
                  quantity: r.quantity,
                  unit: r.unit,
                  unitPrice: r.unitPrice,
                  photoThumb: r.photoThumb,
                }));
                if (activeEditableList) {
                  const currentTargetItems = allItems.filter(
                    (i) => i.listId === activeEditableList.id,
                  );
                  await addManyItemsToActiveList(
                    activeHouseholdId,
                    activeEditableList,
                    uid,
                    `${profile.displayName} (Voz)`,
                    mapped,
                    currentTargetItems,
                    effectiveCatalogItems,
                  );
                } else {
                  const newListId = await createShoppingListWithItems(
                    activeHouseholdId,
                    uid,
                    `${profile.displayName} (Voz)`,
                    {
                      title: 'Lista por Voz',
                      supermarket: UNDEFINED_SUPERMARKET_LABEL,
                      purchaseDate: todayISO(),
                      source: 'voice',
                      status: 'active',
                    },
                    mapped.map((m) => ({ ...m, tempId: generateSafeId('vitem') })),
                    effectiveCatalogItems,
                  );
                  setSelectedListId(newListId);
                }
              }}
              onRegenerateVoiceKey={async () => {
                if (!activeHouseholdId) return;
                await regenerateHouseholdVoiceKey(activeHouseholdId);
                showToast('Nova chave de webhook gerada.');
              }}
              onSyncVoiceQueue={syncVoiceQueue}
            />
          )}

          {activeTab === 'family' && (
            <FamilyView
              profile={profile}
              household={household}
              members={members}
              isOwner={isOwner}
              initialInviteCode={pendingInviteCode}
              onRenameHousehold={async (name) => {
                if (!activeHouseholdId) return;
                await renameHousehold(activeHouseholdId, name);
                showToast('Nome da família atualizado.');
              }}
              onCreateInvite={async () => {
                if (!activeHouseholdId || !uid || !household) {
                  throw new Error('Espaço familiar indisponível.');
                }
                return createFamilyInvite(activeHouseholdId, household.name, uid);
              }}
              onJoinByCode={async (code) => {
                const res = await joinFamilyByInviteCode(user, profile, code);
                setPendingInviteCode('');
                // Clean invite param from URL
                if (window.location.search.includes('convite=')) {
                  window.history.replaceState({}, '', '/');
                }
                showToast(`Conectado à família "${res.householdName}"!`);
                return res;
              }}
              onRemoveMember={async (memberUid) => {
                if (!activeHouseholdId) return;
                await removeFamilyMember(activeHouseholdId, memberUid);
                showToast('Membro removido da família.');
              }}
              onSwitchHousehold={async (targetId) => {
                await switchActiveHousehold(profile.uid, profile.householdIds, targetId);
                showToast('Espaço familiar alterado.');
              }}
            />
          )}
          <div className="lg:hidden pt-6 text-center">
            <button
              type="button"
              onClick={() => setVersionNotesOpen(true)}
              className="text-xs font-mono tabular-nums text-slate-500 hover:text-emerald-700 underline underline-offset-4"
            >
              Meu App Mercado · Versão {APP_VERSION} · Notas da versão
            </button>
          </div>
        </main>
      </div>

      {/* Mobile Bottom Tab Bar (60px, fits well within 15% mobile sticky cap with 56px top bar) */}
      <nav
        aria-label="Navegação principal"
        className="lg:hidden fixed bottom-0 left-0 right-0 z-30 bg-white/85 backdrop-blur-md border-t border-slate-200/80 pb-safe"
      >
        <div className="grid grid-cols-5 h-15 items-center">
          {mobileNavItems.map((item) => {
            const active = item.matchTabs.includes(activeTab);
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`min-h-[48px] flex flex-col items-center justify-center gap-0.5 transition-colors ${
                  active ? 'text-emerald-700' : 'text-slate-500'
                }`}
              >
                {item.icon}
                <span className="text-[10px] font-semibold tracking-tight whitespace-nowrap">
                  {item.shortLabel}
                </span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Receipt XML/PDF Import Modal */}
      <ReceiptImportModal
        open={importModalOpen}
        supermarkets={supermarkets}
        onClose={() => setImportModalOpen(false)}
        onSaveReceipt={handleSaveReceipt}
      />

      {/* Version 1.0 Release Notes Modal */}
      <VersionNotesModal
        open={versionNotesOpen}
        onClose={() => setVersionNotesOpen(false)}
      />

      {/* Toast Feedback */}
      {toast && (
        <div
          role="status"
          className="fixed bottom-36 lg:bottom-22 left-4 right-4 sm:left-1/2 sm:right-auto sm:-translate-x-1/2 z-50 rounded-xl bg-slate-900 px-4 py-2.5 text-xs font-medium text-white shadow-lg text-center max-w-md"
        >
          {toast}
        </div>
      )}

      <OfflineIndicator />
    </div>
  );
}
