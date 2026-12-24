import type { CatalogItem, ItemUnit, ShoppingItem, ShoppingList } from '../types';
import {
  isUndefinedSupermarket,
  normalizeEan,
  normalizeProductKey,
  normalizeSupermarketName,
  roundMoney,
} from './format';

export type DuplicateReason = 'same_ean' | 'same_description' | 'similar_description';

export interface DuplicateCatalogGroup {
  id: string;
  reason: DuplicateReason;
  confidence: number; // 0..1
  label: string;
  items: CatalogItem[];
  recommendedPrimaryId: string;
}

export interface MergedCatalogPreview {
  description: string;
  ean: string;
  brand: string;
  category: string;
  defaultUnit: ItemUnit;
  packQuantity?: number;
  weightKg?: number;
  lastUnitPrice: number;
  photoThumb: string;
}

export interface CatalogHistorySummary {
  purchaseCount: number;
  supermarketCount: number;
  supermarkets: string[];
}

const SIMILARITY_STOPWORDS = new Set([
  'de',
  'da',
  'do',
  'das',
  'dos',
  'com',
  'sem',
  'para',
  'por',
  'em',
  'na',
  'no',
  'e',
  'ou',
  'a',
  'o',
  'as',
  'os',
  'um',
  'uma',
  'tipo',
  'tp',
  'trad',
  'tradicional',
  'un',
  'und',
  'unid',
  'unidade',
  'pct',
  'pacote',
  'cx',
  'caixa',
  'emb',
  'embalagem',
  'lata',
  'lt',
  'pet',
  'gf',
  'garrafa',
  'vd',
  'vidro',
  'sc',
  'saco',
  'fd',
  'fardo',
]);

const ABBREVIATION_EXPANSIONS: Array<[RegExp, string]> = [
  [/\brefrig?\.?\b/g, 'refrigerante'],
  [/\bbisc\.?\b/g, 'biscoito'],
  [/\bdeterg\.?\b/g, 'detergente'],
  [/\bdesinf\.?\b/g, 'desinfetante'],
  [/\bamac\.?\b/g, 'amaciante'],
  [/\bmac\.?\b/g, 'macarrao'],
  [/\bacuc\.?\b/g, 'acucar'],
  [/\bleite\s+cond\.?\b/g, 'leite condensado'],
  [/\bleite\s+int\.?\b/g, 'leite integral'],
  [/\bleite\s+desn\.?\b/g, 'leite desnatado'],
  [/\bcr\.?\s+leite\b/g, 'creme leite'],
  [/\bext\.?\s+tom\.?\b/g, 'extrato tomate'],
  [/\bmolho\s+tom\.?\b/g, 'molho tomate'],
  [/\bqj\.?\s+muss\.?\b/g, 'queijo mussarela'],
  [/\bqueijo\s+muss\.?\b/g, 'queijo mussarela'],
  [/\bmarg\.?\b/g, 'margarina'],
  [/\bmant\.?\b/g, 'manteiga'],
  [/\bchoc\.?\b/g, 'chocolate'],
  [/\bachoc\.?\b/g, 'achocolatado'],
  [/\bcerv\.?\b/g, 'cerveja'],
  [/\biog\.?\b/g, 'iogurte'],
  [/\bpres\.?\b/g, 'presunto'],
  [/\bsals\.?\b/g, 'salsicha'],
  [/\brequ?e?ij\.?\b/g, 'requeijao'],
  [/\bfar\.?\s+trigo\b/g, 'farinha trigo'],
  [/\bpapel\s+hig\.?\b/g, 'papel higienico'],
  [/\bol\.?\s+soja\b/g, 'oleo soja'],
  [/\baz\.?\s+oliva\b/g, 'azeite oliva'],
  [/\bsab\.?\s+po\b/g, 'sabao po'],
  [/\bsab\.?\s+liq\.?\b/g, 'sabonete liquido'],
  [/\bint\.?\b/g, 'integral'],
  [/\bdesn\.?\b/g, 'desnatado'],
  [/\bliq\.?\b/g, 'liquido'],
  [/\bconc\.?\b/g, 'concentrado'],
];

