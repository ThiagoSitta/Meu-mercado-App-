import 'dotenv/config';
import { readFileSync, writeFileSync } from 'node:fs';
import express from 'express';
import { GoogleGenAI } from '@google/genai';

const ALLOWED_UNITS = new Set(['un', 'kg', 'g', 'L', 'ml', 'pct', 'cx']);

interface ParsedReceiptItem {
  description: string;
  ean?: string;
  quantity: number;
  unit: string;
  unitPrice: number;
}

interface QueuedVoiceEntry {
  id: string;
  source: 'google_home' | 'alexa' | 'webhook';
  phrase: string;
  items: ParsedReceiptItem[];
  receivedAt: string;
}

interface VoiceWebhookEventLog {
  id: string;
  source: 'google_home' | 'alexa' | 'webhook';
  phrase: string;
  items: ParsedReceiptItem[];
  receivedAt: string;
  status: 'queued' | 'synced' | 'ignored';
  note?: string;
}

interface TokenVoiceBucket {
  queue: QueuedVoiceEntry[];
  history: VoiceWebhookEventLog[];
  updatedAt: number;
}

// In-memory + /tmp + optional Upstash/Vercel KV store for Google Home / Alexa webhooks
const voiceStore = new Map<string, TokenVoiceBucket>();
const MAX_QUEUED_PER_TOKEN = 40;
const MAX_HISTORY_PER_TOKEN = 15;
const MAX_TOKENS_TRACKED = 500;
const TMP_VOICE_STORE_PATH = '/tmp/meu-app-mercado-voice-store.json';

function getKvConfig(): { url: string; token: string } | null {
  const url = (process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '').trim();
  const token = (process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '').trim();
  if (!url || !token) return null;
  return { url: url.replace(/\/+$/, ''), token };
}

function hydrateVoiceStoreFromTmp(): void {
  try {
    const raw = readFileSync(TMP_VOICE_STORE_PATH, 'utf8');
    const parsed = JSON.parse(raw) as Record<string, TokenVoiceBucket>;
    if (!parsed || typeof parsed !== 'object') return;
    for (const [key, bucket] of Object.entries(parsed)) {
      if (!bucket || typeof bucket !== 'object') continue;
      if (!voiceStore.has(key)) {
        voiceStore.set(key, {
          queue: Array.isArray(bucket.queue) ? bucket.queue.slice(-MAX_QUEUED_PER_TOKEN) : [],
          history: Array.isArray(bucket.history) ? bucket.history.slice(-MAX_HISTORY_PER_TOKEN) : [],
          updatedAt: typeof bucket.updatedAt === 'number' ? bucket.updatedAt : Date.now(),
        });
      }
    }
  } catch {
    // Ignore when /tmp file does not exist yet
  }
}

function persistVoiceStoreToTmp(): void {
  try {
    const obj: Record<string, TokenVoiceBucket> = {};
    for (const [key, bucket] of voiceStore.entries()) {
      obj[key] = bucket;
    }
    writeFileSync(TMP_VOICE_STORE_PATH, JSON.stringify(obj), 'utf8');
  } catch {
    // Ignore read-only filesystem errors
  }
}

hydrateVoiceStoreFromTmp();

async function loadTokenBucket(token: string): Promise<TokenVoiceBucket> {
  const kv = getKvConfig();
  if (kv) {
    try {
      const res = await fetch(`${kv.url}/get/${encodeURIComponent(`voice_bucket:${token}`)}`, {
        headers: { Authorization: `Bearer ${kv.token}` },
      });
      if (res.ok) {
        const data = (await res.json()) as { result?: string | null };
        if (typeof data.result === 'string' && data.result) {
          const parsed = JSON.parse(data.result) as TokenVoiceBucket;
          const bucket: TokenVoiceBucket = {
            queue: Array.isArray(parsed.queue) ? parsed.queue.slice(-MAX_QUEUED_PER_TOKEN) : [],
            history: Array.isArray(parsed.history) ? parsed.history.slice(-MAX_HISTORY_PER_TOKEN) : [],
            updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
          };
          voiceStore.set(token, bucket);
          return bucket;
        }
      }
    } catch {
      // Fall back to in-memory /tmp store
    }
  }

  hydrateVoiceStoreFromTmp();
  const existing = voiceStore.get(token);
  if (existing) return existing;
  return { queue: [], history: [], updatedAt: Date.now() };
}

async function saveTokenBucket(token: string, bucket: TokenVoiceBucket): Promise<void> {
  if (!voiceStore.has(token) && voiceStore.size >= MAX_TOKENS_TRACKED) {
    const oldestKey = voiceStore.keys().next().value;
    if (oldestKey) voiceStore.delete(oldestKey);
  }
  const normalized: TokenVoiceBucket = {
    queue: bucket.queue.slice(-MAX_QUEUED_PER_TOKEN),
    history: bucket.history.slice(-MAX_HISTORY_PER_TOKEN),
    updatedAt: Date.now(),
  };
  voiceStore.set(token, normalized);
  persistVoiceStoreToTmp();

  const kv = getKvConfig();
  if (kv) {
    try {
      await fetch(
        `${kv.url}/set/${encodeURIComponent(`voice_bucket:${token}`)}?EX=604800`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${kv.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(normalized),
        },
      );
    } catch {
      // Ignore KV write errors; local cache already updated
    }
  }
}

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY não configurada no servidor.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

function normalizeUnit(raw: unknown): string {
  const val = String(raw ?? 'un').trim();
  if (ALLOWED_UNITS.has(val)) return val;
  const lower = val.toLowerCase();
  if (lower.startsWith('kg') || lower.includes('quilo')) return 'kg';
  if (lower === 'g' || lower.includes('grama')) return 'g';
  if (lower === 'l' || lower === 'lt' || lower.includes('litro')) return 'L';
  if (lower === 'ml') return 'ml';
  if (lower.startsWith('pct') || lower.includes('pacote')) return 'pct';
  if (lower.startsWith('cx') || lower.includes('caixa')) return 'cx';
  return 'un';
}

function sanitizeEan(raw: unknown): string {
  const str = String(raw ?? '').trim().toUpperCase();
  if (!str || str === 'SEM GTIN' || str === 'SEMGTIN' || str === 'N/A') return '';
  const cleaned = str.replace(/[^A-Z0-9]/g, '').slice(0, 32);
  if (!cleaned || /^0+$/.test(cleaned)) return '';
  return cleaned;
}

function sanitizeCnpj(raw: unknown): string {
  const digits = String(raw ?? '').replace(/\D/g, '').slice(0, 14);
  if (digits.length === 14) {
    return `${digits.slice(0, 2)}.${digits.slice(2, 5)}.${digits.slice(5, 8)}/${digits.slice(8, 12)}-${digits.slice(12)}`;
  }
  return digits;
}

function sanitizeItems(rawItems: unknown): ParsedReceiptItem[] {
  if (!Array.isArray(rawItems)) return [];
  const cleaned: ParsedReceiptItem[] = [];
  for (const raw of rawItems) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const description = String(item.description ?? '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120);
    if (!description) continue;
    const quantityNum = Number(item.quantity);
    const quantity = Number.isFinite(quantityNum) && quantityNum > 0 && quantityNum <= 10000
      ? Math.round(quantityNum * 1000) / 1000
      : 1;
    const unitPriceNum = Number(item.unitPrice);
    const unitPrice = Number.isFinite(unitPriceNum) && unitPriceNum >= 0 && unitPriceNum <= 1000000
      ? Math.round(unitPriceNum * 100) / 100
      : 0;
    const ean = sanitizeEan(item.ean);
    let unit = normalizeUnit(item.unit);
    // In Brazilian grocery receipts, fractional quantities (e.g. 0.485, 1.235) are weighed items (kg)
    if (unit === 'un' && !Number.isInteger(quantity) && quantity < 50) {
      unit = 'kg';
    }
    cleaned.push({
      description,
      ean,
      quantity,
      unit,
      unitPrice,
    });
    if (cleaned.length >= 250) break;
  }
  return cleaned;
}

