import 'dotenv/config';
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

// Bounded in-memory queue for Google Home / Alexa webhooks synced when the app is active
const voiceQueues = new Map<string, QueuedVoiceEntry[]>();
const MAX_QUEUED_PER_TOKEN = 40;
const MAX_TOKENS_TRACKED = 500;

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
];

function cleanProductSearchTerm(description: string): string {
  let text = description
    .replace(/\s+/g, ' ')
    .trim();
  for (const [pattern, replacement] of PT_BR_RECEIPT_EXPANSIONS) {
    text = text.replace(pattern, replacement);
  }
  return text
    .replace(/\b(\d+(?:[.,]\d+)?\s*(?:kg|g|gr|ml|l|lt|un|und|pct|cx|tp|pet|lata|gf))\b/gi, ' ')
    .replace(/[^a-zA-ZÀ-ÿ0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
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
      !/\.svg(\?|$)/i.test(trimmed)
    ) {
      return trimmed;
    }
  }
  return null;
}

interface OffProductPayload {
  status?: number;
  product?: {
    product_name?: string;
    brands?: string;
    image_front_small_url?: string;
    image_small_url?: string;
    image_front_thumb_url?: string;
    image_url?: string;
  };
}

interface OffSearchPayload {
  products?: Array<{
    product_name?: string;
    brands?: string;
    image_front_small_url?: string;
    image_small_url?: string;
    image_front_thumb_url?: string;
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

async function lookupProductPhoto(input: {
  description: string;
  ean?: string;
}): Promise<{ photoUrl: string | null; brand: string; source: string | null }> {
  const cleanEan = sanitizeEan(input.ean);

  // 1. Exact EAN lookup across Open Food Facts, Open Products Facts, and Open Beauty Facts
  if (/^\d{8,14}$/.test(cleanEan)) {
    const eanSources: Array<{ host: string; source: string }> = [
      { host: 'world.openfoodfacts.org', source: 'openfoodfacts_ean' },
      { host: 'world.openproductsfacts.org', source: 'openproducts_ean' },
      { host: 'world.openbeautyfacts.org', source: 'openbeauty_ean' },
    ];
    for (const entry of eanSources) {
      const url = `https://${entry.host}/api/v2/product/${cleanEan}.json?fields=product_name,brands,image_front_small_url,image_small_url,image_front_thumb_url,image_url`;
      const data = await fetchJsonWithTimeout<OffProductPayload>(url, 4000);
      const p = data?.product;
      const photoUrl = pickSafeImageUrl([
        p?.image_front_small_url,
        p?.image_small_url,
        p?.image_front_thumb_url,
        p?.image_url,
      ]);
      if (photoUrl) {
        const brand = String(p?.brands ?? '').split(',')[0]?.trim().slice(0, 80) || '';
        return { photoUrl, brand, source: entry.source };
      }
    }
  }

  // 2. Description search on Open Food Facts Brazil
  const searchQuery = cleanProductSearchTerm(input.description);
  if (searchQuery.length >= 2) {
    const offSearchUrl =
      `https://br.openfoodfacts.org/cgi/search.pl?search_terms=${encodeURIComponent(searchQuery)}` +
      '&search_simple=1&action=process&json=1&page_size=5' +
      '&fields=product_name,brands,image_front_small_url,image_small_url,image_front_thumb_url';
    const searchData = await fetchJsonWithTimeout<OffSearchPayload>(offSearchUrl, 4500);
    for (const p of searchData?.products ?? []) {
      const photoUrl = pickSafeImageUrl([
        p.image_front_small_url,
        p.image_small_url,
        p.image_front_thumb_url,
      ]);
      if (photoUrl) {
        const brand = String(p.brands ?? '').split(',')[0]?.trim().slice(0, 80) || '';
        return { photoUrl, brand, source: 'openfoodfacts_search' };
      }
    }

    // 3. Fallback to Portuguese Wikipedia thumbnails (great for fruits, vegetables, meats, staples)
    const coreWords = searchQuery.split(' ').filter((w) => w.length >= 3).slice(0, 2).join(' ') || searchQuery;
    const wikiUrl =
      `https://pt.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(coreWords)}` +
      '&gsrlimit=3&prop=pageimages&piprop=thumbnail&pithumbsize=200&format=json';
    const wikiData = await fetchJsonWithTimeout<WikiSearchPayload>(wikiUrl, 4000);
    const pages = Object.values(wikiData?.query?.pages ?? {}).sort(
      (a, b) => (a.index ?? 99) - (b.index ?? 99),
    );
    for (const page of pages) {
      const photoUrl = pickSafeImageUrl([page.thumbnail?.source]);
      if (photoUrl) {
        return { photoUrl, brand: '', source: 'wikipedia' };
      }
    }
  }

  return { photoUrl: null, brand: '', source: null };
}

async function parseVoicePhraseWithGemini(phrase: string): Promise<ParsedReceiptItem[]> {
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
  return sanitizeItems(parsed.items);
}

export function createApiApp(): express.Express {
  const app = express();
  app.use(express.json({ limit: '15mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, version: '1.0', service: 'meu-app-mercado-api' });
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

  // Webhook endpoint for Google Home (IFTTT / Assistant Routines) and Amazon Alexa
  app.post('/api/integrations/voice-webhook', async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const headerToken = typeof req.headers['x-voice-token'] === 'string' ? req.headers['x-voice-token'] : '';
      const token = String(body.token ?? headerToken ?? '').trim();

      if (!/^[a-zA-Z0-9_-]{12,64}$/.test(token)) {
        res.status(401).json({ error: 'Token de integração inválido ou ausente.' });
        return;
      }

      let phrase = '';
      if (typeof body.phrase === 'string') {
        phrase = body.phrase;
      } else if (typeof body.value1 === 'string') {
        phrase = body.value1;
      } else if (body.request && typeof body.request === 'object') {
        const alexaReq = body.request as Record<string, unknown>;
        const intent = alexaReq.intent as Record<string, unknown> | undefined;
        const slots = intent?.slots as Record<string, { value?: string }> | undefined;
        phrase = slots?.item?.value || slots?.phrase?.value || '';
      }

      phrase = phrase.trim().slice(0, 400);
      if (!phrase) {
        res.status(400).json({ error: 'Frase do comando não encontrada no payload.' });
        return;
      }

      const rawSource = String(body.source ?? 'webhook').toLowerCase();
      const source: 'google_home' | 'alexa' | 'webhook' =
        rawSource === 'alexa' ? 'alexa' : rawSource === 'google_home' ? 'google_home' : 'webhook';

      const items = await parseVoicePhraseWithGemini(phrase);

      if (items.length > 0) {
        if (!voiceQueues.has(token) && voiceQueues.size >= MAX_TOKENS_TRACKED) {
          const oldestKey = voiceQueues.keys().next().value;
          if (oldestKey) voiceQueues.delete(oldestKey);
        }
        const existingQueue = voiceQueues.get(token) ?? [];
        existingQueue.push({
          id: `v_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          source,
          phrase,
          items,
          receivedAt: new Date().toISOString(),
        });
        voiceQueues.set(token, existingQueue.slice(-MAX_QUEUED_PER_TOKEN));
      }

      const itemSummary = items.map((i) => `${i.quantity} ${i.unit} de ${i.description}`).join(', ');
      const speech = items.length > 0
        ? `Pronto! Adicionei ${itemSummary} na sua lista do Meu App Mercado.`
        : 'Não consegui identificar os itens nesse comando. Tente falar o produto e a quantidade.';

      res.json({
        ok: true,
        speech,
        items,
        queuedCount: (voiceQueues.get(token) ?? []).length,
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
  });

  // Automatic product photo lookup by EAN and Brazilian product description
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
      const message = err instanceof Error ? err.message : 'Erro ao buscar foto do produto.';
      console.error('Product photo lookup error:', err);
      res.status(500).json({ error: message });
    }
  });

  // Poll/consume queued Google Home / Alexa items for the authenticated household token
  app.post('/api/integrations/voice-queue/consume', (req, res) => {
    const body = (req.body ?? {}) as { token?: unknown };
    const token = typeof body.token === 'string' ? body.token.trim() : '';
    if (!/^[a-zA-Z0-9_-]{12,64}$/.test(token)) {
      res.status(400).json({ error: 'Token inválido.' });
      return;
    }
    const entries = voiceQueues.get(token) ?? [];
    voiceQueues.delete(token);
    res.json({ entries });
  });

  return app;
}

const app = createApiApp();
export default app;