function canonicalTextForSimilarity(text: string): string {
  let clean = text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9.,\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  for (const [pattern, replacement] of ABBREVIATION_EXPANSIONS) {
    clean = clean.replace(pattern, replacement);
  }
  return clean.replace(/[.,]/g, ' ').replace(/\s+/g, ' ').trim();
}

interface MeasureSignature {
  dimension: 'mass' | 'volume';
  baseValue: number; // grams or ml
}

function extractMeasures(text: string): MeasureSignature[] {
  const norm = text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  const found: MeasureSignature[] = [];
  const regex = /(\d+(?:[.,]\d+)?)\s*(kg|g|gr|mg|ml|l|lt|litro|litros)\b/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(norm)) !== null) {
    const num = Number.parseFloat(match[1].replace(',', '.'));
    if (!Number.isFinite(num) || num <= 0) continue;
    const unit = match[2];
    if (unit === 'kg') {
      found.push({ dimension: 'mass', baseValue: Math.round(num * 1000) });
    } else if (unit === 'g' || unit === 'gr') {
      found.push({ dimension: 'mass', baseValue: Math.round(num) });
    } else if (unit === 'l' || unit === 'lt' || unit.startsWith('litro')) {
      found.push({ dimension: 'volume', baseValue: Math.round(num * 1000) });
    } else if (unit === 'ml') {
      found.push({ dimension: 'volume', baseValue: Math.round(num) });
    }
  }
  return found;
}

function hasConflictingMeasures(a: MeasureSignature[], b: MeasureSignature[]): boolean {
  for (const ma of a) {
    for (const mb of b) {
      if (ma.dimension !== mb.dimension) continue;
      const ratio = Math.max(ma.baseValue, mb.baseValue) / Math.max(1, Math.min(ma.baseValue, mb.baseValue));
      if (ratio > 1.08) return true;
    }
  }
  return false;
}

function extractSimilarityTokens(text: string): string[] {
  return canonicalTextForSimilarity(text)
    .split(' ')
    .filter((tok) => {
      if (tok.length < 2) return false;
      if (SIMILARITY_STOPWORDS.has(tok)) return false;
      // Ignore standalone measurement tokens (handled separately by extractMeasures)
      if (/^\d+(?:kg|g|gr|ml|l|lt)?$/.test(tok)) return false;
      return true;
    });
}

function computeDescriptionSimilarity(a: CatalogItem, b: CatalogItem): number {
  const normA = canonicalTextForSimilarity(a.description);
  const normB = canonicalTextForSimilarity(b.description);
  if (!normA || !normB) return 0;
  if (normA === normB) return 0.98;

  const measuresA = extractMeasures(a.description);
  const measuresB = extractMeasures(b.description);
  if (hasConflictingMeasures(measuresA, measuresB)) return 0;

  const tokensA = extractSimilarityTokens(a.description);
  const tokensB = extractSimilarityTokens(b.description);
  if (tokensA.length === 0 || tokensB.length === 0) return 0;

  // Require at least 2 meaningful tokens when comparing by similarity (avoid matching single generic words like "Leite")
  if (Math.min(tokensA.length, tokensB.length) < 2) {
    // Only allow if one is a very close prefix/expansion of the other (e.g. "acucar" vs "acucar cristal" is NOT a duplicate)
    return 0;
  }

  let matchedA = 0;
  for (const ta of tokensA) {
    if (
      tokensB.some(
        (tb) => tb === ta || (Math.min(ta.length, tb.length) >= 4 && (tb.startsWith(ta) || ta.startsWith(tb))),
      )
    ) {
      matchedA += 1;
    }
  }

  let matchedB = 0;
  for (const tb of tokensB) {
    if (
      tokensA.some(
        (ta) => ta === tb || (Math.min(ta.length, tb.length) >= 4 && (ta.startsWith(tb) || tb.startsWith(ta))),
      )
    ) {
      matchedB += 1;
    }
  }

  const coverageA = matchedA / tokensA.length;
  const coverageB = matchedB / tokensB.length;
  const minCoverage = Math.min(coverageA, coverageB);
  const maxCoverage = Math.max(coverageA, coverageB);
  const f1 =
    coverageA + coverageB > 0 ? (2 * coverageA * coverageB) / (coverageA + coverageB) : 0;

  // Strongly reward when the shorter description is almost fully contained inside the longer one
  if (maxCoverage >= 0.99 && minCoverage >= 0.65) {
    return Math.max(f1, 0.82);
  }
  return f1;
}

