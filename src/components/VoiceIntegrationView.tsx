import React, { useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Loader2,
  Mic,
  MicOff,
  Play,
  RefreshCw,
  Send,
  Volume2,
} from 'lucide-react';
import type { Household, ItemUnit, ShoppingList } from '../types';
import {
  formatBRL,
  formatQty,
  isUndefinedSupermarket,
  normalizeUnit,
  roundMoney,
  roundQty,
} from '../utils/format';
import { parseVoicePhraseLocal } from '../utils/catalogMatcher';

export interface VoiceWebhookEvent {
  id: string;
  source: 'google_home' | 'alexa' | 'webhook';
  phrase: string;
  items: Array<{ description: string; quantity: number; unit: string; unitPrice: number }>;
  receivedAt: string;
  status: 'queued' | 'synced' | 'ignored';
  note?: string;
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  0: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((e: SpeechRecognitionEventLike) => void) | null;
  onerror: ((e: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

interface Props {
  household: Household | null;
  isOwner: boolean;
  activeList: ShoppingList | null;
  recentWebhookEvents: VoiceWebhookEvent[];
  syncingQueue: boolean;
  onAddParsedItems: (
    items: Array<{ description: string; quantity: number; unit: ItemUnit; unitPrice: number }>,
  ) => Promise<void>;
  onRegenerateVoiceKey: () => Promise<void>;
  onSyncVoiceQueue: () => Promise<number>;
}

function formatEventTime(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return '';
  }
}

export const VoiceIntegrationView: React.FC<Props> = ({
  household,
  isOwner,
  activeList,
  recentWebhookEvents,
  syncingQueue,
  onAddParsedItems,
  onRegenerateVoiceKey,
  onSyncVoiceQueue,
}) => {
  const [listening, setListening] = useState(false);
  const [phrase, setPhrase] = useState('');
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [lastItems, setLastItems] = useState<
    Array<{ description: string; quantity: number; unit: ItemUnit; unitPrice: number }>
  >([]);

  const [assistantTab, setAssistantTab] = useState<'google_home' | 'alexa'>('google_home');
  const [copiedKey, setCopiedKey] = useState<'url' | 'token' | 'payload' | null>(null);
  const [testingWebhook, setTestingWebhook] = useState(false);
  const [manualSyncFeedback, setManualSyncFeedback] = useState<string | null>(null);
  const [regenerating, setRegenerating] = useState(false);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);

  const webhookUrl = useMemo(() => {
    if (typeof window === 'undefined') return '/api/integrations/voice-webhook';
    return `${window.location.origin}/api/integrations/voice-webhook`;
  }, []);

  const speechSupported = useMemo(() => {
    if (typeof window === 'undefined') return false;
    const win = window as unknown as Record<string, unknown>;
    return Boolean(win.SpeechRecognition || win.webkitSpeechRecognition);
  }, []);

  const startVoiceCapture = () => {
    setError(null);
    setFeedback(null);
    const win = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    const Recognition = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!Recognition) {
      setError('Reconhecimento de voz não disponível neste navegador. Digite o comando abaixo.');
      return;
    }

    if (listening && recognitionRef.current) {
      recognitionRef.current.stop();
      setListening(false);
      return;
    }

    const rec = new Recognition();
    rec.lang = 'pt-BR';
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    recognitionRef.current = rec;

    rec.onresult = (event) => {
      const transcript = event.results?.[0]?.[0]?.transcript || '';
      if (transcript) {
        setPhrase(transcript);
        void handleSubmitPhrase(transcript);
      }
    };

    rec.onerror = (event) => {
      setListening(false);
      if (event.error === 'not-allowed') {
        setError('Permissão de microfone negada. Libere o microfone no navegador ou digite o comando.');
      } else {
        setError('Não consegui ouvir o comando. Tente falar novamente mais perto do microfone.');
      }
    };

    rec.onend = () => {
      setListening(false);
    };

    setListening(true);
    rec.start();
  };

