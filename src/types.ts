import type { Timestamp } from 'firebase/firestore';

export type ItemUnit = 'un' | 'kg' | 'g' | 'L' | 'ml' | 'pct' | 'cx';
export type ListStatus = 'active' | 'completed';
export type ListSource = 'manual' | 'xml' | 'pdf' | 'voice';
export type MemberRole = 'owner' | 'member';
export type AppTab =
  | 'lists'
  | 'catalog'
  | 'categories'
  | 'supermarkets'
  | 'dashboard'
  | 'averages'
  | 'voice'
  | 'family';

export const ALLOWED_UNITS: ItemUnit[] = ['un', 'kg', 'g', 'L', 'ml', 'pct', 'cx'];

export const ITEM_CATEGORIES: string[] = [
  'Mercearia',
  'Hortifruti',
  'Açougue e Frios',
  'Laticínios',
  'Bebidas',
  'Padaria',
  'Limpeza',
  'Higiene Pessoal',
  'Congelados',
  'Pet',
  'Outros',
];

export interface UserProfile {
  uid: string;
  displayName: string;
  email: string;
  photoURL: string;
  activeHouseholdId: string;
  householdIds: string[];
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface Household {
  id: string;
  name: string;
  ownerId: string;
  voiceWebhookKey: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface HouseholdMember {
  uid: string;
  displayName: string;
  role: MemberRole;
  inviteCodeUsed: string;
  joinedAt?: Timestamp;
}

export interface HouseholdInvite {
  code: string;
  householdId: string;
  householdName: string;
  createdBy: string;
  active: boolean;
  createdAt?: Timestamp;
}

export interface CatalogItem {
  id: string;
  householdId: string;
  description: string;
  normalizedKey: string;
  ean: string;
  brand: string;
  category: string;
  defaultUnit: ItemUnit;
  packQuantity?: number;
  weightKg?: number;
  lastUnitPrice: number;
  photoThumb: string;
  createdBy: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface ProductCategory {
  id: string;
  householdId: string;
  name: string;
  normalizedName: string;
  description: string;
  createdBy: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface Supermarket {
  id: string;
  householdId: string;
  name: string;
  normalizedName: string;
  legalName: string;
  cnpj: string;
  address: string;
  city: string;
  notes: string;
  createdBy: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface ShoppingList {
  id: string;
  householdId: string;
  title: string;
  supermarket: string;
  purchaseDate: string; // YYYY-MM-DD
  status: ListStatus;
  source: ListSource;
  itemCount: number;
  totalQuantity: number;
  totalAmount: number;
  createdBy: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface ShoppingItem {
  id: string;
  householdId: string;
  listId: string;
  description: string;
  normalizedKey: string;
  ean?: string;
  quantity: number;
  unit: ItemUnit;
  unitPrice: number;
  totalPrice: number;
  checked: boolean;
  photoThumb: string;
  addedBy: string;
  addedByName: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface DraftReceiptItem {
  tempId: string;
  description: string;
  ean?: string;
  quantity: number;
  unit: ItemUnit;
  unitPrice: number;
  photoThumb?: string;
}

export interface ParsedSupermarketMeta {
  name: string;
  legalName?: string;
  cnpj?: string;
  address?: string;
  city?: string;
}

export interface ParsedReceiptResult {
  supermarket: string;
  supermarketMeta?: ParsedSupermarketMeta;
  purchaseDate: string;
  items: DraftReceiptItem[];
}
