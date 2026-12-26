import type { ClipboardEvent, FormEvent, KeyboardEvent, RefObject } from 'react';
import type { DiscordProfile } from '../../lib/discordAccount';
import type { DiscordSyncResult } from '../../lib/discordFollow';
import { codeFromPastedText } from '../../lib/roomLink';
import { formatCode } from '../../lib/utils';
import { DISCORD_BOT_INVITE_URL } from '../../lib/discordBot';
import AvatarFace from '../AvatarFace';
import DiscordAccountSection from '../DiscordAccountSection';
import { FeedbackBanner } from '../ui/FeedbackBanner';
import { DiscordIcon } from './BrandIcons';

/** Erro de campo: aparece colado ao input que o causou. */
export type FieldError = { field: 'nickname' | 'code'; message: string } | null;

export interface HomeRoomCardProps {
  /** App desktop: o cartão leva o bloco de Discord completo e o link do bot. */
  desktopApp: boolean;
  discordProfile: DiscordProfile | null;
  discordBusy: boolean;
  discordError: string | null;
  onDiscordConnect: () => void;
  onDiscordDisconnect: () => void;
  onSyncDiscord?: () => Promise<DiscordSyncResult>;
  nickname: string;
  savedNickname: string;
  editingNickname: boolean;
  avatarUrl: string | null;
  fieldError: FieldError;
  onNicknameChange: (value: string) => void;
  onNicknameConfirm: () => void;
  onEditNickname: () => void;
  createWithPassword: boolean;
  createPassword: string;
  onToggleCreatePassword: () => void;
  onCreatePasswordChange: (value: string) => void;
  onCreate: (e: FormEvent) => void;
  onJoin: (e: FormEvent) => void;
  connecting: boolean;
  pendingAction: 'create' | 'join' | null;
  code: string;
  onCodeChange: (raw: string) => void;
  onCodePaste: (code: string) => void;
  codeInputRef: RefObject<HTMLInputElement>;
  joinPassword: string;
  onJoinPasswordChange: (value: string) => void;
  joinPasswordTried: boolean;
  needsPassword: boolean;
  passwordInputRef: RefObject<HTMLInputElement>;
  /** Erro geral já filtrado: null quando não deve aparecer. */
  bannerError: string | null;
}

const CARD = 'mt-1 w-full max-w-[460px] rounded-[18px] border border-[#232739] bg-[#141620] p-[26px] max-[760px]:mt-0 max-[760px]:max-w-none max-[760px]:rounded-[0_0_18px_18px] max-[760px]:border-t-[6px] max-[760px]:border-t-[#a8562f] max-[760px]:p-5';
const INPUT = 'h-12 w-full min-w-0 rounded-xl border border-[#2b2f3d] bg-[#0e1017] px-4 text-[#e2e2e9] placeholder:text-[#8794a6] outline-none focus:border-[#4edea3] focus:ring-2 focus:ring-[#4edea3]/20';
const INPUT_ERROR = 'border-red-400 focus:border-red-400 focus:ring-red-500/20';
const BTN = 'inline-flex h-12 items-center justify-center whitespace-nowrap rounded-xl border border-transparent px-5 font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-60';
const BTN_PRIMARY = 'bg-[#10b981] text-[#00281a] hover:bg-[#34d399]';
const BTN_SECONDARY = 'border-[#2b2f3d] bg-[#282a2f] hover:border-[#5a6175]';
const TEXT_BTN = 'inline-flex min-h-11 items-center gap-2 text-sm text-[#a3b1c2] hover:text-white disabled:opacity-60';
const LABEL = 'block text-sm font-semibold uppercase tracking-wider text-slate-300';

