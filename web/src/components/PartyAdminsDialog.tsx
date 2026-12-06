import { m } from 'motion/react';
import type { PartyAdmin } from '../lib/party/partyTypes';
import { MODAL_TRANSITION, modalBackdrop, modalPanel } from './motionSurfaces';
import { switchKnobClass, switchTrackClass } from './ui/switchStyles';
import Button from './ui/Button';
import IconButton from './ui/IconButton';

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

function AccessSwitch({
  checked,
  label,
  hint,
  onChange,
}: {
  checked: boolean;
  label: string;
  hint: string;
  onChange: (next: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-3 text-body text-on-surface">
      <span>
        {label}
        <span className="block text-caption text-on-surface-variant">{hint}</span>
      </span>
      <button type="button" role="switch" aria-checked={checked} onClick={() => onChange(!checked)} className={switchTrackClass(checked)}>
        <span className={switchKnobClass(checked)} />
      </button>
    </label>
  );
}

/** Com a sessão aberta: flags dos viewers e, para o anfitrião, a lista de administradores. */
export default function PartyAdminsDialog({
  peers,
  admins,
  viewersCanPlay,
  viewersCanQueue,
  canEditAdmins,
  onAdmins,
  onAccess,
  onClose,
}: {
  peers: readonly { id: string; nickname: string }[];
  admins: readonly PartyAdmin[];
  viewersCanPlay: boolean;
  viewersCanQueue: boolean;
  canEditAdmins: boolean;
  onAdmins: (admins: PartyAdmin[]) => void;
  onAccess: (patch: { viewersCanPlay?: boolean; viewersCanQueue?: boolean }) => void;
  onClose: () => void;
}) {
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
        aria-labelledby="party-admins-title"
        variants={modalPanel}
        transition={MODAL_TRANSITION}
        onClick={(event) => event.stopPropagation()}
        className="w-full max-w-md rounded-3xl border border-line bg-surface shadow-modal"
      >
        <div className="flex items-start gap-3 border-b border-line-soft p-5">
          <div className="min-w-0 flex-1">
            <h2 id="party-admins-title" className="text-title font-semibold text-on-surface">Permissões da sessão</h2>
            <p className="mt-1 text-caption text-on-surface-variant">Administradores têm os mesmos poderes do anfitrião, menos encerrar a sessão.</p>
          </div>
          <IconButton icon="close" label="Fechar" size="sm" onClick={onClose} />
        </div>
        <div className="grid gap-4 p-5">
          <AccessSwitch
            checked={viewersCanPlay}
            label="Podem controlar o play/pause"
            hint="Quem está na sessão pode tocar, pausar e buscar no vídeo."
            onChange={(next) => onAccess({ viewersCanPlay: next })}
          />
          <AccessSwitch
            checked={viewersCanQueue}
            label="Podem controlar a fila"
            hint="Quem está na sessão pode adicionar, tirar e reordenar."
            onChange={(next) => onAccess({ viewersCanQueue: next })}
          />
          {canEditAdmins && (
            <fieldset className="grid gap-2">
              <legend className="text-label text-on-surface-variant">Administradores</legend>
              <PartyAdminPicker
                peers={peers}
                admins={admins}
                onChange={onAdmins}
                emptyLabel="Ninguém mais na sala agora."
              />
            </fieldset>
          )}
        </div>
        <div className="flex justify-end border-t border-line-soft p-4">
          <Button variant="primary" onClick={onClose}>Fechar</Button>
        </div>
      </m.div>
    </m.div>
  );
}
