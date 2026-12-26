import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { ChatMessage, ChatOutgoing } from '../lib/types';
import { CHAT_GIF_MAX_BYTES, CHAT_MAX_LENGTH, continuesChatGroup, formatChatTime, isOwnMessage } from '../lib/chat';
import { prepareChatImageForChat, readChatGifFile } from '../lib/chatImage';
import BroadcasterSelfPip, { type NativePipFrame } from './BroadcasterSelfPip';
import type { StreamPreviewSnapshot } from '../lib/types';
import { CHAT_FILE_MAX_BYTES, generateChatFileId } from '../lib/chatFileProtocol';
import ChatMessageBody from './ChatMessageBody';
import { colorFromString } from '../lib/profile';
import AvatarFace from './AvatarFace';
import { FeedbackBanner } from './ui/FeedbackBanner';
import { DesktopDownloadCapsule, DesktopViewerHint } from './DesktopAppPrompt';
import RoomCodeCopyButton from './RoomCodeCopyButton';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { PHONE_ROOM_QUERY, WIDE_ROOM_QUERY } from '../lib/roomPanels';

import Icon from './ui/Icon';
import { switchKnobClass, switchTrackClass } from './ui/switchStyles';
import IconButton from './ui/IconButton';
/**
 * Intervalo mínimo entre dois envios. O servidor descarta silenciosamente
 * mensagens enviadas com menos de 500 ms de intervalo (e a janela desliza),
 * então o cliente trava o envio pelo mesmo tempo — sem isso a mensagem
 * simplesmente desapareceria.
 */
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
  onCancelDownload?: (message: ChatMessage) => void;
  /** Quem está na sala agora: sem quem enviou, o arquivo fica indisponível. */
  presentPeerIds?: readonly string[];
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
  /** Discord elevado: oferece reiniciar o app pelo UAC. */
  discordAdminRestart?: boolean;
  fillWindow?: boolean;
  /** Desabilita o chat apenas em contextos que não permitem envio. */
  chatLocked?: boolean;
  channelLabel?: string | null;
  /** Troca de conversa: cola a lista no fim. */
  threadKey?: string;
  /** Seletor acima do chat, quando há mais de uma live. */
  leading?: ReactNode;
  /** Texto do campo quando o chat está fechado. */
  lockedPlaceholder?: string;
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
 * Conversa da sala. Preenche o contêiner: o cartão flutuante (`FloatingChat`) ou a janela do PET
 * (`fillWindow`), que tem barra de título própria.
 */
