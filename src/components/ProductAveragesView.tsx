import React, { useMemo, useState } from 'react';
import {
  ArrowDownRight,
  ArrowUpRight,
  BarChart3,
  Barcode,
  Calculator,
  Check,
  ChevronDown,
  ChevronUp,
  FileUp,
  Loader2,
  Package,
  Pencil,
  Search,
  Sparkles,
  Store,
  X,
} from 'lucide-react';
import type { CatalogItem, ItemUnit, ShoppingItem, ShoppingList } from '../types';
import {
  formatBRL,
  formatDateBR,
  formatQty,
  getProductMatchKey,
  normalizeCategoryName,
  normalizeEan,
  normalizeSupermarketName,
  roundMoney,
} from '../utils/format';

interface Props {
  lists: ShoppingList[];
  allItems: ShoppingItem[];
  catalogItems: CatalogItem[];
  categoryOptions: string[];
  loading: boolean;
  onSwitchTab: (tab: 'dashboard' | 'averages' | 'catalog') => void;
  onOpenImportModal: () => void;
  onLoadDemoPurchases: () => Promise<void>;
  onSavePackQuantity: (params: {
    catalogItem: CatalogItem | null;
    description: string;
    ean: string;
    lastUnitPrice: number;
    photoThumb: string;
    packQuantity: number;
  }) => Promise<void>;
}

interface PurchaseRecord {
  listId: string;
  purchaseDate: string;
  supermarket: string;
  normalizedSupermarket: string;
  quantity: number;
  unit: ItemUnit;
  unitPrice: number;
  totalPrice: number;
}

interface SupermarketAverage {
  supermarket: string;
  normalizedSupermarket: string;
  purchaseCount: number;
  totalSpent: number;
  totalBoughtQty: number;
  avgBoughtUnit: number;
  avgIndividualUnit: number;
  lastDate: string;
  diffVsOverallPct: number;
}

interface ProductAverageRow {
  matchKey: string;
  displayName: string;
  ean: string;
  brand: string;
  category: string;
  photoThumb: string;
  primaryUnit: ItemUnit;
  isPack: boolean;
  packQuantity: number | null;
  catalogItem: CatalogItem | null;
  purchases: PurchaseRecord[];
  purchaseCount: number;
  supermarketCount: number;
  totalSpent: number;
  totalBoughtQty: number;
  totalIndividualUnits: number;
  overallAvgBoughtUnit: number;
  overallAvgIndividualUnit: number;
  minEffectiveAvg: number;
  maxEffectiveAvg: number;
  spreadAmount: number;
  spreadPct: number;
  cheapestMarket: SupermarketAverage | null;
  mostExpensiveMarket: SupermarketAverage | null;
  supermarkets: SupermarketAverage[];
  lastPurchaseDate: string;
}

type FilterScope = 'all' | 'multi_market' | 'packs';
type SortMode = 'markets_desc' | 'spent_desc' | 'variation_desc' | 'name_asc';

