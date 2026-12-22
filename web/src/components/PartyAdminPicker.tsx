import type { PartyAdmin } from '../lib/party/partyTypes';

export function togglePartyAdmin(admins: readonly PartyAdmin[], peerId: string): PartyAdmin[] {
  if (admins.some((admin) => admin.peerId === peerId)) return admins.filter((admin) => admin.peerId !== peerId);
  return [...admins, { peerId }];
}

/** Pessoas da sala. Marcada, vira administradora com os poderes do anfitrião, menos encerrar. */
export function PartyAdminPicker({
  peers,
  admins,
  onChange,
  emptyLabel = 'Ninguém mais na sala agora.',
}: {
  peers: readonly { id: string; nickname: string }[];
  admins: readonly PartyAdmin[];
  onChange: (admins: PartyAdmin[]) => void;
  emptyLabel?: string;
}) {
  if (peers.length === 0) {
    return <p className="text-caption text-on-surface-variant">{emptyLabel}</p>;
  }
  return (
    <div className="grid max-h-40 gap-1 overflow-y-auto">
      {peers.map((peer) => {
        const checked = admins.some((admin) => admin.peerId === peer.id);
        return (
          <label key={peer.id} className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-2 text-label text-on-surface hover:bg-surface-container">
            <input
              type="checkbox"
              className="accent-primary"
              checked={checked}
              onChange={() => onChange(togglePartyAdmin(admins, peer.id))}
            />
            <span className="truncate">{peer.nickname || 'Anônimo'}</span>
          </label>
        );
      })}
    </div>
  );
}
