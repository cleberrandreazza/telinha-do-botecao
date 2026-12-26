import { codeFromPastedText } from '../../lib/roomLink';
import { formatCode } from '../../lib/utils';
import type { DiscordSyncResult } from '../../lib/discordFollow';
import AvatarFace from '../AvatarFace';
import Button from '../ui/Button';
import { FeedbackBanner } from '../ui/FeedbackBanner';
import HomeDiscordSync from './HomeDiscordSync';
import type { HomeRoomCardProps } from './HomeRoomCard';

/** Só no app: o que o botão do Discord precisa além do formulário. */
interface DesktopRoomCardProps extends HomeRoomCardProps {
  /** O navegador já abriu para autorizar e a conta ainda não chegou. */
  discordWaiting: boolean;
  onSyncDiscord?: () => Promise<DiscordSyncResult>;
}

// A cor da borda fica fora do INPUT: no estado de erro ela precisa ficar vermelha.
const INPUT = 'w-full h-12 bg-surface-input/90 text-white placeholder:text-placeholder border rounded-xl px-4 text-body leading-5 transition outline-none focus:ring-2';
const LABEL = 'block text-label font-semibold uppercase tracking-wider text-slate-300';

/** Cartão da Home no app desktop: entrar, criar e o botão do Discord. */
export default function DesktopRoomCard(p: DesktopRoomCardProps) {
  const {
    discordProfile, editingNickname, savedNickname, nickname, avatarUrl, fieldError, code,
    connecting, pendingAction, needsPassword, joinPasswordTried, joinPassword, createWithPassword, createPassword,
  } = p;
  return (
    <section className="w-full max-w-[560px] mx-auto bg-surface-card/90 backdrop-blur-md border border-surface-border rounded-2xl p-6 sm:p-7 shadow-card-glow flex flex-col gap-5">
      {/* Apelido: chip quando já está salvo, campo na primeira visita ou ao trocar */}
      {discordProfile ? (
        <div className="flex items-center gap-3 min-w-0">
          <AvatarFace nickname={discordProfile.username} avatarUrl={discordProfile.avatarUrl ?? undefined} className="w-8 h-8 rounded-full shrink-0" />
          <p className="text-body text-subtle truncate">
            Entrando como <strong className="text-white font-semibold">{discordProfile.username}</strong> (Discord)
          </p>
          <Button variant="ghost" size="sm" className="ml-auto shrink-0" disabled={p.discordBusy} onClick={p.onDiscordDisconnect}>
            Desconectar
          </Button>
        </div>
      ) : editingNickname ? (
        <div className="space-y-2">
          <label htmlFor="home-nickname" className={LABEL}>
            {savedNickname ? 'Seu apelido' : 'Como te chamam?'}
          </label>
          <input
            id="home-nickname"
            type="text"
            value={nickname}
            onChange={(e) => p.onNicknameChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && nickname.trim()) {
                e.preventDefault();
                p.onNicknameConfirm();
              }
            }}
            placeholder="Ex: João do Boteco"
            maxLength={30}
            required
            autoFocus
            aria-describedby={fieldError?.field === 'nickname' ? 'home-nickname-error' : 'home-nickname-hint'}
            aria-invalid={fieldError?.field === 'nickname' ? true : undefined}
            className={`${INPUT} ${fieldError?.field === 'nickname' ? 'border-red-400 focus:border-red-400 focus:ring-red-500/20' : 'border-overlay/10 focus:border-primary-container focus:ring-primary-container/20'}`}
          />
          {fieldError?.field === 'nickname' ? (
            <FeedbackBanner id="home-nickname-error" tone="error" message={fieldError.message} className="mt-1" />
          ) : (
            <p id="home-nickname-hint" className="text-caption text-subtle pt-1">
              {savedNickname ? 'Enter para confirmar.' : 'Só na primeira vez. Depois a gente lembra.'}
            </p>
          )}
        </div>
      ) : (
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            {avatarUrl ? (
              <img src={avatarUrl} alt="" className="w-8 h-8 rounded-full object-cover shrink-0" />
            ) : (
              <span aria-hidden="true" className="w-8 h-8 rounded-full bg-primary-container/25 text-primary flex items-center justify-center text-body font-bold shrink-0">
                {nickname.trim().charAt(0).toUpperCase()}
              </span>
            )}
            <p className="text-body text-subtle truncate">
              Entrando como <strong className="text-white font-semibold">{nickname.trim()}</strong>
            </p>
          </div>
          <button
            type="button"
            onClick={p.onEditNickname}
            className="shrink-0 h-8 px-3 rounded-lg border border-overlay/10 text-caption font-semibold text-on-surface-variant hover:text-on-surface hover:border-overlay/20 cursor-pointer transition-colors"
          >
            Trocar apelido
          </button>
        </div>
      )}

      {/* Erro geral (senha já tem o seu aviso, junto do campo) */}
      {p.bannerError && (
        <FeedbackBanner tone="error" message={p.bannerError} />
      )}

      {/* ── Entrar: código ou link, Enter entra ── */}
      <form onSubmit={p.onJoin} noValidate className="space-y-2">
        <label htmlFor="join-code" className={LABEL}>
          Entrar numa sala
        </label>
        <div className="flex gap-3 max-sm:flex-col">
          <input
            id="join-code"
            ref={p.codeInputRef}
            type="text"
            inputMode="text"
            autoComplete="off"
            spellCheck={false}
            value={formatCode(code)}
            onChange={(e) => p.onCodeChange(e.target.value)}
            onPaste={(e) => {
              const pasted = codeFromPastedText(e.clipboardData.getData('text'));
              if (!pasted) return;
              e.preventDefault();
              p.onCodePaste(pasted);
            }}
            placeholder="Código ou link da sala"
            required
            autoFocus={Boolean(discordProfile) || !editingNickname}
            aria-describedby={fieldError?.field === 'code' ? 'join-code-error' : 'join-code-hint'}
            aria-invalid={fieldError?.field === 'code' ? true : undefined}
            className={`${INPUT} flex-1 min-w-0 max-sm:flex-none ${fieldError?.field === 'code' ? 'border-red-400 focus:border-red-400 focus:ring-red-500/20' : 'border-overlay/10 focus:border-amber-400 focus:ring-amber-400/20'} text-amber-400 font-mono font-bold tracking-wider uppercase placeholder:normal-case placeholder:font-sans placeholder:font-normal placeholder:tracking-normal`}
          />
          <Button type="submit" variant="primary" size="lg" disabled={connecting} className="shrink-0">
            {connecting && pendingAction === 'join' ? 'Entrando...' : 'Entrar'}
          </Button>
        </div>
        {fieldError?.field === 'code' ? (
          <FeedbackBanner id="join-code-error" tone="error" message={fieldError.message} className="mt-1" />
        ) : (
          <p id="join-code-hint" className="text-caption text-subtle pt-1">
            Colou um link? A gente tira o código dele.
          </p>
        )}

        {/* Senha só aparece quando a sala pede */}
        {needsPassword && (
          <div className="mt-2 space-y-3">
            <FeedbackBanner
              tone="warning"
              message={joinPasswordTried ? 'Senha incorreta. Tente de novo.' : 'Essa sala tem senha. Digite para entrar.'}
            />
            <label htmlFor="join-password" className="sr-only">Senha da sala</label>
            <input
              id="join-password"
              ref={p.passwordInputRef}
              type="password"
              value={joinPassword}
              onChange={(e) => p.onJoinPasswordChange(e.target.value)}
              placeholder="Senha da sala"
              className={`${INPUT} border-amber-500/60 focus:border-amber-400 focus:ring-amber-400/20`}
            />
          </div>
        )}
      </form>

      <div className="flex items-center gap-3 text-caption text-subtle" aria-hidden="true">
        <span className="flex-1 h-px bg-overlay/[0.06]" />
        ou
        <span className="flex-1 h-px bg-overlay/[0.06]" />
      </div>

      {/* ── Criar: um clique; senha só se pedir ── */}
      <form onSubmit={p.onCreate} noValidate className="flex flex-col gap-3">
        {createWithPassword && (
          <div className="space-y-2 animate-fade-in">
            <label htmlFor="create-password" className={LABEL}>
              Senha da sala nova
            </label>
            <input
              id="create-password"
              type="password"
              autoFocus
              value={createPassword}
              onChange={(e) => p.onCreatePasswordChange(e.target.value)}
              placeholder="Quem entrar vai precisar dela"
              className={`${INPUT} border-overlay/10 focus:border-primary-container focus:ring-primary-container/20`}
            />
          </div>
        )}
        <Button
          type="submit"
          variant="primary"
          size="lg"
          fullWidth
          disabled={connecting}
          iconRight={connecting && pendingAction === 'create' ? undefined : 'chevron_right'}
        >
          {connecting && pendingAction === 'create' ? 'Criando...' : createWithPassword ? 'Criar sala com senha' : 'Criar sala nova'}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="self-center"
          icon={createWithPassword ? 'close' : 'lock'}
          onClick={p.onToggleCreatePassword}
        >
          {createWithPassword ? 'Criar sem senha' : 'Criar com senha'}
        </Button>
      </form>

      <div className="border-t border-overlay/[0.06] pt-5">
        <HomeDiscordSync
          profile={p.discordProfile}
          busy={p.discordBusy}
          error={p.discordError}
          waiting={p.discordWaiting}
          onConnect={p.onDiscordConnect}
          onSync={p.onSyncDiscord}
        />
      </div>
    </section>
  );
}
