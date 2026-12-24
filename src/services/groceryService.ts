import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import type {
  CatalogItem,
  DraftReceiptItem,
  HouseholdInvite,
  ItemUnit,
  ListSource,
  ListStatus,
  ParsedSupermarketMeta,
  ProductCategory,
  ShoppingItem,
  ShoppingList,
  Supermarket,
  UserProfile,
} from '../types';
import { ITEM_CATEGORIES } from '../types';
import {
  cnpjDigits,
  generateInviteCode,
  generateSafeId,
  generateVoiceToken,
  normalizeCategoryName,
  normalizeEan,
  normalizeProductKey,
  normalizeSupermarketName,
  normalizeUnit,
  roundMoney,
  roundQty,
  sanitizeCnpj,
  UNDEFINED_SUPERMARKET_LABEL,
} from '../utils/format';
import { findBestCatalogMatchForVoice } from '../utils/catalogMatcher';
import { buildMergedCatalogPreview } from '../utils/catalogDuplicates';

function computeTotals(items: Array<{ quantity: number; unitPrice: number }>) {
  const itemCount = items.length;
  const totalQuantity = roundQty(items.reduce((acc, i) => acc + i.quantity, 0));
  const totalAmount = roundMoney(items.reduce((acc, i) => acc + roundMoney(i.quantity * i.unitPrice), 0));
  return { itemCount, totalQuantity: itemCount === 0 ? 0 : totalQuantity, totalAmount };
}

