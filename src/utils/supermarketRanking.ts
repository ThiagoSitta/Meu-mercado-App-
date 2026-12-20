import type { CatalogItem, ShoppingItem, ShoppingList } from '../types';
import {
  getProductMatchKey,
  isUndefinedSupermarket,
  normalizeEan,
  normalizeProductKey,
  normalizeSupermarketName,
  roundMoney,
} from './format';

export type RankingMatchBasis = 'ean' | 'description';

export interface RankedSupermarketItemComparison {
  matchKey: string;
  matchBasis: RankingMatchBasis;
  ean: string;
  description: string;
  photoThumb: string;
  unit: string;
  marketAvgPrice: number;
  overallMarketsAvgPrice: number;
  cheapestPrice: number;
  cheapestSupermarket: string;
  deltaPct: number;
  isCheapest: boolean;
  marketsComparedCount: number;
}

export interface RankedSupermarketEntry {
  rank: number; // 1..10
  marketKey: string;
  supermarket: string;
  tripsCount: number;
  comparedItemCount: number;
  eanComparedCount: number;
  descriptionComparedCount: number;
  winsCount: number;
  winRatePct: number;
  avgDeltaPct: number; // negative = cheaper than cross-market average
  totalComparedBasket: number;
  benchmarkBasket: number;
  basketDiffAmount: number;
  items: RankedSupermarketItemComparison[];
}

export interface UnrankedSupermarketEntry {
  marketKey: string;
  supermarket: string;
  tripsCount: number;
  uniqueItemCount: number;
}

export interface SupermarketRankingResult {
  ranked: RankedSupermarketEntry[]; // Top 1..10 cheapest supermarkets
  unranked: UnrankedSupermarketEntry[];
  totalComparableProducts: number;
  eanComparableProducts: number;
  descriptionComparableProducts: number;
  totalSupermarketsEvaluated: number;
}

/**
 * Ranks supermarkets from 1st (cheapest) to 10th by comparing identical items
 * purchased across 2+ distinct supermarkets, matching strictly by:
 *   1) EAN code first (from item or linked catalog item)
 *   2) Normalized product description second (only when no EAN is available)
 */