function sanitizeIsoDate(raw: unknown): string {
  const s = String(raw ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  return new Date().toISOString().slice(0, 10);
}

const PT_BR_RECEIPT_EXPANSIONS: Array<[RegExp, string]> = [
  [/\bREFRIG?\.?\b/gi, 'refrigerante'],
  [/\bBISC\.?\b/gi, 'biscoito'],
  [/\bDETERG\.?\b/gi, 'detergente'],
  [/\bDESINF\.?\b/gi, 'desinfetante'],
  [/\bAMAC\.?\b/gi, 'amaciante'],
  [/\bSAB\.?\s+LIQ\b/gi, 'sabonete liquido'],
  [/\bSAB\.?\s+PO\b/gi, 'sabao em po'],
  [/\bMAC\.?\b/gi, 'macarrao'],
  [/\bACUC\.?\b/gi, 'acucar'],
  [/\bCR\.?\s+LEITE\b/gi, 'creme de leite'],
  [/\bLEITE\s+COND\.?\b/gi, 'leite condensado'],
  [/\bLEITE\s+INT\.?\b/gi, 'leite integral'],
  [/\bLEITE\s+DESN\.?\b/gi, 'leite desnatado'],
  [/\bEXT\.?\s+TOM\.?\b/gi, 'extrato de tomate'],
  [/\bMOLHO\s+TOM\.?\b/gi, 'molho de tomate'],
  [/\bQJ\.?\s+MUSS\.?\b/gi, 'queijo mussarela'],
  [/\bQUEIJO\s+MUSS\.?\b/gi, 'queijo mussarela'],
  [/\bCERV\.?\b/gi, 'cerveja'],
  [/\bIOG\.?\b/gi, 'iogurte'],
  [/\bCHOC\.?\b/gi, 'chocolate'],
  [/\bACHOC\.?\b/gi, 'achocolatado'],
  [/\bMARG\.?\b/gi, 'margarina'],
  [/\bMANT\.?\b/gi, 'manteiga'],
  [/\bLING\.?\b/gi, 'linguica'],
  [/\bPAPEL\s+HIG\.?\b/gi, 'papel higienico'],
  [/\bOL\.?\s+SOJA\b/gi, 'oleo de soja'],
  [/\bAZ\.?\s+OLIVA\b/gi, 'azeite de oliva'],
  [/\bFAR\.?\s+TRIGO\b/gi, 'farinha de trigo'],
  [/\bREQ\.?\b/gi, 'requeijao'],
  [/\bPRES\.?\b/gi, 'presunto'],
  [/\bSALS\.?\b/gi, 'salsicha'],
  [/\bSABON\.?\b/gi, 'sabonete'],
  [/\bLIQ\.?\b/gi, 'liquido'],
  [/\bCONC\.?\b/gi, 'concentrado'],
  [/\bTRAD\.?\b/gi, 'tradicional'],
  [/\bINT\.?\b/gi, 'integral'],
  [/\bDESN\.?\b/gi, 'desnatado'],
  [/\bTP\.?\s*1\b/gi, 'tipo 1'],
  [/\bLT\.?\s+COND\.?\b/gi, 'leite condensado'],
];

function expandReceiptDescriptionForGoogle(description: string): string {
  let text = description
    .replace(/\s+/g, ' ')
    .trim();
  for (const [pattern, replacement] of PT_BR_RECEIPT_EXPANSIONS) {
    text = text.replace(pattern, replacement);
  }
  return text
    .replace(/[^a-zA-ZÀ-ÿ0-9.,/\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 110);
}

function cleanProductSearchTerm(description: string): string {
  let text = expandReceiptDescriptionForGoogle(description);
  return text
    .replace(/\b(\d+(?:[.,]\d+)?\s*(?:kg|g|gr|ml|l|lt|un|und|pct|cx|tp|pet|lata|gf))\b/gi, ' ')
    .replace(/[^a-zA-ZÀ-ÿ0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}

function isValidGtin(ean: string): boolean {
  if (!/^\d{8}$|^\d{12}$|^\d{13}$|^\d{14}$/.test(ean)) return false;
  if (/^0+$/.test(ean)) return false;
  const digits = ean.split('').map((d) => Number(d));
  const checkDigit = digits[digits.length - 1];
  let sum = 0;
  for (let i = digits.length - 2, pos = 1; i >= 0; i--, pos++) {
    sum += digits[i] * (pos % 2 === 1 ? 3 : 1);
  }
  const expected = (10 - (sum % 10)) % 10;
  return expected === checkDigit;
}

function isSafePublicHttpsUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      /^\d{1,3}(\.\d{1,3}){3}$/.test(host) ||
      host.includes(':')
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function fetchJsonWithTimeout<T>(url: string, timeoutMs = 4500): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'MeuAppMercado/1.0 (+https://meu-mercado-app-five.vercel.app)',
        Accept: 'application/json',
      },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function pickSafeImageUrl(candidates: Array<unknown>): string | null {
  for (const c of candidates) {
    if (typeof c !== 'string') continue;
    const trimmed = c.trim();
    if (
      trimmed.startsWith('https://') &&
      trimmed.length <= 1000 &&
      !/\.svg(\?|$)/i.test(trimmed) &&
      isSafePublicHttpsUrl(trimmed)
    ) {
      return trimmed;
    }
  }
  return null;
}

async function checkCosmosPhotoUrl(ean: string): Promise<string | null> {
  const cleanEan = sanitizeEan(ean);
  if (!/^\d{8,14}$/.test(cleanEan)) return null;

  const variants = [cleanEan];
  if (cleanEan.length === 14 && cleanEan.startsWith('0')) {
    variants.push(cleanEan.slice(1));
  }

  for (const code of variants) {
    const url = `https://cdn-cosmos.bluesoft.com.br/products/${code}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    try {
      const res = await fetch(url, {
        method: 'HEAD',
        headers: { 'User-Agent': 'Mozilla/5.0' },
        signal: controller.signal,
      });
      if (!res.ok) continue;
      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      const contentLength = Number(res.headers.get('content-length') || '0');
      if (contentType.includes('text/html') || contentType.includes('application/json')) continue;
      if (contentLength > 1000 || contentType.startsWith('image/')) {
        return url;
      }
    } catch {
      // ignore timeout/network error
    } finally {
      clearTimeout(timer);
    }
  }

  return null;
}

async function verifyReachableImageUrl(rawUrl: string | null): Promise<string | null> {
  const safe = pickSafeImageUrl([rawUrl]);
  if (!safe) return null;
  // Trusted fast image CDNs already verified or guaranteed image hosts
  if (
    safe.startsWith('https://cdn-cosmos.bluesoft.com.br/products/') ||
    safe.startsWith('https://images.openfoodfacts.org/') ||
    safe.startsWith('https://images.openproductsfacts.org/') ||
    safe.startsWith('https://images.openbeautyfacts.org/') ||
    safe.startsWith('https://upload.wikimedia.org/')
  ) {
    return safe;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    const res = await fetch(safe, {
      method: 'HEAD',
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (ct.includes('text/html') || ct.includes('application/json') || ct.includes('svg')) {
      return null;
    }
    const len = Number(res.headers.get('content-length') || '0');
    if (ct.startsWith('image/') || len > 1500) {
      return safe;
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// Built-in GS1 manufacturer prefix directory for top Brazilian supermarket brands
// (longest matching prefix wins when Open Food/Products/Beauty Facts has no record)
const BRAZIL_GS1_PREFIX_BRANDS: Array<[string, string]> = ([
  ['78960989', 'Ypê (Química Amparo)'],
  ['78960067', 'Camil'],
  ['78960890', 'Pilão (JDE)'],
  ['78960058', '3 Corações'],
  ['78960511', 'Itambé'],
  ['78960187', 'Kimberly-Clark'],
  ['78960619', 'Softys (Elite / Personal)'],
  ['78961025', 'Kraft Heinz'],
  ['78960040', 'Fugini'],
  ['78960360', 'Marilan'],
  ['78960052', 'Batavo / Lactalis'],
  ['78960166', 'Predilecta'],
  ['78960455', 'Heineken'],
  ['78960658', 'Catupiry'],
  ['78960222', 'Polenghi'],
  ['78960526', 'Panco'],
  ['78960023', 'Pullman / Bimbo'],
  ['78960663', 'Wickbold'],
  ['78960050', 'Tirol'],
  ['78960196', 'Ajinomoto / Sazón'],
  ['78960325', 'Granado / Phebo'],
  ['78962923', 'Predilecta'],
  ['7898215', 'Piracanjuba'],
  ['7898080', 'Italac'],
  ['7893500', 'Josapar (Tio João)'],
  ['7891000', 'Nestlé'],
  ['7891008', 'Garoto / Nestlé'],
  ['7891010', 'Johnson & Johnson'],
  ['7891021', 'Melitta'],
  ['7891022', 'Bombril'],
  ['7891024', 'Colgate-Palmolive'],
  ['7891025', 'Danone'],
  ['7891027', 'M. Dias Branco (Adria / Vitarella)'],
  ['7891035', 'Reckitt (Veja / Vanish)'],
  ['7891037', 'Unilever'],
  ['7891040', 'P&G (Procter & Gamble)'],
  ['7891048', 'BRF / Sadia'],
  ['7891095', 'Kellanova / Kellogg’s'],
  ['7891098', 'Leão Alimentos (Matte Leão)'],
  ['7891149', 'Ambev'],
  ['7891150', 'Unilever'],
  ['7891164', 'Aurora Coop'],
  ['7891177', 'Nivea (Beiersdorf)'],
  ['7891515', 'Perdigão (BRF)'],
  ['7891910', 'Bunge (Soya / Delícia)'],
  ['7891959', 'Vigor'],
  ['7891962', 'Bauducco'],
  ['7891991', 'Ambev'],
  ['7892840', 'PepsiCo (Elma Chips / Quaker)'],
  ['7893000', 'Sadia / Qualy (BRF)'],
  ['7894321', 'Cargill (Liza / Elefante)'],
  ['7894900', 'Coca-Cola'],
  ['7894904', 'Seara (JBS)'],
  ['7896000', 'JBS / Friboi'],
  ['7898994', 'Italac'],
  ['7622300', 'Mondelez (Lacta / Oreo / Tang)'],
  ['7622210', 'Mondelez (Lacta / Tang)'],
  ['7500435', 'P&G (Procter & Gamble)'],
  ['7501009', 'P&G (Procter & Gamble)'],
  ['5601252', 'Gallo'],
  ['807680', 'Barilla'],
  ['9002490', 'Red Bull'],
] as Array<[string, string]>).sort((a, b) => b[0].length - a[0].length);

function lookupBrandByGs1Prefix(ean: string): string {
  if (!/^\d{8,14}$/.test(ean)) return '';
  for (const [prefix, brand] of BRAZIL_GS1_PREFIX_BRANDS) {
    if (ean.startsWith(prefix)) return brand;
  }
  return '';
}

function cleanBrandName(rawBrands: unknown, rawOwner?: unknown): string {
  const candidates = [rawBrands, rawOwner];
  for (const raw of candidates) {
    if (typeof raw !== 'string') continue;
    const first = raw
      .split(',')[0]
      ?.replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80);
    if (first && first.length >= 2) return first;
  }
  return '';
}

interface OffProductPayload {
  status?: number;
  product?: {
    product_name?: string;
    brands?: string;
    brand_owner?: string;
    image_front_small_url?: string;
    image_small_url?: string;
    image_front_thumb_url?: string;
    image_url?: string;
  };
}

interface OffSearchAliciousPayload {
  hits?: Array<{
    code?: string;
    product_name?: string;
    brands?: string[] | string;
    image_small_url?: string;
    image_front_small_url?: string;
  }>;
}

interface WikiSearchPayload {
  query?: {
    pages?: Record<
      string,
      {
        index?: number;
        title?: string;
        thumbnail?: { source?: string };
      }
    >;
  };
}

function cleanOffBrandsArray(raw: unknown): string {
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item !== 'string') continue;
      const stripped = item.replace(/^[a-z]{2}:/i, '').trim();
      if (stripped.length >= 2) return stripped.slice(0, 80);
    }
    return '';
  }
  if (typeof raw === 'string') {
    return cleanBrandName(raw.replace(/^[a-z]{2}:/i, ''));
  }
  return '';
}

interface ProductLookupResult {
  ean: string;
  brand: string;
  photoUrl: string | null;
  productName: string;
  source: string | null;
  sourceUrl: string | null;
}

// Short-lived in-memory cache so repeated lookups for the same EAN or product description are instant
const productLookupCache = new Map<string, { expiresAt: number; data: ProductLookupResult }>();
const MAX_LOOKUP_CACHE = 400;
const LOOKUP_CACHE_TTL_MS = 30 * 60 * 1000;

function readLookupCache(key: string): ProductLookupResult | null {
  const entry = productLookupCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    productLookupCache.delete(key);
    return null;
  }
  return entry.data;
}

function writeLookupCache(key: string, data: ProductLookupResult): void {
  if (productLookupCache.size >= MAX_LOOKUP_CACHE) {
    const oldest = productLookupCache.keys().next().value;
    if (oldest) productLookupCache.delete(oldest);
  }
  productLookupCache.set(key, {
    expiresAt: Date.now() + LOOKUP_CACHE_TTL_MS,
    data,
  });
}

function extractCosmosEanFromTextOrUrl(text: string): string {
  const matches = text.matchAll(/cosmos\.bluesoft\.com\.br\/produtos\/(\d{8,14})/gi);
  for (const m of matches) {
    const code = m[1];
    if (code && isValidGtin(code)) return code;
  }
  return '';
}

function extractFirstJsonObject(raw: string): Record<string, unknown> | null {
  const cleaned = raw
    .replace(/```json\s*/gi, '')
    .replace(/```\s*/g, '')
    .trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(cleaned.slice(start, end + 1));
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

// If Gemini hits a 429 rate limit, pause grounded search calls briefly so batch runs fall back instantaneously
let geminiSearchCooldownUntil = 0;

async function searchCosmosViaDuckDuckGo(query: string): Promise<{
  ean: string;
  sourceUrl: string | null;
}> {
  const clean = query.trim();
  if (clean.length < 2) return { ean: '', sourceUrl: null };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(`site:cosmos.bluesoft.com.br ${clean}`)}`;
    const res = await fetch(url, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        'Accept-Language': 'pt-BR,pt;q=0.9',
      },
      signal: controller.signal,
    });
    if (!res.ok) return { ean: '', sourceUrl: null };
    const html = await res.text();
    const candidates: string[] = [];
    const matches = html.matchAll(/cosmos\.bluesoft\.com\.br(?:%2F|\/)produtos(?:%2F|\/)(\d{8,14})/gi);
    for (const m of matches) {
      const code = m[1];
      if (code && isValidGtin(code) && !candidates.includes(code)) {
        candidates.push(code);
      }
    }
    if (candidates.length === 0) return { ean: '', sourceUrl: null };
    // Prefer Brazilian GS1 prefixes (789 / 790) first
    const best =
      candidates.find((c) => c.startsWith('789') || c.startsWith('790')) || candidates[0];
    return {
      ean: best,
      sourceUrl: `https://cosmos.bluesoft.com.br/produtos/${best}`,
    };
  } catch {
    return { ean: '', sourceUrl: null };
  } finally {
    clearTimeout(timer);
  }
}

async function searchOpenFoodFactsCatalog(query: string): Promise<{
  ean: string;
  brand: string;
  photoUrl: string | null;
  productName: string;
}> {
  const trySearch = async (term: string) => {
    const url =
      `https://search.openfoodfacts.org/search?q=${encodeURIComponent(term)}` +
      '&langs=pt&page_size=6&fields=code,product_name,brands,image_small_url,image_front_small_url';
    return fetchJsonWithTimeout<OffSearchAliciousPayload>(url, 3800);
  };

  let data = await trySearch(query);
  let hits = data?.hits ?? [];

  // Retry with the top 2-3 core words if the full query returned zero hits
  if (hits.length === 0) {
    const tokens = query
      .split(' ')
      .filter((w) => w.length >= 3 && !/^(tipo|tradicional|liquido|integral|desnatado)$/i.test(w));
    if (tokens.length >= 2) {
      data = await trySearch(tokens.slice(0, 3).join(' '));
      hits = data?.hits ?? [];
    }
    if (hits.length === 0 && tokens.length >= 2) {
      data = await trySearch(tokens.slice(0, 2).join(' '));
      hits = data?.hits ?? [];
    }
  }

  if (hits.length === 0) {
    return { ean: '', brand: '', photoUrl: null, productName: '' };
  }

  // Sort Brazilian EANs (789/790) + hits with photo first
  const ranked = [...hits].sort((a, b) => {
    const aBr = (a.code || '').startsWith('789') || (a.code || '').startsWith('790') ? 2 : 0;
    const bBr = (b.code || '').startsWith('789') || (b.code || '').startsWith('790') ? 2 : 0;
    const aImg = a.image_small_url || a.image_front_small_url ? 1 : 0;
    const bImg = b.image_small_url || b.image_front_small_url ? 1 : 0;
    return bBr + bImg - (aBr + aImg);
  });

  for (const hit of ranked) {
    const rawCode = sanitizeEan(hit.code);
    const validEan = rawCode && isValidGtin(rawCode) ? rawCode : '';
    const photoUrl = pickSafeImageUrl([hit.image_front_small_url, hit.image_small_url]);
    const brand = cleanOffBrandsArray(hit.brands) || (validEan ? lookupBrandByGs1Prefix(validEan) : '');
    const productName = String(hit.product_name ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
    if (photoUrl || validEan) {
      return { ean: validEan, brand, photoUrl, productName };
    }
  }

  return { ean: '', brand: '', photoUrl: null, productName: '' };
}

async function searchProductViaGoogleAndCosmos(input: {
  description?: string;
  ean?: string;
}): Promise<{
  ean: string;
  brand: string;
  productName: string;
  photoUrl: string | null;
  sourceUrl: string | null;
  source: string | null;
}> {
  if (!process.env.GEMINI_API_KEY || Date.now() < geminiSearchCooldownUntil) {
    return {
      ean: '',
      brand: '',
      productName: '',
      photoUrl: null,
      sourceUrl: null,
      source: null,
    };
  }

  const cleanEan = sanitizeEan(input.ean);
  const expandedDesc = expandReceiptDescriptionForGoogle(input.description || '');
  if (!cleanEan && expandedDesc.length < 2) {
    return {
      ean: '',
      brand: '',
      productName: '',
      photoUrl: null,
      sourceUrl: null,
      source: null,
    };
  }

  try {
    const ai = getAiClient();
    const prompt = cleanEan
      ? `Pesquise no Google usando como referência principal o site cosmos.bluesoft.com.br (ex: site:cosmos.bluesoft.com.br "${cleanEan}") e supermercados brasileiros pelo código EAN/GTIN "${cleanEan}"${expandedDesc ? ` (descrição no cupom: "${expandedDesc}")` : ''}.\n` +
        'Retorne APENAS um objeto JSON válido com as chaves:\n' +
        '{"ean":"codigo GTIN/EAN somente digitos","brand":"nome curto da marca ou fabricante brasileiro","productName":"nome oficial do produto","photoUrl":"URL direta https de imagem do produto se encontrada, ou vazio"}\n' +
        'Regras: nunca invente dados; se não encontrar algum campo, deixe "".'
      : `Pesquise no Google priorizando o catálogo brasileiro Bluesoft Cosmos (ex: site:cosmos.bluesoft.com.br ${expandedDesc}) e sites de supermercados brasileiros para identificar este produto de supermercado: "${expandedDesc}".\n` +
        'Descubra o código de barras EAN/GTIN brasileiro real (geralmente 13 dígitos começando com 789 ou 790), a marca/fabricante e o nome oficial do produto.\n' +
        'Se for um item in natura/a granel sem código EAN de fabricante (ex: banana, tomate, carne de açougue), deixe "ean" vazio "".\n' +
        'Retorne APENAS um objeto JSON válido com as chaves:\n' +
        '{"ean":"somente digitos 8 a 14 ou vazio","brand":"marca ou fabricante ou vazio","productName":"nome oficial do produto ou vazio","photoUrl":"URL direta https de imagem do produto se encontrada ou vazio"}\n' +
        'Regras críticas: NUNCA invente um código EAN; informe "ean" somente se ele aparecer explicitamente nos resultados da busca (ex: URL cosmos.bluesoft.com.br/produtos/789... ou ficha técnica).';

    const interactionPromise = ai.interactions
      .create({
        model: 'gemini-helium',
        input: prompt,
        tools: [{ type: 'google_search' }],
        generation_config: { thinking_level: 'low' },
        store: false,
      })
      .catch((err: unknown) => {
        const status =
          typeof err === 'object' && err !== null && 'statusCode' in err
            ? Number((err as { statusCode?: unknown }).statusCode)
            : 0;
        if (status === 429) {
          geminiSearchCooldownUntil = Date.now() + 60_000;
        }
        console.error('Google/Cosmos grounded product search error:', status || err);
        return null;
      });

    // Guard against slow upstream retries so fallbacks (Cosmos CDN / Open Food Facts / DuckDuckGo) respond quickly
    const interaction = await Promise.race([
      interactionPromise,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 8500)),
    ]);

    if (!interaction) {
      return {
        ean: '',
        brand: '',
        productName: '',
        photoUrl: null,
        sourceUrl: null,
        source: null,
      };
    }

    const outputText = interaction.output_text?.trim() || '';

    // Extract grounded citations from interaction steps (per Google Search grounding spec)
    const citations: Array<{ url: string; title?: string }> = [];
    for (const step of interaction.steps ?? []) {
      if (step.type === 'model_output') {
        for (const block of step.content ?? []) {
          if (block.type === 'text') {
            for (const ann of block.annotations ?? []) {
              if (ann.type === 'url_citation' && ann.url) {
                citations.push({ url: ann.url, title: ann.title });
              }
            }
          }
        }
      }
    }

    const cosmosCitation = citations.find((c) =>
      /cosmos\.bluesoft\.com\.br/i.test(c.url),
    );
    let verifiedEan = '';
    for (const c of citations) {
      const fromUrl = extractCosmosEanFromTextOrUrl(c.url);
      if (fromUrl) {
        verifiedEan = fromUrl;
        break;
      }
    }
    if (!verifiedEan) {
      verifiedEan = extractCosmosEanFromTextOrUrl(outputText);
    }

    const parsed = extractFirstJsonObject(outputText);
    const jsonEanRaw = sanitizeEan(parsed?.ean);
    const finalEan =
      cleanEan ||
      verifiedEan ||
      (jsonEanRaw && isValidGtin(jsonEanRaw) ? jsonEanRaw : '');

    const brand = cleanBrandName(parsed?.brand);
    const productName = String(parsed?.productName ?? '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120);
    const photoUrl = pickSafeImageUrl([parsed?.photoUrl]);
    const sourceUrl = cosmosCitation?.url || citations[0]?.url || (finalEan ? `https://cosmos.bluesoft.com.br/produtos/${finalEan}` : null);
    const source = cosmosCitation || verifiedEan
      ? 'cosmos_google'
      : finalEan || brand || photoUrl
        ? 'google_search'
        : null;

    return {
      ean: finalEan,
      brand,
      productName,
      photoUrl,
      sourceUrl,
      source,
    };
  } catch (err) {
    const status =
      typeof err === 'object' && err !== null && 'statusCode' in err
        ? Number((err as { statusCode?: unknown }).statusCode)
        : 0;
    if (status === 429) {
      geminiSearchCooldownUntil = Date.now() + 60_000;
    }
    console.error('Google/Cosmos grounded product search error:', status || err);
    return {
      ean: '',
      brand: '',
      productName: '',
      photoUrl: null,
      sourceUrl: null,
      source: null,
    };
  }
}

async function lookupOpenFactsByEan(cleanEan: string): Promise<{
  brand: string;
  photoUrl: string | null;
  productName: string;
  source: string | null;
}> {
  let foundBrand = '';
  let foundPhoto: string | null = null;
  let foundName = '';
  let foundSource: string | null = null;

  const eanSources: Array<{ host: string; source: string }> = [
    { host: 'world.openfoodfacts.org', source: 'openfoodfacts_ean' },
    { host: 'world.openproductsfacts.org', source: 'openproducts_ean' },
    { host: 'world.openbeautyfacts.org', source: 'openbeauty_ean' },
  ];

  for (const entry of eanSources) {
    const url = `https://${entry.host}/api/v2/product/${cleanEan}.json?fields=product_name,brands,brand_owner,image_front_small_url,image_small_url,image_front_thumb_url,image_url`;
    const data = await fetchJsonWithTimeout<OffProductPayload>(url, 3200);
    if (!data || data.status !== 1 || !data.product) continue;

    const p = data.product;
    const brand = cleanBrandName(p.brands, p.brand_owner);
    const photo = pickSafeImageUrl([
      p.image_front_small_url,
      p.image_small_url,
      p.image_front_thumb_url,
      p.image_url,
    ]);
    const productName = String(p.product_name ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);

    if (!foundBrand && brand) {
      foundBrand = brand;
      foundSource = entry.source;
    }
    if (!foundPhoto && photo) {
      foundPhoto = photo;
      foundSource = foundSource || entry.source;
    }
    if (!foundName && productName) {
      foundName = productName;
    }
    if (foundBrand && foundPhoto) break;
  }

  return { brand: foundBrand, photoUrl: foundPhoto, productName: foundName, source: foundSource };
}

async function lookupProductByEan(
  ean: string,
  description = '',
): Promise<ProductLookupResult> {
  const cleanEan = sanitizeEan(ean);
  if (!/^\d{8,14}$/.test(cleanEan)) {
    return {
      ean: '',
      brand: '',
      photoUrl: null,
      productName: '',
      source: null,
      sourceUrl: null,
    };
  }

  const cacheKey = `ean:${cleanEan}`;
  const cached = readLookupCache(cacheKey);
  if (cached && cached.brand && cached.photoUrl) {
    return cached;
  }

  // 1. Check Bluesoft Cosmos CDN photo + Open Food/Products/Beauty Facts in parallel
  const [cosmosPhoto, offRes] = await Promise.all([
    checkCosmosPhotoUrl(cleanEan),
    lookupOpenFactsByEan(cleanEan),
  ]);

  let foundBrand = offRes.brand;
  let foundPhoto: string | null = cosmosPhoto || offRes.photoUrl;
  let foundName = offRes.productName;
  let foundSource: string | null = cosmosPhoto
    ? 'cosmos_bluesoft'
    : offRes.source;
  let foundSourceUrl: string | null = cosmosPhoto
    ? `https://cosmos.bluesoft.com.br/produtos/${cleanEan}`
    : null;

  // 2. If missing brand or photo, search Google + Cosmos Bluesoft via Gemini grounding
  if (!foundBrand || !foundPhoto) {
    const grounded = await searchProductViaGoogleAndCosmos({
      ean: cleanEan,
      description,
    });
    if (!foundBrand && grounded.brand) {
      foundBrand = grounded.brand;
      foundSource = foundSource || grounded.source;
    }
    if (!foundName && grounded.productName) {
      foundName = grounded.productName;
    }
    if (!foundSourceUrl && grounded.sourceUrl) {
      foundSourceUrl = grounded.sourceUrl;
    }
    if (!foundPhoto && grounded.photoUrl) {
      const verifiedPhoto = await verifyReachableImageUrl(grounded.photoUrl);
      if (verifiedPhoto) {
        foundPhoto = verifiedPhoto;
        foundSource = foundSource || grounded.source;
      }
    }
  }

  // 3. GS1 Brazil prefix fallback for manufacturer
  if (!foundBrand) {
    const gs1Brand = lookupBrandByGs1Prefix(cleanEan);
    if (gs1Brand) {
      foundBrand = gs1Brand;
      foundSource = foundSource || 'gs1_prefix';
    }
  }

  const result: ProductLookupResult = {
    ean: cleanEan,
    brand: foundBrand,
    photoUrl: foundPhoto,
    productName: foundName,
    source: foundSource,
    sourceUrl: foundSourceUrl,
  };
  if (result.brand || result.photoUrl) {
    writeLookupCache(cacheKey, result);
  }
  return result;
}

async function lookupProductPhoto(input: {
  description: string;
  ean?: string;
}): Promise<ProductLookupResult> {
  const cleanEan = sanitizeEan(input.ean);
  const cleanDesc = (input.description || '').trim();
  const hasValidInputEan = /^\d{8,14}$/.test(cleanEan);

  const cacheKey = hasValidInputEan
    ? `prod:ean:${cleanEan}`
    : `prod:desc:${expandReceiptDescriptionForGoogle(cleanDesc).toLowerCase()}`;
  const cached = readLookupCache(cacheKey);
  if (cached && cached.photoUrl && (cached.ean || cached.brand)) {
    return cached;
  }

  let discoveredEan = hasValidInputEan ? cleanEan : '';
  let discoveredBrand = '';
  let discoveredPhoto: string | null = null;
  let discoveredName = '';
  let discoveredSource: string | null = null;
  let discoveredSourceUrl: string | null = null;

  // 1. Exact EAN lookup (Cosmos Bluesoft CDN + Open Food/Products/Beauty Facts + Google/Cosmos grounding)
  if (hasValidInputEan) {
    const eanMatch = await lookupProductByEan(cleanEan, cleanDesc);
    discoveredBrand = eanMatch.brand;
    discoveredPhoto = eanMatch.photoUrl;
    discoveredName = eanMatch.productName;
    discoveredSource = eanMatch.source;
    discoveredSourceUrl = eanMatch.sourceUrl;
    if (discoveredPhoto) {
      const result: ProductLookupResult = {
        ean: discoveredEan,
        brand: discoveredBrand,
        photoUrl: discoveredPhoto,
        productName: discoveredName,
        source: discoveredSource,
        sourceUrl: discoveredSourceUrl,
      };
      writeLookupCache(cacheKey, result);
      return result;
    }
  }

  // 2. No EAN yet: Search Google + Bluesoft Cosmos (Gemini Search + DuckDuckGo Cosmos in parallel!)
  if (!hasValidInputEan && cleanDesc.length >= 2) {
    const expandedForWeb = expandReceiptDescriptionForGoogle(cleanDesc);
    const [grounded, ddgCosmos] = await Promise.all([
      searchProductViaGoogleAndCosmos({ description: cleanDesc }),
      searchCosmosViaDuckDuckGo(expandedForWeb),
    ]);

    if (grounded.ean && isValidGtin(grounded.ean)) {
      discoveredEan = grounded.ean;
      discoveredSource = grounded.source;
      discoveredSourceUrl = grounded.sourceUrl;
    } else if (ddgCosmos.ean && isValidGtin(ddgCosmos.ean)) {
      discoveredEan = ddgCosmos.ean;
      discoveredSource = 'cosmos_bluesoft';
      discoveredSourceUrl = ddgCosmos.sourceUrl;
    }

    if (grounded.brand) {
      discoveredBrand = grounded.brand;
    }
    if (grounded.productName) {
      discoveredName = grounded.productName;
    }
    if (!discoveredSourceUrl && grounded.sourceUrl) {
      discoveredSourceUrl = grounded.sourceUrl;
    }
    if (!discoveredSource && grounded.source) {
      discoveredSource = grounded.source;
    }

    // Once Google/Cosmos gives us a real verified EAN, grab the official packaging photo from Cosmos CDN & Open Food Facts!
    if (discoveredEan) {
      const [cosmosPhoto, offRes] = await Promise.all([
        checkCosmosPhotoUrl(discoveredEan),
        lookupOpenFactsByEan(discoveredEan),
      ]);
      if (cosmosPhoto) {
        discoveredPhoto = cosmosPhoto;
        discoveredSource = 'cosmos_bluesoft';
        discoveredSourceUrl = `https://cosmos.bluesoft.com.br/produtos/${discoveredEan}`;
      } else if (offRes.photoUrl) {
        discoveredPhoto = offRes.photoUrl;
        discoveredSource = offRes.source || discoveredSource;
      }
      if (!discoveredBrand && offRes.brand) {
        discoveredBrand = offRes.brand;
      }
      if (!discoveredBrand) {
        const gs1 = lookupBrandByGs1Prefix(discoveredEan);
        if (gs1) discoveredBrand = gs1;
      }
      if (!discoveredName && offRes.productName) {
        discoveredName = offRes.productName;
      }
    }

    // If still no photo, verify any direct photoUrl found by Google Search
    if (!discoveredPhoto && grounded.photoUrl) {
      const verified = await verifyReachableImageUrl(grounded.photoUrl);
      if (verified) {
        discoveredPhoto = verified;
        discoveredSource = discoveredSource || 'google_search';
      }
    }

    if (discoveredPhoto) {
      const result: ProductLookupResult = {
        ean: discoveredEan,
        brand: discoveredBrand,
        photoUrl: discoveredPhoto,
        productName: discoveredName,
        source: discoveredSource,
        sourceUrl: discoveredSourceUrl,
      };
      writeLookupCache(cacheKey, result);
      return result;
    }
  }

  // 3. Fallback: Open Food Facts Search-a-licious API (public, fast, returns Brazilian 789 EAN + brand + photo)
  const searchQuery = cleanProductSearchTerm(cleanDesc);
  if (searchQuery.length >= 2) {
    const offHit = await searchOpenFoodFactsCatalog(searchQuery);
    if (offHit.ean && !discoveredEan) {
      discoveredEan = offHit.ean;
    }
    if (offHit.brand && !discoveredBrand) {
      discoveredBrand = offHit.brand;
    }
    if (offHit.productName && !discoveredName) {
      discoveredName = offHit.productName;
    }

    // If Open Food Facts gave us an EAN, prefer high-res Bluesoft Cosmos CDN photo when available!
    let candidatePhoto = offHit.photoUrl;
    if (offHit.ean && !candidatePhoto) {
      candidatePhoto = await checkCosmosPhotoUrl(offHit.ean);
    }
    if (candidatePhoto) {
      const result: ProductLookupResult = {
        ean: discoveredEan,
        brand: discoveredBrand,
        photoUrl: candidatePhoto,
        productName: discoveredName,
        source: candidatePhoto.includes('cdn-cosmos.bluesoft.com.br')
          ? 'cosmos_bluesoft'
          : 'openfoodfacts_search',
        sourceUrl:
          discoveredSourceUrl ||
          (discoveredEan ? `https://cosmos.bluesoft.com.br/produtos/${discoveredEan}` : null),
      };
      writeLookupCache(cacheKey, result);
      return result;
    }

    // 4. Fallback: Portuguese Wikipedia thumbnails (great for fruits, vegetables, meats, staples without EAN)
    const coreWords = searchQuery.split(' ').filter((w) => w.length >= 3).slice(0, 2).join(' ') || searchQuery;
    const wikiUrl =
      `https://pt.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(coreWords)}` +
      '&gsrlimit=3&prop=pageimages&piprop=thumbnail&pithumbsize=200&format=json';
    const wikiData = await fetchJsonWithTimeout<WikiSearchPayload>(wikiUrl, 3500);
    const pages = Object.values(wikiData?.query?.pages ?? {}).sort(
      (a, b) => (a.index ?? 99) - (b.index ?? 99),
    );
    for (const page of pages) {
      const photoUrl = pickSafeImageUrl([page.thumbnail?.source]);
      if (photoUrl) {
        const result: ProductLookupResult = {
          ean: discoveredEan,
          brand: discoveredBrand,
          photoUrl,
          productName: discoveredName,
          source: 'wikipedia',
          sourceUrl: discoveredSourceUrl,
        };
        writeLookupCache(cacheKey, result);
        return result;
      }
    }
  }

  return {
    ean: discoveredEan,
    brand: discoveredBrand,
    photoUrl: discoveredPhoto,
    productName: discoveredName,
    source: discoveredSource || (discoveredBrand ? 'gs1_prefix' : null),
    sourceUrl: discoveredSourceUrl,
  };
}

const SERVER_PT_NUMBER_WORDS: Record<string, number> = {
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

function parseVoicePhraseLocalServer(phrase: string): ParsedReceiptItem[] {
  const cleaned = phrase
    .replace(
      /^(ok\s+google|ei\s+google|hey\s+google|alexa|adicionar|colocar|incluir|botar|anotar|comprar|preciso\s+de|preciso|quero)\b[\s,:-]*/i,
      '',
    )
    .replace(/\b(na\s+lista(\s+de\s+compras)?|no\s+mercado|no\s+meu\s+app\s+mercado)\b/gi, '')
    .trim();

  if (!cleaned) return [];

  const rawChunks = cleaned
    .split(/(?:\s*[,;]\s*|\s+\be\b\s+)/i)
    .map((c) => c.trim())
    .filter((c) => c.length >= 2);

  const results: ParsedReceiptItem[] = [];
  for (let chunk of rawChunks) {
    let unitPrice = 0;
    const priceMatch = chunk.match(/\b(?:a|por|de)\s*(?:r\$\s*)?(\d+(?:[.,]\d{1,2})?)\s*(?:reais)?$/i);
    if (priceMatch) {
      const val = Number.parseFloat(priceMatch[1].replace(',', '.'));
      if (Number.isFinite(val) && val >= 0) {
        unitPrice = Math.round(val * 100) / 100;
        chunk = chunk.slice(0, priceMatch.index).trim();
      }
    }

    let quantity = 1;
    let unit = 'un';
    const leadMatch = chunk.match(
      /^(\d+(?:[.,]\d+)?|um|uma|dois|duas|tr[eê]s|quatro|cinco|seis|sete|oito|nove|dez|doze|meio|meia)\s*(kg|quilos?|kilos?|g|gramas?|l|lt|litros?|ml|pct|pacotes?|cx|caixas?|un|und|unidades?)?\s*(?:de\s+)?(.+)$/i,
    );
    if (leadMatch) {
      const rawQtyToken = leadMatch[1].toLowerCase();
      const parsedQty =
        SERVER_PT_NUMBER_WORDS[rawQtyToken] ?? Number.parseFloat(rawQtyToken.replace(',', '.'));
      if (Number.isFinite(parsedQty) && parsedQty > 0) {
        quantity = Math.round(parsedQty * 1000) / 1000;
      }
      if (leadMatch[2]) {
        unit = normalizeUnit(leadMatch[2]);
      }
      chunk = leadMatch[3].trim();
    }

    const description = chunk.replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!description) continue;
    const capitalized = description.charAt(0).toUpperCase() + description.slice(1);
    results.push({
      description: capitalized,
      ean: '',
      quantity,
      unit,
      unitPrice,
    });
  }
  return results;
}

async function parseVoicePhraseWithGemini(phrase: string): Promise<ParsedReceiptItem[]> {
  try {
    const ai = getAiClient();
    const interaction = await ai.interactions.create({
      model: 'gemini-helium',
      system_instruction:
        'Você extrai itens de lista de supermercado a partir de comandos de voz em português do Brasil. ' +
        'Retorne apenas JSON válido conforme o schema. Se o usuário não mencionar preço, use unitPrice: 0. ' +
        'Se não mencionar quantidade, use quantity: 1. Use apenas unidades: un, kg, g, L, ml, pct, cx. ' +
        'Normalize o nome do item com inicial maiúscula de forma clara e curta (ex: "Leite Integral", "Arroz 5kg").',
      input: `Comando de voz do usuário: "${phrase}"`,
      generation_config: { thinking_level: 'minimal' },
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            items: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  description: { type: 'string' },
                  quantity: { type: 'number' },
                  unit: { type: 'string' },
                  unitPrice: { type: 'number' },
                },
                required: ['description', 'quantity', 'unit', 'unitPrice'],
              },
            },
          },
          required: ['items'],
        },
      },
    });

    const rawJson = interaction.output_text?.trim() || '{"items":[]}';
    const parsed = JSON.parse(rawJson) as { items?: unknown };
    const sanitized = sanitizeItems(parsed.items);
    if (sanitized.length > 0) return sanitized;
  } catch (err) {
    console.warn('Gemini voice parse failed, falling back to local parser:', err);
  }

  return parseVoicePhraseLocalServer(phrase);
}

