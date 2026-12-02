import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import type { ChatMessage, ChatOutgoing } from '../lib/types';
import { CHAT_MAX_LENGTH, formatChatTime, isOwnMessage } from '../lib/chat';
import { prepareChatImageForChat, readChatGifFile } from '../lib/chatImage';
import ChatGifPicker from './ChatGifPicker';
import BroadcasterSelfPip, { type NativePipFrame } from './BroadcasterSelfPip';
import type { StreamPreviewSnapshot } from '../lib/types';
import { CHAT_FILE_MAX_BYTES, generateChatFileId } from '../lib/chatFileProtocol';
import ChatMessageBody from './ChatMessageBody';
import { colorFromString } from '../lib/profile';
import AvatarFace from './AvatarFace';
import { DesktopDownloadCapsule, DesktopViewerHint } from './DesktopAppPrompt';
import DiscordAdminNotice from './DiscordAdminNotice';
import RoomCodeCopyButton from './RoomCodeCopyButton';

/**
 * Intervalo mínimo entre dois envios. O servidor descarta silenciosamente
 * mensagens enviadas com menos de 500 ms de intervalo (e a janela desliza),
 * então o cliente trava o envio pelo mesmo tempo — sem isso a mensagem
 * simplesmente desapareceria.
 */
function PersonMark({ nickname, avatarUrl, self = false, large = false, initialsClassName, initialsStyle }: {
  nickname: string;
  avatarUrl?: string;
  self?: boolean;
  large?: boolean;
  initialsClassName: string;
  initialsStyle?: CSSProperties;
}) {
  const box = large ? 'w-7 h-7 rounded-full' : 'w-5 h-5 rounded-md';
  return (
    <span title={nickname}>
      <AvatarFace
        nickname={nickname}
        avatarUrl={avatarUrl}
        className={`${box} shrink-0 ${self ? 'ring-1 ring-primary/70' : ''}`}
        initialsClassName={`font-semibold ${initialsClassName}`}
        initialsStyle={initialsStyle}
      />
    </span>
  );
}

const SEND_COOLDOWN_MS = 500;

/** Distância do fim (px) a partir da qual o auto-scroll deixa de rolar sozinho. */
const NEAR_BOTTOM_PX = 80;

interface ChatPanelProps {
  messages: ChatMessage[];
  myPeerId: string;
  /** Identificador estável do cliente: sobrevive ao F5. */
  myClientId?: string;
  /** Meu apelido — fallback quando a mensagem não tem clientId. */
  myNickname?: string;
  onSend: (payload: ChatOutgoing) => void;
  onDownloadFile?: (message: ChatMessage) => void;
  open: boolean;
  onClose: () => void;
  /** Reenvia uma mensagem que ficou sem o eco do servidor. */
  onRetry?: (message: ChatMessage) => void;
  /** Código da sala, copiável no topo do chat. */
  roomCode: string;
  hideRoomCode?: boolean;
  onLeaveRoom: () => void;
  /** A pessoa já está transmitindo. */
  isSharing?: boolean;
  /** Dá para começar a transmitir agora. */
  canShare?: boolean;
  /** Aviso quando o compartilhamento está bloqueado. */
  shareTitle?: string;
  onStartSharing?: () => void;
  onStopSharing?: () => void;
  /** Link do .exe na cápsula da sala. O app desktop deixa isto falso. */
  showDesktopCta?: boolean;
  /** Aviso para quem assiste uma sala cheia só de navegadores. */
  showDesktopStabilityHint?: boolean;
  onDismissDesktopHint?: () => void;
  /** Oculta código e botão no Rich Presence. */
  hideDiscordActivity?: boolean;
  onHideDiscordActivity?: (hidden: boolean) => void;
  /** Transmissão nativa (beta). Só o app desktop passa o callback. */
  nativeStream?: boolean;
  onNativeStream?: (enabled: boolean) => void;
  /** Discord elevado: oferece reiniciar o app pelo UAC. */
  discordAdminRestart?: boolean;
  /** Coluna fixa no layout da sala (desktop). */
  column?: boolean;
  /** Coluna recolhida (faixa estreita). */
  collapsed?: boolean;
  onCollapsedChange?: (collapsed: boolean) => void;
  /** Controles principais ficam no dock inferior. */
  dockChrome?: boolean;
  chatUnread?: number;
  broadcasterPip?: {
    open: boolean;
    onClose: () => void;
    localStream: MediaStream | null;
    nativeFrame: NativePipFrame | null;
    nativeMode: boolean;
    fallbackFrame?: StreamPreviewSnapshot | null;
  };
}

