import { useEffect, useMemo, useState } from 'react';
import { m } from 'motion/react';
import { MODAL_TRANSITION, modalBackdrop, modalPanel } from './motionSurfaces';
import type { PartyState } from '../lib/party/partyTypes';
import { channelInviteCounts, inviteCandidates } from '../lib/party/partyInvite';
import { partyEventTitle } from '../lib/party/partyPoster';
import { isPartyStaff } from '../lib/party/partySteer';
import type { PeerInfo, VoiceChannelInfo } from '../lib/types';
import AvatarFace from './AvatarFace';
import Button from './ui/Button';
import Icon from './ui/Icon';

interface PartyInviteDialogProps {
  party: PartyState;
  myPeerId: string;
  peers: readonly PeerInfo[];
  channels: readonly VoiceChannelInfo[];
  onSend: (target: { channelId: string } | { peerIds: string[] }) => void;
  onClose: () => void;
}

type Tab = 'channel' | 'people';

const CHANNEL_ICON: Record<VoiceChannelInfo['kind'], string> = { voice: 'volume_up', party: 'theaters', away: 'bedtime' };

function people(count: number): string {
  if (count === 0) return 'ninguém para convidar';
  return count === 1 ? '1 pessoa' : `${count} pessoas`;
}

/** Convite manual para a sessão: um canal de voz inteiro ou pessoas escolhidas. */
export default function PartyInviteDialog({ party, myPeerId, peers, channels, onSend, onClose }: PartyInviteDialogProps) {
  const [tab, setTab] = useState<Tab>('channel');
  const [channelId, setChannelId] = useState<string | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());

  // Quem entra na sessão, foi expulso ou não vê o evento sai da lista na hora.
  const candidates = useMemo(
    () => inviteCandidates(peers, party.participants, myPeerId, {
      partyId: party.partyId,
      audience: party.audience,
      channelId: party.channelId,
      createdById: party.createdById,
      kicks: party.kicks,
      channels,
    }),
    [peers, party, myPeerId, channels],
  );
  const counts = useMemo(
    () => channelInviteCounts(channels.map((channel) => channel.id), candidates),
    [channels, candidates],
  );
  const channelName = useMemo(() => new Map(channels.map((channel) => [channel.id, channel.name])), [channels]);
  const pickedNow = candidates.filter((peer) => picked.has(peer.id)).map((peer) => peer.id);
  const channelReady = channelId !== null && (counts[channelId] ?? 0) > 0;
  const total = tab === 'channel' ? (channelReady ? counts[channelId ?? ''] : 0) : pickedNow.length;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const send = () => {
    if (tab === 'channel' && channelReady && channelId) onSend({ channelId });
    else if (tab === 'people' && pickedNow.length > 0) onSend({ peerIds: pickedNow });
    else return;
    onClose();
  };

  const togglePerson = (id: string) => {
    setPicked((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  if (!isPartyStaff(party, myPeerId)) return null;

  return (
    <m.div
      className="absolute inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      variants={modalBackdrop}
      initial="closed"
      animate="open"
      exit="closed"
      transition={MODAL_TRANSITION}
      onClick={onClose}
    >
      <m.div
        role="dialog"
        aria-modal="true"
        aria-label="Convidar para a sessão"
        variants={modalPanel}
        transition={MODAL_TRANSITION}
        onClick={(event) => event.stopPropagation()}
        className="flex max-h-full w-full max-w-md flex-col overflow-hidden rounded-3xl border border-line bg-surface shadow-modal"
      >
        <div className="px-5 pt-5">
          <h2 className="text-title font-semibold text-on-surface">Convidar para a sessão</h2>
          <p className="mt-0.5 truncate text-label text-on-surface-variant">{partyEventTitle(party)}</p>
          <div className="mt-4 grid grid-cols-2 gap-2" role="tablist" aria-label="Convidar por">
            {([
              ['channel', 'Canal de voz'],
              ['people', 'Pessoas'],
            ] as const).map(([value, label]) => (
              <button
                key={value}
                type="button"
                role="tab"
                aria-selected={tab === value}
                onClick={() => setTab(value)}
                className={`rounded-xl border px-3 py-2 text-label font-semibold transition-colors duration-quick ${
                  tab === value
                    ? 'border-primary bg-primary/10 text-on-surface'
                    : 'border-line bg-surface-container text-on-surface-variant hover:bg-surface-container-high'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="mt-3 min-h-56 flex-1 overflow-auto px-5 pb-2">
          {tab === 'channel' ? (
            channels.length === 0 ? (
              <p className="py-8 text-center text-body text-on-surface-variant">A sala ainda não tem canais de voz. Escolha pessoas.</p>
            ) : (
              <ul className="grid gap-2" role="radiogroup" aria-label="Canal de voz">
                {channels.map((channel) => {
                  const count = counts[channel.id] ?? 0;
                  const selected = channelId === channel.id;
                  return (
                    <li key={channel.id}>
                      <button
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        disabled={count === 0}
                        onClick={() => setChannelId(channel.id)}
                        className={`flex w-full items-center gap-3 rounded-xl border px-3 py-3 text-left transition-colors duration-quick disabled:cursor-not-allowed disabled:opacity-45 ${
                          selected ? 'border-primary bg-primary/10' : 'border-line bg-surface-container hover:bg-surface-container-high'
                        }`}
                      >
                        <Icon name={CHANNEL_ICON[channel.kind]} size={18} className="shrink-0 text-on-surface-variant" />
                        <span className="min-w-0 flex-1 truncate text-label font-semibold text-on-surface">{channel.name}</span>
                        <span className="shrink-0 text-caption text-on-surface-variant">{people(count)}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )
          ) : candidates.length === 0 ? (
            <p className="py-8 text-center text-body text-on-surface-variant">Todo mundo da sala já está na sessão.</p>
          ) : (
            <ul className="grid gap-1" aria-label="Pessoas">
              {candidates.map((peer) => {
                const checked = picked.has(peer.id);
                const where = peer.voiceChannelId ? channelName.get(peer.voiceChannelId) : null;
                return (
                  <li key={peer.id}>
                    <label className="flex cursor-pointer items-center gap-3 rounded-xl px-2 py-2 hover:bg-surface-container-high">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => togglePerson(peer.id)}
                        className="h-4 w-4 shrink-0 accent-primary"
                      />
                      <AvatarFace nickname={peer.nickname} avatarUrl={peer.avatarUrl} className="h-8 w-8 shrink-0 rounded-full" />
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate text-label font-semibold text-on-surface">{peer.nickname}</span>
                        <span className="truncate text-caption text-on-surface-variant">{where ?? 'Fora de canal de voz'}</span>
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="flex justify-end gap-2 border-t border-line px-5 py-3">
          <Button variant="ghost" size="sm" onClick={onClose}>Cancelar</Button>
          <Button variant="primary" size="sm" icon="send" disabled={total === 0} onClick={send}>
            {total > 0 ? `Enviar convite (${total})` : 'Enviar convite'}
          </Button>
        </div>
      </m.div>
    </m.div>
  );
}
