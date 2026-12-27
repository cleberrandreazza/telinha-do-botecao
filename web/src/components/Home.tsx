import { useEffect, useRef, useState } from 'react';
import type { FormEvent, MouseEvent } from 'react';
import { cleanCode, isTauriDesktop } from '../lib/utils';
import { loadProfile, saveProfile } from '../lib/profile';
import { useDiscordProfile } from '../hooks/useDiscordProfile';
import { codeFromPastedText } from '../lib/roomLink';
import { DesktopDownloadModal } from './DesktopAppPrompt';
import { currentDeviceCanRunDesktopApp } from '../lib/devicePlatform';
import { disconnectDiscord, startDiscordLogin } from '../lib/discordAccount';
import {
  browserHomeStorage,
  forgetWebEntry,
  initialHomeEntry,
  readRememberedWebEntry,
  rememberWebEntry,
  type HomeEntry,
} from '../lib/homeEntry';
import type { DiscordSyncResult } from '../lib/discordFollow';
import DesktopRoomCard from './home/DesktopRoomCard';
import HomeRoomCard, { type FieldError, type HomeRoomCardProps } from './home/HomeRoomCard';
import HomeScene from './home/HomeScene';
import DesktopHomeHeader from './home/DesktopHomeHeader';
import HomeTopLinks, { BrandLinks } from './home/HomeTopLinks';
import HomeCounter from './home/HomeCounter';
import HomeFeatures from './home/HomeFeatures';
import HomeDiscordGuide from './home/HomeDiscordGuide';

interface HomeProps {
  onCreateRoom: (nickname: string, password?: string) => void;
  onJoinRoom: (code: string, nickname: string, password?: string) => void;
  /** Só no app: entra na sala do canal de voz em que a pessoa está no Discord. */
  onSyncDiscord?: () => Promise<DiscordSyncResult>;
  /** Sala que acabou de recusar uma entrada por link sem senha: o campo de senha aparece para ela. */
  passwordCode?: string;
  error: string | null;
  connecting: boolean;
  /** Código vindo de um link, já preenchido em Entrar. */
  initialCode?: string;
  /** Null enquanto o servidor não confirmou a contagem. */
  onlineNow?: { total: number; web: number; desktop: number } | null;
}

/** O servidor recusa a entrada por senha com "Senha incorreta." */
function isPasswordError(message: string): boolean {
  return /senha/i.test(message);
}

/** Digitando: só letras e números, no máximo 6. Um link inteiro digitado vira código quando possível. */
function codeFromTyping(raw: string): string {
  if (/[/:.]/.test(raw)) return codeFromPastedText(raw) ?? cleanCode(raw.replace(/[^A-Za-z0-9]/g, ''));
  return cleanCode(raw.replace(/[^A-Za-z0-9-\s]/g, ''));
}

function Title() {
  return (
    <h1 className="font-sans font-extrabold tracking-[-0.035em] text-on-surface text-[56px] leading-[1.04] min-[761px]:max-[1080px]:text-[46px] max-[760px]:text-center max-[760px]:text-[38px]">
      Telinha{' '}
      <span className="block w-max bg-gradient-to-r from-primary via-secondary to-tertiary bg-clip-text pb-[0.12em] text-transparent max-[760px]:mx-auto">
        do Botecão
      </span>
    </h1>
  );
}

