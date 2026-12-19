import React, { useMemo, useState } from 'react';
import {
  Building2,
  Loader2,
  MapPin,
  Package,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Store,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import type { ShoppingList, Supermarket } from '../types';
import { formatBRL, normalizeSupermarketName, roundMoney, sanitizeCnpj } from '../utils/format';

interface Props {
  supermarkets: Supermarket[];
  lists: ShoppingList[];
  loading: boolean;
  onSwitchTab: (tab: 'catalog' | 'categories' | 'supermarkets') => void;
  onCreateSupermarket: (input: {
    name: string;
    legalName?: string;
    cnpj?: string;
    address?: string;
    city?: string;
    notes?: string;
  }) => Promise<void>;
  onUpdateSupermarket: (
    supermarketId: string,
    updates: {
      name: string;
      legalName: string;
      cnpj: string;
      address: string;
      city: string;
      notes: string;
    },
  ) => Promise<void>;
  onDeleteSupermarket: (supermarketId: string) => Promise<void>;
  onSyncFromLists: () => Promise<number>;
}

export const SupermarketsView: React.FC<Props> = ({
  supermarkets,
  lists,
  loading,
  onSwitchTab,
  onCreateSupermarket,
  onUpdateSupermarket,
  onDeleteSupermarket,
  onSyncFromLists,
}) => {
  const [search, setSearch] = useState('');
  const [syncing, setSyncing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<Supermarket | null>(null);

  // Modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Supermarket | null>(null);
  const [name, setName] = useState('');
  const [legalName, setLegalName] = useState('');
  const [cnpj, setCnpj] = useState('');
  const [address, setAddress] = useState('');
  const [city, setCity] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  // Compute trip stats per normalized supermarket name
  const statsByNormalizedName = useMemo(() => {
    const map = new Map<string, { trips: number; totalSpent: number }>();
    lists.forEach((l) => {
      const key = normalizeSupermarketName(l.supermarket);
      const curr = map.get(key) ?? { trips: 0, totalSpent: 0 };
      curr.trips += 1;
      curr.totalSpent = roundMoney(curr.totalSpent + l.totalAmount);
      map.set(key, curr);
    });
    return map;
  }, [lists]);

  const unsyncedMarketsCount = useMemo(() => {
    const registered = new Set(supermarkets.map((s) => s.normalizedName));
    const missing = new Set<string>();
    lists.forEach((l) => {
      const norm = normalizeSupermarketName(l.supermarket);
      if (!registered.has(norm)) missing.add(norm);
    });
    return missing.size;
  }, [supermarkets, lists]);

  const filteredSupermarkets = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return supermarkets;
    return supermarkets.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.legalName.toLowerCase().includes(q) ||
        s.cnpj.toLowerCase().includes(q) ||
        s.address.toLowerCase().includes(q) ||
        s.city.toLowerCase().includes(q),
    );
  }, [supermarkets, search]);

  const openCreateModal = () => {
    setEditing(null);
    setName('');
    setLegalName('');
    setCnpj('');
    setAddress('');
    setCity('');
    setNotes('');
    setModalError(null);
    setModalOpen(true);
  };

  const openEditModal = (market: Supermarket) => {
    setEditing(market);
    setName(market.name);
    setLegalName(market.legalName || '');
    setCnpj(market.cnpj || '');
    setAddress(market.address || '');
    setCity(market.city || '');
    setNotes(market.notes || '');
    setModalError(null);
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setModalError('Informe o nome do supermercado.');
      return;
    }

    setSaving(true);
    setModalError(null);
    try {
      const formattedCnpj = sanitizeCnpj(cnpj);
      if (editing) {
        await onUpdateSupermarket(editing.id, {
          name: name.trim(),
          legalName: legalName.trim(),
          cnpj: formattedCnpj,
          address: address.trim(),
          city: city.trim(),
          notes: notes.trim(),
        });
      } else {
        await onCreateSupermarket({
          name: name.trim(),
          legalName: legalName.trim(),
          cnpj: formattedCnpj,
          address: address.trim(),
          city: city.trim(),
          notes: notes.trim(),
        });
      }
      setModalOpen(false);
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Erro ao salvar supermercado.');
    } finally {
      setSaving(false);
    }
  };

  const handleSync = async () => {
    setSyncing(true);
    try {
      await onSyncFromLists();
    } finally {
      setSyncing(false);
    }
  };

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
          className="min-h-[40px] inline-flex items-center justify-center gap-1 rounded-lg text-slate-600 text-xs font-medium whitespace-nowrap"
        >
          <Tag className="w-4 h-4 shrink-0" />
          Categorias
        </button>
        <button
          type="button"
          onClick={() => onSwitchTab('supermarkets')}
          className="min-h-[40px] inline-flex items-center justify-center gap-1 rounded-lg bg-white text-slate-900 shadow-xs text-xs font-semibold whitespace-nowrap"
        >
          <Store className="w-4 h-4 text-emerald-600 shrink-0" />
          Mercados
        </button>
      </div>

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-slate-900 tracking-tight">
            Cadastro de Supermercados
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Preenchido automaticamente ao importar cupons XML/PDF (CNPJ, razão social e endereço) e editável a qualquer momento.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {unsyncedMarketsCount > 0 && (
            <button
              type="button"
              disabled={syncing}
              onClick={handleSync}
              className="min-h-[42px] inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60 whitespace-nowrap"
            >
              {syncing ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <RefreshCw className="w-4 h-4 text-emerald-600" />
              )}
              Importar {unsyncedMarketsCount} das compras
            </button>
          )}
          <button
            type="button"
            onClick={openCreateModal}
            className="min-h-[42px] inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 text-xs font-semibold text-white hover:bg-emerald-700 transition-colors whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            Novo supermercado
          </button>
        </div>
      </div>

      {/* Directory Container */}
      <div className="rounded-2xl bg-white/82 backdrop-blur-md border border-slate-200/80 shadow-xs overflow-hidden">
        {supermarkets.length > 0 && (
          <div className="p-4 sm:p-5 border-b border-slate-100">
            <div className="relative max-w-md">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar por nome, CNPJ, endereço ou cidade..."
                className="w-full min-h-[42px] rounded-xl border border-slate-200 bg-white pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none"
              />
            </div>
          </div>
        )}

        {loading ? (
          <div className="p-6 space-y-3">
            {[1, 2, 3].map((n) => (
              <div key={n} className="h-16 rounded-xl bg-slate-100 animate-pulse" />
            ))}
          </div>
        ) : filteredSupermarkets.length === 0 ? (
          <div className="p-10 text-center space-y-3">
            <div className="mx-auto w-12 h-12 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center">
              <Store className="w-6 h-6" />
            </div>
            <p className="text-sm font-medium text-slate-800">
              {supermarkets.length === 0
                ? 'Nenhum supermercado cadastrado ainda'
                : 'Nenhum supermercado encontrado'}
            </p>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              {supermarkets.length === 0
                ? 'Cadastre os supermercados onde você costuma comprar ou importe um cupom fiscal para preencher automaticamente.'
                : 'Tente outro termo de busca.'}
            </p>
            {supermarkets.length === 0 && (
              <div className="pt-2 flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={openCreateModal}
                  className="min-h-[42px] inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 text-xs font-semibold text-white hover:bg-emerald-700"
                >
                  <Plus className="w-4 h-4" />
                  Cadastrar supermercado
                </button>
                {unsyncedMarketsCount > 0 && (
                  <button
                    type="button"
                    disabled={syncing}
                    onClick={handleSync}
                    className="min-h-[42px] inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    <RefreshCw className="w-4 h-4 text-emerald-600" />
                    Importar das compras ({unsyncedMarketsCount})
                  </button>
                )}
              </div>
            )}
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {filteredSupermarkets.map((market) => {
              const stats = statsByNormalizedName.get(market.normalizedName);
              const avgTicket =
                stats && stats.trips > 0 ? roundMoney(stats.totalSpent / stats.trips) : 0;

              return (
                <div
                  key={market.id}
                  className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:bg-slate-50/50 transition-colors"
                >
                  <div className="flex items-start gap-3.5 min-w-0">
                    <div className="w-11 h-11 rounded-xl bg-emerald-50 text-emerald-700 flex items-center justify-center shrink-0 mt-0.5">
                      <Store className="w-5 h-5" />
                    </div>
                    <div className="min-w-0 space-y-1">
                      <div className="text-sm font-semibold text-slate-900 truncate">
                        {market.name}
                      </div>

                      {(market.legalName || market.cnpj) && (
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-600">
                          {market.cnpj && (
                            <span className="font-mono tabular-nums text-slate-700">
                              CNPJ {market.cnpj}
                            </span>
                          )}
                          {market.cnpj && market.legalName && <span aria-hidden="true">·</span>}
                          {market.legalName && (
                            <span className="inline-flex items-center gap-1 truncate max-w-[260px]">
                              <Building2 className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                              {market.legalName}
                            </span>
                          )}
                        </div>
                      )}

                      {(market.address || market.city) && (
                        <div className="flex items-center gap-1 text-xs text-slate-500">
                          <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          <span className="truncate">
                            {[market.address, market.city].filter(Boolean).join(' — ')}
                          </span>
                        </div>
                      )}

                      {market.notes && (
                        <p className="text-xs text-slate-500 italic">{market.notes}</p>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center justify-between sm:justify-end gap-4 shrink-0 pl-14 sm:pl-0">
                    {stats ? (
                      <div className="text-left sm:text-right">
                        <div className="text-sm font-semibold font-mono tabular-nums text-slate-900">
                          {formatBRL(stats.totalSpent)}
                        </div>
                        <div className="text-[11px] text-slate-500 tabular-nums">
                          {stats.trips} {stats.trips === 1 ? 'compra' : 'compras'} · média{' '}
                          <span className="font-mono">{formatBRL(avgTicket)}</span>
                        </div>
                      </div>
                    ) : (
                      <div className="text-xs text-slate-400">Sem compras ainda</div>
                    )}

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => openEditModal(market)}
                        aria-label="Editar supermercado"
                        title="Editar dados do supermercado"
                        className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100"
                      >
                        <Pencil className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDelete(market)}
                        aria-label="Excluir supermercado"
                        title="Excluir supermercado"
                        className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Create / Edit Supermarket Modal */}
      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/50 backdrop-blur-xs p-0 sm:p-4"
          onClick={() => !saving && setModalOpen(false)}
        >
          <form
            onSubmit={handleSave}
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-lg max-h-[92vh] flex flex-col rounded-t-3xl sm:rounded-2xl bg-white border border-slate-200 overflow-hidden"
          >
            <div className="w-10 h-1.5 bg-slate-200 rounded-full mx-auto mt-3 sm:hidden" />
            <div className="flex items-center justify-between gap-3 px-6 py-4 border-b border-slate-100">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  {editing ? 'Editar supermercado' : 'Novo supermercado'}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Disponível para seleção rápida ao criar listas manuais e ao importar notas.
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
                  Nome fantasia / apelido *
                </label>
                <input
                  type="text"
                  required
                  maxLength={80}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Ex: Assaí Atacadista, Carrefour Pinheiros"
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 px-3 text-sm text-slate-900 focus:border-emerald-500 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    CNPJ
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={20}
                    value={cnpj}
                    onChange={(e) => setCnpj(e.target.value)}
                    onBlur={() => setCnpj((prev) => sanitizeCnpj(prev))}
                    placeholder="00.000.000/0001-00"
                    className="w-full min-h-[44px] rounded-xl border border-slate-200 px-3 text-sm font-mono tabular-nums text-slate-900 focus:border-emerald-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    Cidade / UF
                  </label>
                  <input
                    type="text"
                    maxLength={80}
                    value={city}
                    onChange={(e) => setCity(e.target.value)}
                    placeholder="Ex: São Paulo / SP"
                    className="w-full min-h-[44px] rounded-xl border border-slate-200 px-3 text-sm text-slate-900 focus:border-emerald-500 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Razão social (como aparece na nota fiscal)
                </label>
                <input
                  type="text"
                  maxLength={120}
                  value={legalName}
                  onChange={(e) => setLegalName(e.target.value)}
                  placeholder="Ex: SENDAS DISTRIBUIDORA S/A"
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 px-3 text-sm text-slate-900 focus:border-emerald-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Endereço
                </label>
                <input
                  type="text"
                  maxLength={180}
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  placeholder="Ex: Av. Rebouças, 3970 - Pinheiros"
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 px-3 text-sm text-slate-900 focus:border-emerald-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Observações
                </label>
                <input
                  type="text"
                  maxLength={200}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Ex: Melhor preço em hortifruti às quartas"
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 px-3 text-sm text-slate-900 focus:border-emerald-500 focus:outline-none"
                />
              </div>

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
                {editing ? 'Salvar alterações' : 'Cadastrar'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Confirm Delete Modal */}
      {confirmDelete && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4"
          onClick={() => setConfirmDelete(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-2xl bg-white border border-slate-200 p-6 space-y-4"
          >
            <h3 className="text-base font-semibold text-slate-900">
              Remover supermercado?
            </h3>
            <p className="text-sm text-slate-600 leading-relaxed">
              O cadastro de <strong className="text-slate-900">{confirmDelete.name}</strong> será removido. Suas compras anteriores não serão apagadas.
            </p>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDelete(null)}
                className="min-h-[42px] rounded-xl border border-slate-200 px-4 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={async () => {
                  const id = confirmDelete.id;
                  setConfirmDelete(null);
                  await onDeleteSupermarket(id);
                }}
                className="min-h-[42px] rounded-xl bg-red-600 px-4 text-sm font-medium text-white hover:bg-red-700"
              >
                Remover
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