function parseWebhookBodyObject(rawBody: unknown): { body: Record<string, unknown>; rawText: string } {
  if (rawBody && typeof rawBody === 'object' && !Array.isArray(rawBody)) {
    return { body: rawBody as Record<string, unknown>, rawText: '' };
  }
  if (typeof rawBody === 'string') {
    const trimmed = rawBody.trim();
    if (!trimmed) return { body: {}, rawText: '' };
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return { body: parsed as Record<string, unknown>, rawText: '' };
        }
      } catch {
        // Fall through to rawText
      }
    }
    return { body: {}, rawText: trimmed };
  }
  return { body: {}, rawText: '' };
}

function extractVoiceToken(req: express.Request, body: Record<string, unknown>): string {
  const candidates = [
    typeof body.token === 'string' ? body.token : '',
    typeof req.headers['x-voice-token'] === 'string' ? req.headers['x-voice-token'] : '',
    typeof req.headers.authorization === 'string' && req.headers.authorization.toLowerCase().startsWith('bearer ')
      ? req.headers.authorization.slice(7)
      : '',
    typeof req.query.token === 'string' ? req.query.token : '',
  ];
  for (const c of candidates) {
    const trimmed = c.trim();
    if (trimmed) return trimmed;
  }
  return '';
}

function extractVoicePhrase(
  req: express.Request,
  body: Record<string, unknown>,
  rawText: string,
): string {
  const stringCandidates = [
    body.phrase,
    body.value1,
    body.text,
    body.item,
    body.items,
    body.command,
    body.message,
    body.query,
    body.content,
    body.value2,
    body.value3,
    req.query.phrase,
    req.query.item,
    req.query.text,
    req.query.value1,
  ];
  for (const candidate of stringCandidates) {
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate.trim().slice(0, 400);
    }
  }

  if (body.request && typeof body.request === 'object') {
    const alexaReq = body.request as Record<string, unknown>;
    const intent = alexaReq.intent as Record<string, unknown> | undefined;
    const slots = intent?.slots as Record<string, { value?: string }> | undefined;
    const preferredSlotValue =
      slots?.item?.value ||
      slots?.itens?.value ||
      slots?.produto?.value ||
      slots?.produtos?.value ||
      slots?.phrase?.value ||
      slots?.frase?.value ||
      slots?.product?.value ||
      slots?.query?.value ||
      '';
    if (preferredSlotValue.trim()) return preferredSlotValue.trim().slice(0, 400);
    if (slots) {
      for (const slot of Object.values(slots)) {
        if (typeof slot?.value === 'string' && slot.value.trim()) {
          return slot.value.trim().slice(0, 400);
        }
      }
    }
  }

  if (rawText) return rawText.slice(0, 400);
  return '';
}

