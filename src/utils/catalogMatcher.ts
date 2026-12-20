import type { CatalogItem, ItemUnit } from '../types';
import { normalizeProductKey, normalizeUnit, roundMoney, roundQty } from './format';
import type { ProductAverageLookup } from './productAverages';

const MATCH_STOPWORDS = new Set([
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
  'uns',
  'umas',
  'tipo',
  'pct',
  'pacote',
  'cx',
  'caixa',
  'un',
  'und',
  'unidade',
  'unidades',
  'litro',
  'litros',
  'quilo',
  'quilos',
  'kilo',
  'kilos',
  'grama',
  'gramas',
]);

function tokenizeForMatch(text: string): string[] {
  return normalizeProductKey(text)
    .split(' ')
    .filter((tok) => tok.length >= 2 && !MATCH_STOPWORDS.has(tok) && !/^\d+$/.test(tok));
}

export interface CatalogMatchResult {
  item: CatalogItem;
  score: number;
  matchType: 'exact' | 'strong' | 'partial';
}

/**
 * Ranks catalog items matching a typed or spoken query (description, brand, EAN, or category).
 */
export function searchCatalogMatches(
  query: string,
  catalogItems: CatalogItem[],
  maxResults = 8,
): CatalogMatchResult[] {
  const cleanQuery = query.trim();
  if (!cleanQuery || catalogItems.length === 0) return [];

  const normQuery = normalizeProductKey(cleanQuery);
  const digitsQuery = cleanQuery.replace(/\D/g, '');
  const queryTokens = tokenizeForMatch(cleanQuery);

  const scored: CatalogMatchResult[] = [];

  for (const cat of catalogItems) {
    // 1. Exact EAN or exact normalized name
    if (digitsQuery.length >= 6 && cat.ean && cat.ean.includes(digitsQuery)) {
      scored.push({
        item: cat,
        score: cat.ean === digitsQuery ? 1 : 0.96,
        matchType: 'exact',
      });
      continue;
    }

    if (cat.normalizedKey === normQuery) {
      scored.push({ item: cat, score: 1, matchType: 'exact' });
      continue;
    }

    // 2. Prefix / substring match on normalized description or brand
    const combinedKey = normalizeProductKey(`${cat.description} ${cat.brand}`);
    let bestScore = 0;

    if (normQuery.length >= 3 && cat.normalizedKey.startsWith(normQuery)) {
      const lengthRatio = normQuery.length / Math.max(cat.normalizedKey.length, 1);
      bestScore = Math.max(bestScore, 0.78 + lengthRatio * 0.2);
    } else if (normQuery.length >= 3 && combinedKey.includes(normQuery)) {
      const lengthRatio = normQuery.length / Math.max(combinedKey.length, 1);
      bestScore = Math.max(bestScore, 0.66 + lengthRatio * 0.22);
    }

    // 3. Token overlap (handles e.g. "açúcar união" -> "AÇÚCAR REFINADO UNIÃO 1KG")
    if (queryTokens.length > 0) {
      const catTokens = tokenizeForMatch(`${cat.description} ${cat.brand}`);
      if (catTokens.length > 0) {
        let matchedQueryTokens = 0;
        for (const qt of queryTokens) {
          const hit = catTokens.some(
            (ct) => ct === qt || (qt.length >= 4 && (ct.startsWith(qt) || qt.startsWith(ct))),
          );
          if (hit) matchedQueryTokens += 1;
        }

        if (matchedQueryTokens > 0) {
          const queryCoverage = matchedQueryTokens / queryTokens.length;
          const catCoverage = matchedQueryTokens / catTokens.length;
          // Prioritize covering all query tokens while rewarding closer catalog specificity
          const tokenScore = queryCoverage * 0.75 + catCoverage * 0.25;
          if (queryCoverage >= 0.5) {
            bestScore = Math.max(bestScore, tokenScore);
          }
        }
      }
    }

    if (bestScore >= 0.45) {
      scored.push({
        item: cat,
        score: bestScore,
        matchType: bestScore >= 0.95 ? 'exact' : bestScore >= 0.74 ? 'strong' : 'partial',
      });
    }
  }

  return scored
    .sort((a, b) => {
      if (Math.abs(b.score - a.score) > 0.01) return b.score - a.score;
      return a.item.description.length - b.item.description.length;
    })
    .slice(0, maxResults);
}

/**
 * Picks a single high-confidence catalog match for hands-free voice entry.
 * Returns null if ambiguous or not confident enough, so the spoken item is added directly as-is.
 */
export function findBestCatalogMatchForVoice(
  spokenDescription: string,
  catalogItems: CatalogItem[],
): CatalogItem | null {
  const normSpoken = normalizeProductKey(spokenDescription);
  if (!normSpoken) return null;

  const exact = catalogItems.find((c) => c.normalizedKey === normSpoken);
  if (exact) return exact;

  const candidates = searchCatalogMatches(spokenDescription, catalogItems, 3);
  if (candidates.length === 0) return null;

  const top = candidates[0];
  const spokenTokens = tokenizeForMatch(spokenDescription);

  // High confidence when score is strong, or when all spoken tokens matched clearly
  if (top.score >= 0.78) {
    return top.item;
  }

  // Single-word generic voice input (e.g. "açúcar") matches only if there is a single clear catalog hit
  if (spokenTokens.length === 1 && top.score >= 0.68 && candidates.length === 1) {
    return top.item;
  }

  return null;
}

export interface ResolvedVoiceItem {
  description: string;
  ean: string;
  quantity: number;
  unit: ItemUnit;
  unitPrice: number;
  photoThumb: string;
  matchedCatalog: CatalogItem | null;
}

