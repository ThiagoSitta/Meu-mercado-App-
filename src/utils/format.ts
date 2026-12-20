import type { ItemUnit } from '../types';
import { ALLOWED_UNITS } from '../types';

export function formatBRL(value: number): string {
  const safe = Number.isFinite(value) ? value : 0;
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  }).format(safe);
}

export function isWeightUnit(unit: string | undefined): boolean {
  return unit === 'kg' || unit === 'g';
}

export function formatWeightKg(kg: number): string {
  const safe = Number.isFinite(kg) && kg > 0 ? kg : 0;
  return `${new Intl.NumberFormat('pt-BR', {
    minimumFractionDigits: 3,
    maximumFractionDigits: 3,
  }).format(safe)} kg`;
}

export function formatQty(qty: number, unit?: string): string {
  const safe = Number.isFinite(qty) ? qty : 0;
  const formatted =
    unit === 'kg'
      ? new Intl.NumberFormat('pt-BR', {
          minimumFractionDigits: 3,
          maximumFractionDigits: 3,
        }).format(safe)
      : Number.isInteger(safe)
        ? String(safe)
        : new Intl.NumberFormat('pt-BR', {
            minimumFractionDigits: 1,
            maximumFractionDigits: 3,
          }).format(safe);
  return unit ? `${formatted} ${unit}` : formatted;
}

export function formatDateBR(isoDate: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return isoDate;
  const [y, m, d] = isoDate.split('-');
  return `${d}/${m}/${y}`;
}

export function formatShortDateBR(isoDate: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return isoDate;
  const [, m, d] = isoDate.split('-');
  return `${d}/${m}`;
}

export function todayISO(): string {
  const now = new Date();
  const tzOffset = now.getTimezoneOffset() * 60000;
  return new Date(now.getTime() - tzOffset).toISOString().slice(0, 10);
}

/**
 * Normalizes product description so identical items across different receipts
 * (e.g. "ARROZ TIO JOAO 5KG" and "Arroz Tio João 5kg") match accurately.
 */
export function normalizeProductKey(description: string): string {
  const cleaned = description
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\b(un|und|unid|unidade|pct|pacote|cx|caixa|tp|pet)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return (cleaned || description.toLowerCase().trim() || 'item').slice(0, 120);
}

export function normalizeUnit(raw: unknown): ItemUnit {
  const s = String(raw ?? 'un').trim();
  if ((ALLOWED_UNITS as string[]).includes(s)) return s as ItemUnit;
  const lower = s.toLowerCase();
  if (lower.startsWith('kg') || lower.includes('quilo')) return 'kg';
  if (lower === 'g' || lower === 'gr' || lower.includes('grama')) return 'g';
  if (lower === 'l' || lower === 'lt' || lower.includes('litro')) return 'L';
  if (lower === 'ml') return 'ml';
  if (lower.startsWith('pct') || lower.includes('pacote')) return 'pct';
  if (lower.startsWith('cx') || lower.includes('caixa')) return 'cx';
  return 'un';
}

export function roundMoney(value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  return Math.round(value * 100) / 100;
}

export function roundQty(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 1;
  return Math.round(value * 1000) / 1000;
}

export function generateSafeId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}_${rand}`.replace(/[^a-zA-Z0-9_-]/g, '');
}

export function generateInviteCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 8; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

export function generateVoiceToken(): string {
  const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let out = 'cc_';
  for (let i = 0; i < 24; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

/**
 * Normalizes EAN / manufacturer barcode strings.
 * Strips whitespace/punctuation and ignores Brazilian NF-e placeholder "SEM GTIN".
 */
export function normalizeEan(raw: unknown): string {
  const str = String(raw ?? '').trim().toUpperCase();
  if (!str || str === 'SEM GTIN' || str === 'SEMGTIN' || str === 'N/A') return '';
  const cleaned = str.replace(/[^A-Z0-9]/g, '').slice(0, 32);
  // Ignore all-zero placeholders like "00000000"
  if (!cleaned || /^0+$/.test(cleaned)) return '';
  return cleaned;
}

/**
 * Normalizes a supermarket name for deduplication across receipts and manual entries.
 */
export function normalizeSupermarketName(name: string): string {
  const cleaned = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\b(ltda|s\s*a|sa|eireli|me|epp|comercio|supermercados?|hipermercados?|atacarejo)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return (cleaned || name.toLowerCase().trim() || 'supermercado').slice(0, 80);
}

/**
 * Normalizes a category name for deduplication (case/accent-insensitive).
 */
export function normalizeCategoryName(name: string): string {
  const cleaned = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return (cleaned || name.toLowerCase().trim() || 'categoria').slice(0, 60);
}

/**
 * Cleans and optionally formats Brazilian CNPJ (14 digits -> XX.XXX.XXX/XXXX-XX).
 */
export function sanitizeCnpj(raw: unknown): string {
  const digits = String(raw ?? '').replace(/\D/g, '').slice(0, 14);
  if (digits.length === 14) {
    return `${digits.slice(0, 2)}.${digits.slice(2, 5)}.${digits.slice(5, 8)}/${digits.slice(8, 12)}-${digits.slice(12)}`;
  }
  return digits;
}

export function cnpjDigits(raw: unknown): string {
  return String(raw ?? '').replace(/\D/g, '').slice(0, 14);
}

/**
 * Canonical comparison key for product price matching:
 * uses exact EAN/barcode when available, falling back to normalized description key.
 */
export function getProductMatchKey(input: { ean?: string; normalizedKey: string }): string {
  const cleanEan = normalizeEan(input.ean);
  if (cleanEan.length >= 4) {
    return `ean:${cleanEan}`;
  }
  return `name:${input.normalizedKey}`;
}

export const UNDEFINED_SUPERMARKET_LABEL = 'A definir';

export function isUndefinedSupermarket(name?: string | null): boolean {
  const clean = (name ?? '').trim().toLowerCase();
  return !clean || clean === 'a definir' || clean === 'sem supermercado';
}


