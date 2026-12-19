import React from 'react';
import { Check, X } from 'lucide-react';

export const APP_VERSION = '1.0';
export const APP_RELEASE_DATE = 'Dezembro 2026';

interface Props {
  open: boolean;
  onClose: () => void;
}

const RELEASE_HIGHLIGHTS: Array<{ title: string; detail: string }> = [
  {
    title: 'Listas de compras com cálculo automático',
    detail:
      'Monte listas por supermercado selecionando itens já cadastrados ou incluindo novos produtos com subtotal em tempo real.',
  },
  {
    title: 'Leitura de cupom fiscal (XML, PDF e foto)',
    detail:
      'Importação automática de NFC-e/SAT e PDFs extraindo supermercado, CNPJ, endereço, itens, códigos EAN e valores unitários.',
  },
  {
    title: 'Cadastro de Itens com miniatura e EAN',
    detail:
      'Atualize fotos em miniatura e o código de barras do fabricante para garantir identificação exata do mesmo produto em compras futuras.',
  },
  {
    title: 'Cadastro de Supermercados',
    detail:
      'Preenchimento automático a partir das notas fiscais com edição livre de nome fantasia, razão social, CNPJ, endereço e observações.',
  },
  {
    title: 'Dashboard comparativo das últimas compras',
    detail:
      'Evolução de gastos por supermercado e variação percentual de preço dos mesmos produtos identificados por EAN ou descrição.',
  },
  {
    title: 'Voz, família em tempo real e modo PWA',
    detail:
      'Comandos de voz (microfone, Google Home e Alexa), sincronização familiar por código de convite e instalação no celular Android.',
  },
];

export const VersionNotesModal: React.FC<Props> = ({ open, onClose }) => {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/50 backdrop-blur-xs p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-lg max-h-[88vh] flex flex-col rounded-t-3xl sm:rounded-2xl bg-white border border-slate-200 overflow-hidden"
      >
        <div className="w-10 h-1.5 bg-slate-200 rounded-full mx-auto mt-3 sm:hidden" />

        <div className="flex items-center justify-between gap-4 px-6 py-4 border-b border-slate-100">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Meu App Mercado · Versão {APP_VERSION}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Notas de lançamento · {APP_RELEASE_DATE}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar notas da versão"
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-3.5">
          {RELEASE_HIGHLIGHTS.map((item) => (
            <div key={item.title} className="flex items-start gap-3">
              <span className="mt-0.5 w-5 h-5 rounded-md bg-emerald-50 text-emerald-700 flex items-center justify-center shrink-0">
                <Check className="w-3.5 h-3.5 stroke-[2.5]" />
              </span>
              <div className="min-w-0">
                <div className="text-sm font-semibold text-slate-900">{item.title}</div>
                <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">{item.detail}</p>
              </div>
            </div>
          ))}
        </div>

        <div className="px-6 py-4 border-t border-slate-100 bg-slate-50/70 flex items-center justify-between gap-3">
          <span className="text-xs font-mono tabular-nums text-slate-500">
            Versão {APP_VERSION}
          </span>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[42px] rounded-xl bg-emerald-600 px-5 text-sm font-semibold text-white hover:bg-emerald-700 transition-colors"
          >
            Entendi
          </button>
        </div>
      </div>
    </div>
  );
};
