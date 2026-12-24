import React from 'react';
import { Check, X } from 'lucide-react';

export const APP_VERSION = '2.2';
export const APP_RELEASE_DATE = 'Dezembro 2026';

interface Props {
  open: boolean;
  onClose: () => void;
}

const V2_2_HIGHLIGHTS: Array<{ title: string; detail: string }> = [
  {
    title: 'Combinar itens duplicados ou parecidos no Cadastro de Itens',
    detail:
      'O sistema identifica automaticamente itens com o mesmo EAN, mesma descrição ou descrições parecidas e permite combiná-los (ou escolher manualmente) mantendo 100% do histórico de compras, valores pagos em cada supermercado e comparativos de preço médio.',
  },
  {
    title: 'Versão sempre visível no celular ao lado do nome do app',
    detail:
      'Agora você vê a versão atual direto no topo da tela no celular ao lado de "Meu App Mercado" e pode tocar nela para abrir as notas da versão.',
  },
  {
    title: 'Sincronização em nuvem das Categorias para toda a família',
    detail:
      'Categorias cadastradas sincronizam em tempo real entre celular e computador via Firestore.',
  },
];

const V2_1_HIGHLIGHTS: Array<{ title: string; detail: string }> = [
  {
    title: 'Botão fixo "Falar agora" na lista + atalho rápido no celular',
    detail:
      'Dite vários itens de uma vez direto na tela de Listas de Compras (com modo contínuo e criação automática da "Lista por Voz") ou abra pelo atalho "Ditar para o Mercado" no ícone do app instalado.',
  },
  {
    title: 'Ranking dos supermercados mais baratos (1º ao 10º) no Dashboard',
    detail:
      'Compare automaticamente os itens comprados em 2 ou mais mercados por código EAN e descrição (nessa ordem) para descobrir qual supermercado sai mais em conta.',
  },
  {
    title: 'Cálculo automático por peso (kg) no Cadastro de Itens',
    detail:
      'Ao selecionar unidade "kg", informe o peso e o valor por quilo para calcular automaticamente o valor total e sugerir o peso padrão na lista de compras.',
  },
  {
    title: 'Sincronização automática de voz e suporte nativo à Alexa Skill',
    detail:
      'Recebimento automático de comandos de voz a cada 10 segundos e ao voltar ao app, histórico dos últimos comandos recebidos no webhook e suporte completo à Skill personalizada da Amazon Alexa.',
  },
  {
    title: 'Inclusão direta na lista (cadastrados + novos sem bloqueio)',
    detail:
      'Itens já cadastrados entram com foto, EAN e preço médio automaticamente; itens novos entram direto na lista para completar fabricante e preço depois.',
  },
];

const V2_HIGHLIGHTS: Array<{ title: string; detail: string }> = [
  {
    title: 'Lista planejada separada de compra efetivada + De → Para com Nota XML/PDF',
    detail:
      'Crie listas sem precisar definir o supermercado antes; depois, suba o XML ou PDF da nota fiscal para conferir item a item (De → Para) e só então efetivar a compra real no Dashboard e nas médias.',
  },
  {
    title: 'Previsão financeira e valor médio nas listas de compras',
    detail:
      'Ao montar sua lista, o sistema exibe a previsão total pela média histórica e o valor médio individual de cada item — alertando na hora da baixa se o preço na prateleira está abaixo, dentro ou acima da média.',
  },
  {
    title: 'Nova aba "Valor médio produtos" com comparativo entre supermercados',
    detail:
      'Visualize a média geral consolidada de cada produto comprado em diferentes supermercados e descubra em qual mercado ele costuma sair mais barato.',
  },
  {
    title: 'Fracionamento automático de pacotes (PCT)',
    detail:
      'Ao selecionar PCT no cadastro de itens, informe quantas unidades vêm no pacote para dividir automaticamente o valor total e acompanhar a média individual por unidade.',
  },
  {
    title: 'Cadastro de Categorias e enriquecimento automático',
    detail:
      'Gerencie suas categorias (criar, editar e excluir), cadastre categorias direto no item e busque EAN, fabricante e fotos padrão automaticamente via Bluesoft Cosmos e Google.',
  },
];

const V1_HIGHLIGHTS: Array<{ title: string; detail: string }> = [
  {
    title: 'Listas de compras com itens por unidade e por peso (kg)',
    detail:
      'Separação automática entre unidades e itens precificados por peso, com subtotal e controle do carrinho em tempo real.',
  },
  {
    title: 'Leitura de cupom fiscal (XML, PDF e foto)',
    detail:
      'Importação automática de NFC-e/SAT e PDFs extraindo supermercado, CNPJ, endereço, itens, códigos EAN e valores unitários.',
  },
  {
    title: 'Dashboard comparativo, voz, família e modo PWA',
    detail:
      'Evolução de gastos por supermercado, comandos de voz (microfone, Google Home e Alexa), sincronização familiar em tempo real e instalação no celular.',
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

        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
          <div className="space-y-3.5">
            <div className="text-xs font-semibold uppercase tracking-wider text-emerald-700">
              Novidades da Versão 2.2
            </div>
            {V2_2_HIGHLIGHTS.map((item) => (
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

          <div className="pt-4 border-t border-slate-100 space-y-3">
            <div className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Novidades da Versão 2.1
            </div>
            {V2_1_HIGHLIGHTS.map((item) => (
              <div key={item.title} className="flex items-start gap-3">
                <span className="mt-0.5 w-5 h-5 rounded-md bg-slate-100 text-slate-600 flex items-center justify-center shrink-0">
                  <Check className="w-3.5 h-3.5 stroke-[2.5]" />
                </span>
                <div className="min-w-0">
                  <div className="text-sm font-medium text-slate-800">{item.title}</div>
                  <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">{item.detail}</p>
                </div>
              </div>
            ))}
          </div>

          <div className="pt-4 border-t border-slate-100 space-y-3">
            <div className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Novidades da Versão 2.0
            </div>
            {V2_HIGHLIGHTS.map((item) => (
              <div key={item.title} className="flex items-start gap-3">
                <span className="mt-0.5 w-5 h-5 rounded-md bg-slate-100 text-slate-600 flex items-center justify-center shrink-0">
                  <Check className="w-3.5 h-3.5 stroke-[2.5]" />
                </span>
                <div className="min-w-0">
                  <div className="text-sm font-medium text-slate-800">{item.title}</div>
                  <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">{item.detail}</p>
                </div>
              </div>
            ))}
          </div>

          <div className="pt-4 border-t border-slate-100 space-y-3">
            <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Base da Versão 1.0
            </div>
            {V1_HIGHLIGHTS.map((item) => (
              <div key={item.title} className="flex items-start gap-3">
                <span className="mt-0.5 w-5 h-5 rounded-md bg-slate-100 text-slate-500 flex items-center justify-center shrink-0">
                  <Check className="w-3.5 h-3.5 stroke-[2.5]" />
                </span>
                <div className="min-w-0">
                  <div className="text-sm font-medium text-slate-800">{item.title}</div>
                  <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">{item.detail}</p>
                </div>
              </div>
            ))}
          </div>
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