/**
 * Scores a catalog item by metadata completeness so we recommend keeping the richest item as primary.
 */
export function scoreCatalogCompleteness(item: CatalogItem, purchaseCount = 0): number {
  let score = 0;
  if (/^\d{8,14}$/.test(normalizeEan(item.ean))) score += 40;
  else if (normalizeEan(item.ean).length >= 4) score += 20;
  if (item.photoThumb) score += 25;
  if (item.brand.trim()) score += 15;
  if (item.category.trim()) score += 12;
  if (item.packQuantity && item.packQuantity >= 1) score += 10;
  if (item.weightKg && item.weightKg > 0) score += 10;
  if (item.lastUnitPrice > 0) score += 5;
  // Slightly prefer clearer, mixed-case human-readable descriptions over ALL CAPS receipt strings
  if (item.description !== item.description.toUpperCase()) score += 4;
  score += Math.min(purchaseCount, 20);
  return score;
}

export function buildCatalogHistoryMap(
  catalogItems: CatalogItem[],
  allListItems: ShoppingItem[],
  lists: ShoppingList[],
): Map<string, CatalogHistorySummary> {
  const listById = new Map<string, ShoppingList>();
  lists.forEach((l) => listById.set(l.id, l));

  const map = new Map<string, CatalogHistorySummary>();

  for (const cat of catalogItems) {
    const catEan = normalizeEan(cat.ean);
    const matchedItems = allListItems.filter((it) => {
      const itEan = normalizeEan(it.ean);
      if (catEan.length >= 4 && itEan.length >= 4 && itEan === catEan) return true;
      return it.normalizedKey === cat.normalizedKey;
    });

    const markets = new Map<string, string>();
    for (const it of matchedItems) {
      const list = listById.get(it.listId);
      if (list && !isUndefinedSupermarket(list.supermarket)) {
        const norm = normalizeSupermarketName(list.supermarket);
        if (!markets.has(norm)) {
          markets.set(norm, list.supermarket.trim());
        }
      }
    }

    map.set(cat.id, {
      purchaseCount: matchedItems.length,
      supermarketCount: markets.size,
      supermarkets: Array.from(markets.values()),
    });
  }

  return map;
}

/**
 * Finds exact duplicate groups (same EAN, same normalized description) and likely similar items
 * in the catalog, while avoiding false positives when items have conflicting EANs or pack sizes.
 */