/**
 * Enriches parsed voice items with catalog metadata & historical average price (when matched).
 * Unmatched items are preserved verbatim with unitPrice 0 (unless spoken) so they enter the list immediately.
 */
export function resolveVoiceItemsWithCatalog(
  parsedItems: Array<{ description: string; quantity: number; unit: ItemUnit; unitPrice: number }>,
  catalogItems: CatalogItem[],
  averageLookup?: ProductAverageLookup,
): ResolvedVoiceItem[] {
  return parsedItems
    .map((raw) => {
      const cleanDesc = raw.description.trim().slice(0, 120);
      if (!cleanDesc) return null;

      const matched = findBestCatalogMatchForVoice(cleanDesc, catalogItems);
      const safeQty = roundQty(raw.quantity > 0 ? raw.quantity : 1);

      if (matched) {
        const avg = averageLookup?.find({
          ean: matched.ean,
          normalizedKey: matched.normalizedKey,
        });
        const suggestedPrice =
          raw.unitPrice > 0
            ? roundMoney(raw.unitPrice)
            : avg && avg.avgBoughtUnit > 0
              ? avg.avgBoughtUnit
              : roundMoney(matched.lastUnitPrice);

        // Keep explicit spoken unit (like kg/L/pct); otherwise adopt catalog defaultUnit
        const finalUnit: ItemUnit =
          raw.unit && raw.unit !== 'un' ? normalizeUnit(raw.unit) : matched.defaultUnit;

        return {
          description: matched.description,
          ean: matched.ean,
          quantity: safeQty,
          unit: finalUnit,
          unitPrice: suggestedPrice,
          photoThumb: matched.photoThumb,
          matchedCatalog: matched,
        };
      }

      return {
        description: cleanDesc,
        ean: '',
        quantity: safeQty,
        unit: normalizeUnit(raw.unit),
        unitPrice: roundMoney(raw.unitPrice > 0 ? raw.unitPrice : 0),
        photoThumb: '',
        matchedCatalog: null,
      };
    })
    .filter((entry): entry is ResolvedVoiceItem => entry !== null);
}

const PT_NUMBER_WORDS: Record<string, number> = {
  um: 1,
  uma: 1,
  dois: 2,
  duas: 2,
  tres: 3,
  três: 3,
  quatro: 4,
  cinco: 5,
  seis: 6,
  meia: 0.5,
  meio: 0.5,
  sete: 7,
  oito: 8,
  nove: 9,
  dez: 10,
  doze: 12,
};

function capitalizeFirst(str: string): string {
  const s = str.trim();
  if (!s) return '';
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * Fast local PT-BR voice parser fallback (works offline or when server API is unavailable).
 * Handles phrases like "2 litros de leite, arroz 5kg e detergente" or "adicionar 3 pacotes de café".
 */
export function parseVoicePhraseLocal(
  phrase: string,
): Array<{ description: string; quantity: number; unit: ItemUnit; unitPrice: number }> {
  const cleaned = phrase
    .replace(
      /^(ok\s+google|ei\s+google|alexa|adicionar|colocar|incluir|botar|anotar|comprar|preciso\s+de|preciso|quero)\b[\s,:-]*/i,
      '',
    )
    .replace(/\b(na\s+lista(\s+de\s+compras)?|no\s+mercado)\b/gi, '')
    .trim();

  if (!cleaned) return [];

  const rawChunks = cleaned
    .split(/(?:\s*[,;]\s*|\s+\be\b\s+)/i)
    .map((c) => c.trim())
    .filter((c) => c.length >= 2);

  const results: Array<{
    description: string;
    quantity: number;
    unit: ItemUnit;
    unitPrice: number;
  }> = [];

  for (let chunk of rawChunks) {
    let unitPrice = 0;
    const priceMatch = chunk.match(/\b(?:a|por|de)\s*(?:r\$\s*)?(\d+(?:[.,]\d{1,2})?)\s*(?:reais)?$/i);
    if (priceMatch) {
      const val = Number.parseFloat(priceMatch[1].replace(',', '.'));
      if (Number.isFinite(val) && val >= 0) {
        unitPrice = roundMoney(val);
        chunk = chunk.slice(0, priceMatch.index).trim();
      }
    }

    let quantity = 1;
    let unit: ItemUnit = 'un';

    // Leading quantity + optional unit: e.g. "2 litros de leite", "3 pct de arroz", "500g de carne"
    const leadMatch = chunk.match(
      /^(\d+(?:[.,]\d+)?|um|uma|dois|duas|tr[eê]s|quatro|cinco|seis|sete|oito|nove|dez|doze|meio|meia)\s*(kg|quilos?|kilos?|g|gramas?|l|lt|litros?|ml|pct|pacotes?|cx|caixas?|un|und|unidades?)?\s*(?:de\s+)?(.+)$/i,
    );

    if (leadMatch) {
      const rawQtyToken = leadMatch[1].toLowerCase();
      const parsedQty =
        PT_NUMBER_WORDS[rawQtyToken] ?? Number.parseFloat(rawQtyToken.replace(',', '.'));
      if (Number.isFinite(parsedQty) && parsedQty > 0) {
        quantity = roundQty(parsedQty);
      }
      if (leadMatch[2]) {
        unit = normalizeUnit(leadMatch[2]);
      }
      chunk = leadMatch[3].trim();
    }

    const description = capitalizeFirst(chunk.replace(/\s+/g, ' ').slice(0, 120));
    if (!description) continue;

    results.push({
      description,
      quantity,
      unit,
      unitPrice,
    });
  }

  return results;
}
