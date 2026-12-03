import { useState, useEffect, useRef } from 'react';
import { cleanCode, formatCode, isTauriDesktop } from '../lib/utils';
import { loadProfile, saveProfile } from '../lib/profile';
import { codeFromPastedText } from '../lib/roomLink';
import { DesktopDownloadModal } from './DesktopAppPrompt';

import Icon from './ui/Icon';
const DISCORD_BOT_INVITE_URL =
  'https://discord.com/oauth2/authorize?client_id=1576204543526703144&permissions=0&scope=bot%20applications.commands';

interface HomeProps {
  onCreateRoom: (nickname: string, password?: string) => void;
  onJoinRoom: (code: string, nickname: string, password?: string) => void;
  /** Sala que acabou de recusar uma entrada por link sem senha: o campo de senha aparece para ela. */
  passwordCode?: string;
  error: string | null;
  connecting: boolean;
  /** Código vindo de um link, já preenchido em Entrar. */
  initialCode?: string;
  /** Null enquanto o servidor não confirmou a contagem. */
  onlineNow?: { total: number; web: number; desktop: number } | null;
}

function OnlineNow({ stats }: { stats: { total: number; web: number; desktop: number } | null }) {
  if (!stats) {
    return <p className="mt-3 text-label font-medium text-outline">Conectando...</p>;
  }
  return (
    <p className="mt-3 inline-flex items-center gap-2 text-label font-semibold text-on-surface">
      <span className="relative flex h-2 w-2" aria-hidden="true">
        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary opacity-75" />
        <span className="relative inline-flex h-2 w-2 rounded-full bg-primary" />
      </span>
      {stats.total} online agora
    </p>
  );
}

const HOME_POINTS = [
  { title: 'Direto entre vocês', body: 'P2P via WebRTC, sem servidor de vídeo no meio.' },
  { title: '1080p/60fps no app de Windows', body: 'Com áudio isolado por programa, para até 50 pessoas.' },
  { title: 'Grátis e de código aberto', body: 'Sem conta, sem plano pago.' },
];

/** Erro de campo: aparece colado ao input que-o causou. */
type FieldError = { field: 'nickname' | 'code'; message: string } | null;

// A cor da borda fica fora do INPUT: no estado de erro a borda precisa
// ficar vermelha (Tela A) e, com `border-overlay/10` no mesmo lugar, quem
// vence dependeria da ordem de geração do Tailwind.
// Campo de texto: o foco aparece pela borda + anel suave (por isso sem o contorno global).
const INPUT = 'w-full h-12 bg-surface-input/90 text-white placeholder:text-placeholder border rounded-xl px-4 text-body leading-5 transition outline-none focus:ring-2';
const LABEL = 'block text-label font-semibold uppercase tracking-wider text-slate-300';

/** O servidor recusa a entrada por senha com "Senha incorreta." */
function isPasswordError(message: string): boolean {
  return /senha/i.test(message);
}

/** Digitando: só letras e números, no máximo 6. Um link inteiro digitado vira código quando possível. */
function codeFromTyping(raw: string): string {
  if (/[/:.]/.test(raw)) return codeFromPastedText(raw) ?? cleanCode(raw.replace(/[^A-Za-z0-9]/g, ''));
  return cleanCode(raw.replace(/[^A-Za-z0-9-\s]/g, ''));
}