export function detectDuplicateCatalogGroups(
  catalogItems: CatalogItem[],
  historyMap?: Map<string, CatalogHistorySummary>,
): DuplicateCatalogGroup[] {
  if (catalogItems.length < 2) return [];

  const groups: DuplicateCatalogGroup[] = [];
  const assignedIds = new Set<string>();

  const pickRecommendedPrimary = (items: CatalogItem[]): string => {
    const sorted = [...items].sort((a, b) => {
      const scoreA = scoreCatalogCompleteness(a, historyMap?.get(a.id)?.purchaseCount ?? 0);
      const scoreB = scoreCatalogCompleteness(b, historyMap?.get(b.id)?.purchaseCount ?? 0);
      if (scoreB !== scoreA) return scoreB - scoreA;
      return a.description.localeCompare(b.description, 'pt-BR');
    });
    return sorted[0].id;
  };

  // 1. Exact same EAN (length >= 4)
  const byEan = new Map<string, CatalogItem[]>();
  for (const item of catalogItems) {
    const cleanEan = normalizeEan(item.ean);
    if (cleanEan.length < 4) continue;
    const list = byEan.get(cleanEan) ?? [];
    list.push(item);
    byEan.set(cleanEan, list);
  }

  for (const [ean, items] of byEan.entries()) {
    if (items.length < 2) continue;
    items.forEach((it) => assignedIds.add(it.id));
    groups.push({
      id: `ean_${ean}`,
      reason: 'same_ean',
      confidence: 1,
      label: `Mesmo código EAN (${ean})`,
      items,
      recommendedPrimaryId: pickRecommendedPrimary(items),
    });
  }

  // 2. Exact same normalized description (among remaining unassigned items, or linking a no-EAN item to an EAN group!)
  const remainingAfterEan = catalogItems.filter((c) => !assignedIds.has(c.id));

  // First check if any remaining item without valid EAN has the EXACT same normalizedKey as an already-formed EAN group
  for (const group of groups) {
    const groupKeys = new Set(group.items.map((i) => i.normalizedKey));
    const extras = remainingAfterEan.filter(
      (c) => !assignedIds.has(c.id) && normalizeEan(c.ean).length < 4 && groupKeys.has(c.normalizedKey),
    );
    if (extras.length > 0) {
      extras.forEach((ex) => {
        assignedIds.add(ex.id);
        group.items.push(ex);
      });
      group.recommendedPrimaryId = pickRecommendedPrimary(group.items);
    }
  }

  const byKey = new Map<string, CatalogItem[]>();
  for (const item of catalogItems) {
    if (assignedIds.has(item.id)) continue;
    const key = normalizeProductKey(item.description);
    if (!key) continue;
    const list = byKey.get(key) ?? [];
    list.push(item);
    byKey.set(key, list);
  }

  for (const [key, items] of byKey.entries()) {
    if (items.length < 2) continue;
    // Skip auto-grouping if items have two conflicting valid 8-14 digit EANs
    const validEans = new Set(
      items.map((i) => normalizeEan(i.ean)).filter((e) => /^\d{8,14}$/.test(e)),
    );
    if (validEans.size > 1) continue;

    items.forEach((it) => assignedIds.add(it.id));
    groups.push({
      id: `desc_${key}`,
      reason: 'same_description',
      confidence: 0.96,
      label: 'Mesma descrição',
      items,
      recommendedPrimaryId: pickRecommendedPrimary(items),
    });
  }

  // 3. Similar descriptions among remaining items (connected components with similarity >= 0.74)
  const pool = catalogItems.filter((c) => !assignedIds.has(c.id));
  if (pool.length >= 2 && pool.length <= 400) {
    const parent = new Map<string, string>();
    const bestPairScore = new Map<string, number>();
    pool.forEach((c) => parent.set(c.id, c.id));

    const find = (x: string): string => {
      let cur = x;
      while (parent.get(cur) !== cur) {
        cur = parent.get(cur)!;
      }
      let node = x;
      while (parent.get(node) !== cur) {
        const next = parent.get(node)!;
        parent.set(node, cur);
        node = next;
      }
      return cur;
    };

    const union = (a: string, b: string, score: number) => {
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) {
        parent.set(rb, ra);
      }
      const root = find(a);
      bestPairScore.set(root, Math.max(bestPairScore.get(root) ?? 0, score));
    };

    for (let i = 0; i < pool.length; i++) {
      const a = pool[i];
      const eanA = normalizeEan(a.ean);
      const validEanA = /^\d{8,14}$/.test(eanA) ? eanA : '';

      for (let j = i + 1; j < pool.length; j++) {
        const b = pool[j];
        const eanB = normalizeEan(b.ean);
        const validEanB = /^\d{8,14}$/.test(eanB) ? eanB : '';

        // Never suggest merging two items that have two DIFFERENT valid manufacturer EANs
        if (validEanA && validEanB && validEanA !== validEanB) continue;

        const sim = computeDescriptionSimilarity(a, b);
        if (sim >= 0.74) {
          union(a.id, b.id, sim);
        }
      }
    }

    const clusters = new Map<string, CatalogItem[]>();
    for (const item of pool) {
      const root = find(item.id);
      const arr = clusters.get(root) ?? [];
      arr.push(item);
      clusters.set(root, arr);
    }

    for (const [root, items] of clusters.entries()) {
      if (items.length < 2) continue;
      // Double-check cluster doesn't accidentally bridge two conflicting valid EANs
      const validEans = new Set(
        items.map((i) => normalizeEan(i.ean)).filter((e) => /^\d{8,14}$/.test(e)),
      );
      if (validEans.size > 1) continue;

      const confidence = Math.round((bestPairScore.get(root) ?? 0.75) * 100) / 100;
      groups.push({
        id: `sim_${root}`,
        reason: 'similar_description',
        confidence,
        label: `Descrição parecida (${Math.round(confidence * 100)}%)`,
        items,
        recommendedPrimaryId: pickRecommendedPrimary(items),
      });
    }
  }

  const reasonOrder: Record<DuplicateReason, number> = {
    same_ean: 0,
    same_description: 1,
    similar_description: 2,
  };

  return groups.sort((a, b) => {
    if (reasonOrder[a.reason] !== reasonOrder[b.reason]) {
      return reasonOrder[a.reason] - reasonOrder[b.reason];
    }
    if (b.confidence !== a.confidence) return b.confidence - a.confidence;
    return a.items[0].description.localeCompare(b.items[0].description, 'pt-BR');
  });
}