/** Cartão de criar e entrar: identidade, criar sala, convite e (no app) o Discord completo. */
export default function HomeRoomCard(p: HomeRoomCardProps) {
  const hasCode = p.code.trim().length > 0;
  const nickError = p.fieldError?.field === 'nickname' ? p.fieldError.message : null;
  const codeError = p.fieldError?.field === 'code' ? p.fieldError.message : null;

  const submitNickOnEnter = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && p.nickname.trim()) {
      e.preventDefault();
      p.onNicknameConfirm();
    }
  };

  const pasteCode = (e: ClipboardEvent<HTMLInputElement>) => {
    const pasted = codeFromPastedText(e.clipboardData.getData('text'));
    if (!pasted) return;
    e.preventDefault();
    p.onCodePaste(pasted);
  };

  return (
    <section className={`${CARD} ${p.desktopApp ? 'mx-auto' : ''}`} aria-label="Criar ou entrar numa sala">
      {/* Identidade: conta do Discord, campo de apelido ou apelido salvo */}
      <div className="mb-5 flex flex-col gap-3">
        {p.discordProfile ? (
          <div className="flex items-center gap-3 text-[#a3b1c2]">
            <AvatarFace nickname={p.discordProfile.username} avatarUrl={p.discordProfile.avatarUrl ?? undefined} className="h-9 w-9 shrink-0 rounded-full" />
            <p className="min-w-0 flex-1 truncate">
              Entrando como <b className="font-semibold text-white">{p.discordProfile.username}</b>
            </p>
            {!p.desktopApp && (
              <button type="button" onClick={p.onDiscordDisconnect} disabled={p.discordBusy} className={`${TEXT_BTN} shrink-0`}>
                Desconectar
              </button>
            )}
          </div>
        ) : p.editingNickname ? (
          <div>
            <label htmlFor="home-nickname" className="mb-2 block font-semibold text-white">
              {p.savedNickname ? 'Seu apelido' : 'Como te chamam?'}
            </label>
            <input
              id="home-nickname"
              type="text"
              value={p.nickname}
              onChange={(e) => p.onNicknameChange(e.target.value)}
              onKeyDown={submitNickOnEnter}
              placeholder="Ex: João do Boteco"
              maxLength={30}
              required
              autoFocus
              aria-describedby={nickError ? 'home-nickname-error' : undefined}
              aria-invalid={nickError ? true : undefined}
              className={`${INPUT} ${nickError ? INPUT_ERROR : ''}`}
            />
            {nickError && <FeedbackBanner id="home-nickname-error" tone="error" message={nickError} className="mt-2" />}
          </div>
        ) : (
          <div className="flex items-center gap-3 text-[#a3b1c2]">
            {p.avatarUrl ? (
              <img src={p.avatarUrl} alt="" className="h-9 w-9 shrink-0 rounded-full object-cover" />
            ) : (
              <span aria-hidden="true" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#134536] font-bold text-[#4edea3]">
                {p.nickname.trim().charAt(0).toUpperCase()}
              </span>
            )}
            <p className="min-w-0 flex-1 truncate">
              Entrando como <b className="font-semibold text-white">{p.nickname.trim()}</b>
            </p>
            <button type="button" onClick={p.onEditNickname} className={`${TEXT_BTN} shrink-0`}>
              Trocar apelido
            </button>
          </div>
        )}

        {/* Site: sem conta do Discord, o atalho fica aqui. No app, o bloco completo fica lá embaixo. */}
        {!p.discordProfile && !p.desktopApp && (
          <div className="flex flex-col items-start gap-1">
            <button type="button" onClick={p.onDiscordConnect} disabled={p.discordBusy} aria-busy={p.discordBusy || undefined} className={TEXT_BTN}>
              <DiscordIcon className="h-4 w-4 text-[#7f8cff]" />
              Usar minha conta do Discord
            </button>
            {p.discordError && <p role="alert" className="text-sm text-red-300">{p.discordError}</p>}
          </div>
        )}
      </div>

      {p.bannerError && <FeedbackBanner tone="error" message={p.bannerError} className="mb-4" />}

      {/* Criar: um clique; senha só se a pessoa pedir */}
      <form onSubmit={p.onCreate} noValidate className="flex flex-col">
        <button
          type="submit"
          disabled={p.connecting}
          className={`${BTN} w-full ${hasCode ? BTN_SECONDARY : BTN_PRIMARY}`}
        >
          {p.connecting && p.pendingAction === 'create' ? 'Criando...' : 'Criar sala'}
        </button>
        <button type="button" onClick={p.onToggleCreatePassword} className="mx-auto mt-2 flex min-h-11 items-center gap-2 text-sm text-[#a3b1c2] hover:text-white">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            {p.createWithPassword ? <path d="m6 6 12 12M18 6 6 18" /> : <><rect x="4" y="11" width="16" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></>}
          </svg>
          {p.createWithPassword ? 'Criar sem senha' : 'Criar com senha'}
        </button>
        {p.createWithPassword && (
          <input
            id="create-password"
            type="password"
            autoFocus
            value={p.createPassword}
            onChange={(e) => p.onCreatePasswordChange(e.target.value)}
            placeholder="Senha da sala"
            aria-label="Senha da sala"
            className={`${INPUT} mt-2`}
          />
        )}
      </form>

      <div className="my-4 flex items-center gap-3 text-sm text-[#a3b1c2]" aria-hidden="true">
        <span className="h-px flex-1 bg-[#2b2f3d]" />
        ou entre com um convite
        <span className="h-px flex-1 bg-[#2b2f3d]" />
      </div>

      {/* Entrar: código ou link, Enter entra */}
      <form onSubmit={p.onJoin} noValidate className="flex flex-col gap-2">
        <div className="flex gap-2.5">
          <input
            id="join-code"
            ref={p.codeInputRef}
            type="text"
            inputMode="text"
            autoComplete="off"
            spellCheck={false}
            value={formatCode(p.code)}
            onChange={(e) => p.onCodeChange(e.target.value)}
            onPaste={pasteCode}
            placeholder="Código ou link"
            aria-label="Código ou link da sala"
            required
            autoFocus={Boolean(p.discordProfile) || !p.editingNickname}
            aria-describedby={codeError ? 'join-code-error' : undefined}
            aria-invalid={codeError ? true : undefined}
            className={`${INPUT} flex-1 ${codeError ? INPUT_ERROR : ''}`}
          />
          <button
            type="submit"
            disabled={p.connecting}
            className={`${BTN} shrink-0 ${hasCode ? BTN_PRIMARY : BTN_SECONDARY}`}
          >
            {p.connecting && p.pendingAction === 'join' ? 'Entrando...' : 'Entrar'}
          </button>
        </div>
        {codeError && <FeedbackBanner id="join-code-error" tone="error" message={codeError} />}

        {/* Senha só aparece quando a sala pede */}
        {p.needsPassword && (
          <div className="mt-2 flex flex-col gap-3">
            <FeedbackBanner tone="warning" message={p.joinPasswordTried ? 'Senha incorreta. Tente de novo.' : 'Essa sala tem senha. Digite para entrar.'} />
            <input
              id="join-password"
              ref={p.passwordInputRef}
              type="password"
              value={p.joinPassword}
              onChange={(e) => p.onJoinPasswordChange(e.target.value)}
              placeholder="Senha da sala"
              aria-label="Senha da sala"
              className={`${INPUT} border-amber-500/60 focus:border-amber-400 focus:ring-amber-400/20`}
            />
          </div>
        )}
      </form>

      {/* Desktop: a conta do Discord completa, com o sincronismo do canal de voz */}
      {p.desktopApp && (
        <>
          <div className="mt-5 space-y-3 border-t border-[#232739] pt-4">
            <p className={LABEL}>Conectar com Discord</p>
            <DiscordAccountSection connectLabel="Conectar com Discord" onSync={p.onSyncDiscord} />
          </div>
          <p className="mt-4 text-sm text-[#a3b1c2]">
            Precisa do bot no servidor.{' '}
            <a href={DISCORD_BOT_INVITE_URL} target="_blank" rel="noopener noreferrer" className="font-semibold text-white underline underline-offset-4 hover:text-[#4edea3]">
              Adicionar o bot
            </a>
          </p>
        </>
      )}
    </section>
  );
}