export const ProductAveragesView: React.FC<Props> = ({
  lists,
  allItems,
  catalogItems,
  categoryOptions,
  loading,
  onSwitchTab,
  onOpenImportModal,
  onLoadDemoPurchases,
  onSavePackQuantity,
}) => {
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [scopeFilter, setScopeFilter] = useState<FilterScope>('all');
  const [sortMode, setSortMode] = useState<SortMode>('markets_desc');
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [seedingDemo, setSeedingDemo] = useState(false);

  // Inline quick-edit packQuantity inside a row
  const [editingPackKey, setEditingPackKey] = useState<string | null>(null);
  const [editingPackValue, setEditingPackValue] = useState('');
  const [savingPackKey, setSavingPackKey] = useState<string | null>(null);
  const [packError, setPackError] = useState<string | null>(null);

  const listMap = useMemo(() => {
    const m = new Map<string, ShoppingList>();
    lists.forEach((l) => m.set(l.id, l));
    return m;
  }, [lists]);

  const productAverages = useMemo<ProductAverageRow[]>(() => {
    const catalogByEan = new Map<string, CatalogItem>();
    const catalogByKey = new Map<string, CatalogItem>();
    catalogItems.forEach((c) => {
      if (c.ean) catalogByEan.set(c.ean, c);
      catalogByKey.set(c.normalizedKey, c);
    });

    interface GroupBucket {
      matchKey: string;
      displayName: string;
      ean: string;
      catalogItem: CatalogItem | null;
      photoThumb: string;
      unitCounts: Map<ItemUnit, number>;
      purchases: PurchaseRecord[];
    }

    const groups = new Map<string, GroupBucket>();

    allItems.forEach((item) => {
      const list = listMap.get(item.listId);
      if (!list) return;
      const qty = item.quantity > 0 ? item.quantity : 1;
      const spent =
        item.totalPrice > 0
          ? roundMoney(item.totalPrice)
          : roundMoney(qty * item.unitPrice);
      const unitPrice = item.unitPrice > 0 ? item.unitPrice : qty > 0 ? spent / qty : 0;
      if (spent <= 0 && unitPrice <= 0) return;

      const cleanEan = normalizeEan(item.ean);
      const matchedCatalog =
        (cleanEan ? catalogByEan.get(cleanEan) : undefined) ??
        catalogByKey.get(item.normalizedKey) ??
        null;

      const effectiveEan = cleanEan || matchedCatalog?.ean || '';
      const matchKey = getProductMatchKey({
        ean: effectiveEan,
        normalizedKey: matchedCatalog?.normalizedKey || item.normalizedKey,
      });

      const supermarketName = (list.supermarket || 'Supermercado').trim() || 'Supermercado';
      const normalizedSupermarket = normalizeSupermarketName(supermarketName) || 'supermercado';

      let bucket = groups.get(matchKey);
      if (!bucket) {
        bucket = {
          matchKey,
          displayName: matchedCatalog?.description || item.description,
          ean: effectiveEan,
          catalogItem: matchedCatalog,
          photoThumb: matchedCatalog?.photoThumb || item.photoThumb || '',
          unitCounts: new Map<ItemUnit, number>(),
          purchases: [],
        };
        groups.set(matchKey, bucket);
      } else {
        if (!bucket.catalogItem && matchedCatalog) bucket.catalogItem = matchedCatalog;
        if (!bucket.ean && effectiveEan) bucket.ean = effectiveEan;
        if (!bucket.photoThumb && (matchedCatalog?.photoThumb || item.photoThumb)) {
          bucket.photoThumb = matchedCatalog?.photoThumb || item.photoThumb || '';
        }
      }

      bucket.unitCounts.set(item.unit, (bucket.unitCounts.get(item.unit) ?? 0) + 1);
      bucket.purchases.push({
        listId: list.id,
        purchaseDate: list.purchaseDate,
        supermarket: supermarketName,
        normalizedSupermarket,
        quantity: qty,
        unit: item.unit,
        unitPrice: roundMoney(unitPrice),
        totalPrice: spent,
      });
    });

    const rows: ProductAverageRow[] = [];

    groups.forEach((bucket) => {
      // Sort purchases newest first for display
      bucket.purchases.sort((a, b) => b.purchaseDate.localeCompare(a.purchaseDate));

      // Determine primary unit (catalog defaultUnit takes precedence if available)
      let primaryUnit: ItemUnit = bucket.catalogItem?.defaultUnit ?? 'un';
      if (!bucket.catalogItem) {
        let bestCount = -1;
        bucket.unitCounts.forEach((count, unit) => {
          if (count > bestCount) {
            bestCount = count;
            primaryUnit = unit;
          }
        });
      }

      const hasPctPurchase = bucket.purchases.some((p) => p.unit === 'pct');
      const isPack = primaryUnit === 'pct' || hasPctPurchase;
      const rawPackQty =
        bucket.catalogItem?.defaultUnit === 'pct' &&
        bucket.catalogItem.packQuantity &&
        bucket.catalogItem.packQuantity > 1
          ? Math.round(bucket.catalogItem.packQuantity)
          : null;
      const packQuantity = isPack ? rawPackQty : null;

      const totalSpent = roundMoney(
        bucket.purchases.reduce((sum, p) => sum + p.totalPrice, 0),
      );
      const totalBoughtQty = bucket.purchases.reduce((sum, p) => sum + p.quantity, 0);
      const overallAvgBoughtUnit =
        totalBoughtQty > 0 ? roundMoney(totalSpent / totalBoughtQty) : 0;

      const divisor = packQuantity && packQuantity > 1 ? packQuantity : 1;
      const totalIndividualUnits = totalBoughtQty * divisor;
      const overallAvgIndividualUnit =
        totalIndividualUnits > 0 ? roundMoney(totalSpent / totalIndividualUnits) : 0;

      // Group by supermarket
      const byMarket = new Map<
        string,
        {
          supermarket: string;
          purchaseCount: number;
          totalSpent: number;
          totalBoughtQty: number;
          lastDate: string;
        }
      >();

      bucket.purchases.forEach((p) => {
        const prev = byMarket.get(p.normalizedSupermarket);
        if (!prev) {
          byMarket.set(p.normalizedSupermarket, {
            supermarket: p.supermarket,
            purchaseCount: 1,
            totalSpent: p.totalPrice,
            totalBoughtQty: p.quantity,
            lastDate: p.purchaseDate,
          });
        } else {
          prev.purchaseCount += 1;
          prev.totalSpent = roundMoney(prev.totalSpent + p.totalPrice);
          prev.totalBoughtQty += p.quantity;
          if (p.purchaseDate > prev.lastDate) {
            prev.lastDate = p.purchaseDate;
            prev.supermarket = p.supermarket;
          }
        }
      });

      const supermarkets: SupermarketAverage[] = Array.from(byMarket.entries())
        .map(([normKey, m]) => {
          const avgBought = m.totalBoughtQty > 0 ? roundMoney(m.totalSpent / m.totalBoughtQty) : 0;
          const avgIndiv =
            m.totalBoughtQty * divisor > 0
              ? roundMoney(m.totalSpent / (m.totalBoughtQty * divisor))
              : 0;
          const diffPct =
            overallAvgIndividualUnit > 0
              ? ((avgIndiv - overallAvgIndividualUnit) / overallAvgIndividualUnit) * 100
              : 0;
          return {
            supermarket: m.supermarket,
            normalizedSupermarket: normKey,
            purchaseCount: m.purchaseCount,
            totalSpent: m.totalSpent,
            totalBoughtQty: m.totalBoughtQty,
            avgBoughtUnit: avgBought,
            avgIndividualUnit: avgIndiv,
            lastDate: m.lastDate,
            diffVsOverallPct: diffPct,
          };
        })
        .sort((a, b) => a.avgIndividualUnit - b.avgIndividualUnit);

      const cheapestMarket = supermarkets.length > 0 ? supermarkets[0] : null;
      const mostExpensiveMarket =
        supermarkets.length > 0 ? supermarkets[supermarkets.length - 1] : null;
      const minEffectiveAvg = cheapestMarket?.avgIndividualUnit ?? overallAvgIndividualUnit;
      const maxEffectiveAvg = mostExpensiveMarket?.avgIndividualUnit ?? overallAvgIndividualUnit;
      const spreadAmount = roundMoney(maxEffectiveAvg - minEffectiveAvg);
      const spreadPct =
        minEffectiveAvg > 0 ? ((maxEffectiveAvg - minEffectiveAvg) / minEffectiveAvg) * 100 : 0;

      rows.push({
        matchKey: bucket.matchKey,
        displayName: bucket.displayName,
        ean: bucket.ean,
        brand: bucket.catalogItem?.brand || '',
        category: bucket.catalogItem?.category || '',
        photoThumb: bucket.photoThumb,
        primaryUnit: isPack ? 'pct' : primaryUnit,
        isPack,
        packQuantity,
        catalogItem: bucket.catalogItem,
        purchases: bucket.purchases,
        purchaseCount: bucket.purchases.length,
        supermarketCount: supermarkets.length,
        totalSpent,
        totalBoughtQty,
        totalIndividualUnits,
        overallAvgBoughtUnit,
        overallAvgIndividualUnit,
        minEffectiveAvg,
        maxEffectiveAvg,
        spreadAmount,
        spreadPct,
        cheapestMarket,
        mostExpensiveMarket,
        supermarkets,
        lastPurchaseDate: bucket.purchases[0]?.purchaseDate ?? '',
      });
    });

    return rows;
  }, [allItems, catalogItems, listMap]);

  const kpis = useMemo(() => {
    const totalProducts = productAverages.length;
    const multiMarketProducts = productAverages.filter((p) => p.supermarketCount >= 2).length;
    const packProducts = productAverages.filter((p) => p.isPack).length;
    const configuredPacks = productAverages.filter(
      (p) => p.isPack && p.packQuantity && p.packQuantity > 1,
    ).length;

    let topVariationRow: ProductAverageRow | null = null;
    productAverages.forEach((row) => {
      if (row.supermarketCount < 2) return;
      if (!topVariationRow || row.spreadPct > topVariationRow.spreadPct) {
        topVariationRow = row;
      }
    });

    return {
      totalProducts,
      multiMarketProducts,
      packProducts,
      configuredPacks,
      topVariationRow: topVariationRow as ProductAverageRow | null,
    };
  }, [productAverages]);

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = productAverages.filter((row) => {
      if (scopeFilter === 'multi_market' && row.supermarketCount < 2) return false;
      if (scopeFilter === 'packs' && !row.isPack) return false;
      if (categoryFilter === '__none__') {
        if (row.category.trim()) return false;
      } else if (categoryFilter) {
        if (
          !row.category.trim() ||
          normalizeCategoryName(row.category) !== normalizeCategoryName(categoryFilter)
        ) {
          return false;
        }
      }
      if (!q) return true;
      return (
        row.displayName.toLowerCase().includes(q) ||
        row.ean.toLowerCase().includes(q) ||
        row.brand.toLowerCase().includes(q) ||
        row.category.toLowerCase().includes(q) ||
        row.supermarkets.some((m) => m.supermarket.toLowerCase().includes(q))
      );
    });

    const sorted = [...list];
    sorted.sort((a, b) => {
      if (sortMode === 'markets_desc') {
        if (b.supermarketCount !== a.supermarketCount) {
          return b.supermarketCount - a.supermarketCount;
        }
        if (b.purchaseCount !== a.purchaseCount) {
          return b.purchaseCount - a.purchaseCount;
        }
        return b.totalSpent - a.totalSpent;
      }
      if (sortMode === 'spent_desc') {
        return b.totalSpent - a.totalSpent;
      }
      if (sortMode === 'variation_desc') {
        if (b.spreadPct !== a.spreadPct) return b.spreadPct - a.spreadPct;
        return b.supermarketCount - a.supermarketCount;
      }
      return a.displayName.localeCompare(b.displayName, 'pt-BR');
    });

    return sorted;
  }, [productAverages, search, categoryFilter, scopeFilter, sortMode]);

  const startEditPackQty = (row: ProductAverageRow) => {
    setPackError(null);
    setEditingPackKey(row.matchKey);
    setEditingPackValue(row.packQuantity ? String(row.packQuantity) : '');
  };

  const commitPackQty = async (row: ProductAverageRow) => {
    const parsed = Number.parseInt(editingPackValue.trim(), 10);
    if (!Number.isFinite(parsed) || parsed < 1 || parsed > 10000) {
      setPackError('Informe um número entre 1 e 10.000.');
      return;
    }
    setSavingPackKey(row.matchKey);
    setPackError(null);
    try {
      await onSavePackQuantity({
        catalogItem: row.catalogItem,
        description: row.displayName,
        ean: row.ean,
        lastUnitPrice: row.overallAvgBoughtUnit,
        photoThumb: row.photoThumb,
        packQuantity: parsed,
      });
      setEditingPackKey(null);
      setEditingPackValue('');
    } catch (err) {
      setPackError(err instanceof Error ? err.message : 'Não foi possível salvar a quantidade.');
    } finally {
      setSavingPackKey(null);
    }
  };

  const handleLoadDemo = async () => {
    setSeedingDemo(true);
    try {
      await onLoadDemoPurchases();
    } finally {
      setSeedingDemo(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((n) => (
            <div key={n} className="h-24 rounded-2xl bg-slate-100 animate-pulse" />
          ))}
        </div>
        <div className="h-80 rounded-2xl bg-slate-100 animate-pulse" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Mobile-only quick switcher between Dashboard & Valor médio produtos */}
      <div className="lg:hidden grid grid-cols-2 gap-1 p-1 rounded-xl bg-white/80 backdrop-blur-md border border-slate-200/80">
        <button
          type="button"
          onClick={() => onSwitchTab('dashboard')}
          className="min-h-[40px] flex items-center justify-center gap-1.5 rounded-lg text-xs font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap"
        >
          <BarChart3 className="w-3.5 h-3.5" />
          Dashboard
        </button>
        <button
          type="button"
          onClick={() => onSwitchTab('averages')}
          className="min-h-[40px] flex items-center justify-center gap-1.5 rounded-lg text-xs font-semibold bg-emerald-600 text-white whitespace-nowrap"
        >
          <Calculator className="w-3.5 h-3.5" />
          Valor médio produtos
        </button>
      </div>

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold tracking-tight text-slate-900">
            Valor médio produtos
          </h2>
          <p className="text-sm text-slate-500 mt-1">
            Média individual de cada produto consolidada entre todos os supermercados — com fracionamento automático para pacotes (PCT).
          </p>
        </div>

        <button
          type="button"
          onClick={() => onSwitchTab('catalog')}
          className="min-h-[40px] inline-flex items-center gap-1.5 self-start sm:self-auto rounded-xl border border-slate-200 bg-white/85 px-3.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
        >
          <Package className="w-4 h-4 text-emerald-600" />
          Ajustar pacotes no cadastro
        </button>
      </div>

      {productAverages.length === 0 ? (
        <div className="rounded-2xl border border-slate-200/80 bg-white/85 backdrop-blur-md p-10 text-center space-y-4">
          <div className="mx-auto w-14 h-14 rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
            <Calculator className="w-7 h-7" />
          </div>
          <div className="space-y-1.5 max-w-md mx-auto">
            <h3 className="text-base font-semibold text-slate-900">
              Nenhuma compra com preços registrados ainda
            </h3>
            <p className="text-sm text-slate-500 leading-relaxed">
              Importe seus cupons fiscais (XML ou PDF) ou adicione preços às suas listas para visualizar o valor médio individual de cada produto entre supermercados.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2.5 pt-2">
            <button
              type="button"
              onClick={onOpenImportModal}
              className="min-h-[44px] inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-5 text-sm font-semibold text-white hover:bg-emerald-700 transition-colors whitespace-nowrap"
            >
              <FileUp className="w-4 h-4" />
              Importar cupom XML/PDF
            </button>
            <button
              type="button"
              disabled={seedingDemo}
              onClick={handleLoadDemo}
              className="min-h-[44px] inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60 whitespace-nowrap"
            >
              {seedingDemo ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Sparkles className="w-4 h-4 text-emerald-600" />
              )}
              Carregar 4 compras de exemplo
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* KPI Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="rounded-2xl border border-slate-200/80 bg-white/82 backdrop-blur-md p-4 sm:p-5">
              <div className="text-xs font-medium text-slate-500">Produtos analisados</div>
              <div className="mt-2 text-2xl font-bold tracking-tight font-mono tabular-nums text-slate-900">
                {kpis.totalProducts}
              </div>
              <div className="mt-1 text-xs text-slate-500">
                {allItems.length} registros de compra
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200/80 bg-white/82 backdrop-blur-md p-4 sm:p-5">
              <div className="text-xs font-medium text-slate-500">Em 2+ supermercados</div>
              <div className="mt-2 text-2xl font-bold tracking-tight font-mono tabular-nums text-emerald-700">
                {kpis.multiMarketProducts}
              </div>
              <div className="mt-1 text-xs text-slate-500">
                Com média geral comparada
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200/80 bg-white/82 backdrop-blur-md p-4 sm:p-5">
              <div className="text-xs font-medium text-slate-500">Itens em pacote (PCT)</div>
              <div className="mt-2 text-2xl font-bold tracking-tight font-mono tabular-nums text-slate-900">
                {kpis.packProducts}
              </div>
              <div className="mt-1 text-xs text-slate-500">
                {kpis.configuredPacks} com fracionamento ativo
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200/80 bg-white/82 backdrop-blur-md p-4 sm:p-5">
              <div className="text-xs font-medium text-slate-500">Maior variação entre mercados</div>
              {kpis.topVariationRow && kpis.topVariationRow.spreadPct > 0 ? (
                <>
                  <div className="mt-2 text-2xl font-bold tracking-tight font-mono tabular-nums text-amber-700">
                    +{kpis.topVariationRow.spreadPct.toFixed(1)}%
                  </div>
                  <div
                    className="mt-1 text-xs text-slate-600 truncate"
                    title={kpis.topVariationRow.displayName}
                  >
                    {kpis.topVariationRow.displayName}
                  </div>
                </>
              ) : (
                <>
                  <div className="mt-2 text-2xl font-bold tracking-tight font-mono tabular-nums text-slate-400">
                    —
                  </div>
                  <div className="mt-1 text-xs text-slate-500">
                    Compare em 2+ mercados
                  </div>
                </>
              )}
            </div>
          </div>

          {/* Main Product Averages Table Container */}
          <div className="rounded-2xl border border-slate-200/80 bg-white/84 backdrop-blur-md overflow-hidden">
            {/* Toolbar */}
            <div className="p-4 sm:p-5 border-b border-slate-100 flex flex-col gap-3">
              <div className="flex flex-col lg:flex-row lg:items-center gap-3">
                <div className="relative flex-1 min-w-0">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Buscar produto, EAN, marca ou supermercado..."
                    className="w-full min-h-[42px] rounded-xl border border-slate-200 bg-white pl-9 pr-3 text-sm text-slate-900 focus:border-emerald-500 focus:outline-none"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <select
                    aria-label="Filtrar por categoria"
                    value={categoryFilter}
                    onChange={(e) => setCategoryFilter(e.target.value)}
                    className="min-h-[42px] rounded-xl border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 focus:border-emerald-500 focus:outline-none"
                  >
                    <option value="">Todas categorias</option>
                    <option value="__none__">Sem categoria</option>
                    {categoryOptions.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>

                  <select
                    aria-label="Ordenar produtos"
                    value={sortMode}
                    onChange={(e) => setSortMode(e.target.value as SortMode)}
                    className="min-h-[42px] rounded-xl border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 focus:border-emerald-500 focus:outline-none"
                  >
                    <option value="markets_desc">Mais supermercados</option>
                    <option value="variation_desc">Maior diferença de preço</option>
                    <option value="spent_desc">Maior valor comprado</option>
                    <option value="name_asc">Ordem alfabética (A–Z)</option>
                  </select>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-xl overflow-x-auto">
                  {(
                    [
                      { id: 'all', label: `Todos (${productAverages.length})` },
                      { id: 'multi_market', label: `2+ mercados (${kpis.multiMarketProducts})` },
                      { id: 'packs', label: `Pacotes PCT (${kpis.packProducts})` },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setScopeFilter(opt.id)}
                      className={`min-h-[34px] px-3 text-xs font-medium rounded-lg transition-colors whitespace-nowrap ${
                        scopeFilter === opt.id
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                <span className="text-xs text-slate-500 font-mono tabular-nums">
                  {filteredRows.length}{' '}
                  {filteredRows.length === 1 ? 'produto exibido' : 'produtos exibidos'}
                </span>
              </div>
            </div>

            {filteredRows.length === 0 ? (
              <div className="p-10 text-center space-y-2">
                <p className="text-sm font-medium text-slate-800">
                  Nenhum produto encontrado com os filtros atuais.
                </p>
                <p className="text-xs text-slate-500">
                  Tente limpar a busca ou selecionar outro filtro acima.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {filteredRows.map((row) => {
                  const isExpanded = expandedKey === row.matchKey;
                  const isEditingPack = editingPackKey === row.matchKey;
                  const isSavingPack = savingPackKey === row.matchKey;
                  const hasPackSplit = Boolean(row.isPack && row.packQuantity && row.packQuantity > 1);
                  const effectiveUnitLabel = hasPackSplit ? 'un' : row.primaryUnit;

                  return (
                    <div key={row.matchKey} className="transition-colors hover:bg-slate-50/50">
                      {/* Primary Product Row */}
                      <div className="px-4 sm:px-5 py-4 flex flex-col md:flex-row md:items-center gap-3.5">
                        {/* Left: Thumbnail + Identity */}
                        <div className="flex items-start sm:items-center gap-3.5 min-w-0 flex-1">
                          {row.photoThumb ? (
                            <img
                              src={row.photoThumb}
                              alt={row.displayName}
                              referrerPolicy="no-referrer"
                              className="w-12 h-12 rounded-xl object-cover border border-slate-200 bg-slate-50 shrink-0"
                            />
                          ) : (
                            <div className="w-12 h-12 rounded-xl border border-slate-200 bg-slate-50 text-slate-400 flex items-center justify-center shrink-0">
                              <Package className="w-5 h-5" />
                            </div>
                          )}

                          <div className="min-w-0 flex-1">
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedKey(isExpanded ? null : row.matchKey)
                              }
                              className="text-left group focus:outline-none"
                            >
                              <div className="text-sm font-semibold text-slate-900 group-hover:text-emerald-700 transition-colors leading-snug">
                                {row.displayName}
                              </div>
                            </button>

                            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
                              {row.ean && (
                                <>
                                  <span className="inline-flex items-center gap-1 font-mono tabular-nums text-emerald-800">
                                    <Barcode className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                                    {row.ean}
                                  </span>
                                  <span aria-hidden="true">·</span>
                                </>
                              )}
                              {row.brand && (
                                <>
                                  <span className="truncate max-w-[140px]">{row.brand}</span>
                                  <span aria-hidden="true">·</span>
                                </>
                              )}
                              {row.category && (
                                <>
                                  <span>{row.category}</span>
                                  <span aria-hidden="true">·</span>
                                </>
                              )}
                              <span className="font-medium text-slate-700">
                                {row.supermarketCount}{' '}
                                {row.supermarketCount === 1 ? 'supermercado' : 'supermercados'}
                              </span>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono tabular-nums">
                                {row.purchaseCount}{' '}
                                {row.purchaseCount === 1 ? 'compra' : 'compras'}
                              </span>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono tabular-nums">
                                Total: {formatBRL(row.totalSpent)}
                              </span>
                            </div>

                            {/* PCT package configuration bar */}
                            {row.isPack && (
                              <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
                                {isEditingPack ? (
                                  <div className="inline-flex flex-wrap items-center gap-1.5">
                                    <span className="text-slate-600 font-medium">
                                      Qtd. no pacote:
                                    </span>
                                    <input
                                      type="number"
                                      inputMode="numeric"
                                      min="1"
                                      max="10000"
                                      step="1"
                                      value={editingPackValue}
                                      onChange={(e) =>
                                        setEditingPackValue(e.target.value.replace(/[^\d]/g, ''))
                                      }
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter') {
                                          e.preventDefault();
                                          void commitPackQty(row);
                                        } else if (e.key === 'Escape') {
                                          setEditingPackKey(null);
                                          setPackError(null);
                                        }
                                      }}
                                      placeholder="Ex: 12"
                                      autoFocus
                                      className="w-20 min-h-[32px] rounded-lg border border-emerald-400 bg-white px-2 text-xs text-right font-mono tabular-nums text-slate-900 focus:outline-none"
                                    />
                                    <span className="text-slate-500">un</span>
                                    <button
                                      type="button"
                                      disabled={isSavingPack}
                                      onClick={() => void commitPackQty(row)}
                                      className="min-h-[32px] inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
                                    >
                                      {isSavingPack ? (
                                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                      ) : (
                                        <Check className="w-3.5 h-3.5" />
                                      )}
                                      Salvar
                                    </button>
                                    <button
                                      type="button"
                                      disabled={isSavingPack}
                                      onClick={() => {
                                        setEditingPackKey(null);
                                        setPackError(null);
                                      }}
                                      className="min-h-[32px] inline-flex items-center justify-center rounded-lg border border-slate-200 bg-white px-2 text-slate-500 hover:text-slate-800"
                                      aria-label="Cancelar"
                                    >
                                      <X className="w-3.5 h-3.5" />
                                    </button>
                                    {packError && (
                                      <span className="text-red-600 text-[11px]">{packError}</span>
                                    )}
                                  </div>
                                ) : hasPackSplit ? (
                                  <div className="inline-flex flex-wrap items-center gap-x-2 text-emerald-800">
                                    <span className="font-mono tabular-nums">
                                      Pacote com {row.packQuantity} un · Média do pacote:{' '}
                                      {formatBRL(row.overallAvgBoughtUnit)} / pct
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => startEditPackQty(row)}
                                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 hover:text-emerald-900 underline underline-offset-2"
                                    >
                                      <Pencil className="w-3 h-3" />
                                      Alterar qtd.
                                    </button>
                                  </div>
                                ) : (
                                  <div className="inline-flex flex-wrap items-center gap-x-2 text-amber-800">
                                    <span>Unidade PCT sem quantidade do pacote definida</span>
                                    <button
                                      type="button"
                                      onClick={() => startEditPackQty(row)}
                                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 hover:text-emerald-900 underline underline-offset-2"
                                    >
                                      Informar qtd. do pacote
                                    </button>
                                  </div>
                                )}
                              </div>
                            )}

                            {/* Inline cheapest supermarket highlight when bought in 2+ markets */}
                            {row.supermarketCount >= 2 && row.cheapestMarket && (
                              <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-600">
                                <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                                  <Store className="w-3.5 h-3.5 shrink-0" />
                                  Menor média: {row.cheapestMarket.supermarket} (
                                  <span className="font-mono tabular-nums">
                                    {formatBRL(row.cheapestMarket.avgIndividualUnit)}/{effectiveUnitLabel}
                                  </span>
                                  )
                                </span>
                                {row.spreadAmount > 0 && (
                                  <>
                                    <span aria-hidden="true" className="text-slate-300">
                                      ·
                                    </span>
                                    <span className="font-mono tabular-nums text-amber-700">
                                      Variação de {formatBRL(row.spreadAmount)} ({row.spreadPct.toFixed(1)}%)
                                    </span>
                                  </>
                                )}
                              </div>
                            )}
                          </div>
                        </div>

                        {/* Right: Overall Average Metric + Expand Button */}
                        <div className="flex items-center justify-between md:justify-end gap-4 pl-[62px] md:pl-0 shrink-0">
                          <div className="text-left md:text-right">
                            <div className="text-[11px] font-medium text-slate-500">
                              {row.supermarketCount >= 2
                                ? `Média geral (${row.supermarketCount} mercados)`
                                : hasPackSplit
                                  ? 'Média individual'
                                  : 'Valor médio'}
                            </div>
                            <div className="text-base sm:text-lg font-bold font-mono tabular-nums text-slate-900 leading-tight">
                              {formatBRL(row.overallAvgIndividualUnit)}
                              <span className="text-xs font-normal text-slate-500 ml-1">
                                / {effectiveUnitLabel}
                              </span>
                            </div>
                            {hasPackSplit && (
                              <div className="text-[11px] font-mono tabular-nums text-slate-500 mt-0.5">
                                {formatQty(row.totalBoughtQty)} pct ({formatQty(row.totalIndividualUnits)} un)
                              </div>
                            )}
                          </div>

                          <button
                            type="button"
                            onClick={() =>
                              setExpandedKey(isExpanded ? null : row.matchKey)
                            }
                            aria-expanded={isExpanded}
                            aria-label={
                              isExpanded
                                ? 'Recolher detalhes por supermercado'
                                : 'Ver detalhes por supermercado'
                            }
                            className="min-h-[40px] inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                          >
                            <span>
                              {row.supermarketCount >= 2 ? 'Comparar' : 'Histórico'}
                            </span>
                            {isExpanded ? (
                              <ChevronUp className="w-4 h-4 text-slate-500" />
                            ) : (
                              <ChevronDown className="w-4 h-4 text-slate-500" />
                            )}
                          </button>
                        </div>
                      </div>

                      {/* Expanded Cross-Supermarket Breakdown & Purchase Ledger */}
                      {isExpanded && (
                        <div className="px-4 sm:px-5 pb-4 pt-1 bg-slate-50/75 border-t border-slate-100 space-y-4">
                          {/* Per-supermarket comparison table */}
                          <div className="pt-2">
                            <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                              <span className="text-xs font-semibold text-slate-800">
                                Média por supermercado ({row.supermarkets.length})
                              </span>
                              <span className="text-xs font-mono tabular-nums text-slate-600">
                                Média geral consolidada:{' '}
                                <strong className="text-slate-900">
                                  {formatBRL(row.overallAvgIndividualUnit)} / {effectiveUnitLabel}
                                </strong>
                                {hasPackSplit && (
                                  <> ({formatBRL(row.overallAvgBoughtUnit)} / pct)</>
                                )}
                              </span>
                            </div>

                            <div className="overflow-x-auto">
                              <table className="w-full text-xs border-collapse">
                                <thead>
                                  <tr className="border-b border-slate-200 text-slate-500">
                                    <th className="py-2 pr-3 text-left font-medium">Supermercado</th>
                                    <th className="py-2 px-3 text-right font-medium">Compras</th>
                                    {hasPackSplit && (
                                      <th className="py-2 px-3 text-right font-medium">Média / pct</th>
                                    )}
                                    <th className="py-2 px-3 text-right font-medium">
                                      Média / {effectiveUnitLabel}
                                    </th>
                                    <th className="py-2 px-3 text-right font-medium">Vs. média geral</th>
                                    <th className="py-2 pl-3 text-right font-medium">Última compra</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-200/70">
                                  {row.supermarkets.map((market, idx) => {
                                    const isCheapest = row.supermarkets.length >= 2 && idx === 0;
                                    const diff = market.diffVsOverallPct;
                                    const belowAvg = diff <= -0.5;
                                    const aboveAvg = diff >= 0.5;
                                    return (
                                      <tr key={market.normalizedSupermarket}>
                                        <td className="py-2.5 pr-3 font-medium text-slate-900">
                                          <div className="flex items-center gap-1.5">
                                            <Store
                                              className={`w-3.5 h-3.5 shrink-0 ${
                                                isCheapest ? 'text-emerald-600' : 'text-slate-400'
                                              }`}
                                            />
                                            <span>{market.supermarket}</span>
                                            {isCheapest && (
                                              <span className="text-[11px] font-semibold text-emerald-700">
                                                · Mais barato
                                              </span>
                                            )}
                                          </div>
                                        </td>
                                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-600">
                                          {market.purchaseCount}
                                        </td>
                                        {hasPackSplit && (
                                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-600">
                                            {formatBRL(market.avgBoughtUnit)}
                                          </td>
                                        )}
                                        <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-slate-900">
                                          {formatBRL(market.avgIndividualUnit)}
                                        </td>
                                        <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                                          {row.supermarkets.length < 2 ? (
                                            <span className="text-slate-400">Base única</span>
                                          ) : belowAvg ? (
                                            <span className="inline-flex items-center justify-end gap-0.5 text-emerald-700 font-medium">
                                              <ArrowDownRight className="w-3.5 h-3.5" />
                                              {diff.toFixed(1)}% abaixo
                                            </span>
                                          ) : aboveAvg ? (
                                            <span className="inline-flex items-center justify-end gap-0.5 text-red-600 font-medium">
                                              <ArrowUpRight className="w-3.5 h-3.5" />
                                              +{diff.toFixed(1)}% acima
                                            </span>
                                          ) : (
                                            <span className="text-slate-500">Na média</span>
                                          )}
                                        </td>
                                        <td className="py-2.5 pl-3 text-right font-mono tabular-nums text-slate-500 whitespace-nowrap">
                                          {formatDateBR(market.lastDate)}
                                        </td>
                                      </tr>
                                    );
                                  })}
                                </tbody>
                              </table>
                            </div>
                          </div>

                          {/* Individual Purchase Records */}
                          <div className="pt-2 border-t border-slate-200/70">
                            <div className="text-xs font-semibold text-slate-700 mb-1.5">
                              Compras consideradas no cálculo ({row.purchases.length})
                            </div>
                            <div className="divide-y divide-slate-200/60">
                              {row.purchases.slice(0, 12).map((p, idx) => {
                                const indivPrice =
                                  hasPackSplit && row.packQuantity
                                    ? roundMoney(p.totalPrice / (p.quantity * row.packQuantity))
                                    : roundMoney(p.totalPrice / p.quantity);
                                return (
                                  <div
                                    key={`${p.listId}-${idx}`}
                                    className="py-1.5 flex flex-wrap items-center justify-between gap-2 text-xs"
                                  >
                                    <div className="flex items-center gap-2 min-w-0">
                                      <span className="font-mono tabular-nums text-slate-500">
                                        {formatDateBR(p.purchaseDate)}
                                      </span>
                                      <span aria-hidden="true" className="text-slate-300">
                                        ·
                                      </span>
                                      <span className="font-medium text-slate-800 truncate">
                                        {p.supermarket}
                                      </span>
                                      <span aria-hidden="true" className="text-slate-300">
                                        ·
                                      </span>
                                      <span className="font-mono tabular-nums text-slate-500">
                                        {formatQty(p.quantity)} {p.unit}
                                      </span>
                                    </div>
                                    <div className="flex items-center gap-3 font-mono tabular-nums shrink-0">
                                      <span className="text-slate-500">
                                        Total {formatBRL(p.totalPrice)}
                                      </span>
                                      <span className="font-semibold text-slate-900">
                                        {formatBRL(indivPrice)} / {effectiveUnitLabel}
                                      </span>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
};
