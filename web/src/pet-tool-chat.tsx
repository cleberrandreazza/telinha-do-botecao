import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { emitTo, listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import type { ChatMessage, ChatOutgoing, PeerInfo, VoiceChannelInfo } from './lib/types';
import { applyStoredTheme, applyTheme, type ThemeId } from './lib/theme';
import ChatPanel from './components/ChatPanel';
import { AppTitlebar } from './components/ui/AppWindowControls';
import './index.css';

type ChatSnapshot = {
  messages: ChatMessage[]; peers: PeerInfo[]; myPeerId: string; myClientId: string;
  nickname: string; channelId: string | null; channelLabel: string | null;
  roomCode: string; unread: number; channels: VoiceChannelInfo[]; chatLocked?: boolean;
};
type ChatSendPayload = { kind: 'text'; text: string }
  | { kind: 'image'; text: string; imageDataUrl: string }
  | { kind: 'file'; text: string; attachment: NonNullable<ChatMessage['attachment']>; fileDataUrl: string; fileName: string; fileType: string };
type ChatAction = { type: 'send'; payload: ChatSendPayload }
  | { type: 'retry' | 'download' | 'cancel-download'; message: ChatMessage };

function ChatWindow() {
  const [snapshot, setSnapshot] = useState<ChatSnapshot | null>(null);
  useEffect(() => {
    let cancelled = false;
    const stops: Array<() => void> = [];
    void Promise.all([
      listen<ChatSnapshot>('telinha-pet-chat-sync', ({ payload }) => setSnapshot(payload)),
      listen<{ id: ThemeId; animate?: boolean }>('telinha-theme-changed', ({ payload }) => applyTheme(payload.id, { animate: payload.animate })),
      getCurrentWindow().onFocusChanged(({ payload }) => { void emitTo('main', 'telinha-pet-chat-focus', { focused: payload }); }),
    ]).then((unlisteners) => {
      if (cancelled) unlisteners.forEach((stop) => stop());
      else {
        stops.push(...unlisteners);
        void emitTo('main', 'telinha-pet-chat-focus', { focused: document.hasFocus() });
        void emitTo('main', 'telinha-pet-tool-ready', { tool: 'chat' });
      }
    });
    return () => { cancelled = true; stops.forEach((stop) => stop()); };
  }, []);

  const send = async (outgoing: ChatOutgoing) => {
    const payload: ChatSendPayload = outgoing.kind === 'file'
      ? { kind: 'file', text: outgoing.text, attachment: outgoing.attachment, fileDataUrl: await new Promise<string>((resolve, reject) => {
          const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(reader.error); reader.readAsDataURL(outgoing.file);
        }), fileName: outgoing.file.name, fileType: outgoing.file.type }
      : outgoing;
    void emitTo('main', 'telinha-pet-chat-action', { type: 'send', payload });
  };
  const action = (data: ChatAction) => { void emitTo('main', 'telinha-pet-chat-action', data); };
  const close = () => { void getCurrentWindow().close(); };
  const current = snapshot;
  const channel = current?.channels.find((item) => item.id === current.channelId);

  return <main className="flex h-screen w-full flex-col overflow-hidden bg-background font-body text-on-surface">
    <AppTitlebar className="h-panel-head shrink-0 border-b border-line-soft px-3" onClose={close}>
      <span className="text-caption font-semibold uppercase tracking-wider text-on-surface-variant">{current?.channelLabel ? `Chat · ${current.channelLabel}` : 'Chat da sala'}</span>
    </AppTitlebar>
    <ChatPanel fillWindow open={true} messages={current?.messages ?? []} myPeerId={current?.myPeerId ?? ''} myClientId={current?.myClientId} myNickname={current?.nickname} onSend={send} onRetry={(message) => action({ type: 'retry', message })} onDownloadFile={(message) => action({ type: 'download', message })} onCancelDownload={(message) => action({ type: 'cancel-download', message })} presentPeerIds={current?.peers.map((peer) => peer.id)} onClose={close} roomCode={current?.roomCode ?? ''} hideRoomCode onLeaveRoom={close} chatLocked={false} channelLabel={channel?.name ?? current?.channelLabel ?? null} threadKey={current?.channelId ?? 'room'} />
  </main>;
}

applyStoredTheme();
createRoot(document.getElementById('root')!).render(<ChatWindow />);