export default function Home({ onCreateRoom, onJoinRoom, onSyncDiscord, passwordCode, error, connecting, initialCode = '', onlineNow = null }: HomeProps) {
  /** Conta conectada: o nome e a foto dela valem no lugar do apelido local. */
  const discordProfile = useDiscordProfile();
  const desktopApp = isTauriDesktop();
  /** Botão de baixar e "Voltar para o app" só fazem sentido no site, em PC com Windows. */
  const canRunApp = currentDeviceCanRunDesktopApp();

  const [mode, setMode] = useState<HomeEntry>(() =>
    initialHomeEntry({
      canRunDesktopApp: canRunApp,
      hasInvite: Boolean(initialCode),
      remembered: readRememberedWebEntry(browserHomeStorage()),
    }),
  );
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
  /** Erro da tentativa anterior some quando o usuário muda algo (código, modo de criar) e volta a valer no próximo envio. */
  const [errorHidden, setErrorHidden] = useState(false);
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [downloadModalOpen, setDownloadModalOpen] = useState(false);
  const [pendingAction, setPendingAction] = useState<'create' | 'join' | null>(null);
  const [discordBusy, setDiscordBusy] = useState(false);
  const [discordError, setDiscordError] = useState<string | null>(null);
  /** App: o navegador abriu para autorizar e a conta ainda não chegou. */
  const [discordWaiting, setDiscordWaiting] = useState(false);
  const codeInputRef = useRef<HTMLInputElement>(null);
  const passwordInputRef = useRef<HTMLInputElement>(null);

  /** Código da última tentativa: trocar o código esconde o pedido de senha da sala anterior. */
  const [lastJoinCode, setLastJoinCode] = useState('');
  const needsPassword = Boolean(error && isPasswordError(error) && (lastJoinCode === code || (Boolean(passwordCode) && cleanCode(code) === passwordCode)));

  // Convite, pedido de senha ou erro que chega depois da montagem: a tela vai para o cartão (sem esconder nada).
  useEffect(() => {
    if (initialCode || passwordCode || error) setMode('web');
  }, [initialCode, passwordCode, error]);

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

  // Sala pediu senha: o foco vai direto para o campo que acabou de aparecer (depois que o cartão montou).
  useEffect(() => {
    if (needsPassword) passwordInputRef.current?.focus();
  }, [needsPassword, mode]);

  useEffect(() => {
    if (!connecting) setPendingAction(null);
  }, [connecting]);

  // ── Escolha do modo ──
  const chooseWeb = () => {
    rememberWebEntry(browserHomeStorage());
    setMode('web');
  };
  const chooseApp = () => {
    forgetWebEntry(browserHomeStorage());
    setMode('app');
  };

  // ── Discord no cartão ──
  useEffect(() => {
    if (discordProfile) setDiscordWaiting(false);
  }, [discordProfile]);

  const connectDiscord = async () => {
    setDiscordBusy(true);
    setDiscordError(null);
    try {
      await startDiscordLogin();
      if (desktopApp) setDiscordWaiting(true);
    } catch {
      setDiscordError('Não consegui abrir o navegador para entrar no Discord.');
    } finally {
      setDiscordBusy(false);
    }
  };
  const disconnect = async () => {
    setDiscordBusy(true);
    try {
      await disconnectDiscord();
    } finally {
      setDiscordBusy(false);
    }
  };

  /** Atalho do Discord: rola até a seção sem mudar a URL (o app usa a URL para salas). */
  const jumpToDiscord = (e: MouseEvent<HTMLAnchorElement>) => {
    e.preventDefault();
    const reduce = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    document.getElementById('discord')?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
  };

  // ── Apelido ──
  /** Valida o apelido; se faltar, reabre o campo com o erro. */
  const takeNickname = (): string | null => {
    if (discordProfile) return discordProfile.username;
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
  const handleCreate = (e: FormEvent) => {
    e.preventDefault();
    const nick = takeNickname();
    if (!nick) return;
    setFieldError(null);
    setErrorHidden(false);
    setEditingNickname(false);
    setPendingAction('create');
    onCreateRoom(nick, (createWithPassword && createPassword) || undefined);
  };

  // ── Entrar numa sala ──
  const handleJoin = (e: FormEvent) => {
    e.preventDefault();
    const nick = takeNickname();
    if (!nick) return;
    if (code.trim().length < 6) {
      setFieldError({ field: 'code', message: 'O código tem 6 letras, como ABC-DEF.' });
      codeInputRef.current?.focus();
      return;
    }
    setFieldError(null);
    setErrorHidden(false);
    setEditingNickname(false);
    setPendingAction('join');
    setJoinPasswordTried(Boolean(joinPassword));
    setLastJoinCode(code);
    onJoinRoom(cleanCode(code), nick, joinPassword || undefined);
  };

  const changeCode = (raw: string) => {
    setCode(codeFromTyping(raw));
    setErrorHidden(true);
    if (fieldError?.field === 'code') setFieldError(null);
  };

  const pasteCode = (pasted: string) => {
    setCode(pasted);
    setErrorHidden(true);
    if (fieldError?.field === 'code') setFieldError(null);
  };

  const cardProps: HomeRoomCardProps = {
    discordProfile,
    discordBusy,
    discordError,
    onDiscordConnect: () => void connectDiscord(),
    onDiscordDisconnect: () => void disconnect(),
    nickname,
    savedNickname,
    editingNickname,
    avatarUrl,
    fieldError,
    onNicknameChange: (value) => {
      setNickname(value);
      if (fieldError?.field === 'nickname') setFieldError(null);
    },
    onNicknameConfirm: confirmNickname,
    onEditNickname: () => setEditingNickname(true),
    createWithPassword,
    createPassword,
    onToggleCreatePassword: () => {
      setCreateWithPassword((v) => !v);
      setCreatePassword('');
      setErrorHidden(true);
    },
    onCreatePasswordChange: setCreatePassword,
    onCreate: handleCreate,
    onJoin: handleJoin,
    connecting,
    pendingAction,
    code,
    onCodeChange: changeCode,
    onCodePaste: pasteCode,
    codeInputRef,
    joinPassword,
    onJoinPasswordChange: setJoinPassword,
    joinPasswordTried,
    needsPassword,
    passwordInputRef,
    bannerError: error && !needsPassword && !errorHidden ? error : null,
  };

  const downloadModal = downloadModalOpen ? <DesktopDownloadModal onClose={() => setDownloadModalOpen(false)} /> : null;

  // App desktop: layout próprio, uma coluna. Os controles da janela ficam no HoverTitlebar (App.tsx).
  if (desktopApp) {
    return (
      <div className="relative min-h-screen flex flex-col justify-between px-4 pb-3 pt-9 antialiased selection:bg-primary-container/30 selection:text-primary">
        <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-0 overflow-hidden">
          <div className="absolute -top-[15%] left-1/2 -translate-x-1/2 w-[700px] h-[350px] bg-primary-container/10 rounded-full blur-[110px]" />
        </div>
        <main className="relative z-10 w-full mx-auto my-auto grid gap-6 items-center max-w-[560px] justify-items-center">
          <DesktopHomeHeader onlineNow={onlineNow} />
          <DesktopRoomCard {...cardProps} discordWaiting={discordWaiting} onSyncDiscord={onSyncDiscord} />
        </main>
        <footer className="relative z-10 pt-1 text-subtle">
          <BrandLinks className="justify-center" />
        </footer>
      </div>
    );
  }

  return (
    <>
      <div className="flex min-h-screen flex-col overflow-x-clip bg-background bg-[radial-gradient(820px_460px_at_50%_-60px,rgb(var(--c-primary-container)/0.19),transparent_72%)] bg-no-repeat font-body text-on-surface antialiased">
        <HomeTopLinks onlineNow={onlineNow} onDiscordJump={jumpToDiscord} />
        <main className="mx-auto flex w-full max-w-[1240px] flex-1 flex-col px-4 pb-8 pt-2 min-[761px]:grid min-[761px]:grid-cols-[500px_minmax(0,1fr)] min-[761px]:items-center min-[761px]:gap-10 min-[761px]:px-8 min-[761px]:pb-0 min-[761px]:pt-0 min-[761px]:max-[1080px]:grid-cols-[420px_minmax(0,1fr)] min-[761px]:max-[1080px]:gap-5">
          <div className="flex flex-col justify-center max-[760px]:contents min-[761px]:min-h-[500px] min-[761px]:self-center min-[761px]:pb-6">
            <Title />
            <p className={`${mode === 'web' ? 'min-[761px]:hidden' : ''} mb-[30px] mt-3 max-w-[40ch] text-lg leading-[27px] text-subtle text-balance max-[760px]:order-1 max-[760px]:mx-auto max-[760px]:mb-0 max-[760px]:mt-2 max-[760px]:text-center max-[760px]:text-base max-[760px]:leading-[23px]`}>
              Faça lives, assista a filmes e converse com os amigos na mesma sala.
            </p>

            {mode === 'app' ? (
              <div className="flex w-full flex-col items-start max-[760px]:order-[3]">
                <button
                  type="button"
                  onClick={() => setDownloadModalOpen(true)}
                  className="flex h-[72px] w-full max-w-[400px] items-center justify-center gap-2.5 rounded-[18px] bg-primary-container px-8 text-[21px] font-bold text-on-primary shadow-[0_5px_0_#07724f] hover:bg-primary-container-hover active:translate-y-1 active:shadow-[0_1px_0_#07724f]"
                >
                  <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M12 3v12m-5-5 5 5 5-5M4 20h16" />
                  </svg>
                  Baixar para Windows
                </button>
                <p className="mt-4 text-sm text-subtle">Grátis, sem cadastro e sem instalador.</p>
                <button
                  type="button"
                  onClick={chooseWeb}
                  className="-ml-2.5 mt-[22px] min-h-11 p-2.5 font-medium text-on-surface underline decoration-line-strong underline-offset-[5px] hover:decoration-primary"
                >
                  Agora não, usar no navegador
                </button>
              </div>
            ) : (
              <div className="flex w-full flex-col items-start max-[760px]:order-[3]">
                {canRunApp && (
                  <button type="button" onClick={chooseApp} className="-ml-0.5 flex min-h-11 items-center gap-2 pr-2 text-sm text-subtle hover:text-on-surface">
                    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="m14 6-6 6 6 6" />
                    </svg>
                    Voltar para o app
                  </button>
                )}
                <HomeRoomCard {...cardProps} />
              </div>
            )}
          </div>

          <HomeScene mode={mode} />
        </main>

        <HomeCounter />
      </div>

      <HomeFeatures />
      <HomeDiscordGuide />
      <footer className="border-t border-line-soft px-4 py-6 text-center text-sm text-subtle">
        <a href="/sobre/" className="inline-flex min-h-11 items-center underline decoration-line-strong underline-offset-4 hover:text-on-surface">
          Como funciona e perguntas frequentes
        </a>
      </footer>
      {downloadModal}
    </>
  );
}