/**
 * Computes the resulting primary catalog item metadata by preserving all chosen primary fields
 * and inheriting any missing metadata (EAN, photo, brand, category, packQuantity, weightKg, price)
 * from the merged duplicate items.
 */
export function buildMergedCatalogPreview(
  primary: CatalogItem,
  duplicates: CatalogItem[],
): MergedCatalogPreview {
  const ordered = [primary, ...duplicates];
  const primaryEan = normalizeEan(primary.ean);
  const bestEan =
    (/^\d{8,14}$/.test(primaryEan) ? primaryEan : '') ||
    ordered.map((c) => normalizeEan(c.ean)).find((e) => /^\d{8,14}$/.test(e)) ||
    primaryEan ||
    ordered.map((c) => normalizeEan(c.ean)).find((e) => e.length >= 4) ||
    '';

  const bestPhoto =
    primary.photoThumb || ordered.find((c) => Boolean(c.photoThumb))?.photoThumb || '';
  const bestBrand =
    primary.brand.trim() || ordered.find((c) => Boolean(c.brand.trim()))?.brand.trim() || '';
  const bestCategory =
    primary.category.trim() ||
    ordered.find((c) => Boolean(c.category.trim()))?.category.trim() ||
    '';

  const defaultUnit = primary.defaultUnit;
  const packQuantity =
    defaultUnit === 'pct'
      ? (primary.packQuantity ??
        duplicates.find((c) => c.packQuantity && c.packQuantity >= 1)?.packQuantity)
      : undefined;
  const weightKg =
    defaultUnit === 'kg'
      ? (primary.weightKg ??
        duplicates.find((c) => c.weightKg && c.weightKg > 0)?.weightKg)
      : undefined;

  const lastUnitPrice =
    primary.lastUnitPrice > 0
      ? roundMoney(primary.lastUnitPrice)
      : roundMoney(duplicates.find((c) => c.lastUnitPrice > 0)?.lastUnitPrice ?? 0);

  return {
    description: primary.description.trim().slice(0, 120),
    ean: bestEan,
    brand: bestBrand.slice(0, 80),
    category: bestCategory.slice(0, 60),
    defaultUnit,
    packQuantity,
    weightKg,
    lastUnitPrice,
    photoThumb: bestPhoto.slice(0, 25000),
  };
}