/** Acima de 80% do limite o contador de caracteres aparece. */
const COUNTER_THRESHOLD = Math.floor(CHAT_MAX_LENGTH * 0.8);

/**
 * Chat da sala: painel fixo com a identidade da sidebar (dark, emerald,
 * vidro fosco). No desktop fica ao lado da área principal; abaixo de `lg`
 * vira overlay de tela cheia.
 */
export default function ChatPanel({
  messages,
  myPeerId,
  myClientId,
  myNickname,
  onSend,
  onDownloadFile,
  open,
  onClose,
  onRetry,
  roomCode,
  hideRoomCode = false,
  onLeaveRoom,
  isSharing = false,
  canShare = true,
  shareTitle,
  onStartSharing,
  onStopSharing,
  showDesktopCta = false,
  showDesktopStabilityHint = false,
  onDismissDesktopHint,
  hideDiscordActivity = false,
  onHideDiscordActivity,
  nativeStream = false,
  onNativeStream,
  discordAdminRestart = false,
  column = false,
  collapsed = false,
  onCollapsedChange,
  dockChrome = false,
  chatUnread = 0,
  broadcasterPip,
}: ChatPanelProps) {
  const [draft, setDraft] = useState('');
  const [cooldown, setCooldown] = useState(false);
  const [attachBusy, setAttachBusy] = useState(false);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const gifInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const attachMenuRef = useRef<HTMLDivElement>(null);
  const messageInputRef = useRef<HTMLTextAreaElement>(null);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [gifPickerOpen, setGifPickerOpen] = useState(false);
  /** true quando a lista já estava colada no fim antes da mensagem nova. */
  const atBottomRef = useRef(true);
  const [showNewMessages, setShowNewMessages] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const cooldownTimerRef = useRef<number | null>(null);

  // Rola até o fim só se o usuário já estava perto do fim; caso contrário
  // deixa a lista parada e mostra o botão "Novas mensagens ↓".
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    if (atBottomRef.current) {
      list.scrollTop = list.scrollHeight;
      setShowNewMessages(false);
    } else {
      setShowNewMessages(true);
    }
  }, [messages]);

  // Mensagem pendente é descartada ao fechar o painel
  useEffect(() => {
    if (!open) {
      setDraft('');
      setAttachMenuOpen(false);
      setGifPickerOpen(false);
    }
  }, [open]);

  useEffect(() => {
    if (!attachMenuOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!attachMenuRef.current?.contains(event.target as Node)) {
        setAttachMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [attachMenuOpen]);

  const syncMessageInputHeight = useCallback(() => {
    const el = messageInputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const cap = 128;
    el.style.height = `${Math.min(el.scrollHeight, cap)}px`;
  }, []);

  const onDraftChange = useCallback((value: string) => {
    setDraft(value);
    requestAnimationFrame(syncMessageInputHeight);
  }, [syncMessageInputHeight]);

  useEffect(() => {
    syncMessageInputHeight();
  }, [draft, syncMessageInputHeight]);

  // Limpa o timer do bloqueio de envio ao desmontar
  useEffect(() => {
    return () => {
      if (cooldownTimerRef.current !== null) window.clearTimeout(cooldownTimerRef.current);
    };
  }, []);

  const handleScroll = useCallback(() => {
    const list = listRef.current;
    if (!list) return;
    const distance = list.scrollHeight - list.scrollTop - list.clientHeight;
    const nearBottom = distance <= NEAR_BOTTOM_PX;
    atBottomRef.current = nearBottom;
    if (nearBottom) setShowNewMessages(false);
  }, []);

  const scrollToBottom = useCallback(() => {
    const list = listRef.current;
    if (!list) return;
    list.scrollTop = list.scrollHeight;
    atBottomRef.current = true;
    setShowNewMessages(false);
  }, []);

  const startCooldown = useCallback(() => {
    setCooldown(true);
    if (cooldownTimerRef.current !== null) window.clearTimeout(cooldownTimerRef.current);
    cooldownTimerRef.current = window.setTimeout(() => {
      cooldownTimerRef.current = null;
      setCooldown(false);
    }, SEND_COOLDOWN_MS);
  }, []);

  const sendCompressedImage = useCallback(async (file: File) => {
    setAttachError(null);
    setAttachBusy(true);
    try {
      const compressed = await prepareChatImageForChat(file);
      const caption = draft.trim();
      onSend({ kind: 'image', text: caption, imageDataUrl: compressed.dataUrl });
      setDraft('');
      startCooldown();
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Não foi possível enviar a imagem';
      setAttachError(message);
    } finally {
      setAttachBusy(false);
    }
  }, [draft, onSend, startCooldown]);

  const sendGifFromUrl = useCallback(async (url: string) => {
    setAttachError(null);
    setAttachBusy(true);
    setGifPickerOpen(false);
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error('Não foi possível baixar o GIF');
      const blob = await res.blob();
      const compressed = await readChatGifFile(blob);
      const caption = draft.trim();
      onSend({ kind: 'image', text: caption, imageDataUrl: compressed.dataUrl });
      setDraft('');
      startCooldown();
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Não foi possível enviar o GIF';
      setAttachError(message);
    } finally {
      setAttachBusy(false);
    }
  }, [draft, onSend, startCooldown]);

  const sendFileAttachment = useCallback((file: File) => {
    setAttachError(null);
    if (file.size > CHAT_FILE_MAX_BYTES) {
      setAttachError('Arquivo acima de 50 MB');
      return;
    }
    const attachment = {
      fileId: generateChatFileId(),
      name: file.name || 'arquivo',
      size: file.size,
      mimeType: file.type || 'application/octet-stream',
    };
    const caption = draft.trim() || file.name;
    onSend({ kind: 'file', text: caption, attachment, file });
    setDraft('');
    startCooldown();
  }, [draft, onSend, startCooldown]);

  const onPaste = useCallback((event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = event.clipboardData?.items;
    if (!items) return;
    for (const item of items) {
      if (!item.type.startsWith('image/')) continue;
      const file = item.getAsFile();
      if (!file) continue;
      event.preventDefault();
      void sendCompressedImage(file);
      return;
    }
  }, [sendCompressedImage]);

  if (!open && !column) return null;

  if (column && collapsed) {
    return (
      <aside className="shrink-0 w-12 sm:w-14 h-full flex flex-col items-center border-l border-[#272a37] bg-[#111318]/95 backdrop-blur-xl min-h-0">
        <button
          type="button"
          onClick={() => onCollapsedChange?.(false)}
          className="relative mt-3 mx-auto w-9 h-9 rounded-lg flex items-center justify-center text-on-surface-variant hover:text-primary hover:bg-surface-container-high cursor-pointer"
          aria-label="Expandir chat"
          title="Expandir chat"
        >
          <span className="material-symbols-outlined text-[18px]">dock_to_left</span>
          {chatUnread > 0 && (
            <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 px-1 rounded-full bg-primary text-on-primary text-[9px] font-bold flex items-center justify-center">
              {chatUnread > 99 ? '99+' : chatUnread}
            </span>
          )}
        </button>
      </aside>
    );
  }

  const trimmed = draft.trim();
  const remaining = CHAT_MAX_LENGTH - draft.length;
  const showCounter = draft.length > COUNTER_THRESHOLD;

  const submit = () => {
    if (cooldown || attachBusy) return;
    if (!trimmed) return;
    onSend({ kind: 'text', text: draft });
    setDraft('');
    startCooldown();
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter envia · Shift+Enter quebra linha
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      submit();
    }
  };

  const asideClass = column
    ? 'relative shrink-0 w-[300px] sm:w-[320px] h-full border-l border-[#272a37] bg-[#111318]/95 backdrop-blur-xl flex flex-col min-h-0 overflow-hidden'
    : 'absolute inset-0 z-[55] lg:relative lg:inset-auto lg:z-auto lg:w-[320px] lg:shrink-0 lg:my-3 lg:mr-3 bg-[#111318]/95 backdrop-blur-2xl border border-[#272a37] rounded-2xl shadow-2xl flex flex-col min-h-0 overflow-hidden';

  return (
    <aside className={asideClass}>
      {/* ── Topo ── */}
      <div className="flex items-center justify-between px-3.5 py-3 border-b border-[#1f222e] shrink-0 gap-2 min-w-0">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <span className="material-symbols-outlined text-[18px] text-primary shrink-0">forum</span>
          <span className="font-label-md text-[11px] uppercase tracking-wider text-on-surface-variant truncate">
            CHAT DA SALA
          </span>
        </div>
        {column ? (
          <button
            type="button"
            onClick={() => onCollapsedChange?.(true)}
            className="w-8 h-8 rounded-lg flex items-center justify-center text-outline hover:text-on-surface hover:bg-surface-container-high transition-colors cursor-pointer shrink-0"
            title="Recolher chat"
            aria-label="Recolher chat"
          >
            <span className="material-symbols-outlined text-[18px]">dock_to_right</span>
          </button>
        ) : (
          <button
            onClick={onClose}
            className="w-7 h-7 rounded-lg flex items-center justify-center text-outline hover:text-on-surface hover:bg-surface-container-high transition-colors cursor-pointer shrink-0"
            title="Fechar o chat"
            aria-label="Fechar o chat"
          >
            <span className="material-symbols-outlined text-[18px]">close</span>
          </button>
        )}
      </div>
      {!dockChrome && discordAdminRestart && (
        <div className="px-3.5 py-2 border-b border-[#1f222e] shrink-0">
          <DiscordAdminNotice />
        </div>
      )}
      {!dockChrome && onNativeStream && (
        <div className="flex items-center justify-between gap-3 px-3.5 py-2 border-b border-[#1f222e] shrink-0">
          <span className="text-[11px] leading-snug text-on-surface-variant" title="Ligada, o seletor transmite pela captura deste app. Desligada, continua o modo atual.">Transmissão nativa (beta)</span>
          <button
            type="button"
            role="switch"
            aria-checked={nativeStream}
            aria-label="Transmissão nativa (beta)"
            onClick={() => onNativeStream(!nativeStream)}
            className={`shrink-0 w-9 h-5 rounded-full transition-colors relative cursor-pointer ${
              nativeStream ? 'bg-primary' : 'bg-surface-container-high border border-outline-variant/40'
            }`}
          >
            <span
              className={`absolute top-0.5 w-4 h-4 rounded-full transition-all ${
                nativeStream ? 'left-[18px] bg-on-primary' : 'left-0.5 bg-outline'
              }`}
            />
          </button>
        </div>
      )}
      {!dockChrome && onHideDiscordActivity && (
        <div className="flex items-center justify-between gap-3 px-3.5 py-2 border-b border-[#1f222e] shrink-0">
          <span className="text-[11px] leading-snug text-on-surface-variant">Ocultar atividade no Discord</span>
          <button
            type="button"
            role="switch"
            aria-checked={hideDiscordActivity}
            aria-label="Ocultar atividade no Discord"
            onClick={() => onHideDiscordActivity(!hideDiscordActivity)}
            className={`shrink-0 w-9 h-5 rounded-full transition-colors relative cursor-pointer ${
              hideDiscordActivity ? 'bg-primary' : 'bg-surface-container-high border border-outline-variant/40'
            }`}
          >
            <span
              className={`absolute top-0.5 w-4 h-4 rounded-full transition-all ${
                hideDiscordActivity ? 'left-[18px] bg-on-primary' : 'left-0.5 bg-outline'
              }`}
            />
          </button>
        </div>
      )}
      {!dockChrome && showDesktopCta && (
        <div className="px-3.5 py-2 border-b border-[#1f222e] shrink-0">
          <DesktopDownloadCapsule fullWidth />
        </div>
      )}
      {!dockChrome && showDesktopStabilityHint && (
        <div className="px-3.5 py-2 border-b border-[#1f222e] shrink-0">
          <DesktopViewerHint onDismiss={() => onDismissDesktopHint?.()} />
        </div>
      )}

      {!dockChrome && (onStartSharing || onStopSharing) && (
        <div className="px-3.5 py-2 border-b border-[#1f222e] shrink-0">
          <button
            type="button"
            onClick={isSharing ? onStopSharing : onStartSharing}
            disabled={!isSharing && !canShare}
            title={!isSharing ? shareTitle : undefined}
            className={`w-full px-3 py-2 rounded-xl font-semibold shadow-lg transition-all flex items-center justify-center gap-2 cursor-pointer active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed disabled:active:scale-100 ${
              isSharing
                ? 'bg-error-container/30 hover:bg-error-container/50 text-error border border-error/30'
                : 'bg-primary-container hover:bg-secondary-container text-on-primary-container shadow-primary-container/20'
            }`}
          >
            <span className="material-symbols-outlined text-[19px]">{isSharing ? 'stop_screen_share' : 'screen_share'}</span>
            <span className="font-label-lg text-[13px]">{isSharing ? 'Cancelar transmissão' : 'Compartilhar Tela'}</span>
          </button>
        </div>
      )}

      {!column && !hideRoomCode && (
        <div className="px-3.5 py-2 border-b border-[#1f222e] shrink-0">
          <RoomCodeCopyButton roomCode={roomCode} />
        </div>
      )}

      {/* ── Mensagens ── */}
      <div
        ref={listRef}
        onScroll={handleScroll}
        role="log"
        aria-live="polite"
        aria-relevant="additions"
        aria-label="Mensagens da sala"
        tabIndex={0}
        className="flex-1 min-h-0 overflow-y-auto px-3 py-3 flex flex-col gap-2.5 focus:outline-none focus-visible:border-primary/40"
      >
        {messages.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center text-center gap-1.5 py-8 select-none">
            <span className="material-symbols-outlined text-[34px] text-outline/40">chat_bubble</span>
            <span className="text-[13px] font-medium text-on-surface-variant">Nenhuma mensagem ainda</span>
            <span className="text-[11px] text-outline">Manda a primeira!</span>
          </div>
        ) : (
          messages.map((message) => {
            // A identidade vem do clientId (sobrevive ao F5); o peerId e o
            // apelido são os fallbacks para mensagens sem clientId.
            const isMine = isOwnMessage(message, {
              clientId: myClientId,
              peerId: myPeerId,
              nickname: myNickname,
            });
            const nickname = message.nickname || 'Anônimo';
            const color = colorFromString(nickname);
            if (message.notice === 'join' || message.notice === 'leave') {
              return (
                <p key={message.id} className="py-1 text-center text-[11px] leading-snug text-outline">
                  {message.text}
                </p>
              );
            }
            return (
              <div
                key={message.id}
                className={`flex w-full gap-2 items-start ${
                  isMine ? 'justify-end' : 'justify-start'
                } ${message.failed ? 'opacity-60' : ''}`}
              >
                {!isMine ? (
                  <PersonMark
                    nickname={nickname}
                    avatarUrl={message.avatarUrl}
                    large
                    initialsClassName="font-label-md"
                    initialsStyle={{
                      backgroundColor: `${color}33`,
                      color,
                    }}
                  />
                ) : null}
                <div className="min-w-0 max-w-[82%]">
                  <div
                    className={`rounded-xl px-2.5 py-2 border ${
                      isMine
                        ? 'bg-primary/[0.07] border-primary/25'
                        : 'bg-surface-container/50 border-[#1f222e]'
                    }`}
                  >
                    <div className={`flex items-center gap-2 mb-0.5 ${isMine ? 'justify-end' : ''}`}>
                      {isMine ? (
                        <>
                          {message.pending && (
                            <span
                              className="material-symbols-outlined text-[12px] text-outline shrink-0"
                              title="Enviando…"
                              aria-label="Enviando"
                            >
                              schedule
                            </span>
                          )}
                          <span className="text-[10px] font-label-mono text-outline shrink-0">
                            {formatChatTime(message.ts)}
                          </span>
                          <span className="text-[12px] font-semibold truncate text-primary">
                            {nickname}
                          </span>
                        </>
                      ) : (
                        <>
                          <span className="text-[12px] font-semibold truncate text-on-surface">
                            {nickname}
                          </span>
                          <span className="text-[10px] font-label-mono text-outline shrink-0">
                            {formatChatTime(message.ts)}
                          </span>
                          {message.pending && (
                            <span
                              className="material-symbols-outlined text-[12px] text-outline shrink-0"
                              title="Enviando…"
                              aria-label="Enviando"
                            >
                              schedule
                            </span>
                          )}
                        </>
                      )}
                    </div>
                    <ChatMessageBody
                      message={message}
                      onOpenImage={setLightboxSrc}
                      onDownloadFile={onDownloadFile}
                      className={isMine ? 'text-left' : ''}
                    />
                  </div>

                  {/* Mensagem sem eco do servidor: dá para tentar de novo */}
                  {message.failed && onRetry && (
                    <button
                      onClick={() => onRetry(message)}
                      className="mt-1 text-[11px] text-error hover:underline cursor-pointer"
                    >
                      Tentar de novo
                    </button>
                  )}
                </div>
                {isMine ? (
                  <PersonMark
                    nickname={nickname}
                    avatarUrl={message.avatarUrl}
                    large
                    self
                    initialsClassName="font-label-md"
                    initialsStyle={{
                      backgroundColor: `${color}33`,
                      color,
                    }}
                  />
                ) : null}
              </div>
            );
          })
        )}
      </div>

      {/* Botão de "novas mensagens" (aparece quando a lista não está no fim) */}
      {showNewMessages && messages.length > 0 && (
        <button
          onClick={scrollToBottom}
          className="absolute bottom-[136px] right-4 rounded-full bg-primary text-on-primary text-[11px] px-3 py-1.5 shadow-glow z-10 cursor-pointer"
        >
          Novas mensagens ↓
        </button>
      )}

      {/* ── Rodapé: prévia + campo + envio ── */}
      <div className="border-t border-[#1f222e] p-3 shrink-0">
        {broadcasterPip?.open ? (
          <BroadcasterSelfPip
            embedded
            open
            onClose={broadcasterPip.onClose}
            localStream={broadcasterPip.localStream}
            nativeFrame={broadcasterPip.nativeFrame}
            nativeMode={broadcasterPip.nativeMode}
            fallbackFrame={broadcasterPip.fallbackFrame}
          />
        ) : null}
        <div className="relative flex min-w-0">
          <input
            ref={imageInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file) void sendCompressedImage(file);
            }}
          />
          <input
            ref={gifInputRef}
            type="file"
            accept="image/gif,.gif"
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file) void sendCompressedImage(file);
            }}
          />
          <input
            ref={fileInputRef}
            type="file"
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file) sendFileAttachment(file);
            }}
          />
          <div className="relative flex flex-1 min-w-0 min-h-[44px] items-center gap-3 px-3.5 py-2.5 rounded-xl border border-[#1f222e] bg-surface-container/70 focus-within:border-primary/50 transition-colors">
            {gifPickerOpen ? (
              <ChatGifPicker
                busy={attachBusy || cooldown}
                onClose={() => setGifPickerOpen(false)}
                onPickUrl={(url) => void sendGifFromUrl(url)}
                onPickFile={() => {
                  setGifPickerOpen(false);
                  gifInputRef.current?.click();
                }}
              />
            ) : null}
            <div ref={attachMenuRef} className="relative flex shrink-0">
              {attachMenuOpen ? (
                <div
                  className="absolute left-0 bottom-full mb-2 w-[min(100vw-2rem,15rem)] rounded-2xl border border-[#272a37] bg-[#18191c] shadow-2xl py-2 z-50"
                  role="menu"
                  aria-label="Anexos"
                >
                  <button
                    type="button"
                    role="menuitem"
                    disabled={attachBusy || cooldown}
                    onClick={() => {
                      setAttachMenuOpen(false);
                      imageInputRef.current?.click();
                    }}
                    className="w-full flex items-center gap-3 px-3.5 py-2.5 text-left text-[13px] text-on-surface hover:bg-white/[0.06] disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed transition-colors"
                  >
                    <span className="material-symbols-outlined text-[20px] text-on-surface-variant">image</span>
                    Enviar foto
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={attachBusy || cooldown}
                    onClick={() => {
                      setAttachMenuOpen(false);
                      setGifPickerOpen(true);
                    }}
                    className="w-full flex items-center gap-3 px-3.5 py-2.5 text-left text-[13px] text-on-surface hover:bg-white/[0.06] disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed transition-colors"
                  >
                    <span className="material-symbols-outlined text-[20px] text-on-surface-variant">gif_box</span>
                    Enviar GIF
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={attachBusy || cooldown}
                    onClick={() => {
                      setAttachMenuOpen(false);
                      fileInputRef.current?.click();
                    }}
                    className="w-full flex items-center gap-3 px-3.5 py-2.5 text-left text-[13px] text-on-surface hover:bg-white/[0.06] disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed transition-colors"
                  >
                    <span className="material-symbols-outlined text-[20px] text-on-surface-variant">upload_file</span>
                    Enviar arquivo
                  </button>
                </div>
              ) : null}
              <button
                type="button"
                onClick={() => {
                  setGifPickerOpen(false);
                  setAttachMenuOpen((open) => !open);
                }}
                disabled={attachBusy}
                title="Anexar"
                aria-label="Anexar"
                aria-expanded={attachMenuOpen}
                aria-haspopup="menu"
                className={`w-8 h-8 flex items-center justify-center rounded-lg transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed bg-transparent border-0 ${
                  attachMenuOpen
                    ? 'text-primary'
                    : 'text-outline hover:text-on-surface hover:bg-white/[0.05]'
                }`}
              >
                <span className="material-symbols-outlined text-[22px]">add</span>
              </button>
            </div>
            <textarea
              ref={messageInputRef}
              value={draft}
              onChange={(e) => onDraftChange(e.target.value)}
              onKeyDown={handleKeyDown}
              onPaste={onPaste}
              maxLength={CHAT_MAX_LENGTH}
              rows={1}
              placeholder="Manda uma mensagem..."
              aria-label="Mensagem"
              className="block flex-1 min-w-0 min-h-0 resize-none overflow-y-auto max-h-32 bg-transparent border-0 py-0 leading-6 text-sm text-on-surface placeholder:text-outline focus:outline-none"
            />
            <button
              onClick={submit}
              disabled={!trimmed || cooldown || attachBusy}
              title="Enviar"
              aria-label="Enviar mensagem"
              className="shrink-0 w-7 h-7 rounded-lg flex items-center justify-center bg-transparent text-primary hover:bg-primary/10 disabled:opacity-30 disabled:cursor-not-allowed transition-colors cursor-pointer border-0"
            >
              <span className="material-symbols-outlined text-[18px]">send</span>
            </button>
          </div>
        </div>
        {showCounter && (
          <div className="flex justify-end mt-1.5">
            <span
              className={`text-[10px] font-label-mono shrink-0 ${
                remaining <= 50 ? 'text-error' : 'text-outline'
              }`}
            >
              {remaining}
            </span>
          </div>
        )}
        {attachError ? (
          <p className="text-[10px] text-error mt-1">{attachError}</p>
        ) : null}
      </div>

      {lightboxSrc
        ? createPortal(
            <div
              className="fixed inset-0 z-50 bg-black/85 flex items-center justify-center p-4"
              onClick={() => setLightboxSrc(null)}
              role="dialog"
              aria-label="Visualização da imagem"
            >
              <button
                type="button"
                className="absolute top-3 right-3 w-9 h-9 rounded-full bg-surface-container-high text-on-surface flex items-center justify-center cursor-pointer"
                onClick={() => setLightboxSrc(null)}
                aria-label="Fechar"
              >
                <span className="material-symbols-outlined text-[20px]">close</span>
              </button>
              <img
                src={lightboxSrc}
                alt="Imagem ampliada"
                className="max-w-full max-h-full object-contain rounded-lg"
                onClick={(event) => event.stopPropagation()}
              />
            </div>,
            document.body,
          )
        : null}
    </aside>
  );
}
