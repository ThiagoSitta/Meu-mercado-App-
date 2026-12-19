import React, { useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Loader2,
  Package,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Store,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import type { CatalogItem, ProductCategory } from '../types';
import { ITEM_CATEGORIES } from '../types';
import { normalizeCategoryName } from '../utils/format';

const FIRESTORE_CATEGORY_RULES_SNIPPET = `    // Cole esta função junto das funções isValid* no início das regras:
    function isValidCategory(data) {
      return data.keys().hasAll([
          'householdId', 'name', 'normalizedName', 'description',
          'createdBy', 'createdAt', 'updatedAt'
        ]) &&
        data.keys().hasOnly([
          'householdId', 'name', 'normalizedName', 'description',
          'createdBy', 'createdAt', 'updatedAt'
        ]) &&
        data.householdId is string && isValidId(data.householdId) &&
        data.name is string && data.name.size() >= 1 && data.name.size() <= 60 &&
        data.normalizedName is string && data.normalizedName.size() >= 1 && data.normalizedName.size() <= 60 &&
        data.description is string && data.description.size() <= 160 &&
        data.createdBy is string && isValidId(data.createdBy) &&
        data.createdAt is timestamp &&
        data.updatedAt is timestamp;
    }

    // Cole este bloco dentro de match /households/{householdId} (abaixo de supermarkets):
      match /categories/{categoryId} {
        allow get: if isSignedIn() && isValidId(householdId) && isValidId(categoryId) && isHouseholdMember(householdId);
        allow list: if isSignedIn() && isHouseholdMember(householdId);

        allow create: if isVerified() &&
          isValidId(householdId) &&
          isValidId(categoryId) &&
          isValidCategory(incoming()) &&
          incoming().householdId == householdId &&
          incoming().createdBy == request.auth.uid &&
          incoming().createdAt == request.time &&
          incoming().updatedAt == request.time &&
          isHouseholdMember(householdId);

        allow update: if isVerified() &&
          isValidId(householdId) &&
          isValidId(categoryId) &&
          isValidCategory(incoming()) &&
          incoming().householdId == existing().householdId &&
          incoming().createdBy == existing().createdBy &&
          incoming().createdAt == existing().createdAt &&
          incoming().updatedAt == request.time &&
          isHouseholdMember(householdId) &&
          incoming().diff(existing()).affectedKeys().hasOnly([
            'name', 'normalizedName', 'description', 'updatedAt'
          ]);

        allow delete: if isVerified() &&
          isValidId(householdId) &&
          isValidId(categoryId) &&
          isHouseholdMember(householdId);
      }`;

interface Props {
  categories: ProductCategory[];
  catalogItems: CatalogItem[];
  loading: boolean;
  firestorePermissionBlocked?: boolean;
  onSwitchTab: (tab: 'catalog' | 'categories' | 'supermarkets') => void;
  onOpenCatalogWithCategory: (categoryName: string) => void;
  onCreateCategory: (input: { name: string; description?: string }) => Promise<ProductCategory>;
  onUpdateCategory: (
    category: ProductCategory,
    updates: { name: string; description: string },
  ) => Promise<number>;
  onDeleteCategory: (category: ProductCategory) => Promise<number>;
  onSeedDefaults: () => Promise<number>;
  onSyncFromCatalog: () => Promise<number>;
}

export const CategoriesView: React.FC<Props> = ({
  categories,
  catalogItems,
  loading,
  firestorePermissionBlocked = false,
  onSwitchTab,
  onOpenCatalogWithCategory,
  onCreateCategory,
  onUpdateCategory,
  onDeleteCategory,
  onSeedDefaults,
  onSyncFromCatalog,
}) => {
  const [search, setSearch] = useState('');
  const [seeding, setSeeding] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<ProductCategory | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [copiedRules, setCopiedRules] = useState(false);
  const [inlineError, setInlineError] = useState<string | null>(null);

  // Modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<ProductCategory | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [saving, setSaving] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  const itemCountByCategory = useMemo(() => {
    const map = new Map<string, number>();
    catalogItems.forEach((item) => {
      const clean = (item.category || '').trim();
      if (!clean) return;
      const norm = normalizeCategoryName(clean);
      map.set(norm, (map.get(norm) ?? 0) + 1);
    });
    return map;
  }, [catalogItems]);

  const stats = useMemo(() => {
    const categorizedItems = catalogItems.filter((c) => Boolean(c.category?.trim())).length;
    const uncategorizedItems = Math.max(0, catalogItems.length - categorizedItems);
    return {
      totalCategories: categories.length,
      categorizedItems,
      uncategorizedItems,
    };
  }, [categories.length, catalogItems]);

  const missingDefaultsCount = useMemo(() => {
    const existing = new Set(categories.map((c) => c.normalizedName));
    return ITEM_CATEGORIES.filter((n) => !existing.has(normalizeCategoryName(n))).length;
  }, [categories]);

  const unsyncedFromCatalogCount = useMemo(() => {
    const existing = new Set(categories.map((c) => c.normalizedName));
    const missing = new Set<string>();
    catalogItems.forEach((item) => {
      const clean = (item.category || '').trim();
      if (!clean) return;
      const norm = normalizeCategoryName(clean);
      if (!existing.has(norm)) missing.add(norm);
    });
    return missing.size;
  }, [categories, catalogItems]);

  const filteredCategories = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return categories;
    return categories.filter(
      (cat) =>
        cat.name.toLowerCase().includes(q) ||
        cat.description.toLowerCase().includes(q),
    );
  }, [categories, search]);

  const openCreateModal = () => {
    setEditing(null);
    setName('');
    setDescription('');
    setModalError(null);
    setModalOpen(true);
  };

  const openEditModal = (cat: ProductCategory) => {
    setEditing(cat);
    setName(cat.name);
    setDescription(cat.description || '');
    setModalError(null);
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = name.trim();
    if (!cleanName) {
      setModalError('Informe o nome da categoria.');
      return;
    }

    setSaving(true);
    setModalError(null);
    try {
      if (editing) {
        await onUpdateCategory(editing, {
          name: cleanName,
          description: description.trim(),
        });
      } else {
        await onCreateCategory({
          name: cleanName,
          description: description.trim(),
        });
      }
      setModalOpen(false);
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Não foi possível salvar a categoria.');
    } finally {
      setSaving(false);
    }
  };

  const handleSeedDefaults = async () => {
    setSeeding(true);
    setInlineError(null);
    try {
      await onSeedDefaults();
    } catch (err) {
      setInlineError(
        err instanceof Error ? err.message : 'Não foi possível carregar as categorias padrão.',
      );
    } finally {
      setSeeding(false);
    }
  };

  const handleSyncCatalog = async () => {
    setSyncing(true);
    setInlineError(null);
    try {
      await onSyncFromCatalog();
    } catch (err) {
      setInlineError(
        err instanceof Error ? err.message : 'Não foi possível importar categorias dos itens.',
      );
    } finally {
      setSyncing(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!confirmDelete) return;
    setDeleting(true);
    setInlineError(null);
    try {
      await onDeleteCategory(confirmDelete);
      setConfirmDelete(null);
    } catch (err) {
      setInlineError(err instanceof Error ? err.message : 'Erro ao remover categoria.');
    } finally {
      setDeleting(false);
    }
  };

  const handleCopyRules = async () => {
    try {
      await navigator.clipboard.writeText(FIRESTORE_CATEGORY_RULES_SNIPPET);
      setCopiedRules(true);
      setTimeout(() => setCopiedRules(false), 2500);
    } catch {
      setInlineError('Não foi possível copiar automaticamente. Consulte o arquivo firestore.rules.');
    }
  };

  const editingItemCount = editing
    ? (itemCountByCategory.get(editing.normalizedName) ?? 0)
    : 0;
  const deletingItemCount = confirmDelete
    ? (itemCountByCategory.get(confirmDelete.normalizedName) ?? 0)
    : 0;

  return (
    <div className="space-y-5">
      {/* Mobile Sub-navigation between Itens, Categorias & Supermercados */}
      <div className="lg:hidden grid grid-cols-3 gap-1 p-1 rounded-xl bg-slate-200/70">
        <button
          type="button"
          onClick={() => onSwitchTab('catalog')}
          className="min-h-[40px] inline-flex items-center justify-center gap-1 rounded-lg text-slate-600 text-xs font-medium whitespace-nowrap"
        >
          <Package className="w-4 h-4 shrink-0" />
          Itens
        </button>
        <button
          type="button"
          onClick={() => onSwitchTab('categories')}
          className="min-h-[40px] inline-flex items-center justify-center gap-1 rounded-lg bg-white text-slate-900 shadow-xs text-xs font-semibold whitespace-nowrap"
        >
          <Tag className="w-4 h-4 text-emerald-600 shrink-0" />
          Categorias
        </button>
        <button
          type="button"
          onClick={() => onSwitchTab('supermarkets')}
          className="min-h-[40px] inline-flex items-center justify-center gap-1 rounded-lg text-slate-600 text-xs font-medium whitespace-nowrap"
        >
          <Store className="w-4 h-4 shrink-0" />
          Mercados
        </button>
      </div>

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-slate-900 tracking-tight">
            Cadastro de Categorias
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Organize os produtos do seu catálogo por corredor ou setor. Ao renomear uma categoria, todos os itens vinculados são atualizados automaticamente.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {missingDefaultsCount > 0 && (
            <button
              type="button"
              disabled={seeding}
              onClick={handleSeedDefaults}
              className="min-h-[42px] inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white/90 px-3.5 text-xs font-medium text-slate-700 hover:bg-white disabled:opacity-60 whitespace-nowrap"
            >
              {seeding ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Sparkles className="w-4 h-4 text-emerald-600" />
              )}
              Carregar padrão ({missingDefaultsCount})
            </button>
          )}
          {unsyncedFromCatalogCount > 0 && (
            <button
              type="button"
              disabled={syncing}
              onClick={handleSyncCatalog}
              className="min-h-[42px] inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white/90 px-3.5 text-xs font-medium text-slate-700 hover:bg-white disabled:opacity-60 whitespace-nowrap"
            >
              {syncing ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <RefreshCw className="w-4 h-4 text-emerald-600" />
              )}
              Importar dos itens ({unsyncedFromCatalogCount})
            </button>
          )}
          <button
            type="button"
            onClick={openCreateModal}
            className="min-h-[42px] inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 text-xs font-semibold text-white hover:bg-emerald-700 transition-colors whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            Nova categoria
          </button>
        </div>
      </div>

      {/* Helpful notice if Firestore rules haven't been updated yet on user's manual Firebase project */}
      {firestorePermissionBlocked && (
        <div className="rounded-2xl border border-amber-200 bg-amber-50/92 backdrop-blur-sm px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-amber-900">
          <div className="space-y-0.5">
            <div className="font-semibold">
              Categorias funcionando neste aparelho — atualize as regras do Firestore para sincronizar na família
            </div>
            <p className="text-amber-800 leading-relaxed">
              Para salvar categorias na nuvem entre celular e computador, cole a regra da coleção <code className="font-mono">categories</code> em Firebase Console → Firestore → Regras e publique.
            </p>
          </div>
          <button
            type="button"
            onClick={handleCopyRules}
            className="min-h-[38px] inline-flex items-center justify-center gap-1.5 rounded-xl border border-amber-300 bg-white px-3.5 text-xs font-semibold text-amber-900 hover:bg-amber-100 shrink-0 whitespace-nowrap"
          >
            {copiedRules ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-600" />
                Regras copiadas
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                Copiar trecho de regras
              </>
            )}
          </button>
        </div>
      )}

      {/* Clean KPI strip */}
      <div className="rounded-2xl bg-white/82 backdrop-blur-md border border-slate-200/80 shadow-xs p-4 sm:p-5 grid grid-cols-3 gap-4">
        <div>
          <div className="text-xs text-slate-500">Categorias cadastradas</div>
          <div className="mt-1 text-xl font-bold font-mono tabular-nums text-slate-900">
            {stats.totalCategories}
          </div>
        </div>
        <div>
          <div className="text-xs text-slate-500">Itens categorizados</div>
          <div className="mt-1 text-xl font-bold font-mono tabular-nums text-emerald-700">
            {stats.categorizedItems}
          </div>
        </div>
        <div>
          <div className="text-xs text-slate-500">Itens sem categoria</div>
          <div className="mt-1 text-xl font-bold font-mono tabular-nums text-slate-900">
            {stats.uncategorizedItems}
          </div>
        </div>
      </div>

      {inlineError && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">
          {inlineError}
        </div>
      )}

      {/* Directory Container */}
      <div className="rounded-2xl bg-white/82 backdrop-blur-md border border-slate-200/80 shadow-xs overflow-hidden">
        {categories.length > 0 && (
          <div className="p-4 sm:p-5 border-b border-slate-100">
            <div className="relative max-w-md">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar categoria por nome ou descrição..."
                className="w-full min-h-[42px] rounded-xl border border-slate-200 bg-white pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none"
              />
            </div>
          </div>
        )}

        {loading ? (
          <div className="p-6 space-y-3">
            {[1, 2, 3, 4].map((n) => (
              <div key={n} className="h-14 rounded-xl bg-slate-100 animate-pulse" />
            ))}
          </div>
        ) : filteredCategories.length === 0 ? (
          <div className="p-10 text-center space-y-3">
            <div className="mx-auto w-12 h-12 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center">
              <Tag className="w-6 h-6" />
            </div>
            <p className="text-sm font-medium text-slate-800">
              {categories.length === 0
                ? 'Nenhuma categoria cadastrada ainda'
                : 'Nenhuma categoria encontrada'}
            </p>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              {categories.length === 0
                ? 'Carregue as 11 categorias padrão de supermercado com um clique ou crie suas próprias categorias personalizadas.'
                : 'Tente buscar por outro nome ou descrição.'}
            </p>
            {categories.length === 0 && (
              <div className="pt-2 flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  disabled={seeding}
                  onClick={handleSeedDefaults}
                  className="min-h-[42px] inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
                >
                  {seeding ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Sparkles className="w-4 h-4" />
                  )}
                  Carregar categorias padrão ({ITEM_CATEGORIES.length})
                </button>
                <button
                  type="button"
                  onClick={openCreateModal}
                  className="min-h-[42px] inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  <Plus className="w-4 h-4 text-emerald-600" />
                  Criar categoria do zero
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {filteredCategories.map((cat) => {
              const count = itemCountByCategory.get(cat.normalizedName) ?? 0;
              return (
                <div
                  key={cat.id}
                  className="px-4 sm:px-5 py-3.5 flex items-center justify-between gap-3 hover:bg-white/60 transition-colors"
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-700 flex items-center justify-center shrink-0">
                      <Tag className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-slate-900 truncate">
                        {cat.name}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
                        <button
                          type="button"
                          onClick={() => onOpenCatalogWithCategory(cat.name)}
                          className="font-mono tabular-nums text-emerald-700 hover:underline underline-offset-2"
                          title={`Ver itens em ${cat.name}`}
                        >
                          {count} {count === 1 ? 'item' : 'itens'}
                        </button>
                        {cat.description && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="truncate max-w-[320px]">{cat.description}</span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => openEditModal(cat)}
                      aria-label={`Editar categoria ${cat.name}`}
                      title="Editar categoria"
                      className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100"
                    >
                      <Pencil className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(cat)}
                      aria-label={`Excluir categoria ${cat.name}`}
                      title="Excluir categoria"
                      className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Create / Edit Category Modal */}
      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/50 backdrop-blur-xs p-0 sm:p-4"
          onClick={() => !saving && setModalOpen(false)}
        >
          <form
            onSubmit={handleSave}
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-md max-h-[92vh] flex flex-col rounded-t-3xl sm:rounded-2xl bg-white border border-slate-200 overflow-hidden"
          >
            <div className="w-10 h-1.5 bg-slate-200 rounded-full mx-auto mt-3 sm:hidden" />
            <div className="flex items-center justify-between gap-3 px-6 py-4 border-b border-slate-100">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  {editing ? 'Editar categoria' : 'Nova categoria'}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Fica disponível imediatamente no cadastro e edição de itens.
                </p>
              </div>
              <button
                type="button"
                onClick={() => !saving && setModalOpen(false)}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
                aria-label="Fechar"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-6 py-5 space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Nome da categoria *
                </label>
                <input
                  type="text"
                  required
                  autoFocus
                  maxLength={60}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Ex: Hortifruti, Orgânicos, Churrasco"
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 px-3 text-sm text-slate-900 focus:border-emerald-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Descrição ou corredor (opcional)
                </label>
                <input
                  type="text"
                  maxLength={160}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Ex: Frutas, legumes, verduras e temperos frescos"
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 px-3 text-sm text-slate-900 focus:border-emerald-500 focus:outline-none"
                />
              </div>

              {editing && editingItemCount > 0 && name.trim() !== editing.name && (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-900">
                  Ao renomear,{' '}
                  <strong className="font-mono tabular-nums">{editingItemCount}</strong>{' '}
                  {editingItemCount === 1 ? 'item vinculado será atualizado' : 'itens vinculados serão atualizados'}{' '}
                  automaticamente no catálogo.
                </div>
              )}

              {modalError && (
                <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700">
                  {modalError}
                </div>
              )}
            </div>

            <div className="px-6 py-4 border-t border-slate-100 bg-slate-50/70 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={saving}
                onClick={() => setModalOpen(false)}
                className="min-h-[44px] rounded-xl border border-slate-200 bg-white px-4 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={saving}
                className="min-h-[44px] inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60 whitespace-nowrap"
              >
                {saving && <Loader2 className="w-4 h-4 animate-spin" />}
                {editing ? 'Salvar alterações' : 'Cadastrar categoria'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Confirm Delete Modal */}
      {confirmDelete && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4"
          onClick={() => !deleting && setConfirmDelete(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-2xl bg-white border border-slate-200 p-6 space-y-4"
          >
            <h3 className="text-base font-semibold text-slate-900">
              Remover categoria?
            </h3>
            <p className="text-sm text-slate-600 leading-relaxed">
              A categoria <strong className="text-slate-900">{confirmDelete.name}</strong> será removida.
              {deletingItemCount > 0
                ? ` Os ${deletingItemCount} item(ns) vinculados ficarão sem categoria, sem apagar nenhum produto ou histórico.`
                : ' Nenhum produto ou histórico de compra será afetado.'}
            </p>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setConfirmDelete(null)}
                className="min-h-[42px] rounded-xl border border-slate-200 px-4 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={handleConfirmDelete}
                className="min-h-[42px] inline-flex items-center gap-1.5 rounded-xl bg-red-600 px-4 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-60"
              >
                {deleting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Remover
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
