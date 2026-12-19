import React, { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  KeyRound,
  Link2,
  Loader2,
  Pencil,
  UserMinus,
  UserPlus,
  Users,
} from 'lucide-react';
import type { Household, HouseholdInvite, HouseholdMember, UserProfile } from '../types';
import { PWAInstallButton } from './PWAInstallButton';

interface Props {
  profile: UserProfile;
  household: Household | null;
  members: HouseholdMember[];
  isOwner: boolean;
  initialInviteCode?: string;
  onRenameHousehold: (name: string) => Promise<void>;
  onCreateInvite: () => Promise<HouseholdInvite>;
  onJoinByCode: (code: string) => Promise<{ householdName: string }>;
  onRemoveMember: (memberUid: string) => Promise<void>;
  onSwitchHousehold: (householdId: string) => Promise<void>;
}

export const FamilyView: React.FC<Props> = ({
  profile,
  household,
  members,
  isOwner,
  initialInviteCode = '',
  onRenameHousehold,
  onCreateInvite,
  onJoinByCode,
  onRemoveMember,
  onSwitchHousehold,
}) => {
  const [editingName, setEditingName] = useState(false);
  const [houseName, setHouseName] = useState(household?.name || '');
  const [savingName, setSavingName] = useState(false);

  const [generatedInvite, setGeneratedInvite] = useState<HouseholdInvite | null>(null);
  const [creatingInvite, setCreatingInvite] = useState(false);
  const [copiedType, setCopiedType] = useState<'code' | 'link' | null>(null);

  const [joinCode, setJoinCode] = useState(initialInviteCode);
  const [joining, setJoining] = useState(false);
  const [joinSuccess, setJoinSuccess] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setHouseName(household?.name || '');
  }, [household?.name]);

  useEffect(() => {
    if (initialInviteCode) {
      setJoinCode(initialInviteCode);
    }
  }, [initialInviteCode]);

  const handleSaveName = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!houseName.trim()) return;
    setSavingName(true);
    try {
      await onRenameHousehold(houseName.trim());
      setEditingName(false);
    } finally {
      setSavingName(false);
    }
  };

  const handleGenerateInvite = async () => {
    setCreatingInvite(true);
    setError(null);
    try {
      const invite = await onCreateInvite();
      setGeneratedInvite(invite);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao gerar código de convite.');
    } finally {
      setCreatingInvite(false);
    }
  };

  const handleCopy = async (kind: 'code' | 'link', text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedType(kind);
      setTimeout(() => setCopiedType(null), 1800);
    } catch {
      setError('Não foi possível copiar para a área de transferência.');
    }
  };

  const handleJoinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!joinCode.trim()) return;
    setJoining(true);
    setError(null);
    setJoinSuccess(null);
    try {
      const res = await onJoinByCode(joinCode.trim());
      setJoinSuccess(`Você entrou no espaço familiar "${res.householdName}". As listas já estão sincronizadas em tempo real!`);
      setJoinCode('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível entrar com este código.');
    } finally {
      setJoining(false);
    }
  };

  const inviteShareUrl = generatedInvite
    ? `${window.location.origin}/?convite=${generatedInvite.code}`
    : '';

  return (
    <div className="space-y-6 max-w-4xl">
      <div>
        <h2 className="text-xl font-bold text-slate-900 tracking-tight">
          Compartilhamento familiar e dispositivos
        </h2>
        <p className="text-xs text-slate-500 mt-0.5">
          Convide familiares para acessar e atualizar as mesmas listas de supermercado em tempo real no Android ou Web.
        </p>
      </div>

      {/* Current Household & Members */}
      <div className="rounded-2xl bg-white/82 backdrop-blur-md border border-slate-200/80 shadow-xs p-5 sm:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          {editingName ? (
            <form onSubmit={handleSaveName} className="flex items-center gap-2 flex-1 max-w-md">
              <input
                type="text"
                maxLength={80}
                value={houseName}
                onChange={(e) => setHouseName(e.target.value)}
                className="flex-1 min-h-[42px] rounded-xl border border-slate-200 px-3 text-sm focus:border-emerald-500 focus:outline-none"
              />
              <button
                type="submit"
                disabled={savingName}
                className="min-h-[42px] rounded-xl bg-emerald-600 px-4 text-xs font-medium text-white hover:bg-emerald-700"
              >
                {savingName ? 'Salvando...' : 'Salvar'}
              </button>
              <button
                type="button"
                onClick={() => setEditingName(false)}
                className="min-h-[42px] rounded-xl border border-slate-200 px-3 text-xs font-medium text-slate-600"
              >
                Cancelar
              </button>
            </form>
          ) : (
            <div>
              <div className="text-xs text-slate-500">Espaço familiar ativo</div>
              <div className="flex items-center gap-2 mt-0.5">
                <h3 className="text-lg font-bold text-slate-900">
                  {household?.name || 'Minha Casa'}
                </h3>
                {isOwner && (
                  <button
                    type="button"
                    onClick={() => setEditingName(true)}
                    className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100"
                    title="Renomear espaço familiar"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          )}

          {isOwner && (
            <button
              type="button"
              disabled={creatingInvite}
              onClick={handleGenerateInvite}
              className="min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-60 whitespace-nowrap"
            >
              {creatingInvite ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <UserPlus className="w-4 h-4" />
              )}
              <span>Gerar convite para familiar</span>
            </button>
          )}
        </div>

        {/* Generated invite box */}
        {generatedInvite && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <div className="text-xs font-medium text-emerald-800">
                  Código de convite pronto para enviar
                </div>
                <div className="mt-1 text-2xl font-bold font-mono tracking-widest text-slate-900">
                  {generatedInvite.code}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleCopy('code', generatedInvite.code)}
                  className="min-h-[40px] inline-flex items-center gap-1.5 rounded-xl border border-emerald-300 bg-white px-3.5 text-xs font-medium text-emerald-800 hover:bg-emerald-50"
                >
                  {copiedType === 'code' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedType === 'code' ? 'Código copiado' : 'Copiar código'}
                </button>
                <button
                  type="button"
                  onClick={() => handleCopy('link', inviteShareUrl)}
                  className="min-h-[40px] inline-flex items-center gap-1.5 rounded-xl bg-emerald-700 px-3.5 text-xs font-medium text-white hover:bg-emerald-800"
                >
                  {copiedType === 'link' ? <Check className="w-3.5 h-3.5" /> : <Link2 className="w-3.5 h-3.5" />}
                  {copiedType === 'link' ? 'Link copiado' : 'Copiar link direto'}
                </button>
              </div>
            </div>
            <p className="text-xs text-emerald-900/80">
              Envie o código ou link pelo WhatsApp. Quando seu familiar entrar com a conta Google dele e informar o código, todas as listas sincronizam instantaneamente.
            </p>
          </div>
        )}

        {/* Members List */}
        <div>
          <div className="flex items-center gap-2 text-xs font-medium text-slate-500 mb-2">
            <Users className="w-3.5 h-3.5" />
            <span>
              {members.length} {members.length === 1 ? 'pessoa conectada' : 'pessoas conectadas'}
            </span>
          </div>
          <div className="divide-y divide-slate-100 border border-slate-100 rounded-xl">
            {members.map((m) => (
              <div
                key={m.uid}
                className="px-4 py-3 flex items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="text-sm font-medium text-slate-900 truncate">
                    {m.displayName}
                    {m.uid === profile.uid && (
                      <span className="ml-1.5 text-xs font-normal text-slate-500">(você)</span>
                    )}
                  </div>
                  <div className="text-xs text-slate-500">
                    {m.role === 'owner' ? 'Usuário principal' : 'Familiar com acesso de edição'}
                  </div>
                </div>

                {isOwner && m.role === 'member' && (
                  <button
                    type="button"
                    onClick={() => onRemoveMember(m.uid)}
                    className="min-h-[38px] inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 text-xs font-medium text-slate-600 hover:text-red-600 hover:border-red-200 hover:bg-red-50"
                  >
                    <UserMinus className="w-3.5 h-3.5" />
                    Remover
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>

        {/* Switch household if user belongs to multiple */}
        {profile.householdIds.length > 1 && (
          <div className="pt-3 border-t border-slate-100">
            <div className="text-xs font-medium text-slate-600 mb-2">
              Alternar espaço familiar
            </div>
            <div className="flex flex-wrap gap-2">
              {profile.householdIds.map((hid, index) => (
                <button
                  key={hid}
                  type="button"
                  onClick={() => onSwitchHousehold(hid)}
                  className={`min-h-[38px] px-3.5 rounded-xl text-xs font-medium transition-colors ${
                    profile.activeHouseholdId === hid
                      ? 'bg-slate-900 text-white'
                      : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {hid === household?.id ? household.name : `Espaço ${index + 1}`}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Join another household via invite code */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <form
          onSubmit={handleJoinSubmit}
          className="rounded-2xl bg-white/82 backdrop-blur-md border border-slate-200/80 shadow-xs p-5 sm:p-6 space-y-4"
        >
          <div className="flex items-center gap-2 text-slate-900">
            <KeyRound className="w-4 h-4 text-emerald-600" />
            <h3 className="text-base font-semibold">Entrar na lista de um familiar</h3>
          </div>
          <p className="text-xs text-slate-500 leading-relaxed">
            Recebeu um código de convite de 8 caracteres? Digite abaixo para acessar e editar a mesma lista de mercado.
          </p>

          <div className="flex gap-2">
            <input
              type="text"
              maxLength={12}
              value={joinCode}
              onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
              placeholder="EX: AB3K9P2M"
              className="flex-1 min-h-[44px] rounded-xl border border-slate-200 px-3.5 text-sm font-mono uppercase tracking-wider text-slate-900 focus:border-emerald-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={joining || !joinCode.trim()}
              className="min-h-[44px] rounded-xl bg-slate-900 px-4 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
            >
              {joining ? 'Entrando...' : 'Entrar'}
            </button>
          </div>

          {joinSuccess && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-800">
              {joinSuccess}
            </div>
          )}
          {error && (
            <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700">
              {error}
            </div>
          )}
        </form>

        {/* Android & Web App Installation Card */}
        <div className="rounded-2xl bg-white/82 backdrop-blur-md border border-slate-200/80 shadow-xs p-5 sm:p-6 flex flex-col justify-between gap-4">
          <div className="space-y-2">
            <h3 className="text-base font-semibold text-slate-900">
              Instalar no Android e Computador
            </h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              O Meu App Mercado funciona como aplicativo instalável (PWA) no Android e navegador web, com sincronização instantânea em nuvem e acesso offline ao último estado carregado.
            </p>
          </div>
          <div>
            <PWAInstallButton />
          </div>
        </div>
      </div>
    </div>
  );
};