export function createApiApp(): express.Express {
  const app = express();
  app.use(express.json({ limit: '15mb' }));
  app.use(express.urlencoded({ extended: true, limit: '2mb' }));
  app.use(express.text({ type: ['text/plain', 'text/*'], limit: '1mb' }));

  // Allow cross-origin calls to voice webhook & queue sync endpoints (IFTTT, Alexa, Shortcuts, PWA)
  app.use('/api/integrations', (_req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-voice-token, Authorization');
    if (_req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, version: '2.1', service: 'meu-app-mercado-api' });
  });

  // Parse PDF or Image grocery receipt via Gemini multimodal Interactions API
  app.post('/api/parse-receipt', async (req, res) => {
    try {
      const body = req.body as { fileBase64?: unknown; mimeType?: unknown };
      const fileBase64 = typeof body.fileBase64 === 'string' ? body.fileBase64.trim() : '';
      const mimeType = typeof body.mimeType === 'string' ? body.mimeType.trim() : '';

      const allowedMimes = new Set([
        'application/pdf',
        'image/jpeg',
        'image/png',
        'image/webp',
      ]);

      if (!fileBase64 || fileBase64.length > 14_000_000) {
        res.status(400).json({ error: 'Arquivo inválido ou maior que o limite permitido (10 MB).' });
        return;
      }
      if (!allowedMimes.has(mimeType)) {
        res.status(400).json({ error: 'Formato não suportado. Envie um cupom em PDF, JPG, PNG ou WEBP.' });
        return;
      }

      const ai = getAiClient();
      const contentType = mimeType === 'application/pdf' ? 'document' : 'image';

      const interaction = await ai.interactions.create({
        model: 'gemini-helium',
        system_instruction:
          'Você é um especialista em leitura de cupons fiscais brasileiros (NFC-e, SAT, NF-e e notas de supermercado). ' +
          'Extraia os dados do supermercado: nome fantasia (supermarket), razão social (supermarketLegalName), CNPJ (supermarketCnpj), endereço com número e bairro (supermarketAddress), cidade/UF (supermarketCity) e a data da compra (YYYY-MM-DD). ' +
          'Se algum dado cadastral do mercado não estiver visível, retorne string vazia "". ' +
          'Extraia TODOS os itens comprados com descrição clara, código EAN/código de barras do fabricante quando presente no cupom (ean, ou "" se ausente — ignore "SEM GTIN" ou códigos internos curtos de 1 a 3 dígitos), quantidade ou peso (quantity), unidade (un, kg, g, L, ml, pct, cx) e valor unitário em reais (unitPrice). ' +
          'ATENÇÃO ESPECIAL PARA ITENS POR PESO (hortifruti, frutas, verduras, legumes, carnes, açougue, frios, queijos, padaria/peixaria): sempre que a nota mostrar unidade KG/GR/G ou quantidade fracionada com 3 casas decimais (ex.: 0,485 KG x R$ 8,99 ou 1,230 x R$ 39,90), marque unit como "kg", quantity como o peso em quilogramas (ex.: 0.485) e unitPrice como o preço por quilo (ex.: 8.99), NUNCA o valor total da linha. ' +
          'Se o cupom mostrar apenas o valor total da linha e quantidade/peso, calcule unitPrice = valorTotal / quantity. ' +
          'Retorne apenas JSON válido.',
        input: [
          {
            type: contentType,
            mime_type: mimeType,
            data: fileBase64,
          },
          {
            type: 'text',
            text: 'Extraia os dados cadastrais do supermercado, data da compra e a lista completa de itens com código EAN/barras, quantidade, unidade e preço unitário deste cupom fiscal.',
          },
        ],
        generation_config: { thinking_level: 'low' },
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              supermarket: { type: 'string' },
              supermarketLegalName: { type: 'string' },
              supermarketCnpj: { type: 'string' },
              supermarketAddress: { type: 'string' },
              supermarketCity: { type: 'string' },
              purchaseDate: { type: 'string' },
              items: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    description: { type: 'string' },
                    ean: { type: 'string' },
                    quantity: { type: 'number' },
                    unit: { type: 'string' },
                    unitPrice: { type: 'number' },
                  },
                  required: ['description', 'ean', 'quantity', 'unit', 'unitPrice'],
                },
              },
            },
            required: [
              'supermarket',
              'supermarketLegalName',
              'supermarketCnpj',
              'supermarketAddress',
              'supermarketCity',
              'purchaseDate',
              'items',
            ],
          },
        },
      });

      const rawJson = interaction.output_text?.trim() || '{}';
      const parsed = JSON.parse(rawJson) as {
        supermarket?: unknown;
        supermarketLegalName?: unknown;
        supermarketCnpj?: unknown;
        supermarketAddress?: unknown;
        supermarketCity?: unknown;
        purchaseDate?: unknown;
        items?: unknown;
      };

      const supermarket = String(parsed.supermarket ?? 'Supermercado')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 80) || 'Supermercado';
      const supermarketLegalName = String(parsed.supermarketLegalName ?? '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 120);
      const supermarketCnpj = sanitizeCnpj(parsed.supermarketCnpj);
      const supermarketAddress = String(parsed.supermarketAddress ?? '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 180);
      const supermarketCity = String(parsed.supermarketCity ?? '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 80);

      const purchaseDate = sanitizeIsoDate(parsed.purchaseDate);
      const items = sanitizeItems(parsed.items);

      res.json({
        supermarket,
        supermarketMeta: {
          name: supermarket,
          legalName: supermarketLegalName,
          cnpj: supermarketCnpj,
          address: supermarketAddress,
          city: supermarketCity,
        },
        purchaseDate,
        items,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Erro ao processar o cupom fiscal.';
      console.error('Receipt parse error:', err);
      res.status(500).json({ error: message });
    }
  });

  // Parse natural-language voice command directly from the app
  app.post('/api/parse-voice', async (req, res) => {
    try {
      const body = req.body as { phrase?: unknown };
      const phrase = typeof body.phrase === 'string' ? body.phrase.trim().slice(0, 400) : '';
      if (!phrase) {
        res.status(400).json({ error: 'Informe ou dite um comando de voz.' });
        return;
      }

      const items = await parseVoicePhraseWithGemini(phrase);
      res.json({ items });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Não foi possível interpretar o comando de voz.';
      console.error('Voice parse error:', err);
      res.status(500).json({ error: message });
    }
  });

  // Webhook endpoint for Google Home (IFTTT / Assistant Routines / Shortcuts) and Amazon Alexa
  const handleVoiceWebhook = async (req: express.Request, res: express.Response) => {
    try {
      const { body, rawText } = parseWebhookBodyObject(req.body);
      const token = extractVoiceToken(req, body);

      if (!/^[a-zA-Z0-9_-]{12,64}$/.test(token)) {
        res.status(401).json({ error: 'Token de integração inválido ou ausente.' });
        return;
      }

      const rawSource = String(body.source ?? req.query.source ?? (body.request ? 'alexa' : 'webhook')).toLowerCase();
      const source: 'google_home' | 'alexa' | 'webhook' =
        rawSource === 'alexa' ? 'alexa' : rawSource === 'google_home' ? 'google_home' : 'webhook';

      // Handle native Amazon Alexa Skill lifecycle requests (Launch / Help / Stop / Cancel / SessionEnded)
      if (body.request && typeof body.request === 'object') {
        const alexaReq = body.request as {
          type?: string;
          intent?: { name?: string };
        };
        if (alexaReq.type === 'LaunchRequest') {
          const welcome =
            'Olá! Meu App Mercado está pronto. Diga o produto que deseja adicionar na sua lista, por exemplo: adicionar dois litros de leite.';
          res.json({
            version: '1.0',
            response: {
              outputSpeech: { type: 'PlainText', text: welcome },
              reprompt: {
                outputSpeech: { type: 'PlainText', text: 'Qual item você quer colocar na lista de mercado?' },
              },
              shouldEndSession: false,
            },
          });
          return;
        }
        if (alexaReq.type === 'SessionEndedRequest') {
          res.json({ version: '1.0', response: { shouldEndSession: true } });
          return;
        }
        if (alexaReq.type === 'IntentRequest') {
          const intentName = alexaReq.intent?.name || '';
          if (intentName === 'AMAZON.StopIntent' || intentName === 'AMAZON.CancelIntent') {
            res.json({
              version: '1.0',
              response: {
                outputSpeech: { type: 'PlainText', text: 'Tudo bem, até a próxima compra!' },
                shouldEndSession: true,
              },
            });
            return;
          }
          if (intentName === 'AMAZON.HelpIntent') {
            res.json({
              version: '1.0',
              response: {
                outputSpeech: {
                  type: 'PlainText',
                  text: 'Diga o produto e a quantidade que deseja incluir na lista, como: adicionar três caixas de leite e arroz cinco quilos.',
                },
                shouldEndSession: false,
              },
            });
            return;
          }
        }
      }

      const phrase = extractVoicePhrase(req, body, rawText);
      const nowIso = new Date().toISOString();
      const entryId = `v_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

      if (!phrase) {
        const bucket = await loadTokenBucket(token);
        bucket.history.push({
          id: entryId,
          source,
          phrase: '(vazio)',
          items: [],
          receivedAt: nowIso,
          status: 'ignored',
          note: 'O webhook chegou com o campo phrase vazio. Verifique o Body do IFTTT.',
        });
        await saveTokenBucket(token, bucket);
        res.status(400).json({ error: 'Frase do comando não encontrada no payload.' });
        return;
      }

      // Detect un-replaced IFTTT template variables like "{{TextField}}"
      if (/\{\{\s*[a-zA-Z0-9_.-]+\s*\}\}/.test(phrase)) {
        const bucket = await loadTokenBucket(token);
        const warning =
          'O IFTTT enviou a variável literal "' +
          phrase +
          '" sem substituir pelo item falado. No Google Assistente v2 ("Activate scene"), coloque o produto fixo no JSON (ex: "phrase": "2 litros de leite") ou use Atalhos/MacroDroid para ditar itens livres.';
        bucket.history.push({
          id: entryId,
          source,
          phrase,
          items: [],
          receivedAt: nowIso,
          status: 'ignored',
          note: warning,
        });
        await saveTokenBucket(token, bucket);
        res.json({
          ok: false,
          warning,
          speech: 'O comando chegou sem o nome do item. Verifique o campo phrase no IFTTT.',
          items: [],
          queuedCount: bucket.queue.length,
        });
        return;
      }

      const items = await parseVoicePhraseWithGemini(phrase);
      const bucket = await loadTokenBucket(token);

      if (items.length > 0) {
        const queuedEntry: QueuedVoiceEntry = {
          id: entryId,
          source,
          phrase,
          items,
          receivedAt: nowIso,
        };
        bucket.queue.push(queuedEntry);
        bucket.history.push({
          ...queuedEntry,
          status: 'queued',
        });
      } else {
        bucket.history.push({
          id: entryId,
          source,
          phrase,
          items: [],
          receivedAt: nowIso,
          status: 'ignored',
          note: 'Nenhum produto foi identificado nessa frase.',
        });
      }
      await saveTokenBucket(token, bucket);

      const itemSummary = items.map((i) => `${i.quantity} ${i.unit} de ${i.description}`).join(', ');
      const speech =
        items.length > 0
          ? `Pronto! Adicionei ${itemSummary} na sua lista do Meu App Mercado.`
          : 'Não consegui identificar os itens nesse comando. Tente falar o produto e a quantidade.';

      res.json({
        ok: items.length > 0,
        speech,
        items,
        queuedCount: bucket.queue.length,
        version: '1.0',
        response: {
          outputSpeech: {
            type: 'PlainText',
            text: speech,
          },
          shouldEndSession: true,
        },
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Erro no webhook de voz.';
      console.error('Voice webhook error:', err);
      res.status(500).json({ error: message });
    }
  };

  app.post('/api/integrations/voice-webhook', handleVoiceWebhook);
  app.get('/api/integrations/voice-webhook', handleVoiceWebhook);

  // Automatic EAN, manufacturer, and product photo lookup using Bluesoft Cosmos + Google Search + Open Food Facts
  app.post('/api/fetch-product-photo', async (req, res) => {
    try {
      const body = (req.body ?? {}) as { description?: unknown; ean?: unknown };
      const description = typeof body.description === 'string' ? body.description.trim().slice(0, 120) : '';
      const ean = typeof body.ean === 'string' ? body.ean.trim().slice(0, 32) : '';

      if (!description && !ean) {
        res.status(400).json({ error: 'Informe a descrição ou o código EAN do produto.' });
        return;
      }

      const result = await lookupProductPhoto({ description, ean });
      res.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Erro ao buscar dados e foto do produto.';
      console.error('Product photo/EAN lookup error:', err);
      res.status(500).json({ error: message });
    }
  });

  // Automatic manufacturer/brand (and optional product info/photo) lookup by EAN barcode or description
  app.post('/api/lookup-ean', async (req, res) => {
    try {
      const body = (req.body ?? {}) as { ean?: unknown; description?: unknown };
      const ean = typeof body.ean === 'string' ? body.ean.trim().slice(0, 32) : '';
      const description = typeof body.description === 'string' ? body.description.trim().slice(0, 120) : '';
      const cleanEan = sanitizeEan(ean);

      if (/^\d{8,14}$/.test(cleanEan)) {
        const result = await lookupProductByEan(cleanEan, description);
        res.json(result);
        return;
      }

      if (description.length >= 2) {
        const result = await lookupProductPhoto({ description });
        res.json(result);
        return;
      }

      res.status(400).json({ error: 'Informe um código EAN válido (8 a 14 dígitos) ou a descrição do produto.' });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Erro ao consultar produto pelo EAN ou descrição.';
      console.error('EAN lookup error:', err);
      res.status(500).json({ error: message });
    }
  });

  // Non-destructive peek for pending voice commands + recent webhook history
  app.post('/api/integrations/voice-queue/peek', async (req, res) => {
    try {
      const { body } = parseWebhookBodyObject(req.body);
      const token = extractVoiceToken(req, body);
      if (!/^[a-zA-Z0-9_-]{12,64}$/.test(token)) {
        res.status(400).json({ error: 'Token inválido.' });
        return;
      }
      const bucket = await loadTokenBucket(token);
      res.json({
        entries: bucket.queue,
        recentEvents: [...bucket.history].reverse(),
        storageMode: getKvConfig() ? 'kv' : 'ephemeral',
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Erro ao consultar fila de voz.';
      res.status(500).json({ error: message });
    }
  });

  // Acknowledge specific voice entries only after the client successfully saved them to Firestore
  app.post('/api/integrations/voice-queue/ack', async (req, res) => {
    try {
      const { body } = parseWebhookBodyObject(req.body);
      const token = extractVoiceToken(req, body);
      if (!/^[a-zA-Z0-9_-]{12,64}$/.test(token)) {
        res.status(400).json({ error: 'Token inválido.' });
        return;
      }
      const ids = Array.isArray(body.entryIds)
        ? body.entryIds.filter((x): x is string => typeof x === 'string')
        : [];
      const ackSet = new Set(ids);
      const bucket = await loadTokenBucket(token);
      bucket.queue = bucket.queue.filter((entry) => !ackSet.has(entry.id));
      bucket.history = bucket.history.map((evt) =>
        ackSet.has(evt.id) ? { ...evt, status: 'synced' } : evt,
      );
      await saveTokenBucket(token, bucket);
      res.json({
        ok: true,
        pendingCount: bucket.queue.length,
        recentEvents: [...bucket.history].reverse(),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Erro ao confirmar fila de voz.';
      res.status(500).json({ error: message });
    }
  });

  // Backwards-compatible consume endpoint
  app.post('/api/integrations/voice-queue/consume', async (req, res) => {
    try {
      const { body } = parseWebhookBodyObject(req.body);
      const token = extractVoiceToken(req, body);
      if (!/^[a-zA-Z0-9_-]{12,64}$/.test(token)) {
        res.status(400).json({ error: 'Token inválido.' });
        return;
      }
      const bucket = await loadTokenBucket(token);
      const entries = [...bucket.queue];
      const consumedIds = new Set(entries.map((e) => e.id));
      bucket.queue = [];
      bucket.history = bucket.history.map((evt) =>
        consumedIds.has(evt.id) ? { ...evt, status: 'synced' } : evt,
      );
      await saveTokenBucket(token, bucket);
      res.json({
        entries,
        recentEvents: [...bucket.history].reverse(),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Erro ao consumir fila de voz.';
      res.status(500).json({ error: message });
    }
  });

  return app;
}

const app = createApiApp();
export default app;