export default function ChatPanel({
  messages,
  myPeerId,
  myClientId,
  myNickname,
  onSend,
  onDownloadFile,
  onCancelDownload,
  presentPeerIds,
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
  discordAdminRestart = false,
  fillWindow = false,
  chatLocked = false,
  channelLabel = null,
  threadKey,
  leading = null,
  lockedPlaceholder,
  broadcasterPip,
}: ChatPanelProps) {
  // Abaixo de lg a faixa de cima da sala já traz o botão de baixar o app.
  const wideRoom = useMediaQuery(WIDE_ROOM_QUERY);
  const phoneRoom = useMediaQuery(PHONE_ROOM_QUERY);
  const [draft, setDraft] = useState('');
  const [cooldown, setCooldown] = useState(false);
  const [attachBusy, setAttachBusy] = useState(false);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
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

  // Outra live (ou outro canal) começa pelo fim, mesmo se a anterior estava rolada para cima.
  useEffect(() => {
    const list = listRef.current;
    atBottomRef.current = true;
    if (list) list.scrollTop = list.scrollHeight;
    setShowNewMessages(false);
  }, [threadKey]);

  // Abrir mostra o fim da conversa e já deixa escrever. No toque o foco abriria o teclado sozinho.
  useEffect(() => {
    if (!open || fillWindow) return;
    const list = listRef.current;
    atBottomRef.current = true;
    if (list) list.scrollTop = list.scrollHeight;
    setShowNewMessages(false);
    if (!window.matchMedia('(pointer: coarse)').matches) textRef.current?.focus({ preventScroll: true });
  }, [open, fillWindow]);

  useEffect(() => {
    if (!lightboxSrc) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      setLightboxSrc(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [lightboxSrc]);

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
      const isGif = file.type.toLowerCase() === 'image/gif' || file.name.toLowerCase().endsWith('.gif');
      const compressed = isGif ? await readChatGifFile(file) : await prepareChatImageForChat(file);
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

  /** Um só botão: imagem aparece na conversa, o resto (ou imagem que não coube) vai como arquivo. */
  const sendPicked = (file: File) => {
    const gif = file.type.toLowerCase() === 'image/gif';
    if (file.type.startsWith('image/') && !(gif && file.size > CHAT_GIF_MAX_BYTES)) void sendCompressedImage(file);
    else sendFileAttachment(file);
  };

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

  const trimmed = draft.trim();
  const remaining = CHAT_MAX_LENGTH - draft.length;
  const showCounter = draft.length > COUNTER_THRESHOLD;

  const submit = () => {
    if (chatLocked || cooldown || attachBusy) return;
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

  return (
    <div className="relative flex h-full min-h-0 w-full flex-col overflow-hidden">
      {/* ── Topo ── */}
      {!fillWindow && <div className="h-panel-head flex items-center justify-between px-3 border-b border-line-soft shrink-0 gap-2 min-w-0">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <Icon name="forum" size={16} className="text-primary" />
          <span className="truncate text-body font-semibold text-on-surface">
            {channelLabel ? `Chat · ${channelLabel}` : 'Chat da sala'}
          </span>
        </div>
        <IconButton icon="close" label="Fechar chat" onClick={onClose} showTitle={false} className="[@media(pointer:coarse)]:h-10 [@media(pointer:coarse)]:w-10" />
      </div>}
      {showDesktopCta && wideRoom && (
        <div className="px-3 py-2 border-b border-line-soft shrink-0">
          <DesktopDownloadCapsule fullWidth showHint={false} />
        </div>
      )}
      {showDesktopStabilityHint && (
        <div className="px-3 py-2 border-b border-line-soft shrink-0">
          <DesktopViewerHint onDismiss={() => onDismissDesktopHint?.()} />
        </div>
      )}

      {/* No celular, o compartilhamento só aparece quando a pessoa pode transmitir (ou já está transmitindo). */}
      {(onStartSharing || onStopSharing) && (!phoneRoom || canShare || isSharing) && (
        <div className="px-3 py-2 border-b border-line-soft shrink-0">
          <button
            type="button"
            onClick={isSharing ? onStopSharing : onStartSharing}
            disabled={!isSharing && !canShare}
            className={`w-full px-3 py-2 rounded-xl font-semibold shadow-float transition flex items-center justify-center gap-2 cursor-pointer active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed disabled:active:scale-100 ${
 isSharing
 ? 'bg-error-container/30 hover:bg-error-container/50 text-error border border-error/30'
 : 'bg-primary-container hover:bg-secondary-container text-on-primary-container shadow-primary-container/20'
 }`}
          >
            <Icon name={isSharing ? 'stop_screen_share' : 'screen_share'} size={19} />
            <span className="font-label-lg text-body">{isSharing ? 'Cancelar transmissão' : 'Compartilhar Tela'}</span>
          </button>
        </div>
      )}

      {!hideRoomCode && (
        <div className="px-3 py-2 border-b border-line-soft shrink-0">
          <RoomCodeCopyButton roomCode={roomCode} showHint={false} />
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
        className="flex-1 min-h-0 overflow-y-auto px-3 py-3 flex flex-col outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/40"
      >
        {messages.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center text-center gap-2 py-8 select-none">
            <Icon name="chat_bubble" size={34} className="text-outline/40" />
            <span className="text-body font-medium text-on-surface-variant">Nenhuma mensagem ainda</span>
            <span className="text-caption text-outline">Manda a primeira!</span>
          </div>
        ) : (
          messages.map((message, index) => {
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
                <p key={message.id} className="py-1 text-center text-caption leading-snug text-outline">
                  {message.text}
                </p>
              );
            }
            // Lista plana: avatar, nome e hora só na primeira mensagem de cada sequência.
            const continued = continuesChatGroup(messages[index - 1], message);
            const time = formatChatTime(message.ts);
            const body = (
              <ChatMessageBody
                message={message}
                own={isMine}
                senderPresent={!presentPeerIds || presentPeerIds.includes(message.from)}
                onOpenImage={setLightboxSrc}
                onDownloadFile={onDownloadFile}
                onCancelDownload={onCancelDownload}
              />
            );
            const retry = message.failed && onRetry && (
              <button
                onClick={() => onRetry(message)}
                className="mt-0.5 text-caption text-error hover:underline cursor-pointer"
              >
                Tentar de novo
              </button>
            );
            if (continued) {
              return (
                <div
                  key={message.id}
                  className={`group relative -mx-2 flex gap-3 rounded-md px-2 py-px hover:bg-white/[0.03] ${message.failed ? 'opacity-60' : ''}`}
                >
                  <span className="w-8 shrink-0 pt-0.5 text-right text-micro font-label-mono text-outline opacity-0 group-hover:opacity-100 [@media(pointer:coarse)]:opacity-100 transition-opacity">
                    {time}
                  </span>
                  <div className="min-w-0 flex-1">
                    {body}
                    {message.pending && <span className="sr-only">Enviando</span>}
                    {retry}
                  </div>
                </div>
              );
            }
            return (
              <div
                key={message.id}
                className={`group -mx-2 mt-3 first:mt-0 flex gap-3 rounded-md px-2 py-0.5 hover:bg-white/[0.03] ${message.failed ? 'opacity-60' : ''}`}
              >
                <span className="pt-0.5">
                  <AvatarFace
                    nickname={nickname}
                    avatarUrl={message.avatarUrl}
                    className="w-8 h-8 rounded-full shrink-0"
                    initialsClassName="font-semibold font-label-md"
                    initialsStyle={{ backgroundColor: `${color}33`, color }}
                  />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline gap-2 min-w-0">
                    <span
                      className={`text-body font-semibold truncate ${isMine ? 'text-primary' : ''}`}
                      style={isMine ? undefined : { color }}
                    >
                      {nickname}
                    </span>
                    {isMine && <span className="text-caption text-outline shrink-0">(você)</span>}
                    <span className="text-micro font-label-mono text-outline shrink-0">{time}</span>
                    {message.pending && (
                      <Icon name="schedule" size={12} className="text-outline shrink-0 self-center" aria-label="Enviando" />
                    )}
                  </div>
                  {body}
                  {retry}
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* ── Rodapé: canal, prévia, campo e envio ── */}
      <div className="relative border-t border-line-soft p-3 shrink-0">
        {/* Aparece quando chega mensagem com a lista rolada para cima. */}
        {showNewMessages && messages.length > 0 && (
          <button
            onClick={scrollToBottom}
            className="absolute bottom-full right-3 z-10 mb-2 cursor-pointer rounded-full bg-primary px-3 py-2 text-caption font-semibold text-on-primary shadow-float"
          >
            Novas mensagens ↓
          </button>
        )}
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
        <div className="relative flex min-w-0 flex-col">
          <input
            ref={fileInputRef}
            type="file"
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file) sendPicked(file);
            }}
          />
          {leading}
          <div className="relative flex flex-1 min-w-0 min-h-[44px] items-center gap-3 px-3 py-3 rounded-xl border border-line-soft bg-surface-container/70 focus-within:border-primary/50 transition-colors">
            <IconButton
              icon="attach_file"
              label="Enviar arquivo"
              size="sm"
              className="[@media(pointer:coarse)]:h-10 [@media(pointer:coarse)]:w-10 [@media(pointer:coarse)]:-m-1.5"
              disabled={chatLocked || attachBusy || cooldown}
              onClick={() => fileInputRef.current?.click()}
            />
            <textarea
              ref={textRef}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={handleKeyDown}
              onPaste={onPaste}
              maxLength={CHAT_MAX_LENGTH}
              rows={1}
              placeholder={chatLocked ? (lockedPlaceholder ?? 'Chat indisponível') : 'Manda uma mensagem...'}
              aria-label="Mensagem"
              disabled={chatLocked}
              className="block flex-1 min-w-0 min-h-0 resize-none overflow-y-auto max-h-32 bg-transparent border-0 py-0 leading-6 text-body text-on-surface placeholder:text-outline focus:outline-none"
            />
            <button
              onClick={submit}
              disabled={chatLocked || !trimmed || cooldown || attachBusy}
              aria-label="Enviar mensagem"
              className="shrink-0 w-7 h-7 [@media(pointer:coarse)]:w-10 [@media(pointer:coarse)]:h-10 [@media(pointer:coarse)]:-m-1.5 rounded-lg flex items-center justify-center bg-transparent text-primary hover:bg-primary/10 disabled:opacity-30 disabled:cursor-not-allowed transition-colors cursor-pointer border-0"
            >
              <Icon name="send" size={18} />
            </button>
          </div>
        </div>
        {showCounter && (
          <div className="flex justify-end mt-2">
            <span
              className={`text-micro font-label-mono shrink-0 ${
 remaining <= 50 ? 'text-error' : 'text-outline'
 }`}
            >
              {remaining}
            </span>
          </div>
        )}
        {attachError ? <FeedbackBanner tone="error" message={attachError} className="mt-2" /> : null}
      </div>

      {lightboxSrc
        ? createPortal(
            <div
              data-chat-layer
              className="fixed inset-0 z-[90] bg-black/85 flex items-center justify-center p-4 animate-fade-in"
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
                <Icon name="close" size={20} />
              </button>
              <img
                src={lightboxSrc}
                alt="Imagem ampliada"
                className="max-w-full max-h-full object-contain rounded-lg"
                onClick={(event) => event.stopPropagation()}
              />
            </div>,
            // Em tela cheia só aparece o que está dentro do elemento em tela cheia.
            document.fullscreenElement ?? document.body,
          )
        : null}
    </div>
  );
}