  const handleSubmitPhrase = async (inputPhrase?: string) => {
    const text = (inputPhrase ?? phrase).trim();
    if (!text) return;

    setProcessing(true);
    setError(null);
    setFeedback(null);

    try {
      let parsed: Array<{
        description: string;
        quantity: number;
        unit: ItemUnit;
        unitPrice: number;
      }> = [];

      try {
        const res = await fetch('/api/parse-voice', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ phrase: text }),
        });
        if (res.ok) {
          const data = (await res.json()) as {
            items?: Array<{
              description: string;
              quantity: number;
              unit: string;
              unitPrice: number;
            }>;
          };
          parsed = (data.items || []).map((i) => ({
            description: i.description,
            quantity: roundQty(i.quantity),
            unit: normalizeUnit(i.unit),
            unitPrice: roundMoney(i.unitPrice),
          }));
        }
      } catch {
        // Fallback to local parser when offline or API unavailable
      }

      if (parsed.length === 0) {
        parsed = parseVoicePhraseLocal(text);
      }

      if (parsed.length === 0) {
        setError('Nenhum item de mercado foi identificado nessa frase. Ex: "2 litros de leite e arroz 5kg".');
        return;
      }

      await onAddParsedItems(parsed);
      setLastItems(parsed);
      setPhrase('');
      const targetDescription = activeList
        ? `"${activeList.title}" (${
            isUndefinedSupermarket(activeList.supermarket)
              ? 'Mercado a definir'
              : activeList.supermarket
          })`
        : '"Lista por Voz" (criada automaticamente)';
      setFeedback(
        `${parsed.length} ${parsed.length === 1 ? 'item incluído direto' : 'itens incluídos direto'} em ${targetDescription}. Itens do cadastro usam foto e média; itens novos entram para completar depois.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao processar comando.');
    } finally {
      setProcessing(false);
    }
  };

  const handleCopy = async (kind: 'url' | 'token' | 'payload', value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(kind);
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      setError('Não foi possível copiar automaticamente.');
    }
  };

  const samplePayload = JSON.stringify(
    {
      token: household?.voiceWebhookKey || 'SEU_TOKEN',
      source: assistantTab,
      phrase: '2 litros de leite integral e 1 pacote de café',
    },
    null,
    2,
  );

  const handleManualSync = async () => {
    setError(null);
    setManualSyncFeedback(null);
    try {
      const syncedCount = await onSyncVoiceQueue();
      setManualSyncFeedback(
        syncedCount > 0
          ? `${syncedCount} ${syncedCount === 1 ? 'item sincronizado' : 'itens sincronizados'} na sua lista!`
          : 'Nenhum item pendente na fila no momento.',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao sincronizar comandos de voz.');
    }
  };

  const handleSimulateSmartSpeaker = async () => {
    if (!household) return;

    setTestingWebhook(true);
    setError(null);
    setFeedback(null);
    setManualSyncFeedback(null);
    try {
      const testPhrase =
        assistantTab === 'alexa'
          ? 'Alexa, colocar 2 pacotes de arroz 5kg a 27,90 e 1 detergente neutro 2,49'
          : 'Ok Google, adicionar 3 caixas de leite integral a 5,19 e 1 café 500g';

      const res = await fetch('/api/integrations/voice-webhook', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: household.voiceWebhookKey,
          source: assistantTab,
          phrase: testPhrase,
        }),
      });
      const data = (await res.json()) as { error?: string; speech?: string };
      if (!res.ok) {
        throw new Error(data.error || 'Falha ao acionar webhook.');
      }

      const syncedCount = await onSyncVoiceQueue();
      setFeedback(
        `${data.speech || 'Comando recebido!'} (${syncedCount} ${syncedCount === 1 ? 'item sincronizado' : 'itens sincronizados'} com sua lista).`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao testar webhook.');
    } finally {
      setTestingWebhook(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-bold text-slate-900 tracking-tight">
          Comandos de voz, Google Home e Alexa
        </h2>
        <p className="text-xs text-slate-500 mt-0.5">
          Dite itens direto pelo microfone do celular ou conecte rotinas do Google Assistente e Amazon Alexa.
        </p>
      </div>

      {/* Direct Voice Capture Card */}
      <div className="rounded-2xl bg-white/82 backdrop-blur-md border border-slate-200/80 shadow-xs p-5 sm:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              Comando de voz rápido no aplicativo
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Destino atual:{' '}
              <strong className="text-slate-800">
                {activeList
                  ? `${activeList.title} (${
                      isUndefinedSupermarket(activeList.supermarket)
                        ? 'Mercado a definir'
                        : activeList.supermarket
                    })`
                  : 'Nova "Lista por Voz" será criada automaticamente'}
              </strong>
            </p>
          </div>

          <button
            type="button"
            disabled={processing}
            onClick={startVoiceCapture}
            className={`min-h-[48px] inline-flex items-center justify-center gap-2 rounded-xl px-5 py-2.5 text-sm font-medium transition-colors whitespace-nowrap disabled:opacity-50 ${
              listening
                ? 'bg-red-600 text-white hover:bg-red-700'
                : 'bg-emerald-600 text-white hover:bg-emerald-700'
            }`}
          >
            {listening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
            <span>{listening ? 'Parar gravação' : 'Falar agora'}</span>
          </button>
        </div>

        {/* Text fallback / manual quick command */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleSubmitPhrase();
          }}
          className="flex flex-col sm:flex-row gap-2.5"
        >
          <input
            type="text"
            value={phrase}
            onChange={(e) => setPhrase(e.target.value)}
            placeholder='Ex: "Adicionar 3 litros de leite a 5,29 e 2 kg de banana a 6,90"'
            className="flex-1 min-h-[44px] rounded-xl border border-slate-200 px-3.5 text-sm text-slate-900 focus:border-emerald-500 focus:outline-none"
          />
          <button
            type="submit"
            disabled={processing || !phrase.trim()}
            className="min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
          >
            {processing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
            <span>Adicionar</span>
          </button>
        </form>

        {!speechSupported && (
          <p className="text-xs text-slate-500">
            Dica: No Android (Chrome) e desktops modernos o botão &ldquo;Falar agora&rdquo; usa o microfone nativo. Você também pode digitar qualquer frase natural acima.
          </p>
        )}

        {feedback && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 flex items-center gap-2">
            <Volume2 className="w-4 h-4 shrink-0" />
            <span>{feedback}</span>
          </div>
        )}

        {error && (
          <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            {error}
          </div>
        )}

        {lastItems.length > 0 && (
          <div className="pt-2 border-t border-slate-100">
            <div className="text-xs font-medium text-slate-500 mb-2">
              Últimos itens entendidos por voz:
            </div>
            <div className="divide-y divide-slate-100 border border-slate-100 rounded-xl">
              {lastItems.map((item, idx) => (
                <div
                  key={`${item.description}_${idx}`}
                  className="px-3.5 py-2.5 flex items-center justify-between text-xs"
                >
                  <span className="font-medium text-slate-800">{item.description}</span>
                  <span className="font-mono tabular-nums text-slate-600">
                    {formatQty(item.quantity, item.unit)} · {formatBRL(item.unitPrice)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Google Home & Alexa Webhook Integration Card */}
      <div className="rounded-2xl bg-white/82 backdrop-blur-md border border-slate-200/80 shadow-xs p-5 sm:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              Integração Google Home e Amazon Alexa (Webhook)
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Conecte suas caixas de som inteligentes via rotina/webhook para incluir produtos na lista da família automaticamente.
            </p>
          </div>

          <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-xl self-start">
            <button
              type="button"
              onClick={() => setAssistantTab('google_home')}
              className={`min-h-[36px] px-3 text-xs font-medium rounded-lg whitespace-nowrap ${
                assistantTab === 'google_home'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600'
              }`}
            >
              Google Home
            </button>
            <button
              type="button"
              onClick={() => setAssistantTab('alexa')}
              className={`min-h-[36px] px-3 text-xs font-medium rounded-lg whitespace-nowrap ${
                assistantTab === 'alexa'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600'
              }`}
            >
              Amazon Alexa
            </button>
          </div>
        </div>

        {/* Endpoint & Secret Token */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              URL do Webhook (POST JSON)
            </label>
            <div className="flex items-center gap-2">
              <input
                type="text"
                readOnly
                value={webhookUrl}
                className="flex-1 min-h-[42px] rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-mono text-slate-700"
              />
              <button
                type="button"
                onClick={() => handleCopy('url', webhookUrl)}
                className="min-h-[42px] min-w-[42px] flex items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                title="Copiar URL"
              >
                {copiedKey === 'url' ? (
                  <Check className="w-4 h-4 text-emerald-600" />
                ) : (
                  <Copy className="w-4 h-4" />
                )}
              </button>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              Chave da Família (Token)
            </label>
            <div className="flex items-center gap-2">
              <input
                type="text"
                readOnly
                value={household?.voiceWebhookKey || ''}
                className="flex-1 min-h-[42px] rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-mono text-slate-700"
              />
              <button
                type="button"
                onClick={() => handleCopy('token', household?.voiceWebhookKey || '')}
                className="min-h-[42px] min-w-[42px] flex items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                title="Copiar chave"
              >
                {copiedKey === 'token' ? (
                  <Check className="w-4 h-4 text-emerald-600" />
                ) : (
                  <Copy className="w-4 h-4" />
                )}
              </button>
              {isOwner && (
                <button
                  type="button"
                  disabled={regenerating}
                  onClick={async () => {
                    setRegenerating(true);
                    try {
                      await onRegenerateVoiceKey();
                    } finally {
                      setRegenerating(false);
                    }
                  }}
                  className="min-h-[42px] min-w-[42px] flex items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                  title="Gerar nova chave"
                >
                  <RefreshCw className={`w-4 h-4 ${regenerating ? 'animate-spin' : ''}`} />
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Setup instructions per assistant */}
        <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-4 space-y-3">
          <div className="text-xs font-semibold text-slate-800">
            {assistantTab === 'google_home'
              ? 'Como configurar no Google Home / Google Assistente (IFTTT):'
              : 'Como configurar na Amazon Alexa:'}
          </div>
          {assistantTab === 'google_home' ? (
            <ol className="text-xs text-slate-600 space-y-1.5 list-decimal pl-4 leading-relaxed">
              <li>
                No <strong>IFTTT</strong>, use o gatilho <strong>Google Assistant v2 → Activate scene</strong> (ex.: cena <em>&ldquo;adicionar leite no mercado&rdquo;</em>). Atenção: o Google removeu o antigo campo livre <code>{'{{TextField}}'}</code> no IFTTT — então, para cenas do IFTTT, coloque o produto diretamente no campo <code>phrase</code> do JSON abaixo (sem chaves).
              </li>
              <li>
                Na ação, escolha <strong>Webhooks → Make a web request</strong>, cole a URL de produção acima, escolha <strong>Method: POST</strong>, <strong>Content Type: application/json</strong> e deixe <strong>Additional Headers</strong> em branco.
              </li>
              <li>
                Para ditar qualquer produto livremente sem depender de cenas fixas do IFTTT, use o botão <strong>&ldquo;Falar agora&rdquo;</strong> acima ou uma rotina no <strong>MacroDroid (Android)</strong> / <strong>Atalhos (iPhone)</strong> enviando o texto falado no campo <code>phrase</code>.
              </li>
            </ol>
          ) : (
            <ol className="text-xs text-slate-600 space-y-1.5 list-decimal pl-4 leading-relaxed">
              <li>
                A Amazon encerrou a integração oficial da Alexa com o IFTTT — por isso, para falar <strong>qualquer produto livremente</strong> na Alexa, crie uma <strong>Skill personalizada gratuita</strong> em <strong>developer.amazon.com/alexa/console/ask</strong> (Idioma: Português Brasil).
              </li>
              <li>
                No menu <strong>Endpoint → HTTPS</strong> da Skill, cole a URL abaixo (já com a chave da sua família incluída) e selecione o certificado <em>&ldquo;My development endpoint is a sub-domain of a domain that has a wildcard certificate&rdquo;</em>:
                <div className="mt-1.5 rounded-lg bg-white border border-slate-200 px-2.5 py-1.5 font-mono text-[11px] text-slate-800 break-all select-all">
                  {`${webhookUrl}?token=${encodeURIComponent(household?.voiceWebhookKey || 'SUA_CHAVE')}&source=alexa`}
                </div>
              </li>
              <li>
                Crie um Intent (ex.: <code>AdicionarItemIntent</code>) com um slot livre (<code>AMAZON.SearchQuery</code>) chamado <code>item</code> e frases como <em>&ldquo;adicionar {'{item}'}&rdquo;</em>. O endpoint já entende <code>LaunchRequest</code> e responde em voz alta pela Alexa!
              </li>
            </ol>
          )}

          <div className="relative">
            <pre className="rounded-xl bg-slate-900 text-slate-100 p-3.5 text-xs font-mono overflow-x-auto">
              {samplePayload}
            </pre>
            <button
              type="button"
              onClick={() => handleCopy('payload', samplePayload)}
              className="absolute top-2.5 right-2.5 rounded-lg bg-slate-800 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-700"
            >
              {copiedKey === 'payload' ? 'Copiado' : 'Copiar JSON'}
            </button>
          </div>
        </div>

        {/* Live End-to-End Sync & Webhook Simulator */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
          <p className="text-xs text-slate-500">
            O app sincroniza automaticamente a cada 10s enquanto aberto e sempre que você voltar para esta tela.
          </p>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={syncingQueue || !household?.voiceWebhookKey}
              onClick={handleManualSync}
              className="min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
            >
              <RefreshCw className={`w-4 h-4 ${syncingQueue ? 'animate-spin' : ''}`} />
              <span>Sincronizar agora</span>
            </button>
            <button
              type="button"
              disabled={testingWebhook || !household?.voiceWebhookKey}
              onClick={handleSimulateSmartSpeaker}
              className="min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-50 whitespace-nowrap"
            >
              {testingWebhook ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Play className="w-4 h-4" />
              )}
              <span>
                Testar como {assistantTab === 'alexa' ? 'Alexa' : 'Google Home'}
              </span>
            </button>
          </div>
        </div>

        {manualSyncFeedback && (
          <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-2.5 text-xs text-slate-700">
            {manualSyncFeedback}
          </div>
        )}

        {/* Recent Webhook Activity */}
        {recentWebhookEvents.length > 0 && (
          <div className="pt-2 border-t border-slate-100 space-y-2">
            <div className="text-xs font-semibold text-slate-700">
              Últimos comandos recebidos pelo webhook
            </div>
            <div className="divide-y divide-slate-100 border border-slate-200/80 rounded-xl overflow-hidden bg-white">
              {recentWebhookEvents.slice(0, 8).map((evt) => (
                <div key={evt.id} className="px-3.5 py-2.5 space-y-1 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      {evt.status === 'synced' ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      ) : evt.status === 'queued' ? (
                        <Clock className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                      ) : (
                        <AlertCircle className="w-3.5 h-3.5 text-red-500 shrink-0" />
                      )}
                      <span className="font-medium text-slate-800 truncate">
                        &ldquo;{evt.phrase}&rdquo;
                      </span>
                    </div>
                    <span className="text-[11px] font-mono tabular-nums text-slate-400 shrink-0">
                      {formatEventTime(evt.receivedAt)} ·{' '}
                      {evt.status === 'synced'
                        ? 'Sincronizado'
                        : evt.status === 'queued'
                          ? 'Na fila'
                          : 'Aviso'}
                    </span>
                  </div>
                  {evt.items.length > 0 && (
                    <div className="text-[11px] text-slate-500 pl-5">
                      Itens: {evt.items.map((i) => `${formatQty(i.quantity, i.unit)} ${i.description}`).join(', ')}
                    </div>
                  )}
                  {evt.note && (
                    <div className="text-[11px] text-red-600 pl-5 leading-relaxed">
                      {evt.note}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