export default function Home({ onCreateRoom, onJoinRoom, passwordCode, error, connecting, initialCode = '', onlineNow = null }: HomeProps) {
  const [nickname, setNickname] = useState('');
  /** Apelido que veio salvo: com ele a tela mostra o chip em vez do campo. */
  const [savedNickname, setSavedNickname] = useState('');
  const [editingNickname, setEditingNickname] = useState(false);
  const [createWithPassword, setCreateWithPassword] = useState(false);
  const [createPassword, setCreatePassword] = useState('');
  const [joinPassword, setJoinPassword] = useState('');
  /** A senha só aparece depois que o servidor recusou a entrada por senha. */
  const [joinPasswordTried, setJoinPasswordTried] = useState(false);
  const [code, setCode] = useState(initialCode);
  const [fieldError, setFieldError] = useState<FieldError>(null);
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [downloadModalOpen, setDownloadModalOpen] = useState(false);
  const [pendingAction, setPendingAction] = useState<'create' | 'join' | null>(null);
  const codeInputRef = useRef<HTMLInputElement>(null);
  const passwordInputRef = useRef<HTMLInputElement>(null);

  /** Código da última tentativa: trocar o código esconde o pedido de senha da sala anterior. */
  const [lastJoinCode, setLastJoinCode] = useState('');
  const needsPassword = Boolean(error && isPasswordError(error) && (lastJoinCode === code || (Boolean(passwordCode) && cleanCode(code) === passwordCode)));

  useEffect(() => {
    if (!initialCode) return;
    setCode(initialCode);
  }, [initialCode]);

  // Carrega perfil salvo ao montar; sem apelido, a primeira visita pede um.
  useEffect(() => {
    const saved = loadProfile();
    if (saved?.nickname) {
      setNickname(saved.nickname);
      setSavedNickname(saved.nickname);
      setAvatarUrl(saved.avatarImage ?? null);
    } else {
      setEditingNickname(true);
    }
  }, []);

  // Sala pediu senha: o foco vai direto para o campo que acabou de aparecer.
  useEffect(() => {
    if (needsPassword) passwordInputRef.current?.focus();
  }, [needsPassword]);

  useEffect(() => {
    if (!connecting) setPendingAction(null);
  }, [connecting]);

  /** Valida o apelido; se faltar, reabre o campo com o erro. */
  const takeNickname = (): string | null => {
    const nick = nickname.trim();
    if (!nick) {
      setEditingNickname(true);
      setFieldError({ field: 'nickname', message: 'O apelido é obrigatório.' });
      return null;
    }
    saveProfile(nick, avatarUrl);
    setSavedNickname(nick);
    return nick;
  };

  const confirmNickname = () => {
    if (!takeNickname()) return;
    setFieldError(null);
    setEditingNickname(false);
    codeInputRef.current?.focus();
  };

  // ── Criar sala ──
  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    const nick = takeNickname();
    if (!nick) return;
    setFieldError(null);
    setEditingNickname(false);
    setPendingAction('create');
    onCreateRoom(nick, (createWithPassword && createPassword) || undefined);
  };

  // ── Entrar numa sala ──
  const handleJoin = (e: React.FormEvent) => {
    e.preventDefault();
    const nick = takeNickname();
    if (!nick) return;
    if (code.trim().length < 6) {
      setFieldError({ field: 'code', message: 'O código tem 6 letras, como ABC-DEF.' });
      codeInputRef.current?.focus();
      return;
    }
    setFieldError(null);
    setEditingNickname(false);
    setPendingAction('join');
    setJoinPasswordTried(Boolean(joinPassword));
    setLastJoinCode(code);
    onJoinRoom(cleanCode(code), nick, joinPassword || undefined);
  };

  // No app desktop: uma coluna só (marca + ação). Motivos e download só fazem sentido no site.
  const desktopApp = isTauriDesktop();
  const twoColumns = !desktopApp;

  return (
    <div className="relative min-h-screen flex flex-col justify-between px-4 py-8 sm:py-12 antialiased selection:bg-primary-container/30 selection:text-primary">
      {/* Ambient Backdrop */}
      <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-0 overflow-hidden">
        <div className="absolute -top-[15%] left-1/2 -translate-x-1/2 w-[700px] h-[350px] bg-primary-container/10 rounded-full blur-[110px]" />
      </div>

      {/* Main Content: marca e motivos à esquerda, ação à direita. No celular: marca, ação, motivos. */}
      <main
        className={`relative z-10 w-full mx-auto my-auto grid gap-8 items-center ${
          twoColumns
            ? 'max-w-md lg:max-w-5xl lg:grid-cols-[minmax(0,1fr)_minmax(0,560px)] lg:gap-x-16 lg:gap-y-6'
            : 'max-w-[560px] justify-items-center'
        }`}
      >
        {/* Marca */}
        <header className={`flex flex-col items-center text-center gap-3 ${twoColumns ? 'lg:items-start lg:text-left lg:self-end' : ''}`}>
          <div className="relative">
            <div className="w-[52px] h-[52px] rounded-2xl bg-gradient-to-br from-[#141620] to-[#0a0c10] border border-emerald-500/30 flex items-center justify-center shadow-float shadow-emerald-950/40">
              <svg
                className="w-7 h-7 text-emerald-400 drop-shadow-[0_0_8px_rgba(16,185,129,0.5)]"
                fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.75}
                viewBox="0 0 24 24"
              >
                <path d="m8 3 4 4 4-4" />
                <rect width={20} height={15} x={2} y={7} rx={3} />
                <rect className="fill-emerald-950/40" width={12} height={9} x={4} y={10} rx={1.5} />
                <circle cx={18} cy={11.5} r={1} fill="currentColor" />
                <circle cx={18} cy={15.5} r={1} fill="currentColor" />
                <path className="stroke-emerald-300/70" d="M6 13h8" strokeLinecap="round" strokeWidth={1.2} />
              </svg>
            </div>
            <span className="absolute -top-1 -right-1 flex h-3 w-3">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
              <span className="relative inline-flex rounded-full h-3 w-3 bg-emerald-500 border-2 border-surface-base" />
            </span>
          </div>
          <h1 className={`text-hero font-extrabold tracking-tight text-white leading-tight ${twoColumns ? 'lg:text-[2.5rem] lg:leading-[1.08]' : ''}`}>
            Telinha{' '}
            <span className="text-transparent bg-clip-text bg-gradient-to-r from-primary via-secondary to-tertiary">
              do Botecão
            </span>
          </h1>
          <p className="text-subtle text-callout font-medium max-w-md">
            Compartilhe sua tela sem travar, sem conta, sem custo.
          </p>
          <OnlineNow stats={onlineNow} />
        </header>

        <section className={`w-full max-w-[560px] mx-auto ${twoColumns ? 'lg:col-start-2 lg:row-start-1 lg:row-span-2' : ''} bg-surface-card/90 backdrop-blur-md border border-surface-border rounded-2xl p-6 sm:p-7 shadow-card-glow flex flex-col gap-5`}>
          {/* Apelido: chip quando já está salvo, campo na primeira visita ou ao trocar */}
          {editingNickname ? (
            <div className="space-y-2">
              <label htmlFor="home-nickname" className={LABEL}>
                {savedNickname ? 'Seu apelido' : 'Como te chamam?'}
              </label>
              <input
                id="home-nickname"
                type="text"
                value={nickname}
                onChange={(e) => { setNickname(e.target.value); if (fieldError?.field === 'nickname') setFieldError(null); }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && nickname.trim()) {
                    e.preventDefault();
                    confirmNickname();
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
                <p id="home-nickname-error" role="alert" className="text-label text-red-300 pt-1">
                  {fieldError.message}
                </p>
              ) : (
                <p id="home-nickname-hint" className="text-caption text-subtle pt-1">
                  {savedNickname ? 'Enter para confirmar.' : 'Só na primeira vez. Depois a gente lembra.'}
                </p>
              )}
            </div>
          ) : (
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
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
                onClick={() => setEditingNickname(true)}
                className="shrink-0 h-8 px-3 rounded-lg border border-overlay/10 text-caption font-semibold text-on-surface-variant hover:text-on-surface hover:border-overlay/20 cursor-pointer transition-colors"
              >
                Trocar apelido
              </button>
            </div>
          )}

          {/* Erro geral (senha já tem o seu aviso, junto do campo) */}
          {error && !needsPassword && (
            <div
              role="alert"
              aria-live="polite"
              className="p-3 bg-red-900/30 border border-red-700/50 rounded-xl text-red-300 text-body"
            >
              {error}
            </div>
          )}

          {/* ── Entrar: código ou link, Enter entra ── */}
          <form onSubmit={handleJoin} noValidate className="space-y-2">
            <label htmlFor="join-code" className={LABEL}>
              Entrar numa sala
            </label>
            <div className="flex gap-2.5">
              <input
                id="join-code"
                ref={codeInputRef}
                type="text"
                inputMode="text"
                autoComplete="off"
                spellCheck={false}
                value={formatCode(code)}
                onChange={(e) => { setCode(codeFromTyping(e.target.value)); if (fieldError?.field === 'code') setFieldError(null); }}
                onPaste={(e) => {
                  const pasted = codeFromPastedText(e.clipboardData.getData('text'));
                  if (!pasted) return;
                  e.preventDefault();
                  setCode(pasted);
                  if (fieldError?.field === 'code') setFieldError(null);
                }}
                placeholder="Código ou link da sala"
                required
                autoFocus={!editingNickname}
                aria-describedby={fieldError?.field === 'code' ? 'join-code-error' : 'join-code-hint'}
                aria-invalid={fieldError?.field === 'code' ? true : undefined}
                className={`${INPUT} flex-1 min-w-0 ${fieldError?.field === 'code' ? 'border-red-400 focus:border-red-400 focus:ring-red-500/20' : 'border-overlay/10 focus:border-amber-400 focus:ring-amber-400/20'} text-amber-400 font-mono font-bold tracking-wider uppercase placeholder:normal-case placeholder:font-sans placeholder:font-normal placeholder:tracking-normal`}
              />
              <button
                type="submit"
                disabled={connecting}
                className="shrink-0 w-28 h-12 bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-400 hover:to-amber-500 disabled:from-slate-700 disabled:to-slate-700 disabled:text-slate-500 text-slate-950 font-bold rounded-xl transition duration-fast active:scale-[0.99] cursor-pointer disabled:cursor-not-allowed"
              >
                {connecting && pendingAction === 'join' ? 'Entrando...' : 'Entrar'}
              </button>
            </div>
            {fieldError?.field === 'code' ? (
              <p id="join-code-error" role="alert" className="text-label text-red-300 pt-1">
                {fieldError.message}
              </p>
            ) : (
              <p id="join-code-hint" className="text-caption text-subtle pt-1">
                Colou um link? A gente tira o código dele.
              </p>
            )}

            {/* Senha só aparece quando a sala pede */}
            {needsPassword && (
              <div className="mt-2 p-3.5 rounded-xl bg-amber-500/[0.06] border border-amber-500/25 space-y-2.5 animate-fade-in">
                <p role="alert" className="flex items-center gap-2 text-body text-amber-200">
                  <Icon name="lock" size={14} />
                  {joinPasswordTried ? 'Senha incorreta. Tente de novo.' : 'Essa sala tem senha. Digite para entrar.'}
                </p>
                <label htmlFor="join-password" className="sr-only">Senha da sala</label>
                <input
                  id="join-password"
                  ref={passwordInputRef}
                  type="password"
                  value={joinPassword}
                  onChange={(e) => setJoinPassword(e.target.value)}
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
          <form onSubmit={handleCreate} noValidate className="flex flex-col gap-2.5">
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
                  onChange={(e) => setCreatePassword(e.target.value)}
                  placeholder="Quem entrar vai precisar dela"
                  className={`${INPUT} border-overlay/10 focus:border-primary-container focus:ring-primary-container/20`}
                />
              </div>
            )}
            <button
              type="submit"
              disabled={connecting}
              className="w-full h-12 bg-gradient-to-r from-primary-container to-primary-container hover:from-primary-container-hover hover:to-primary-container-hover disabled:from-slate-700 disabled:to-slate-700 disabled:text-slate-500 text-slate-950 font-bold px-5 rounded-xl shadow-glow transition duration-fast active:scale-[0.99] flex items-center justify-center gap-2 group cursor-pointer disabled:cursor-not-allowed disabled:shadow-none"
            >
              <span>{connecting && pendingAction === 'create' ? 'Criando...' : createWithPassword ? 'Criar sala com senha' : 'Criar sala nova'}</span>
              {!(connecting && pendingAction === 'create') && (
                <svg className="w-4 h-4 stroke-[2.5] transition-transform duration-fast group-hover:translate-x-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M13.5 4.5 21 12m0 0-7.5 7.5M21 12H3" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              )}
            </button>
            <button
              type="button"
              onClick={() => {
                setCreateWithPassword((v) => !v);
                setCreatePassword('');
              }}
              className="self-center inline-flex items-center gap-1.5 px-2 py-1 rounded-md text-caption font-medium text-subtle hover:text-on-surface cursor-pointer transition-colors"
            >
              <Icon name={createWithPassword ? 'close' : 'lock'} size={13} />
              {createWithPassword ? 'Criar sem senha' : 'Criar com senha'}
            </button>
          </form>
        </section>

        {/* Motivos + app desktop: só no site */}
        {twoColumns && (
          <div className="flex flex-col items-center lg:items-start gap-6 lg:self-start">
            <ul className="flex flex-col gap-3 w-full max-w-sm">
              {HOME_POINTS.map((point) => (
                <li key={point.title} className="flex items-start gap-3">
                  <Icon name="check" size={16} className="mt-0.5 shrink-0 text-primary" />
                  <span className="flex flex-col gap-0.5">
                    <span className="text-callout font-semibold text-on-surface">{point.title}</span>
                    <span className="text-body text-subtle">{point.body}</span>
                  </span>
                </li>
              ))}
            </ul>
            {!desktopApp && (
              <div className="flex flex-col items-center lg:items-start gap-2">
                <button
                  type="button"
                  onClick={() => setDownloadModalOpen(true)}
                  className="inline-flex items-center gap-2 h-10 px-4 rounded-xl border border-primary-container/35 text-body font-semibold text-primary hover:border-primary/70 hover:bg-primary-container/[0.06] transition-colors cursor-pointer"
                >
                  <Icon name="download" size={15} />
                  Baixar app para Windows
                </button>
                <p className="text-caption text-subtle">Portátil, sem instalador.</p>
              </div>
            )}
          </div>
        )}
      </main>

      {downloadModalOpen && <DesktopDownloadModal onClose={() => setDownloadModalOpen(false)} />}

      {/* Rodapé: uma linha */}
      <footer className="relative z-10 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 py-4 text-label text-subtle">
        <span>Grátis e P2P, sem servidor de vídeo</span>
        <span aria-hidden="true" className="text-slate-700">·</span>
        <a
          href="https://github.com/cleberrandreazza/telinha-do-botecao"
          target="_blank"
          rel="noopener noreferrer"
          className="transition-colors duration-fast hover:text-primary"
        >
          Código aberto no GitHub
        </a>
        <span aria-hidden="true" className="text-slate-700">·</span>
        <a
          href={DISCORD_BOT_INVITE_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="transition-colors duration-fast hover:text-primary"
        >
          Adicionar o bot ao Discord
        </a>
      </footer>
    </div>
  );
}
