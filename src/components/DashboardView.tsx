import React, { useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  BarChart3,
  Barcode,
  Calculator,
  ChevronDown,
  ChevronUp,
  FileUp,
  Loader2,
  Minus,
  Search,
  Sparkles,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import type { CatalogItem, ShoppingItem, ShoppingList } from '../types';
import {
  formatBRL,
  formatDateBR,
  formatQty,
  formatShortDateBR,
  getProductMatchKey,
  normalizeEan,
  roundMoney,
} from '../utils/format';

interface Props {
  lists: ShoppingList[];
  allItems: ShoppingItem[];
  catalogItems: CatalogItem[];
  loading: boolean;
  onSwitchTab?: (tab: 'dashboard' | 'averages') => void;
  onOpenImportModal: () => void;
  onLoadDemoPurchases: () => Promise<void>;
}

interface PricePoint {
  listId: string;
  purchaseDate: string;
  supermarket: string;
  unitPrice: number;
  quantity: number;
  unit: string;
}

interface ComparableProduct {
  matchKey: string;
  displayName: string;
  ean: string;
  photoThumb: string;
  occurrences: PricePoint[]; // chronological oldest -> newest
  latestPrice: number;
  previousPrice: number;
  minPrice: number;
  minSupermarket: string;
  maxPrice: number;
  latestSupermarket: string;
  diffAmount: number;
  diffPercent: number;
}

export const DashboardView: React.FC<Props> = ({
  lists,
  allItems,
  catalogItems,
  loading,
  onSwitchTab,
  onOpenImportModal,
  onLoadDemoPurchases,
}) => {
  const [windowSize, setWindowSize] = useState<4 | 8 | 99>(4);
  const [searchProduct, setSearchProduct] = useState('');
  const [trendFilter, setTrendFilter] = useState<'all' | 'up' | 'down'>('all');
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [seedingDemo, setSeedingDemo] = useState(false);

  // Sort lists chronologically (newest first, then slice, then oldest->newest for chart)
  const sortedNewestFirst = useMemo(() => {
    return [...lists].sort((a, b) => {
      if (b.purchaseDate !== a.purchaseDate) {
        return b.purchaseDate.localeCompare(a.purchaseDate);
      }
      const bSec = b.createdAt?.seconds ?? 0;
      const aSec = a.createdAt?.seconds ?? 0;
      return bSec - aSec;
    });
  }, [lists]);

  const comparedLists = useMemo(() => {
    const sliced = sortedNewestFirst.slice(0, windowSize);
    return [...sliced].reverse(); // oldest -> newest left-to-right
  }, [sortedNewestFirst, windowSize]);

  const listMap = useMemo(() => {
    const m = new Map<string, ShoppingList>();
    lists.forEach((l) => m.set(l.id, l));
    return m;
  }, [lists]);

  const chartData = useMemo(() => {
    return comparedLists.map((l) => ({
      id: l.id,
      label: `${formatShortDateBR(l.purchaseDate)} · ${l.supermarket.slice(0, 12)}`,
      shortDate: formatShortDateBR(l.purchaseDate),
      supermarket: l.supermarket,
      title: l.title,
      totalAmount: roundMoney(l.totalAmount),
      itemCount: l.itemCount,
    }));
  }, [comparedLists]);

  const kpis = useMemo(() => {
    const count = comparedLists.length;
    const totalSpent = roundMoney(comparedLists.reduce((sum, l) => sum + l.totalAmount, 0));
    const avgSpent = count > 0 ? roundMoney(totalSpent / count) : 0;

    let lastVsPrevPct: number | null = null;
    let lastVsPrevDiff = 0;
    if (count >= 2) {
      const last = comparedLists[count - 1].totalAmount;
      const prev = comparedLists[count - 2].totalAmount;
      lastVsPrevDiff = roundMoney(last - prev);
      lastVsPrevPct = prev > 0 ? ((last - prev) / prev) * 100 : null;
    }

    // Average spend by supermarket
    const byMarket = new Map<string, { sum: number; count: number }>();
    comparedLists.forEach((l) => {
      const curr = byMarket.get(l.supermarket) ?? { sum: 0, count: 0 };
      curr.sum += l.totalAmount;
      curr.count += 1;
      byMarket.set(l.supermarket, curr);
    });
    const marketSummary = Array.from(byMarket.entries())
      .map(([supermarket, stats]) => ({
        supermarket,
        avg: roundMoney(stats.sum / stats.count),
        total: roundMoney(stats.sum),
        trips: stats.count,
      }))
      .sort((a, b) => a.avg - b.avg);

    return {
      count,
      totalSpent,
      avgSpent,
      lastVsPrevPct,
      lastVsPrevDiff,
      marketSummary,
    };
  }, [comparedLists]);

  // Identify identical items purchased across >= 2 different lists (EAN first, then normalized name)
  const comparableProducts = useMemo(() => {
    const catalogByEan = new Map<string, CatalogItem>();
    const catalogByKey = new Map<string, CatalogItem>();
    catalogItems.forEach((c) => {
      if (c.ean) catalogByEan.set(c.ean, c);
      catalogByKey.set(c.normalizedKey, c);
    });

    const grouped = new Map<
      string,
      {
        displayName: string;
        ean: string;
        photoThumb: string;
        points: PricePoint[];
      }
    >();

    allItems.forEach((item) => {
      const parentList = listMap.get(item.listId);
      if (!parentList || item.unitPrice <= 0) return;

      const itemEan = normalizeEan(item.ean);
      const matchedCatalog =
        (itemEan ? catalogByEan.get(itemEan) : undefined) ??
        catalogByKey.get(item.normalizedKey);
      const effectiveEan = itemEan || matchedCatalog?.ean || '';
      const matchKey = getProductMatchKey({
        ean: effectiveEan,
        normalizedKey: item.normalizedKey,
      });

      const entry = grouped.get(matchKey) ?? {
        displayName: matchedCatalog?.description || item.description,
        ean: effectiveEan,
        photoThumb: matchedCatalog?.photoThumb || item.photoThumb || '',
        points: [],
      };
      if (!entry.photoThumb && (matchedCatalog?.photoThumb || item.photoThumb)) {
        entry.photoThumb = matchedCatalog?.photoThumb || item.photoThumb || '';
      }
      if (!entry.ean && effectiveEan) {
        entry.ean = effectiveEan;
      }
      entry.points.push({
        listId: parentList.id,
        purchaseDate: parentList.purchaseDate,
        supermarket: parentList.supermarket,
        unitPrice: item.unitPrice,
        quantity: item.quantity,
        unit: item.unit,
      });
      grouped.set(matchKey, entry);
    });

    const results: ComparableProduct[] = [];
    grouped.forEach((entry, matchKey) => {
      // Only include products present in at least 2 distinct shopping trips
      const uniqueLists = new Set(entry.points.map((p) => p.listId));
      if (uniqueLists.size < 2) return;

      const chronological = [...entry.points].sort((a, b) =>
        a.purchaseDate.localeCompare(b.purchaseDate),
      );

      const latest = chronological[chronological.length - 1];
      const previous = chronological[chronological.length - 2];

      let minPoint = chronological[0];
      let maxPrice = chronological[0].unitPrice;
      chronological.forEach((p) => {
        if (p.unitPrice < minPoint.unitPrice) minPoint = p;
        if (p.unitPrice > maxPrice) maxPrice = p.unitPrice;
      });

      const diffAmount = roundMoney(latest.unitPrice - previous.unitPrice);
      const diffPercent =
        previous.unitPrice > 0
          ? ((latest.unitPrice - previous.unitPrice) / previous.unitPrice) * 100
          : 0;

      results.push({
        matchKey,
        displayName: entry.displayName,
        ean: entry.ean,
        photoThumb: entry.photoThumb,
        occurrences: chronological,
        latestPrice: latest.unitPrice,
        previousPrice: previous.unitPrice,
        minPrice: minPoint.unitPrice,
        minSupermarket: minPoint.supermarket,
        maxPrice,
        latestSupermarket: latest.supermarket,
        diffAmount,
        diffPercent,
      });
    });

    return results.sort((a, b) => Math.abs(b.diffPercent) - Math.abs(a.diffPercent));
  }, [allItems, catalogItems, listMap]);

  const filteredProducts = useMemo(() => {
    const q = searchProduct.trim().toLowerCase();
    return comparableProducts.filter((p) => {
      if (
        q &&
        !p.displayName.toLowerCase().includes(q) &&
        !p.ean.toLowerCase().includes(q)
      ) {
        return false;
      }
      if (trendFilter === 'up') return p.diffAmount > 0.005;
      if (trendFilter === 'down') return p.diffAmount < -0.005;
      return true;
    });
  }, [comparableProducts, searchProduct, trendFilter]);

  const handleSeed = async () => {
    setSeedingDemo(true);
    try {
      await onLoadDemoPurchases();
    } finally {
      setSeedingDemo(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="h-28 rounded-2xl bg-white border border-slate-200 animate-pulse" />
        <div className="h-72 rounded-2xl bg-white border border-slate-200 animate-pulse" />
      </div>
    );
  }

  if (lists.length === 0) {
    return (
      <div className="rounded-2xl bg-white border border-slate-200 p-8 sm:p-12 text-center max-w-2xl mx-auto">
        <h2 className="text-xl font-semibold text-slate-900">
          Dashboard pronto para comparar suas compras
        </h2>
        <p className="text-sm text-slate-600 mt-2 max-w-md mx-auto">
          Registre ou importe pelo menos 4 compras para visualizar a evolução de gastos e a variação de preços entre supermercados.
        </p>
        <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            onClick={onOpenImportModal}
            className="min-h-[44px] inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-5 text-sm font-medium text-white hover:bg-emerald-700"
          >
            <FileUp className="w-4 h-4" />
            Importar XML / PDF
          </button>
          <button
            type="button"
            disabled={seedingDemo}
            onClick={handleSeed}
            className="min-h-[44px] inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            {seedingDemo ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4 text-emerald-600" />}
            Carregar 4 compras de exemplo
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {onSwitchTab && (
        <div className="lg:hidden grid grid-cols-2 gap-1 p-1 rounded-xl bg-white/80 backdrop-blur-md border border-slate-200/80">
          <button
            type="button"
            onClick={() => onSwitchTab('dashboard')}
            className="min-h-[40px] flex items-center justify-center gap-1.5 rounded-lg text-xs font-semibold bg-emerald-600 text-white whitespace-nowrap"
          >
            <BarChart3 className="w-3.5 h-3.5" />
            Dashboard
          </button>
          <button
            type="button"
            onClick={() => onSwitchTab('averages')}
            className="min-h-[40px] flex items-center justify-center gap-1.5 rounded-lg text-xs font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap"
          >
            <Calculator className="w-3.5 h-3.5" />
            Valor médio produtos
          </button>
        </div>
      )}

      {/* Header & Range Selector */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-slate-900 tracking-tight">
            Comparativo de compras e variação de preços
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Acompanhe suas últimas compras por supermercado e veja quais produtos subiram ou baixaram.
          </p>
        </div>

        <div className="inline-flex items-center gap-1 p-1 bg-slate-200/70 rounded-xl self-start">
          {([4, 8, 99] as const).map((n) => (
            <button
              key={n}
              type="button"
              onClick={() => setWindowSize(n)}
              className={`min-h-[36px] px-3 text-xs font-medium rounded-lg transition-colors whitespace-nowrap ${
                windowSize === n
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {n === 99 ? `Todas (${lists.length})` : `Últimas ${n}`}
            </button>
          ))}
        </div>
      </div>

      {/* Gentle prompt when fewer than 4 purchases exist */}
      {lists.length < 4 && (
        <div className="rounded-2xl bg-white/82 backdrop-blur-md border border-slate-200/80 shadow-xs px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <p className="text-sm text-slate-600">
            Você tem <strong className="text-slate-900">{lists.length}</strong>{' '}
            {lists.length === 1 ? 'compra registrada' : 'compras registradas'}. Para o comparativo completo de no mínimo 4 compras, importe mais cupons ou carregue o conjunto de exemplo.
          </p>
          <button
            type="button"
            disabled={seedingDemo}
            onClick={handleSeed}
            className="min-h-[40px] inline-flex items-center justify-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 text-xs font-medium text-emerald-800 hover:bg-emerald-100 whitespace-nowrap shrink-0"
          >
            {seedingDemo ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
            Adicionar 4 compras de exemplo
          </button>
        </div>
      )}

      {/* Clean KPI strip */}
      <div className="rounded-2xl bg-white/82 backdrop-blur-md border border-slate-200/80 shadow-xs p-5 sm:p-6 grid grid-cols-2 lg:grid-cols-4 gap-6">
        <div>
          <div className="text-xs text-slate-500">
            Total ({kpis.count} {kpis.count === 1 ? 'compra' : 'compras'})
          </div>
          <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-slate-900">
            {formatBRL(kpis.totalSpent)}
          </div>
        </div>

        <div>
          <div className="text-xs text-slate-500">Média por compra</div>
          <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-slate-900">
            {formatBRL(kpis.avgSpent)}
          </div>
        </div>

        <div>
          <div className="text-xs text-slate-500">Última vs anterior</div>
          {kpis.lastVsPrevPct === null ? (
            <div className="mt-1 text-sm text-slate-400">Aguardando 2ª compra</div>
          ) : (
            <div className="mt-1 flex items-center gap-1.5">
              {kpis.lastVsPrevDiff > 0.01 ? (
                <TrendingUp className="w-5 h-5 text-red-600 shrink-0" />
              ) : kpis.lastVsPrevDiff < -0.01 ? (
                <TrendingDown className="w-5 h-5 text-emerald-600 shrink-0" />
              ) : (
                <Minus className="w-5 h-5 text-slate-400 shrink-0" />
              )}
              <span
                className={`text-xl font-bold font-mono tabular-nums ${
                  kpis.lastVsPrevDiff > 0.01
                    ? 'text-red-600'
                    : kpis.lastVsPrevDiff < -0.01
                      ? 'text-emerald-700'
                      : 'text-slate-700'
                }`}
              >
                {kpis.lastVsPrevPct > 0 ? '+' : ''}
                {kpis.lastVsPrevPct.toFixed(1)}%
              </span>
            </div>
          )}
          {kpis.lastVsPrevPct !== null && (
            <div className="text-xs font-mono tabular-nums text-slate-500 mt-0.5">
              {kpis.lastVsPrevDiff >= 0 ? '+' : ''}
              {formatBRL(kpis.lastVsPrevDiff)}
            </div>
          )}
        </div>

        <div>
          <div className="text-xs text-slate-500">Itens comparáveis</div>
          <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-emerald-700">
            {comparableProducts.length}
          </div>
          <div className="text-xs text-slate-500 mt-0.5">
            comprados em 2+ listas
          </div>
        </div>
      </div>

      {/* Charts row: Last 4+ purchases bar chart + Supermarket average breakdown */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-8 rounded-2xl bg-white/82 backdrop-blur-md border border-slate-200/80 shadow-xs p-5 sm:p-6">
          <div className="flex items-center justify-between gap-2 mb-4">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Valor total das últimas {kpis.count} compras
              </h3>
              <p className="text-xs text-slate-500">
                Comparação direta de gasto total em reais por data e supermercado
              </p>
            </div>
          </div>

          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartData} margin={{ top: 8, right: 8, left: 0, bottom: 8 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                <XAxis
                  dataKey="label"
                  tick={{ fontSize: 11, fill: '#64748B' }}
                  tickLine={false}
                  axisLine={{ stroke: '#E2E8F0' }}
                />
                <YAxis
                  tick={{ fontSize: 11, fill: '#64748B' }}
                  tickLine={false}
                  axisLine={false}
                  tickFormatter={(v) => `R$${v}`}
                  width={56}
                />
                <Tooltip
                  formatter={(value: unknown) => [formatBRL(Number(value) || 0), 'Total da compra']}
                  labelFormatter={(label, payload) => {
                    const row = payload?.[0]?.payload as { title?: string; supermarket?: string } | undefined;
                    return row ? `${row.supermarket} — ${row.title}` : String(label);
                  }}
                  contentStyle={{
                    borderRadius: '12px',
                    border: '1px solid #E2E8F0',
                    fontSize: '12px',
                  }}
                />
                <Bar dataKey="totalAmount" fill="#059669" radius={[8, 8, 0, 0]} maxBarSize={56} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="lg:col-span-4 rounded-2xl bg-white/82 backdrop-blur-md border border-slate-200/80 shadow-xs p-5 sm:p-6">
          <h3 className="text-sm font-semibold text-slate-900">Média por supermercado</h3>
          <p className="text-xs text-slate-500 mt-0.5 mb-4">
            Ordenado do menor gasto médio para o maior
          </p>

          <div className="divide-y divide-slate-100">
            {kpis.marketSummary.map((m) => (
              <div key={m.supermarket} className="py-3 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-slate-900 truncate">
                    {m.supermarket}
                  </div>
                  <div className="text-xs text-slate-500">
                    {m.trips} {m.trips === 1 ? 'compra' : 'compras'} · Total {formatBRL(m.total)}
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <div className="text-sm font-semibold font-mono tabular-nums text-slate-900">
                    {formatBRL(m.avg)}
                  </div>
                  <div className="text-[11px] text-slate-500">média</div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Matching Products Price Variation Table */}
      <div className="rounded-2xl bg-white/82 backdrop-blur-md border border-slate-200/80 shadow-xs overflow-hidden">
        <div className="p-5 sm:p-6 border-b border-slate-100 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              Variação de preço de itens iguais
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Produtos identificados automaticamente em 2 ou mais compras. Clique em um item para ver o histórico completo.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 sm:flex-none sm:w-56">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchProduct}
                onChange={(e) => setSearchProduct(e.target.value)}
                placeholder="Buscar produto..."
                className="w-full min-h-[38px] rounded-xl border border-slate-200 pl-9 pr-3 text-xs text-slate-900 focus:border-emerald-500 focus:outline-none"
              />
            </div>

            <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-xl">
              <button
                type="button"
                onClick={() => setTrendFilter('all')}
                className={`px-2.5 py-1 text-xs font-medium rounded-lg whitespace-nowrap ${
                  trendFilter === 'all' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                }`}
              >
                Todos
              </button>
              <button
                type="button"
                onClick={() => setTrendFilter('up')}
                className={`px-2.5 py-1 text-xs font-medium rounded-lg whitespace-nowrap ${
                  trendFilter === 'up' ? 'bg-white text-red-700 shadow-xs' : 'text-slate-600'
                }`}
              >
                Subiram
              </button>
              <button
                type="button"
                onClick={() => setTrendFilter('down')}
                className={`px-2.5 py-1 text-xs font-medium rounded-lg whitespace-nowrap ${
                  trendFilter === 'down' ? 'bg-white text-emerald-700 shadow-xs' : 'text-slate-600'
                }`}
              >
                Baixaram
              </button>
            </div>
          </div>
        </div>

        {filteredProducts.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">
            {comparableProducts.length === 0
              ? 'Ainda não há produtos repetidos em 2 ou mais compras. Assim que comprar um mesmo item novamente, a comparação aparecerá aqui automaticamente.'
              : 'Nenhum produto encontrado com os filtros atuais.'}
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {filteredProducts.map((product) => {
              const isExpanded = expandedKey === product.matchKey;
              const isUp = product.diffAmount > 0.005;
              const isDown = product.diffAmount < -0.005;

              return (
                <div key={product.matchKey} className="bg-white">
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedKey(isExpanded ? null : product.matchKey)
                    }
                    className="w-full text-left px-5 py-4 hover:bg-slate-50/70 transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      {product.photoThumb && (
                        <img
                          src={product.photoThumb}
                          alt={product.displayName}
                          className="w-10 h-10 rounded-lg object-cover border border-slate-200 shrink-0"
                        />
                      )}
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-slate-900 truncate">
                          {product.displayName}
                        </div>
                        <div className="mt-0.5 text-xs text-slate-500 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                          {product.ean && (
                            <>
                              <span className="inline-flex items-center gap-1 font-mono tabular-nums text-emerald-800">
                                <Barcode className="w-3 h-3 text-emerald-600 shrink-0" />
                                {product.ean}
                              </span>
                              <span aria-hidden="true">·</span>
                            </>
                          )}
                          <span>{product.occurrences.length} registros</span>
                          <span aria-hidden="true">·</span>
                          <span>
                            Menor preço:{' '}
                            <strong className="font-mono tabular-nums text-emerald-700">
                              {formatBRL(product.minPrice)}
                            </strong>{' '}
                            ({product.minSupermarket})
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center justify-between sm:justify-end gap-5 shrink-0">
                      <div className="text-left sm:text-right">
                        <div className="text-xs text-slate-500">
                          Último ({product.latestSupermarket})
                        </div>
                        <div className="text-sm font-bold font-mono tabular-nums text-slate-900">
                          {formatBRL(product.latestPrice)}
                        </div>
                      </div>

                      <div className="text-right min-w-[110px]">
                        <div
                          className={`inline-flex items-center gap-1 text-sm font-bold font-mono tabular-nums ${
                            isUp
                              ? 'text-red-600'
                              : isDown
                                ? 'text-emerald-700'
                                : 'text-slate-600'
                          }`}
                        >
                          {isUp ? (
                            <TrendingUp className="w-4 h-4 shrink-0" />
                          ) : isDown ? (
                            <TrendingDown className="w-4 h-4 shrink-0" />
                          ) : (
                            <Minus className="w-4 h-4 shrink-0" />
                          )}
                          <span>
                            {product.diffPercent > 0 ? '+' : ''}
                            {product.diffPercent.toFixed(1)}%
                          </span>
                        </div>
                        <div className="text-[11px] font-mono tabular-nums text-slate-500">
                          {product.diffAmount >= 0 ? '+' : ''}
                          {formatBRL(product.diffAmount)}{' '}
                          {isUp ? 'mais caro' : isDown ? 'mais barato' : 'igual'}
                        </div>
                      </div>

                      <span className="text-slate-400">
                        {isExpanded ? (
                          <ChevronUp className="w-4 h-4" />
                        ) : (
                          <ChevronDown className="w-4 h-4" />
                        )}
                      </span>
                    </div>
                  </button>

                  {isExpanded && (
                    <div className="px-5 pb-5 pt-2 bg-slate-50/70 border-t border-slate-100 grid grid-cols-1 lg:grid-cols-12 gap-5">
                      <div className="lg:col-span-6 h-44">
                        <ResponsiveContainer width="100%" height="100%">
                          <LineChart
                            data={product.occurrences.map((o) => ({
                              date: formatShortDateBR(o.purchaseDate),
                              supermarket: o.supermarket,
                              unitPrice: o.unitPrice,
                            }))}
                            margin={{ top: 8, right: 12, left: 0, bottom: 4 }}
                          >
                            <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                            <XAxis dataKey="date" tick={{ fontSize: 11, fill: '#64748B' }} />
                            <YAxis
                              tick={{ fontSize: 11, fill: '#64748B' }}
                              tickFormatter={(v) => `R$${v}`}
                              width={52}
                              domain={['auto', 'auto']}
                            />
                            <Tooltip
                              formatter={(value: unknown) => [
                                formatBRL(Number(value) || 0),
                                'Preço unitário',
                              ]}
                              contentStyle={{
                                borderRadius: '10px',
                                border: '1px solid #E2E8F0',
                                fontSize: '12px',
                              }}
                            />
                            <Line
                              type="monotone"
                              dataKey="unitPrice"
                              stroke="#059669"
                              strokeWidth={2.5}
                              dot={{ r: 4, fill: '#059669' }}
                            />
                          </LineChart>
                        </ResponsiveContainer>
                      </div>

                      <div className="lg:col-span-6">
                        <table className="w-full text-xs">
                          <thead>
                            <tr className="text-slate-500 border-b border-slate-200">
                              <th className="py-2 text-left font-medium">Data</th>
                              <th className="py-2 text-left font-medium">Supermercado</th>
                              <th className="py-2 text-right font-medium">Qtd</th>
                              <th className="py-2 text-right font-medium">Unitário</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {product.occurrences.map((occ, idx) => (
                              <tr key={`${occ.listId}_${idx}`}>
                                <td className="py-2 font-mono tabular-nums text-slate-600">
                                  {formatDateBR(occ.purchaseDate)}
                                </td>
                                <td className="py-2 text-slate-800 font-medium">
                                  {occ.supermarket}
                                </td>
                                <td className="py-2 text-right font-mono tabular-nums text-slate-600">
                                  {formatQty(occ.quantity, occ.unit)}
                                </td>
                                <td className="py-2 text-right font-mono tabular-nums font-semibold text-slate-900">
                                  {formatBRL(occ.unitPrice)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