export function buildSupermarketPriceRanking(
  allItems: ShoppingItem[],
  lists: ShoppingList[],
  catalogItems: CatalogItem[],
  options?: { eanOnly?: boolean; maxRank?: number },
): SupermarketRankingResult {
  const eanOnly = Boolean(options?.eanOnly);
  const maxRank = options?.maxRank ?? 10;

  const listMap = new Map<string, ShoppingList>();
  const tripsByMarket = new Map<string, { displayName: string; listIds: Set<string>; itemKeys: Set<string> }>();

  for (const list of lists) {
    if (list.status !== 'completed') continue;
    if (isUndefinedSupermarket(list.supermarket)) continue;
    const displayName = list.supermarket.trim();
    const marketKey = normalizeSupermarketName(displayName);
    if (!marketKey) continue;

    listMap.set(list.id, list);
    const marketMeta = tripsByMarket.get(marketKey) ?? {
      displayName,
      listIds: new Set<string>(),
      itemKeys: new Set<string>(),
    };
    marketMeta.listIds.add(list.id);
    tripsByMarket.set(marketKey, marketMeta);
  }

  const catalogByEan = new Map<string, CatalogItem>();
  const catalogByKey = new Map<string, CatalogItem>();
  for (const c of catalogItems) {
    const cleanEan = normalizeEan(c.ean);
    if (cleanEan.length >= 4) catalogByEan.set(cleanEan, c);
    if (c.normalizedKey) catalogByKey.set(c.normalizedKey, c);
  }

  interface MarketProductAgg {
    marketKey: string;
    supermarket: string;
    totalSpent: number;
    totalQty: number;
    latestPrice: number;
    latestDate: string;
  }

  interface ProductBucket {
    matchKey: string;
    matchBasis: RankingMatchBasis;
    ean: string;
    description: string;
    photoThumb: string;
    unit: string;
    byMarket: Map<string, MarketProductAgg>;
  }

  const productBuckets = new Map<string, ProductBucket>();

  for (const item of allItems) {
    const parentList = listMap.get(item.listId);
    if (!parentList) continue;

    const qty = item.quantity > 0 ? item.quantity : 1;
    const unitPrice = item.unitPrice > 0 ? item.unitPrice : item.totalPrice > 0 ? roundMoney(item.totalPrice / qty) : 0;
    if (unitPrice <= 0) continue;
    const spent = item.totalPrice > 0 ? roundMoney(item.totalPrice) : roundMoney(qty * unitPrice);

    const marketDisplay = parentList.supermarket.trim();
    const marketKey = normalizeSupermarketName(marketDisplay);
    if (!marketKey) continue;

    // Strict matching order: 1) EAN first -> 2) Normalized description second
    const itemEan = normalizeEan(item.ean);
    const normDescKey = item.normalizedKey || normalizeProductKey(item.description);
    const matchedCatalog =
      (itemEan.length >= 4 ? catalogByEan.get(itemEan) : undefined) ??
      (normDescKey ? catalogByKey.get(normDescKey) : undefined) ??
      null;

    const effectiveEan = itemEan.length >= 4 ? itemEan : normalizeEan(matchedCatalog?.ean);
    const hasValidEan = effectiveEan.length >= 4;
    const matchBasis: RankingMatchBasis = hasValidEan ? 'ean' : 'description';

    if (eanOnly && !hasValidEan) continue;

    const effectiveNormKey = matchedCatalog?.normalizedKey || normDescKey;
    if (!hasValidEan && !effectiveNormKey) continue;

    const matchKey = getProductMatchKey({
      ean: hasValidEan ? effectiveEan : '',
      normalizedKey: effectiveNormKey,
    });

    tripsByMarket.get(marketKey)?.itemKeys.add(matchKey);

    let bucket = productBuckets.get(matchKey);
    if (!bucket) {
      bucket = {
        matchKey,
        matchBasis,
        ean: hasValidEan ? effectiveEan : '',
        description: matchedCatalog?.description || item.description,
        photoThumb: matchedCatalog?.photoThumb || item.photoThumb || '',
        unit: matchedCatalog?.defaultUnit || item.unit,
        byMarket: new Map(),
      };
      productBuckets.set(matchKey, bucket);
    } else {
      if (!bucket.photoThumb && (matchedCatalog?.photoThumb || item.photoThumb)) {
        bucket.photoThumb = matchedCatalog?.photoThumb || item.photoThumb || '';
      }
      if (!bucket.ean && hasValidEan) {
        bucket.ean = effectiveEan;
        bucket.matchBasis = 'ean';
      }
    }

    const existingMarketAgg = bucket.byMarket.get(marketKey);
    if (!existingMarketAgg) {
      bucket.byMarket.set(marketKey, {
        marketKey,
        supermarket: marketDisplay,
        totalSpent: spent,
        totalQty: qty,
        latestPrice: unitPrice,
        latestDate: parentList.purchaseDate,
      });
    } else {
      existingMarketAgg.totalSpent = roundMoney(existingMarketAgg.totalSpent + spent);
      existingMarketAgg.totalQty += qty;
      if (parentList.purchaseDate >= existingMarketAgg.latestDate) {
        existingMarketAgg.latestDate = parentList.purchaseDate;
        existingMarketAgg.latestPrice = unitPrice;
      }
    }
  }

  interface MarketAccumulator {
    marketKey: string;
    supermarket: string;
    eanComparedCount: number;
    descriptionComparedCount: number;
    winsCount: number;
    deltaPctSum: number;
    totalComparedBasket: number;
    benchmarkBasket: number;
    items: RankedSupermarketItemComparison[];
  }

  const marketAccumulators = new Map<string, MarketAccumulator>();
  let totalComparableProducts = 0;
  let eanComparableProducts = 0;
  let descriptionComparableProducts = 0;

  productBuckets.forEach((bucket) => {
    // Must exist in at least 2 distinct supermarkets to fairly compare market pricing
    if (bucket.byMarket.size < 2) return;

    const marketPrices: Array<{
      marketKey: string;
      supermarket: string;
      avgPrice: number;
    }> = [];

    bucket.byMarket.forEach((agg) => {
      if (agg.totalQty <= 0 || agg.totalSpent <= 0) return;
      const avgPrice = roundMoney(agg.totalSpent / agg.totalQty);
      if (avgPrice > 0) {
        marketPrices.push({
          marketKey: agg.marketKey,
          supermarket: agg.supermarket,
          avgPrice,
        });
      }
    });

    if (marketPrices.length < 2) return;

    totalComparableProducts += 1;
    if (bucket.matchBasis === 'ean') eanComparableProducts += 1;
    else descriptionComparableProducts += 1;

    // Cross-market benchmark = unweighted mean across participating supermarkets
    const sumAvgPrices = marketPrices.reduce((acc, mp) => acc + mp.avgPrice, 0);
    const overallMarketsAvgPrice = roundMoney(sumAvgPrices / marketPrices.length);
    if (overallMarketsAvgPrice <= 0) return;

    let cheapestPrice = marketPrices[0].avgPrice;
    let cheapestSupermarket = marketPrices[0].supermarket;
    for (const mp of marketPrices) {
      if (mp.avgPrice < cheapestPrice) {
        cheapestPrice = mp.avgPrice;
        cheapestSupermarket = mp.supermarket;
      }
    }

    for (const mp of marketPrices) {
      const deltaPct = ((mp.avgPrice - overallMarketsAvgPrice) / overallMarketsAvgPrice) * 100;
      const isCheapest = mp.avgPrice <= cheapestPrice + 0.01;

      const acc = marketAccumulators.get(mp.marketKey) ?? {
        marketKey: mp.marketKey,
        supermarket: tripsByMarket.get(mp.marketKey)?.displayName || mp.supermarket,
        eanComparedCount: 0,
        descriptionComparedCount: 0,
        winsCount: 0,
        deltaPctSum: 0,
        totalComparedBasket: 0,
        benchmarkBasket: 0,
        items: [],
      };

      if (bucket.matchBasis === 'ean') acc.eanComparedCount += 1;
      else acc.descriptionComparedCount += 1;
      if (isCheapest) acc.winsCount += 1;
      acc.deltaPctSum += deltaPct;
      acc.totalComparedBasket = roundMoney(acc.totalComparedBasket + mp.avgPrice);
      acc.benchmarkBasket = roundMoney(acc.benchmarkBasket + overallMarketsAvgPrice);

      acc.items.push({
        matchKey: bucket.matchKey,
        matchBasis: bucket.matchBasis,
        ean: bucket.ean,
        description: bucket.description,
        photoThumb: bucket.photoThumb,
        unit: bucket.unit,
        marketAvgPrice: mp.avgPrice,
        overallMarketsAvgPrice,
        cheapestPrice,
        cheapestSupermarket,
        deltaPct,
        isCheapest,
        marketsComparedCount: marketPrices.length,
      });

      marketAccumulators.set(mp.marketKey, acc);
    }
  });

  const rankedRaw: Omit<RankedSupermarketEntry, 'rank'>[] = [];
  marketAccumulators.forEach((acc) => {
    const comparedItemCount = acc.items.length;
    if (comparedItemCount === 0) return;

    const avgDeltaPct = acc.deltaPctSum / comparedItemCount;
    const winRatePct = (acc.winsCount / comparedItemCount) * 100;
    const sortedItems = [...acc.items].sort((a, b) => a.deltaPct - b.deltaPct);

    rankedRaw.push({
      marketKey: acc.marketKey,
      supermarket: acc.supermarket,
      tripsCount: tripsByMarket.get(acc.marketKey)?.listIds.size ?? 0,
      comparedItemCount,
      eanComparedCount: acc.eanComparedCount,
      descriptionComparedCount: acc.descriptionComparedCount,
      winsCount: acc.winsCount,
      winRatePct,
      avgDeltaPct,
      totalComparedBasket: acc.totalComparedBasket,
      benchmarkBasket: acc.benchmarkBasket,
      basketDiffAmount: roundMoney(acc.totalComparedBasket - acc.benchmarkBasket),
      items: sortedItems,
    });
  });

  rankedRaw.sort((a, b) => {
    if (Math.abs(a.avgDeltaPct - b.avgDeltaPct) > 0.05) {
      return a.avgDeltaPct - b.avgDeltaPct; // Most negative (cheapest) first
    }
    if (Math.abs(b.winRatePct - a.winRatePct) > 0.1) {
      return b.winRatePct - a.winRatePct;
    }
    return b.comparedItemCount - a.comparedItemCount;
  });

  const ranked: RankedSupermarketEntry[] = rankedRaw.slice(0, maxRank).map((entry, idx) => ({
    ...entry,
    rank: idx + 1,
  }));

  const rankedKeys = new Set(ranked.map((r) => r.marketKey));
  const unranked: UnrankedSupermarketEntry[] = [];
  tripsByMarket.forEach((meta, marketKey) => {
    if (rankedKeys.has(marketKey)) return;
    unranked.push({
      marketKey,
      supermarket: meta.displayName,
      tripsCount: meta.listIds.size,
      uniqueItemCount: meta.itemKeys.size,
    });
  });
  unranked.sort((a, b) => b.tripsCount - a.tripsCount || a.supermarket.localeCompare(b.supermarket));

  return {
    ranked,
    unranked,
    totalComparableProducts,
    eanComparableProducts,
    descriptionComparableProducts,
    totalSupermarketsEvaluated: tripsByMarket.size,
  };
}
