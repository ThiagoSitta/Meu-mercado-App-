import type { CatalogItem, ItemUnit, ShoppingItem, ShoppingList } from '../types';
import {
  getProductMatchKey,
  normalizeEan,
  normalizeSupermarketName,
  roundMoney,
} from './format';

export interface ProductAverageSummary {
  matchKey: string;
  avgBoughtUnit: number;
  avgIndividualUnit: number;
  packQuantity: number | null;
  primaryUnit: ItemUnit;
  purchaseCount: number;
  supermarketCount: number;
  cheapestSupermarket: string | null;
  cheapestAvgBoughtUnit: number | null;
  source: 'history' | 'catalog';
}

export interface ProductAverageLookup {
  byMatchKey: Map<string, ProductAverageSummary>;
  byNormalizedName: Map<string, ProductAverageSummary>;
  find: (params: { ean?: string; normalizedKey: string }) => ProductAverageSummary | null;
}

/**
 * Builds a fast lookup of historical average prices per product across all purchases
 * and supermarkets. Optionally excludes a specific listId (e.g. the currently edited
 * active shopping list) so the benchmark remains stable while the user enters live
 * shelf prices at the market.
 */
export function buildProductAverageLookup(
  allItems: ShoppingItem[],
  lists: ShoppingList[],
  catalogItems: CatalogItem[],
  excludeListId?: string | null,
): ProductAverageLookup {
  const listMap = new Map<string, ShoppingList>();
  lists.forEach((l) => listMap.set(l.id, l));

  const catalogByEan = new Map<string, CatalogItem>();
  const catalogByKey = new Map<string, CatalogItem>();
  catalogItems.forEach((c) => {
    if (c.ean) catalogByEan.set(c.ean, c);
    catalogByKey.set(c.normalizedKey, c);
  });

  interface Bucket {
    matchKey: string;
    normalizedKey: string;
    catalogItem: CatalogItem | null;
    totalSpent: number;
    totalBoughtQty: number;
    purchaseCount: number;
    unitCounts: Map<ItemUnit, number>;
    markets: Map<string, { name: string; spent: number; qty: number }>;
  }

  const buckets = new Map<string, Bucket>();

  for (const item of allItems) {
    if (excludeListId && item.listId === excludeListId) continue;
    const list = listMap.get(item.listId);
    if (!list || list.status !== 'completed') continue;

    const qty = item.quantity > 0 ? item.quantity : 1;
    const spent =
      item.totalPrice > 0 ? roundMoney(item.totalPrice) : roundMoney(qty * item.unitPrice);
    if (spent <= 0 && item.unitPrice <= 0) continue;

    const cleanEan = normalizeEan(item.ean);
    const matchedCatalog =
      (cleanEan ? catalogByEan.get(cleanEan) : undefined) ??
      catalogByKey.get(item.normalizedKey) ??
      null;
    const effectiveEan = cleanEan || matchedCatalog?.ean || '';
    const effectiveNormKey = matchedCatalog?.normalizedKey || item.normalizedKey;
    const matchKey = getProductMatchKey({ ean: effectiveEan, normalizedKey: effectiveNormKey });

    let bucket = buckets.get(matchKey);
    if (!bucket) {
      bucket = {
        matchKey,
        normalizedKey: effectiveNormKey,
        catalogItem: matchedCatalog,
        totalSpent: 0,
        totalBoughtQty: 0,
        purchaseCount: 0,
        unitCounts: new Map<ItemUnit, number>(),
        markets: new Map(),
      };
      buckets.set(matchKey, bucket);
    } else if (!bucket.catalogItem && matchedCatalog) {
      bucket.catalogItem = matchedCatalog;
    }

    bucket.totalSpent = roundMoney(bucket.totalSpent + spent);
    bucket.totalBoughtQty += qty;
    bucket.purchaseCount += 1;
    bucket.unitCounts.set(item.unit, (bucket.unitCounts.get(item.unit) ?? 0) + 1);

    const marketName = (list.supermarket || 'Supermercado').trim() || 'Supermercado';
    const marketKey = normalizeSupermarketName(marketName) || 'supermercado';
    const prevMarket = bucket.markets.get(marketKey);
    if (!prevMarket) {
      bucket.markets.set(marketKey, { name: marketName, spent, qty });
    } else {
      prevMarket.spent = roundMoney(prevMarket.spent + spent);
      prevMarket.qty += qty;
    }
  }

  const byMatchKey = new Map<string, ProductAverageSummary>();
  const byNormalizedName = new Map<string, ProductAverageSummary>();

  buckets.forEach((b) => {
    if (b.totalBoughtQty <= 0 || b.totalSpent <= 0) return;

    let primaryUnit: ItemUnit = b.catalogItem?.defaultUnit ?? 'un';
    if (!b.catalogItem) {
      let best = -1;
      b.unitCounts.forEach((cnt, u) => {
        if (cnt > best) {
          best = cnt;
          primaryUnit = u;
        }
      });
    }

    const packQuantity =
      b.catalogItem?.defaultUnit === 'pct' &&
      b.catalogItem.packQuantity &&
      b.catalogItem.packQuantity > 1
        ? Math.round(b.catalogItem.packQuantity)
        : null;
    const divisor = packQuantity && packQuantity > 1 ? packQuantity : 1;

    const avgBoughtUnit = roundMoney(b.totalSpent / b.totalBoughtQty);
    const avgIndividualUnit = roundMoney(b.totalSpent / (b.totalBoughtQty * divisor));

    let cheapestSupermarket: string | null = null;
    let cheapestAvgBoughtUnit: number | null = null;
    b.markets.forEach((m) => {
      if (m.qty <= 0) return;
      const mAvg = roundMoney(m.spent / m.qty);
      if (cheapestAvgBoughtUnit === null || mAvg < cheapestAvgBoughtUnit) {
        cheapestAvgBoughtUnit = mAvg;
        cheapestSupermarket = m.name;
      }
    });

    const summary: ProductAverageSummary = {
      matchKey: b.matchKey,
      avgBoughtUnit,
      avgIndividualUnit,
      packQuantity,
      primaryUnit,
      purchaseCount: b.purchaseCount,
      supermarketCount: b.markets.size,
      cheapestSupermarket,
      cheapestAvgBoughtUnit,
      source: 'history',
    };

    byMatchKey.set(b.matchKey, summary);
    if (!byNormalizedName.has(b.normalizedKey)) {
      byNormalizedName.set(b.normalizedKey, summary);
    }
  });

  // Fallback for catalog items that don't yet have historical purchases outside excluded list
  for (const c of catalogItems) {
    if (c.lastUnitPrice <= 0) continue;
    const matchKey = getProductMatchKey({ ean: c.ean, normalizedKey: c.normalizedKey });
    if (byMatchKey.has(matchKey) || byNormalizedName.has(c.normalizedKey)) continue;

    const packQuantity =
      c.defaultUnit === 'pct' && c.packQuantity && c.packQuantity > 1
        ? Math.round(c.packQuantity)
        : null;
    const divisor = packQuantity && packQuantity > 1 ? packQuantity : 1;
    const avgBoughtUnit = roundMoney(c.lastUnitPrice);
    const avgIndividualUnit = roundMoney(avgBoughtUnit / divisor);

    const fallback: ProductAverageSummary = {
      matchKey,
      avgBoughtUnit,
      avgIndividualUnit,
      packQuantity,
      primaryUnit: c.defaultUnit,
      purchaseCount: 0,
      supermarketCount: 0,
      cheapestSupermarket: null,
      cheapestAvgBoughtUnit: null,
      source: 'catalog',
    };

    byMatchKey.set(matchKey, fallback);
    if (!byNormalizedName.has(c.normalizedKey)) {
      byNormalizedName.set(c.normalizedKey, fallback);
    }
  }

  return {
    byMatchKey,
    byNormalizedName,
    find({ ean, normalizedKey }) {
      const cleanEan = normalizeEan(ean);
      if (cleanEan.length >= 4) {
        const hit = byMatchKey.get(`ean:${cleanEan}`);
        if (hit) return hit;
      }
      return byMatchKey.get(`name:${normalizedKey}`) ?? byNormalizedName.get(normalizedKey) ?? null;
    },
  };
}