export async function ensureUserAndHousehold(user: User): Promise<UserProfile> {
  const userPath = `users/${user.uid}`;
  const userRef = doc(db, 'users', user.uid);

  await user.getIdToken();

  let snap;
  try {
    snap = await getDoc(userRef);
  } catch (firstErr) {
    const msg = firstErr instanceof Error ? firstErr.message : String(firstErr);
    if (msg.toLowerCase().includes('permission')) {
      try {
        await user.getIdToken(true);
        snap = await getDoc(userRef);
      } catch (retryErr) {
        handleFirestoreError(retryErr, OperationType.GET, userPath);
      }
    } else {
      handleFirestoreError(firstErr, OperationType.GET, userPath);
    }
  }

  if (snap.exists()) {
    return snap.data() as UserProfile;
  }

  try {
    const displayName = (
      (user.displayName || '').trim() ||
      (user.email?.split('@')[0] || '').trim() ||
      'Usuário'
    ).slice(0, 80);
    const firstName = displayName.split(' ')[0] || 'Família';
    const householdId = generateSafeId('fam');
    const voiceWebhookKey = generateVoiceToken();

    const batch = writeBatch(db);
    const householdRef = doc(db, 'households', householdId);
    const memberRef = doc(db, 'households', householdId, 'members', user.uid);

    batch.set(householdRef, {
      name: `Lista de ${firstName}`.slice(0, 80),
      ownerId: user.uid,
      voiceWebhookKey,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    batch.set(memberRef, {
      uid: user.uid,
      displayName,
      role: 'owner',
      inviteCodeUsed: '',
      joinedAt: serverTimestamp(),
    });

    const email = ((user.email || '').trim() || 'conta@meuappmercado.app').slice(0, 160);
    const profilePayload = {
      uid: user.uid,
      displayName,
      email: email.length >= 3 ? email : 'conta@meuappmercado.app',
      photoURL: (user.photoURL || '').slice(0, 512),
      activeHouseholdId: householdId,
      householdIds: [householdId],
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    batch.set(userRef, profilePayload);

    try {
      await batch.commit();
    } catch (commitErr) {
      const msg = commitErr instanceof Error ? commitErr.message : String(commitErr);
      if (msg.toLowerCase().includes('permission')) {
        await user.getIdToken(true);
        await batch.commit();
      } else {
        throw commitErr;
      }
    }

    return {
      uid: user.uid,
      displayName,
      email: profilePayload.email,
      photoURL: profilePayload.photoURL,
      activeHouseholdId: householdId,
      householdIds: [householdId],
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, userPath);
  }
}

export async function switchActiveHousehold(
  uid: string,
  householdIds: string[],
  targetHouseholdId: string,
): Promise<void> {
  const path = `users/${uid}`;
  try {
    await updateDoc(doc(db, 'users', uid), {
      activeHouseholdId: targetHouseholdId,
      householdIds: householdIds.slice(0, 10),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function renameHousehold(householdId: string, name: string): Promise<void> {
  const path = `households/${householdId}`;
  const cleanName = name.trim().slice(0, 80);
  if (!cleanName) return;
  try {
    await updateDoc(doc(db, 'households', householdId), {
      name: cleanName,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function regenerateHouseholdVoiceKey(householdId: string): Promise<string> {
  const path = `households/${householdId}`;
  const newKey = generateVoiceToken();
  try {
    await updateDoc(doc(db, 'households', householdId), {
      voiceWebhookKey: newKey,
      updatedAt: serverTimestamp(),
    });
    return newKey;
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function createFamilyInvite(
  householdId: string,
  householdName: string,
  ownerUid: string,
): Promise<HouseholdInvite> {
  const code = generateInviteCode();
  const path = `invites/${code}`;
  try {
    const inviteRef = doc(db, 'invites', code);
    await setDoc(inviteRef, {
      code,
      householdId,
      householdName: householdName.trim().slice(0, 80),
      createdBy: ownerUid,
      active: true,
      createdAt: serverTimestamp(),
    });
    return {
      code,
      householdId,
      householdName: householdName.trim().slice(0, 80),
      createdBy: ownerUid,
      active: true,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function joinFamilyByInviteCode(
  user: User,
  profile: UserProfile,
  rawCode: string,
): Promise<{ householdId: string; householdName: string }> {
  const code = rawCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (code.length < 6 || code.length > 12) {
    throw new Error('Código de convite inválido. Digite as 8 letras/números fornecidos pelo familiar.');
  }

  const invitePath = `invites/${code}`;
  let inviteData: HouseholdInvite | null = null;
  try {
    const inviteSnap = await getDoc(doc(db, 'invites', code));
    if (!inviteSnap.exists()) {
      throw new Error('Código de convite não encontrado. Verifique com quem compartilhou.');
    }
    inviteData = inviteSnap.data() as HouseholdInvite;
  } catch (error) {
    if (error instanceof Error && error.message.includes('Código de convite')) {
      throw error;
    }
    handleFirestoreError(error, OperationType.GET, invitePath);
  }

  if (!inviteData || !inviteData.active) {
    throw new Error('Este código de convite não está mais ativo.');
  }

  const targetHouseholdId = inviteData.householdId;
  const memberPath = `households/${targetHouseholdId}/members/${user.uid}`;
  const displayName = (profile.displayName || user.displayName || 'Familiar').trim().slice(0, 80);

  try {
    const updatedIds = Array.from(new Set([...profile.householdIds, targetHouseholdId])).slice(0, 10);
    const batch = writeBatch(db);
    batch.set(doc(db, 'households', targetHouseholdId, 'members', user.uid), {
      uid: user.uid,
      displayName,
      role: 'member',
      inviteCodeUsed: code,
      joinedAt: serverTimestamp(),
    });
    batch.update(doc(db, 'users', user.uid), {
      activeHouseholdId: targetHouseholdId,
      householdIds: updatedIds,
      updatedAt: serverTimestamp(),
    });
    await batch.commit();
    return {
      householdId: targetHouseholdId,
      householdName: inviteData.householdName,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, memberPath);
  }
}

export async function removeFamilyMember(householdId: string, memberUid: string): Promise<void> {
  const path = `households/${householdId}/members/${memberUid}`;
  try {
    await deleteDoc(doc(db, 'households', householdId, 'members', memberUid));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function createShoppingList(
  householdId: string,
  uid: string,
  input: {
    title: string;
    supermarket: string;
    purchaseDate: string;
    source?: ListSource;
    status?: ListStatus;
  },
): Promise<string> {
  const listId = generateSafeId('lst');
  const path = `households/${householdId}/lists/${listId}`;
  try {
    await setDoc(doc(db, 'households', householdId, 'lists', listId), {
      householdId,
      title: input.title.trim().slice(0, 100) || 'Lista de Mercado',
      supermarket: input.supermarket.trim().slice(0, 80) || UNDEFINED_SUPERMARKET_LABEL,
      purchaseDate: input.purchaseDate,
      status: input.status ?? 'active',
      source: input.source ?? 'manual',
      itemCount: 0,
      totalQuantity: 0,
      totalAmount: 0,
      createdBy: uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return listId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function createShoppingListWithItems(
  householdId: string,
  uid: string,
  userName: string,
  listInput: {
    title: string;
    supermarket: string;
    purchaseDate: string;
    source: ListSource;
    status: ListStatus;
  },
  draftItems: DraftReceiptItem[],
  existingCatalog: CatalogItem[] = [],
): Promise<string> {
  const listId = generateSafeId('lst');
  const path = `households/${householdId}/lists/${listId}`;
  const cleanUserName = userName.trim().slice(0, 80) || 'Usuário';

  const catalogByEan = new Map<string, CatalogItem>();
  const catalogByName = new Map<string, CatalogItem>();
  existingCatalog.forEach((c) => {
    if (c.ean) catalogByEan.set(c.ean, c);
    catalogByName.set(c.normalizedKey, c);
  });

  const normalizedItems = draftItems
    .map((d) => {
      const description = d.description.trim().slice(0, 120);
      const normalizedKey = normalizeProductKey(description);
      const ean = normalizeEan(d.ean);
      const matchedCatalog =
        (ean ? catalogByEan.get(ean) : undefined) ?? catalogByName.get(normalizedKey);
      const finalEan = ean || matchedCatalog?.ean || '';
      const finalPhoto = (matchedCatalog?.photoThumb || d.photoThumb || '').slice(0, 25000);
      const quantity = roundQty(d.quantity);
      const unitPrice = roundMoney(d.unitPrice);
      const totalPrice = roundMoney(quantity * unitPrice);
      return {
        description,
        normalizedKey,
        ean: finalEan,
        quantity,
        unit: normalizeUnit(d.unit),
        unitPrice,
        totalPrice,
        photoThumb: finalPhoto,
      };
    })
    .filter((i) => i.description.length > 0);

  const totals = computeTotals(normalizedItems);

  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'households', householdId, 'lists', listId), {
      householdId,
      title: listInput.title.trim().slice(0, 100) || `Compra — ${listInput.supermarket}`,
      supermarket: listInput.supermarket.trim().slice(0, 80) || 'Supermercado',
      purchaseDate: listInput.purchaseDate,
      status: listInput.status,
      source: listInput.source,
      itemCount: totals.itemCount,
      totalQuantity: totals.totalQuantity,
      totalAmount: totals.totalAmount,
      createdBy: uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    const firstChunk = normalizedItems.slice(0, 400);
    for (const item of firstChunk) {
      const itemId = generateSafeId('itm');
      batch.set(doc(db, 'households', householdId, 'items', itemId), {
        householdId,
        listId,
        description: item.description,
        normalizedKey: item.normalizedKey,
        ean: item.ean,
        quantity: item.quantity,
        unit: item.unit,
        unitPrice: item.unitPrice,
        totalPrice: item.totalPrice,
        checked: listInput.status === 'completed',
        photoThumb: item.photoThumb,
        addedBy: uid,
        addedByName: cleanUserName,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    await batch.commit();
    return listId;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function updateShoppingListDetails(
  householdId: string,
  listId: string,
  updates: { title: string; supermarket: string; purchaseDate: string },
): Promise<void> {
  const path = `households/${householdId}/lists/${listId}`;
  try {
    await updateDoc(doc(db, 'households', householdId, 'lists', listId), {
      title: updates.title.trim().slice(0, 100) || 'Lista de Mercado',
      supermarket: updates.supermarket.trim().slice(0, 80) || UNDEFINED_SUPERMARKET_LABEL,
      purchaseDate: updates.purchaseDate,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function finalizeShoppingList(
  householdId: string,
  listId: string,
  currentItems: ShoppingItem[],
  finalMeta?: { title: string; supermarket: string; purchaseDate: string },
): Promise<void> {
  const path = `households/${householdId}/lists/${listId}`;
  const listRef = doc(db, 'households', householdId, 'lists', listId);
  const totals = computeTotals(currentItems);
  try {
    if (finalMeta) {
      await updateDoc(listRef, {
        title: finalMeta.title.trim().slice(0, 100) || 'Compra Efetivada',
        supermarket: finalMeta.supermarket.trim().slice(0, 80) || 'Supermercado',
        purchaseDate: finalMeta.purchaseDate,
        updatedAt: serverTimestamp(),
      });
    }
    await updateDoc(listRef, {
      status: 'completed',
      itemCount: totals.itemCount,
      totalQuantity: totals.totalQuantity,
      totalAmount: totals.totalAmount,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function reconcileAndFinalizeShoppingList(
  householdId: string,
  list: ShoppingList,
  uid: string,
  userName: string,
  reconciliation: {
    title: string;
    supermarket: string;
    purchaseDate: string;
    items: DraftReceiptItem[];
  },
  existingPlannedItems: ShoppingItem[],
  existingCatalog: CatalogItem[] = [],
): Promise<void> {
  const path = `households/${householdId}/lists/${list.id}`;
  const listRef = doc(db, 'households', householdId, 'lists', list.id);
  const cleanUserName = (userName || 'Usuário').trim().slice(0, 80) || 'Usuário';

  const catalogByEan = new Map<string, CatalogItem>();
  const catalogByName = new Map<string, CatalogItem>();
  existingCatalog.forEach((c) => {
    if (c.ean) catalogByEan.set(c.ean, c);
    catalogByName.set(c.normalizedKey, c);
  });

  const plannedPhotoByEan = new Map<string, string>();
  const plannedPhotoByKey = new Map<string, string>();
  existingPlannedItems.forEach((p) => {
    if (p.photoThumb) {
      if (p.ean) plannedPhotoByEan.set(p.ean, p.photoThumb);
      plannedPhotoByKey.set(p.normalizedKey, p.photoThumb);
    }
  });

  const normalizedItems = reconciliation.items
    .map((d) => {
      const description = d.description.trim().slice(0, 120);
      const normalizedKey = normalizeProductKey(description);
      const ean = normalizeEan(d.ean);
      const matchedCatalog =
        (ean ? catalogByEan.get(ean) : undefined) ?? catalogByName.get(normalizedKey);
      const finalEan = ean || matchedCatalog?.ean || '';
      const finalPhoto = (
        d.photoThumb ||
        matchedCatalog?.photoThumb ||
        (finalEan ? plannedPhotoByEan.get(finalEan) : undefined) ||
        plannedPhotoByKey.get(normalizedKey) ||
        ''
      ).slice(0, 25000);
      const quantity = roundQty(d.quantity);
      const unitPrice = roundMoney(d.unitPrice);
      const totalPrice = roundMoney(quantity * unitPrice);
      return {
        description,
        normalizedKey,
        ean: finalEan,
        quantity,
        unit: normalizeUnit(d.unit),
        unitPrice,
        totalPrice,
        photoThumb: finalPhoto,
      };
    })
    .filter((i) => i.description.length > 0);

  const totals = computeTotals(normalizedItems);

  try {
    // Step 1: Update supermarket, title & date while list is still 'active' (matches security rule)
    await updateDoc(listRef, {
      title: reconciliation.title.trim().slice(0, 100) || list.title,
      supermarket: reconciliation.supermarket.trim().slice(0, 80) || 'Supermercado',
      purchaseDate: reconciliation.purchaseDate || list.purchaseDate,
      updatedAt: serverTimestamp(),
    });

    // Step 2: Replace planned items with confirmed receipt items & mark list 'completed'
    const allOps: Array<(b: ReturnType<typeof writeBatch>) => void> = [];

    for (const oldItem of existingPlannedItems) {
      allOps.push((b) => {
        b.delete(doc(db, 'households', householdId, 'items', oldItem.id));
      });
    }

    for (const item of normalizedItems.slice(0, 350)) {
      const itemId = generateSafeId('itm');
      allOps.push((b) => {
        b.set(doc(db, 'households', householdId, 'items', itemId), {
          householdId,
          listId: list.id,
          description: item.description,
          normalizedKey: item.normalizedKey,
          ean: item.ean,
          quantity: item.quantity,
          unit: item.unit,
          unitPrice: item.unitPrice,
          totalPrice: item.totalPrice,
          checked: true,
          photoThumb: item.photoThumb,
          addedBy: uid,
          addedByName: cleanUserName,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      });
    }

    const CHUNK_SIZE = 420;
    for (let i = 0; i < allOps.length; i += CHUNK_SIZE) {
      const chunk = allOps.slice(i, i + CHUNK_SIZE);
      const isLastChunk = i + CHUNK_SIZE >= allOps.length;
      const batch = writeBatch(db);
      chunk.forEach((op) => op(batch));
      if (isLastChunk) {
        batch.update(listRef, {
          status: 'completed',
          itemCount: totals.itemCount,
          totalQuantity: totals.totalQuantity,
          totalAmount: totals.totalAmount,
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();
    }

    if (allOps.length === 0) {
      await updateDoc(listRef, {
        status: 'completed',
        itemCount: 0,
        totalQuantity: 0,
        totalAmount: 0,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteShoppingListAndItems(
  householdId: string,
  listId: string,
): Promise<void> {
  const path = `households/${householdId}/lists/${listId}`;
  try {
    const q = query(
      collection(db, 'households', householdId, 'items'),
      where('listId', '==', listId),
      limit(450),
    );
    const snap = await getDocs(q);
    const batch = writeBatch(db);
    snap.docs.forEach((d) => batch.delete(d.ref));
    batch.delete(doc(db, 'households', householdId, 'lists', listId));
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function addItemToActiveList(
  householdId: string,
  list: ShoppingList,
  uid: string,
  userName: string,
  itemInput: {
    description: string;
    ean?: string;
    quantity: number;
    unit: ItemUnit;
    unitPrice: number;
    photoThumb?: string;
  },
  existingItems: ShoppingItem[],
  existingCatalog: CatalogItem[] = [],
): Promise<string> {
  const itemId = generateSafeId('itm');
  const path = `households/${householdId}/items/${itemId}`;
  const description = itemInput.description.trim().slice(0, 120);
  const normalizedKey = normalizeProductKey(description);
  const incomingEan = normalizeEan(itemInput.ean);
  const matchedCatalog =
    (incomingEan ? existingCatalog.find((c) => c.ean && c.ean === incomingEan) : undefined) ??
    existingCatalog.find((c) => c.normalizedKey === normalizedKey);
  const ean = incomingEan || matchedCatalog?.ean || '';
  const photoThumb = (itemInput.photoThumb || matchedCatalog?.photoThumb || '').slice(0, 25000);
  const quantity = roundQty(itemInput.quantity);
  const unitPrice = roundMoney(itemInput.unitPrice);
  const totalPrice = roundMoney(quantity * unitPrice);
  const nextList = [...existingItems, { quantity, unitPrice }];
  const totals = computeTotals(nextList);

  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'households', householdId, 'items', itemId), {
      householdId,
      listId: list.id,
      description,
      normalizedKey,
      ean,
      quantity,
      unit: normalizeUnit(itemInput.unit),
      unitPrice,
      totalPrice,
      checked: false,
      photoThumb,
      addedBy: uid,
      addedByName: (userName || 'Usuário').trim().slice(0, 80),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    if (list.status === 'active') {
      batch.update(doc(db, 'households', householdId, 'lists', list.id), {
        itemCount: totals.itemCount,
        totalQuantity: totals.totalQuantity,
        totalAmount: totals.totalAmount,
        updatedAt: serverTimestamp(),
      });
    }

    await batch.commit();
    return itemId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function addManyItemsToActiveListWithIds(
  householdId: string,
  list: ShoppingList,
  uid: string,
  userName: string,
  newItems: Array<{
    description: string;
    ean?: string;
    quantity: number;
    unit: ItemUnit;
    unitPrice: number;
    photoThumb?: string;
  }>,
  existingItems: ShoppingItem[],
  existingCatalog: CatalogItem[] = [],
): Promise<string[]> {
  const path = `households/${householdId}/items`;
  const catalogByEan = new Map<string, CatalogItem>();
  const catalogByKey = new Map<string, CatalogItem>();
  existingCatalog.forEach((c) => {
    if (c.ean) catalogByEan.set(c.ean, c);
    catalogByKey.set(c.normalizedKey, c);
  });

  const clean = newItems
    .map((i) => {
      const rawDesc = i.description.trim().slice(0, 120);
      const rawKey = normalizeProductKey(rawDesc);
      const incomingEan = normalizeEan(i.ean);
      const matchedCatalog =
        (incomingEan ? catalogByEan.get(incomingEan) : undefined) ??
        catalogByKey.get(rawKey) ??
        findBestCatalogMatchForVoice(rawDesc, existingCatalog);

      const finalDescription = matchedCatalog ? matchedCatalog.description : rawDesc;
      const finalKey = normalizeProductKey(finalDescription);
      const incomingUnit = normalizeUnit(i.unit);
      const finalUnit: ItemUnit =
        matchedCatalog && incomingUnit === 'un' ? matchedCatalog.defaultUnit : incomingUnit;
      const incomingPrice = roundMoney(i.unitPrice);
      const finalPrice =
        incomingPrice > 0
          ? incomingPrice
          : matchedCatalog && matchedCatalog.lastUnitPrice > 0
            ? roundMoney(matchedCatalog.lastUnitPrice)
            : 0;

      return {
        description: finalDescription,
        normalizedKey: finalKey,
        ean: incomingEan || matchedCatalog?.ean || '',
        quantity: roundQty(i.quantity),
        unit: finalUnit,
        unitPrice: finalPrice,
        photoThumb: (i.photoThumb || matchedCatalog?.photoThumb || '').slice(0, 25000),
      };
    })
    .filter((i) => i.description.length > 0);

  if (clean.length === 0) return [];

  const totals = computeTotals([...existingItems, ...clean]);
  const createdIds: string[] = [];

  try {
    const batch = writeBatch(db);
    for (const item of clean.slice(0, 300)) {
      const itemId = generateSafeId('itm');
      createdIds.push(itemId);
      batch.set(doc(db, 'households', householdId, 'items', itemId), {
        householdId,
        listId: list.id,
        description: item.description,
        normalizedKey: item.normalizedKey,
        ean: item.ean,
        quantity: item.quantity,
        unit: item.unit,
        unitPrice: item.unitPrice,
        totalPrice: roundMoney(item.quantity * item.unitPrice),
        checked: false,
        photoThumb: item.photoThumb,
        addedBy: uid,
        addedByName: (userName || 'Usuário').trim().slice(0, 80),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    if (list.status === 'active') {
      batch.update(doc(db, 'households', householdId, 'lists', list.id), {
        itemCount: totals.itemCount,
        totalQuantity: totals.totalQuantity,
        totalAmount: totals.totalAmount,
        updatedAt: serverTimestamp(),
      });
    }

    await batch.commit();
    return createdIds;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function addManyItemsToActiveList(
  householdId: string,
  list: ShoppingList,
  uid: string,
  userName: string,
  newItems: Array<{
    description: string;
    ean?: string;
    quantity: number;
    unit: ItemUnit;
    unitPrice: number;
    photoThumb?: string;
  }>,
  existingItems: ShoppingItem[],
  existingCatalog: CatalogItem[] = [],
): Promise<number> {
  const ids = await addManyItemsToActiveListWithIds(
    householdId,
    list,
    uid,
    userName,
    newItems,
    existingItems,
    existingCatalog,
  );
  return ids.length;
}

export async function updateItemInList(
  householdId: string,
  list: ShoppingList,
  item: ShoppingItem,
  updates: {
    description: string;
    ean?: string;
    quantity: number;
    unit: ItemUnit;
    unitPrice: number;
    photoThumb: string;
  },
  allItems: ShoppingItem[],
): Promise<void> {
  const path = `households/${householdId}/items/${item.id}`;
  const description = updates.description.trim().slice(0, 120);
  const ean = normalizeEan(updates.ean !== undefined ? updates.ean : item.ean);
  const quantity = roundQty(updates.quantity);
  const unitPrice = roundMoney(updates.unitPrice);
  const totalPrice = roundMoney(quantity * unitPrice);

  const nextItems = allItems.map((i) =>
    i.id === item.id ? { quantity, unitPrice } : { quantity: i.quantity, unitPrice: i.unitPrice },
  );
  const totals = computeTotals(nextItems);

  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'households', householdId, 'items', item.id), {
      description,
      normalizedKey: normalizeProductKey(description),
      ean,
      quantity,
      unit: normalizeUnit(updates.unit),
      unitPrice,
      totalPrice,
      photoThumb: (updates.photoThumb || '').slice(0, 25000),
      updatedAt: serverTimestamp(),
    });

    if (list.status === 'active') {
      batch.update(doc(db, 'households', householdId, 'lists', list.id), {
        itemCount: totals.itemCount,
        totalQuantity: totals.totalQuantity,
        totalAmount: totals.totalAmount,
        updatedAt: serverTimestamp(),
      });
    }

    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function toggleItemChecked(
  householdId: string,
  itemId: string,
  checked: boolean,
): Promise<void> {
  const path = `households/${householdId}/items/${itemId}`;
  try {
    await updateDoc(doc(db, 'households', householdId, 'items', itemId), {
      checked,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteItemFromList(
  householdId: string,
  list: ShoppingList,
  itemId: string,
  allItems: ShoppingItem[],
): Promise<void> {
  const path = `households/${householdId}/items/${itemId}`;
  const remaining = allItems.filter((i) => i.id !== itemId);
  const totals = computeTotals(remaining);

  try {
    const batch = writeBatch(db);
    batch.delete(doc(db, 'households', householdId, 'items', itemId));
    if (list.status === 'active') {
      batch.update(doc(db, 'households', householdId, 'lists', list.id), {
        itemCount: totals.itemCount,
        totalQuantity: totals.totalQuantity,
        totalAmount: totals.totalAmount,
        updatedAt: serverTimestamp(),
      });
    }
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function deleteManyItemsFromList(
  householdId: string,
  list: ShoppingList,
  itemIds: string[],
  allItems: ShoppingItem[],
): Promise<void> {
  if (itemIds.length === 0) return;
  const idSet = new Set(itemIds);
  const path = `households/${householdId}/items`;
  const remaining = allItems.filter((i) => !idSet.has(i.id));
  const totals = computeTotals(remaining);

  try {
    const batch = writeBatch(db);
    for (const id of itemIds) {
      batch.delete(doc(db, 'households', householdId, 'items', id));
    }
    if (list.status === 'active') {
      batch.update(doc(db, 'households', householdId, 'lists', list.id), {
        itemCount: totals.itemCount,
        totalQuantity: totals.totalQuantity,
        totalAmount: totals.totalAmount,
        updatedAt: serverTimestamp(),
      });
    }
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// -----------------------------------------------------------------------------
// Catalog Items (Cadastro de Itens)
// -----------------------------------------------------------------------------

function getLocalPackQtyKey(householdId: string): string {
  return `meu_app_mercado_pack_qty_${householdId}`;
}

export function readLocalPackQuantities(householdId: string): Record<string, number> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(getLocalPackQtyKey(householdId));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Record<string, number> = {};
    for (const [id, val] of Object.entries(parsed)) {
      if (typeof val === 'number' && Number.isFinite(val) && val >= 1 && val <= 10000) {
        out[id] = Math.round(val);
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function setLocalPackQuantity(
  householdId: string,
  catalogId: string,
  packQuantity?: number,
): void {
  if (typeof window === 'undefined') return;
  try {
    const current = readLocalPackQuantities(householdId);
    if (
      typeof packQuantity === 'number' &&
      Number.isFinite(packQuantity) &&
      packQuantity >= 1 &&
      packQuantity <= 10000
    ) {
      current[catalogId] = Math.round(packQuantity);
    } else {
      delete current[catalogId];
    }
    window.localStorage.setItem(getLocalPackQtyKey(householdId), JSON.stringify(current));
  } catch {
    // Ignore storage quota errors
  }
}

function getLocalWeightKgKey(householdId: string): string {
  return `meu_app_mercado_weight_kg_${householdId}`;
}

export function readLocalWeightKgMap(householdId: string): Record<string, number> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(getLocalWeightKgKey(householdId));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Record<string, number> = {};
    for (const [id, val] of Object.entries(parsed)) {
      if (typeof val === 'number' && Number.isFinite(val) && val > 0 && val <= 10000) {
        out[id] = roundQty(val);
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function setLocalWeightKg(
  householdId: string,
  catalogId: string,
  weightKg?: number,
): void {
  if (typeof window === 'undefined') return;
  try {
    const current = readLocalWeightKgMap(householdId);
    if (
      typeof weightKg === 'number' &&
      Number.isFinite(weightKg) &&
      weightKg > 0 &&
      weightKg <= 10000
    ) {
      current[catalogId] = roundQty(weightKg);
    } else {
      delete current[catalogId];
    }
    window.localStorage.setItem(getLocalWeightKgKey(householdId), JSON.stringify(current));
  } catch {
    // Ignore storage quota errors
  }
}

function sanitizePackQuantity(unit: ItemUnit, packQuantity?: number): number | undefined {
  if (unit !== 'pct') return undefined;
  if (typeof packQuantity !== 'number' || !Number.isFinite(packQuantity)) return undefined;
  const rounded = Math.round(packQuantity);
  if (rounded < 1 || rounded > 10000) return undefined;
  return rounded;
}

function sanitizeWeightKg(unit: ItemUnit, weightKg?: number): number | undefined {
  if (unit !== 'kg') return undefined;
  if (typeof weightKg !== 'number' || !Number.isFinite(weightKg)) return undefined;
  const rounded = roundQty(weightKg);
  if (rounded <= 0 || rounded > 10000) return undefined;
  return rounded;
}

function isFirestorePermissionError(err: unknown): boolean {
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

export async function createCatalogItem(
  householdId: string,
  uid: string,
  input: {
    description: string;
    ean?: string;
    brand?: string;
    category?: string;
    defaultUnit: ItemUnit;
    packQuantity?: number;
    weightKg?: number;
    lastUnitPrice: number;
    photoThumb?: string;
  },
): Promise<string> {
  const catalogId = generateSafeId('cat');
  const path = `households/${householdId}/catalogItems/${catalogId}`;
  const description = input.description.trim().slice(0, 120);
  if (!description) throw new Error('Informe a descrição do item.');
  const defaultUnit = normalizeUnit(input.defaultUnit);
  const cleanPackQty = sanitizePackQuantity(defaultUnit, input.packQuantity);
  const cleanWeightKg = sanitizeWeightKg(defaultUnit, input.weightKg);

  const basePayload: Record<string, unknown> = {
    householdId,
    description,
    normalizedKey: normalizeProductKey(description),
    ean: normalizeEan(input.ean),
    brand: (input.brand || '').trim().slice(0, 80),
    category: (input.category || '').trim().slice(0, 60),
    defaultUnit,
    lastUnitPrice: roundMoney(input.lastUnitPrice),
    photoThumb: (input.photoThumb || '').slice(0, 25000),
    createdBy: uid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  setLocalPackQuantity(householdId, catalogId, cleanPackQty);
  setLocalWeightKg(householdId, catalogId, cleanWeightKg);

  const payloadWithExtras: Record<string, unknown> = { ...basePayload };
  if (cleanPackQty !== undefined) payloadWithExtras.packQuantity = cleanPackQty;
  if (cleanWeightKg !== undefined) payloadWithExtras.weightKg = cleanWeightKg;
  const hasExtras = cleanPackQty !== undefined || cleanWeightKg !== undefined;

  try {
    await setDoc(doc(db, 'households', householdId, 'catalogItems', catalogId), payloadWithExtras);
    return catalogId;
  } catch (error) {
    if (hasExtras && isFirestorePermissionError(error)) {
      try {
        await setDoc(doc(db, 'households', householdId, 'catalogItems', catalogId), basePayload);
        return catalogId;
      } catch (retryError) {
        handleFirestoreError(retryError, OperationType.CREATE, path);
      }
    }
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateCatalogItem(
  householdId: string,
  catalogItem: CatalogItem,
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
  allListItems: ShoppingItem[] = [],
): Promise<number> {
  const path = `households/${householdId}/catalogItems/${catalogItem.id}`;
  const description = updates.description.trim().slice(0, 120);
  if (!description) throw new Error('Informe a descrição do item.');
  const normalizedKey = normalizeProductKey(description);
  const ean = normalizeEan(updates.ean);
  const photoThumb = (updates.photoThumb || '').slice(0, 25000);
  const defaultUnit = normalizeUnit(updates.defaultUnit);
  const rawPackQty =
    'packQuantity' in updates ? updates.packQuantity : catalogItem.packQuantity;
  const cleanPackQty = sanitizePackQuantity(defaultUnit, rawPackQty);
  const rawWeightKg =
    'weightKg' in updates ? updates.weightKg : catalogItem.weightKg;
  const cleanWeightKg = sanitizeWeightKg(defaultUnit, rawWeightKg);

  setLocalPackQuantity(householdId, catalogItem.id, cleanPackQty);
  setLocalWeightKg(householdId, catalogItem.id, cleanWeightKg);

  // Propagate updated EAN and photoThumb to matching items already in shopping lists
  const matchingItems = allListItems
    .filter((it) => {
      const sameOldEan = Boolean(catalogItem.ean && it.ean && it.ean === catalogItem.ean);
      const sameNewEan = Boolean(ean && it.ean && it.ean === ean);
      const sameOldKey = it.normalizedKey === catalogItem.normalizedKey;
      const sameNewKey = it.normalizedKey === normalizedKey;
      const matches = sameOldEan || sameNewEan || sameOldKey || sameNewKey;
      if (!matches) return false;
      const currentEan = it.ean || '';
      const currentPhoto = it.photoThumb || '';
      return currentEan !== ean || (photoThumb !== '' && currentPhoto !== photoThumb);
    })
    .slice(0, 200);

  const commitUpdate = async (includeOptionalFields: boolean) => {
    const batch = writeBatch(db);
    const catalogPayload: Record<string, unknown> = {
      description,
      normalizedKey,
      ean,
      brand: updates.brand.trim().slice(0, 80),
      category: updates.category.trim().slice(0, 60),
      defaultUnit,
      lastUnitPrice: roundMoney(updates.lastUnitPrice),
      photoThumb,
      updatedAt: serverTimestamp(),
    };
    if (includeOptionalFields) {
      if (cleanPackQty !== undefined) {
        catalogPayload.packQuantity = cleanPackQty;
      } else if (catalogItem.packQuantity !== undefined) {
        catalogPayload.packQuantity = deleteField();
      }
      if (cleanWeightKg !== undefined) {
        catalogPayload.weightKg = cleanWeightKg;
      } else if (catalogItem.weightKg !== undefined) {
        catalogPayload.weightKg = deleteField();
      }
    }
    batch.update(doc(db, 'households', householdId, 'catalogItems', catalogItem.id), catalogPayload);

    for (const item of matchingItems) {
      batch.update(doc(db, 'households', householdId, 'items', item.id), {
        ean,
        photoThumb: photoThumb || item.photoThumb || '',
        updatedAt: serverTimestamp(),
      });
    }

    await batch.commit();
  };

  const hasOptionalChange =
    cleanPackQty !== undefined ||
    catalogItem.packQuantity !== undefined ||
    cleanWeightKg !== undefined ||
    catalogItem.weightKg !== undefined;

  try {
    await commitUpdate(hasOptionalChange);
    return matchingItems.length;
  } catch (error) {
    if (hasOptionalChange && isFirestorePermissionError(error)) {
      try {
        await commitUpdate(false);
        return matchingItems.length;
      } catch (retryError) {
        handleFirestoreError(retryError, OperationType.UPDATE, path);
      }
    }
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteCatalogItem(householdId: string, catalogId: string): Promise<void> {
  const path = `households/${householdId}/catalogItems/${catalogId}`;
  setLocalPackQuantity(householdId, catalogId, undefined);
  setLocalWeightKg(householdId, catalogId, undefined);
  try {
    await deleteDoc(doc(db, 'households', householdId, 'catalogItems', catalogId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function mergeCatalogItems(
  householdId: string,
  primary: CatalogItem,
  duplicates: CatalogItem[],
  allListItems: ShoppingItem[],
): Promise<{ mergedCount: number; updatedHistoryItems: number; mergedDescription: string }> {
  const uniqueDuplicates = duplicates.filter((d) => d.id !== primary.id);
  if (uniqueDuplicates.length === 0) {
    return { mergedCount: 0, updatedHistoryItems: 0, mergedDescription: primary.description };
  }

  const path = `households/${householdId}/catalogItems/${primary.id}`;
  const merged = buildMergedCatalogPreview(primary, uniqueDuplicates);
  const finalDescription = merged.description.trim().slice(0, 120) || primary.description;
  const finalNormalizedKey = normalizeProductKey(finalDescription);
  const finalEan = normalizeEan(merged.ean);
  const finalUnit = normalizeUnit(merged.defaultUnit);
  const finalPhoto = (merged.photoThumb || '').slice(0, 60000);
  const cleanPackQty = sanitizePackQuantity(finalUnit, merged.packQuantity);
  const cleanWeightKg = sanitizeWeightKg(finalUnit, merged.weightKg);

  // Sync localStorage packQuantity / weightKg for primary and clear duplicates
  setLocalPackQuantity(householdId, primary.id, cleanPackQty);
  setLocalWeightKg(householdId, primary.id, cleanWeightKg);
  for (const dup of uniqueDuplicates) {
    setLocalPackQuantity(householdId, dup.id, undefined);
    setLocalWeightKg(householdId, dup.id, undefined);
  }

  // Collect all EANs and normalized keys from primary + duplicates to locate every historical purchase record
  const mergedItemsAll = [primary, ...uniqueDuplicates];
  const sourceEans = new Set<string>();
  const sourceKeys = new Set<string>();
  for (const cat of mergedItemsAll) {
    const clean = normalizeEan(cat.ean);
    if (clean.length >= 4) sourceEans.add(clean);
    if (cat.normalizedKey) sourceKeys.add(cat.normalizedKey);
    const derivedKey = normalizeProductKey(cat.description);
    if (derivedKey) sourceKeys.add(derivedKey);
  }
  if (finalEan.length >= 4) sourceEans.add(finalEan);
  if (finalNormalizedKey) sourceKeys.add(finalNormalizedKey);

  // Determine which purchase history records need harmonizing so price comparisons & averages stay 100% unified
  const useEanMatch = finalEan.length >= 4;
  const itemsToHarmonize = allListItems.filter((it) => {
    const itemEan = normalizeEan(it.ean);
    const matchesEan = itemEan.length >= 4 && sourceEans.has(itemEan);
    const matchesKey = sourceKeys.has(it.normalizedKey);
    if (!matchesEan && !matchesKey) return false;

    const currentPhoto = it.photoThumb || '';
    const needsPhoto = Boolean(finalPhoto) && currentPhoto === '';

    if (useEanMatch) {
      return itemEan !== finalEan || needsPhoto;
    }
    return it.normalizedKey !== finalNormalizedKey || itemEan !== finalEan || needsPhoto;
  });

  // 1. Update primary catalog document + delete duplicate catalog documents atomically
  const buildPrimaryPayload = (includeOptionalFields: boolean): Record<string, unknown> => {
    const payload: Record<string, unknown> = {
      description: finalDescription,
      normalizedKey: finalNormalizedKey,
      ean: finalEan,
      brand: merged.brand.trim().slice(0, 80),
      category: merged.category.trim().slice(0, 60),
      defaultUnit: finalUnit,
      lastUnitPrice: roundMoney(merged.lastUnitPrice),
      photoThumb: finalPhoto,
      updatedAt: serverTimestamp(),
    };
    if (includeOptionalFields) {
      if (cleanPackQty !== undefined) {
        payload.packQuantity = cleanPackQty;
      } else if (primary.packQuantity !== undefined) {
        payload.packQuantity = deleteField();
      }
      if (cleanWeightKg !== undefined) {
        payload.weightKg = cleanWeightKg;
      } else if (primary.weightKg !== undefined) {
        payload.weightKg = deleteField();
      }
    }
    return payload;
  };

  const commitCatalogConsolidation = async (includeOptionalFields: boolean) => {
    // Chunk duplicate deletions if unusually large (keep <= 350 ops per batch)
    const firstChunkDups = uniqueDuplicates.slice(0, 340);
    const restDups = uniqueDuplicates.slice(340);

    const batch = writeBatch(db);
    batch.update(
      doc(db, 'households', householdId, 'catalogItems', primary.id),
      buildPrimaryPayload(includeOptionalFields),
    );
    for (const dup of firstChunkDups) {
      batch.delete(doc(db, 'households', householdId, 'catalogItems', dup.id));
    }
    await batch.commit();

    for (let i = 0; i < restDups.length; i += 350) {
      const extraBatch = writeBatch(db);
      for (const dup of restDups.slice(i, i + 350)) {
        extraBatch.delete(doc(db, 'households', householdId, 'catalogItems', dup.id));
      }
      await extraBatch.commit();
    }
  };

  const hasOptionalChange =
    cleanPackQty !== undefined ||
    primary.packQuantity !== undefined ||
    cleanWeightKg !== undefined ||
    primary.weightKg !== undefined;

  try {
    await commitCatalogConsolidation(hasOptionalChange);
  } catch (error) {
    if (hasOptionalChange && isFirestorePermissionError(error)) {
      try {
        await commitCatalogConsolidation(false);
      } catch (retryError) {
        handleFirestoreError(retryError, OperationType.UPDATE, path);
      }
    } else {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
  }

  // 2. Harmonize historical shopping list items without ever altering prices, quantities, units, or supermarkets
  if (itemsToHarmonize.length > 0) {
    const itemsPath = `households/${householdId}/items`;
    try {
      for (let i = 0; i < itemsToHarmonize.length; i += 350) {
        const chunk = itemsToHarmonize.slice(i, i + 350);
        const batch = writeBatch(db);
        for (const item of chunk) {
          const itemRef = doc(db, 'households', householdId, 'items', item.id);
          const nextPhoto = item.photoThumb || finalPhoto || '';
          if (useEanMatch) {
            batch.update(itemRef, {
              ean: finalEan,
              photoThumb: nextPhoto,
              updatedAt: serverTimestamp(),
            });
          } else {
            batch.update(itemRef, {
              description: finalDescription,
              normalizedKey: finalNormalizedKey,
              ean: finalEan,
              quantity: item.quantity,
              unit: item.unit,
              unitPrice: item.unitPrice,
              totalPrice: item.totalPrice,
              photoThumb: nextPhoto,
              updatedAt: serverTimestamp(),
            });
          }
        }
        await batch.commit();
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, itemsPath);
    }
  }

  return {
    mergedCount: uniqueDuplicates.length,
    updatedHistoryItems: itemsToHarmonize.length,
    mergedDescription: finalDescription,
  };
}

export async function upsertCatalogItemsFromEntries(
  householdId: string,
  uid: string,
  existingCatalog: CatalogItem[],
  entries: Array<{
    description: string;
    ean?: string;
    brand?: string;
    category?: string;
    unit: ItemUnit;
    unitPrice: number;
    photoThumb?: string;
  }>,
  options?: {
    overwritePhotoWithIncoming?: boolean;
    allListItems?: ShoppingItem[];
  },
): Promise<{ created: number; updated: number }> {
  const path = `households/${householdId}/catalogItems`;
  const byEan = new Map<string, CatalogItem>();
  const byKey = new Map<string, CatalogItem>();
  existingCatalog.forEach((c) => {
    if (c.ean) byEan.set(c.ean, c);
    byKey.set(c.normalizedKey, c);
  });

  // Deduplicate incoming entries within the same batch
  const deduped = new Map<
    string,
    {
      description: string;
      normalizedKey: string;
      ean: string;
      brand?: string;
      category?: string;
      unit: ItemUnit;
      unitPrice: number;
      photoThumb: string;
    }
  >();

  for (const raw of entries) {
    const description = raw.description.trim().slice(0, 120);
    if (!description) continue;
    const normalizedKey = normalizeProductKey(description);
    const ean = normalizeEan(raw.ean);
    const key = ean.length >= 4 ? `ean:${ean}` : `name:${normalizedKey}`;
    const prev = deduped.get(key);
    const incomingBrand =
      raw.brand !== undefined ? raw.brand.trim().slice(0, 80) : prev?.brand;
    const incomingCategory =
      raw.category !== undefined ? raw.category.trim().slice(0, 60) : prev?.category;
    deduped.set(key, {
      description: prev?.description || description,
      normalizedKey,
      ean: ean || prev?.ean || '',
      brand: incomingBrand,
      category: incomingCategory,
      unit: normalizeUnit(raw.unit),
      unitPrice: roundMoney(raw.unitPrice) > 0 ? roundMoney(raw.unitPrice) : (prev?.unitPrice ?? 0),
      photoThumb: (raw.photoThumb || prev?.photoThumb || '').slice(0, 25000),
    });
  }

  let created = 0;
  let updated = 0;
  const ops: Array<() => void> = [];
  const batch = writeBatch(db);
  const overwritePhoto = Boolean(options?.overwritePhotoWithIncoming);
  const allListItems = options?.allListItems ?? [];

  for (const entry of deduped.values()) {
    if (ops.length >= 300) break;
    const existing =
      (entry.ean ? byEan.get(entry.ean) : undefined) ?? byKey.get(entry.normalizedKey);

    if (existing) {
      const nextPrice = entry.unitPrice > 0 ? entry.unitPrice : existing.lastUnitPrice;
      const nextEan = existing.ean || entry.ean;
      // Preserve user's saved default photo unless user explicitly set a new photo on this item
      const nextPhoto =
        overwritePhoto && entry.photoThumb
          ? entry.photoThumb
          : existing.photoThumb || entry.photoThumb;
      const nextBrand = existing.brand || (entry.brand ?? '');
      const nextCategory =
        entry.category !== undefined ? entry.category : existing.category;
      const changed =
        nextPrice !== existing.lastUnitPrice ||
        nextEan !== existing.ean ||
        nextPhoto !== existing.photoThumb ||
        nextBrand !== existing.brand ||
        nextCategory !== existing.category;
      if (changed) {
        ops.push(() => {
          const payload: Record<string, unknown> = {
            lastUnitPrice: nextPrice,
            ean: nextEan,
            photoThumb: nextPhoto,
            defaultUnit: existing.defaultUnit,
            updatedAt: serverTimestamp(),
          };
          if (nextBrand !== existing.brand) {
            payload.brand = nextBrand;
          }
          if (nextCategory !== existing.category) {
            payload.category = nextCategory;
          }
          batch.update(doc(db, 'households', householdId, 'catalogItems', existing.id), payload);
        });
        updated += 1;
      }

      // If user explicitly updated the item's photo, propagate it as default across existing list entries
      if (overwritePhoto && entry.photoThumb && allListItems.length > 0) {
        const matchingItems = allListItems
          .filter((it) => {
            const sameEan = Boolean(nextEan && it.ean && it.ean === nextEan);
            const sameKey = it.normalizedKey === existing.normalizedKey || it.normalizedKey === entry.normalizedKey;
            return (sameEan || sameKey) && (it.photoThumb || '') !== entry.photoThumb;
          })
          .slice(0, 100);
        for (const it of matchingItems) {
          if (ops.length >= 380) break;
          ops.push(() => {
            batch.update(doc(db, 'households', householdId, 'items', it.id), {
              ean: it.ean || nextEan,
              photoThumb: entry.photoThumb,
              updatedAt: serverTimestamp(),
            });
          });
        }
      }
    } else {
      const catalogId = generateSafeId('cat');
      ops.push(() => {
        batch.set(doc(db, 'households', householdId, 'catalogItems', catalogId), {
          householdId,
          description: entry.description,
          normalizedKey: entry.normalizedKey,
          ean: entry.ean,
          brand: entry.brand ?? '',
          category: entry.category ?? '',
          defaultUnit: entry.unit,
          lastUnitPrice: entry.unitPrice,
          photoThumb: entry.photoThumb,
          createdBy: uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      });
      created += 1;
    }
  }

  if (ops.length === 0) return { created: 0, updated: 0 };

  try {
    ops.forEach((fn) => fn());
    await batch.commit();
    return { created, updated };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

// -----------------------------------------------------------------------------
// Categories (Cadastro de Categorias)
// -----------------------------------------------------------------------------

export async function createCategory(
  householdId: string,
  uid: string,
  input: {
    name: string;
    description?: string;
  },
  existingCategories: ProductCategory[] = [],
  options?: { returnExistingIfDuplicate?: boolean },
): Promise<ProductCategory> {
  const name = input.name.trim().slice(0, 60);
  if (!name) throw new Error('Informe o nome da categoria.');
  const normalizedName = normalizeCategoryName(name);
  const existing = existingCategories.find((c) => c.normalizedName === normalizedName);
  if (existing) {
    if (options?.returnExistingIfDuplicate) return existing;
    throw new Error(`A categoria "${existing.name}" já está cadastrada.`);
  }

  const categoryId = generateSafeId('ctg');
  const path = `households/${householdId}/categories/${categoryId}`;
  const description = (input.description || '').trim().slice(0, 160);

  try {
    await setDoc(doc(db, 'households', householdId, 'categories', categoryId), {
      householdId,
      name,
      normalizedName,
      description,
      createdBy: uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return {
      id: categoryId,
      householdId,
      name,
      normalizedName,
      description,
      createdBy: uid,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateCategory(
  householdId: string,
  category: ProductCategory,
  updates: {
    name: string;
    description: string;
  },
  existingCategories: ProductCategory[] = [],
  catalogItems: CatalogItem[] = [],
): Promise<number> {
  const name = updates.name.trim().slice(0, 60);
  if (!name) throw new Error('Informe o nome da categoria.');
  const normalizedName = normalizeCategoryName(name);
  const duplicate = existingCategories.find(
    (c) => c.id !== category.id && c.normalizedName === normalizedName,
  );
  if (duplicate) {
    throw new Error(`Já existe outra categoria chamada "${duplicate.name}".`);
  }

  const path = `households/${householdId}/categories/${category.id}`;
  const description = updates.description.trim().slice(0, 160);
  const affectedCatalog =
    name !== category.name
      ? catalogItems
          .filter(
            (item) =>
              item.category &&
              normalizeCategoryName(item.category) === category.normalizedName,
          )
          .slice(0, 300)
      : [];

  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'households', householdId, 'categories', category.id), {
      name,
      normalizedName,
      description,
      updatedAt: serverTimestamp(),
    });

    for (const item of affectedCatalog) {
      batch.update(doc(db, 'households', householdId, 'catalogItems', item.id), {
        category: name,
        updatedAt: serverTimestamp(),
      });
    }

    await batch.commit();
    return affectedCatalog.length;
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteCategory(
  householdId: string,
  category: ProductCategory,
  catalogItems: CatalogItem[] = [],
): Promise<number> {
  const path = `households/${householdId}/categories/${category.id}`;
  const affectedCatalog = catalogItems
    .filter(
      (item) =>
        item.category &&
        normalizeCategoryName(item.category) === category.normalizedName,
    )
    .slice(0, 300);

  try {
    const batch = writeBatch(db);
    batch.delete(doc(db, 'households', householdId, 'categories', category.id));
    for (const item of affectedCatalog) {
      batch.update(doc(db, 'households', householdId, 'catalogItems', item.id), {
        category: '',
        updatedAt: serverTimestamp(),
      });
    }
    await batch.commit();
    return affectedCatalog.length;
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function seedDefaultCategories(
  householdId: string,
  uid: string,
  existingCategories: ProductCategory[] = [],
): Promise<number> {
  const path = `households/${householdId}/categories`;
  const existingNorms = new Set(existingCategories.map((c) => c.normalizedName));
  const missing = ITEM_CATEGORIES.filter((name) => !existingNorms.has(normalizeCategoryName(name)));
  if (missing.length === 0) return 0;

  try {
    const batch = writeBatch(db);
    for (const name of missing) {
      const categoryId = generateSafeId('ctg');
      batch.set(doc(db, 'households', householdId, 'categories', categoryId), {
        householdId,
        name: name.slice(0, 60),
        normalizedName: normalizeCategoryName(name),
        description: '',
        createdBy: uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    await batch.commit();
    return missing.length;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function syncCategoriesFromCatalog(
  householdId: string,
  uid: string,
  existingCategories: ProductCategory[] = [],
  catalogItems: CatalogItem[] = [],
): Promise<number> {
  const path = `households/${householdId}/categories`;
  const seen = new Set(existingCategories.map((c) => c.normalizedName));
  const toAdd: string[] = [];

  for (const item of catalogItems) {
    const clean = (item.category || '').trim().slice(0, 60);
    if (!clean) continue;
    const norm = normalizeCategoryName(clean);
    if (seen.has(norm)) continue;
    seen.add(norm);
    toAdd.push(clean);
  }

  if (toAdd.length === 0) return 0;

  try {
    const batch = writeBatch(db);
    for (const name of toAdd.slice(0, 100)) {
      const categoryId = generateSafeId('ctg');
      batch.set(doc(db, 'households', householdId, 'categories', categoryId), {
        householdId,
        name,
        normalizedName: normalizeCategoryName(name),
        description: '',
        createdBy: uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    await batch.commit();
    return toAdd.length;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

// -----------------------------------------------------------------------------
// Supermarkets (Cadastro de Supermercados)
// -----------------------------------------------------------------------------

export async function createSupermarket(
  householdId: string,
  uid: string,
  input: {
    name: string;
    legalName?: string;
    cnpj?: string;
    address?: string;
    city?: string;
    notes?: string;
  },
): Promise<string> {
  const supermarketId = generateSafeId('mkt');
  const path = `households/${householdId}/supermarkets/${supermarketId}`;
  const name = input.name.trim().slice(0, 80);
  if (!name) throw new Error('Informe o nome do supermercado.');

  try {
    await setDoc(doc(db, 'households', householdId, 'supermarkets', supermarketId), {
      householdId,
      name,
      normalizedName: normalizeSupermarketName(name),
      legalName: (input.legalName || '').trim().slice(0, 120),
      cnpj: sanitizeCnpj(input.cnpj),
      address: (input.address || '').trim().slice(0, 180),
      city: (input.city || '').trim().slice(0, 80),
      notes: (input.notes || '').trim().slice(0, 200),
      createdBy: uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return supermarketId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateSupermarket(
  householdId: string,
  supermarketId: string,
  updates: {
    name: string;
    legalName: string;
    cnpj: string;
    address: string;
    city: string;
    notes: string;
  },
): Promise<void> {
  const path = `households/${householdId}/supermarkets/${supermarketId}`;
  const name = updates.name.trim().slice(0, 80);
  if (!name) throw new Error('Informe o nome do supermercado.');

  try {
    await updateDoc(doc(db, 'households', householdId, 'supermarkets', supermarketId), {
      name,
      normalizedName: normalizeSupermarketName(name),
      legalName: updates.legalName.trim().slice(0, 120),
      cnpj: sanitizeCnpj(updates.cnpj),
      address: updates.address.trim().slice(0, 180),
      city: updates.city.trim().slice(0, 80),
      notes: updates.notes.trim().slice(0, 200),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteSupermarket(householdId: string, supermarketId: string): Promise<void> {
  const path = `households/${householdId}/supermarkets/${supermarketId}`;
  try {
    await deleteDoc(doc(db, 'households', householdId, 'supermarkets', supermarketId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function upsertSupermarketFromReceipt(
  householdId: string,
  uid: string,
  existingSupermarkets: Supermarket[],
  meta: ParsedSupermarketMeta,
): Promise<string | null> {
  const name = meta.name.trim().slice(0, 80);
  if (!name) return null;

  const normalizedName = normalizeSupermarketName(name);
  const incomingCnpj = sanitizeCnpj(meta.cnpj);
  const incomingCnpjNum = cnpjDigits(incomingCnpj);
  const incomingLegal = (meta.legalName || '').trim().slice(0, 120);
  const incomingAddress = (meta.address || '').trim().slice(0, 180);
  const incomingCity = (meta.city || '').trim().slice(0, 80);

  const match = existingSupermarkets.find((s) => {
    if (incomingCnpjNum.length === 14 && cnpjDigits(s.cnpj) === incomingCnpjNum) return true;
    return s.normalizedName === normalizedName;
  });

  if (match) {
    const nextLegal = match.legalName || incomingLegal;
    const nextCnpj = match.cnpj || incomingCnpj;
    const nextAddress = match.address || incomingAddress;
    const nextCity = match.city || incomingCity;
    const changed =
      nextLegal !== match.legalName ||
      nextCnpj !== match.cnpj ||
      nextAddress !== match.address ||
      nextCity !== match.city;
    if (changed) {
      await updateSupermarket(householdId, match.id, {
        name: match.name,
        legalName: nextLegal,
        cnpj: nextCnpj,
        address: nextAddress,
        city: nextCity,
        notes: match.notes || '',
      });
    }
    return match.id;
  }

  return createSupermarket(householdId, uid, {
    name,
    legalName: incomingLegal,
    cnpj: incomingCnpj,
    address: incomingAddress,
    city: incomingCity,
    notes: '',
  });
}

/**
 * Explicit user-triggered demo loader: creates 4 realistic supermarket purchases
 * with overlapping items and EANs so the comparative dashboard, catalog, and
 * supermarket directory can be explored immediately.
 */
export async function loadSampleFourPurchases(
  householdId: string,
  uid: string,
  userName: string,
  existingCatalog: CatalogItem[] = [],
  existingSupermarkets: Supermarket[] = [],
): Promise<void> {
  const now = new Date();
  const daysAgo = (days: number) => {
    const d = new Date(now.getTime() - days * 86400000);
    return d.toISOString().slice(0, 10);
  };

  const sampleSupermarkets: ParsedSupermarketMeta[] = [
    {
      name: 'Carrefour',
      legalName: 'CARREFOUR COMÉRCIO E INDÚSTRIA LTDA',
      cnpj: '45.543.915/0001-81',
      address: 'Av. Rebouças, 3970 - Pinheiros',
      city: 'São Paulo / SP',
    },
    {
      name: 'Assaí Atacadista',
      legalName: 'SENDAS DISTRIBUIDORA S/A',
      cnpj: '06.057.223/0001-71',
      address: 'Av. Aricanduva, 5555 - Vila Matilde',
      city: 'São Paulo / SP',
    },
    {
      name: 'Pão de Açúcar',
      legalName: 'COMPANHIA BRASILEIRA DE DISTRIBUIÇÃO',
      cnpj: '47.508.411/0001-56',
      address: 'Rua Teodoro Sampaio, 1933 - Pinheiros',
      city: 'São Paulo / SP',
    },
  ];

  const sampleTrips: Array<{
    title: string;
    supermarket: string;
    purchaseDate: string;
    source: ListSource;
    status: ListStatus;
    items: DraftReceiptItem[];
  }> = [
    {
      title: 'Compra do Mês — Outubro',
      supermarket: 'Carrefour',
      purchaseDate: daysAgo(45),
      source: 'xml',
      status: 'completed',
      items: [
        { tempId: 's1', description: 'Arroz Tio João 5kg', ean: '7893500024996', quantity: 2, unit: 'pct', unitPrice: 29.9 },
        { tempId: 's2', description: 'Feijão Carioca Camil 1kg', ean: '7896006711117', quantity: 3, unit: 'pct', unitPrice: 8.9 },
        { tempId: 's3', description: 'Leite Integral Piracanjuba 1L', ean: '7898215151784', quantity: 6, unit: 'L', unitPrice: 5.59 },
        { tempId: 's4', description: 'Café Pilão 500g', ean: '7896089011357', quantity: 2, unit: 'pct', unitPrice: 18.5 },
        { tempId: 's5', description: 'Azeite Extra Virgem Gallo 500ml', ean: '5601252101015', quantity: 1, unit: 'un', unitPrice: 41.9 },
        { tempId: 's6', description: 'Peito de Frango Sassami', quantity: 2, unit: 'kg', unitPrice: 23.9 },
      ],
    },
    {
      title: 'Reposição Quinzenal',
      supermarket: 'Assaí Atacadista',
      purchaseDate: daysAgo(30),
      source: 'xml',
      status: 'completed',
      items: [
        { tempId: 's7', description: 'Arroz Tio João 5kg', ean: '7893500024996', quantity: 2, unit: 'pct', unitPrice: 26.8 },
        { tempId: 's8', description: 'Feijão Carioca Camil 1kg', ean: '7896006711117', quantity: 2, unit: 'pct', unitPrice: 7.99 },
        { tempId: 's9', description: 'Leite Integral Piracanjuba 1L', ean: '7898215151784', quantity: 8, unit: 'L', unitPrice: 4.99 },
        { tempId: 's10', description: 'Café Pilão 500g', ean: '7896089011357', quantity: 2, unit: 'pct', unitPrice: 19.2 },
        { tempId: 's11', description: 'Detergente Ypê Neutro 500ml', ean: '7896098900208', quantity: 4, unit: 'un', unitPrice: 2.39 },
        { tempId: 's12', description: 'Peito de Frango Sassami', quantity: 1.5, unit: 'kg', unitPrice: 20.9 },
      ],
    },
    {
      title: 'Compra da Semana',
      supermarket: 'Pão de Açúcar',
      purchaseDate: daysAgo(15),
      source: 'pdf',
      status: 'completed',
      items: [
        { tempId: 's13', description: 'Arroz Tio João 5kg', ean: '7893500024996', quantity: 1, unit: 'pct', unitPrice: 31.5 },
        { tempId: 's14', description: 'Leite Integral Piracanjuba 1L', ean: '7898215151784', quantity: 6, unit: 'L', unitPrice: 5.89 },
        { tempId: 's15', description: 'Café Pilão 500g', ean: '7896089011357', quantity: 1, unit: 'pct', unitPrice: 21.9 },
        { tempId: 's16', description: 'Azeite Extra Virgem Gallo 500ml', ean: '5601252101015', quantity: 1, unit: 'un', unitPrice: 44.5 },
        { tempId: 's17', description: 'Detergente Ypê Neutro 500ml', ean: '7896098900208', quantity: 3, unit: 'un', unitPrice: 2.79 },
        { tempId: 's18', description: 'Banana Prata', quantity: 1.8, unit: 'kg', unitPrice: 7.99 },
      ],
    },
    {
      title: 'Lista Atual — Mercado',
      supermarket: 'Assaí Atacadista',
      purchaseDate: daysAgo(1),
      source: 'manual',
      status: 'active',
      items: [
        { tempId: 's19', description: 'Arroz Tio João 5kg', ean: '7893500024996', quantity: 2, unit: 'pct', unitPrice: 27.9 },
        { tempId: 's20', description: 'Feijão Carioca Camil 1kg', ean: '7896006711117', quantity: 3, unit: 'pct', unitPrice: 8.49 },
        { tempId: 's21', description: 'Leite Integral Piracanjuba 1L', ean: '7898215151784', quantity: 6, unit: 'L', unitPrice: 5.19 },
        { tempId: 's22', description: 'Café Pilão 500g', ean: '7896089011357', quantity: 2, unit: 'pct', unitPrice: 20.5 },
        { tempId: 's23', description: 'Azeite Extra Virgem Gallo 500ml', ean: '5601252101015', quantity: 1, unit: 'un', unitPrice: 38.9 },
        { tempId: 's24', description: 'Peito de Frango Sassami', quantity: 2, unit: 'kg', unitPrice: 21.5 },
      ],
    },
  ];

  for (const mkt of sampleSupermarkets) {
    await upsertSupermarketFromReceipt(householdId, uid, existingSupermarkets, mkt);
  }

  for (const trip of sampleTrips) {
    await createShoppingListWithItems(
      householdId,
      uid,
      userName,
      {
        title: trip.title,
        supermarket: trip.supermarket,
        purchaseDate: trip.purchaseDate,
        source: trip.source,
        status: trip.status,
      },
      trip.items,
      existingCatalog,
    );
  }

  await upsertCatalogItemsFromEntries(
    householdId,
    uid,
    existingCatalog,
    sampleTrips.flatMap((t) =>
      t.items.map((i) => ({
        description: i.description,
        ean: i.ean,
        unit: i.unit,
        unitPrice: i.unitPrice,
        photoThumb: i.photoThumb,
      })),
    ),
  );
}
