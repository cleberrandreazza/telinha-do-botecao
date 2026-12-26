import { useRef, useState } from 'react';
import { m } from 'motion/react';
import { MODAL_TRANSITION, modalBackdrop, modalPanel } from './motionSurfaces';
import { switchKnobClass, switchTrackClass } from './ui/switchStyles';
import { imageFileToPoster } from '../lib/party/partyPoster';
import type { PartyAdmin, PartyStartOptions } from '../lib/party/partyTypes';
import { PartyAdminPicker } from './PartyAdminPicker';
import Button from './ui/Button';
import { FeedbackBanner } from './ui/FeedbackBanner';
import IconButton from './ui/IconButton';
import { AppTitlebar } from './ui/AppWindowControls';
import { isTauriDesktop } from '../lib/utils';

export interface PendingSessionStart {
  /** O que vai tocar, como a sala vai ver. */
  title: string;
  /** De onde vem: filme do catálogo, arquivo ou link. */
  kind: 'catalog' | 'file' | 'link';
  /** Imagem do que vai tocar, quando há. */
  art?: string;
  /** Linha extra embaixo do título, como os links que vão para a fila. */
  note?: string;
  /** Aviso sobre o formato do arquivo, quando há. */
  warning?: string | null;
  start: (options: PartyStartOptions) => void;
}

const KIND_LABEL: Record<PendingSessionStart['kind'], string> = {
  catalog: 'Do catálogo',
  file: 'Arquivo do computador',
  link: 'Link direto',
};

/** Último passo de todos os fluxos (filme, arquivo e link): confirma como a sessão abre. */
export default function PartySessionSetup({
  pending,
  inVoiceChannel = false,
  peers = [],
  onCancel,
  onConfirm,
}: {
  pending: PendingSessionStart;
  /** Já está num canal de voz (Ausente não conta). "Só o canal" usa esse canal. */
  inVoiceChannel?: boolean;
  /** Gente da sala, fora o anfitrião, para virar administrador. */
  peers?: readonly { id: string; nickname: string }[];
  onCancel: () => void;
  onConfirm: (joinNow: boolean) => void;
}) {
  const [name, setName] = useState('');
  const [poster, setPoster] = useState('');
  const [admins, setAdmins] = useState<PartyAdmin[]>([]);
  const [viewersCanPlay, setViewersCanPlay] = useState(false);
  const [viewersCanQueue, setViewersCanQueue] = useState(false);
  // Desligado por padrão. Fora de um canal, "Só o canal" liga e trava este interruptor.
  const [voiceChannel, setVoiceChannel] = useState(false);
  const [audience, setAudience] = useState<'room' | 'channel'>('room');
  // Desligado: a sessão vai para a lista e espera. Arquivo local sempre entra (quem cria é a fonte).
  const [startNow, setStartNow] = useState(false);
  const joinNow = startNow || pending.kind === 'file';
  const thumbRef = useRef<HTMLInputElement>(null);
  const cover = poster || pending.art;
  const mustCreateVoice = !inVoiceChannel && audience === 'channel';
  const voiceOn = voiceChannel || mustCreateVoice;

  function confirm() {
    if (isTauriDesktop()) {
      pending.start({ audience: 'room', voiceChannel: false, joinNow: true });
      onConfirm(true);
      return;
    }
    const clean = name.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 120);
    pending.start({
      ...(clean ? { name: clean } : {}),
      ...(poster ? { poster } : {}),
      voiceChannel: voiceOn,
      audience,
      joinNow,
      viewersCanPlay,
      viewersCanQueue,
      ...(admins.length ? { admins } : {}),
    });
    onConfirm(joinNow);
  }

  if (isTauriDesktop()) return (
    <m.div className="absolute inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm" initial="closed" animate="open" exit="closed" variants={modalBackdrop} transition={MODAL_TRANSITION}>
      <m.form role="dialog" aria-modal="true" aria-labelledby="party-setup-title" variants={modalPanel} transition={MODAL_TRANSITION} onSubmit={(event) => { event.preventDefault(); confirm(); }} className="flex max-h-[min(90dvh,42rem)] w-[min(32rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-2xl border border-line bg-surface text-on-surface shadow-modal">
        <AppTitlebar onClose={onCancel} showMinimize={false} showMaximize={false} className="border-b border-line-soft px-5 py-4">
          <div className="min-w-0 flex-1"><p className="text-caption text-subtle">{KIND_LABEL[pending.kind]}</p><h2 id="party-setup-title" className="truncate text-title font-semibold">{pending.title}</h2></div>
        </AppTitlebar>
        <div className="flex flex-1 items-center justify-center text-caption text-on-surface-variant">Pronto para iniciar a Watch Party</div>
        <footer className="flex justify-end gap-2 border-t border-line-soft p-4"><Button variant="ghost" onClick={onCancel}>Cancelar</Button><Button type="submit" variant="primary" icon="check">Confirmar</Button></footer>
      </m.form>
    </m.div>
  );

  return (
    <m.div
      className="absolute inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      variants={modalBackdrop}
      initial="closed"
      animate="open"
      exit="closed"
      transition={MODAL_TRANSITION}
      onClick={onCancel}
    >
      <m.form
        role="dialog"
        aria-modal="true"
        aria-labelledby="party-setup-title"
        variants={modalPanel}
        transition={MODAL_TRANSITION}
        onClick={(event) => event.stopPropagation()}
        onSubmit={(event) => {
          event.preventDefault();
          confirm();
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') onCancel();
        }}
        className="w-full max-w-lg overflow-hidden rounded-3xl border border-line bg-surface shadow-modal"
      >
        <div className="flex items-start gap-4 border-b border-line-soft p-5">
          {cover ? (
            <img src={cover} alt="" referrerPolicy="no-referrer" className="h-16 w-28 shrink-0 rounded-xl object-cover" />
          ) : (
            <span className="grid h-16 w-28 shrink-0 place-items-center rounded-xl bg-surface-container-high text-caption text-subtle">Sem capa</span>
          )}
          <div className="min-w-0 flex-1">
            <p className="text-caption text-subtle">{KIND_LABEL[pending.kind]}</p>
            <h2 id="party-setup-title" className="line-clamp-2 break-words text-title font-semibold text-on-surface">{pending.title}</h2>
            {pending.note && <p className="mt-0.5 text-label text-on-surface-variant">{pending.note}</p>}
          </div>
          <IconButton icon="close" label="Cancelar" size="sm" onClick={onCancel} />
        </div>

        <div className="grid max-h-[min(70dvh,40rem)] gap-4 overflow-y-auto p-5">
          {pending.warning && <FeedbackBanner tone="warning" message={pending.warning} />}
          <label className="grid gap-2">
            <span className="text-label text-on-surface-variant">Nome do evento (opcional)</span>
            <input
              autoFocus
              value={name}
              maxLength={120}
              onChange={(event) => setName(event.target.value)}
              placeholder={pending.title}
              className="h-10 rounded-lg border border-line bg-surface-container px-3 text-body text-on-surface placeholder:text-subtle"
            />
          </label>
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="secondary" size="sm" icon="image" onClick={() => thumbRef.current?.click()}>
              {poster ? 'Trocar capa' : 'Escolher capa'}
            </Button>
            {poster ? (
              <button type="button" onClick={() => setPoster('')} className="text-label text-on-surface-variant hover:text-on-surface">Usar a original</button>
            ) : (
              <span className="min-w-0 flex-1 text-caption text-subtle">Opcional. Sem capa, usamos a do filme ou um frame do vídeo.</span>
            )}
            <input
              ref={thumbRef}
              type="file"
              accept="image/jpeg,image/png,image/webp,image/gif"
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                if (!file) return;
                void imageFileToPoster(file).then((next) => {
                  if (next) setPoster(next);
                });
              }}
            />
          </div>
          <label className="flex cursor-pointer items-center justify-between gap-3 text-body text-on-surface">
            Criar canal de voz para a sessão
            <button
              type="button"
              role="switch"
              aria-checked={voiceOn}
              onClick={() => {
                if (mustCreateVoice) {
                  setVoiceChannel(false);
                  setAudience('room');
                  return;
                }
                setVoiceChannel((value) => !value);
              }}
              className={switchTrackClass(voiceOn)}
            >
              <span className={switchKnobClass(voiceOn)} />
            </button>
          </label>
          <fieldset className="grid grid-cols-2 gap-2">
            <legend className="sr-only">Quem vê a sessão</legend>
            {([
              ['room', 'Toda a sala', 'Aparece para todo mundo'],
              ['channel', 'Só o canal', inVoiceChannel ? 'Só quem está no seu canal de voz' : 'Só quem está no canal de voz'],
            ] as const).map(([value, label, hint]) => (
              <button
                key={value}
                type="button"
                aria-pressed={audience === value}
                onClick={() => {
                  setAudience(value);
                  if (value === 'channel' && !inVoiceChannel) setVoiceChannel(true);
                }}
                className={`rounded-xl border px-3 py-3 text-left transition-colors duration-quick ${
                  audience === value
                    ? 'border-primary bg-primary/10'
                    : 'border-line bg-surface-container hover:bg-surface-container-high'
                }`}
              >
                <span className="block text-label font-semibold text-on-surface">{label}</span>
                <span className="block text-caption text-on-surface-variant">{hint}</span>
              </button>
            ))}
          </fieldset>
          <label className="flex cursor-pointer items-center justify-between gap-3 text-body text-on-surface">
            <span>
              Podem controlar o play/pause
              <span className="block text-caption text-on-surface-variant">Quem está na sessão pode tocar, pausar e buscar no vídeo.</span>
            </span>
            <button type="button" role="switch" aria-checked={viewersCanPlay} onClick={() => setViewersCanPlay((value) => !value)} className={switchTrackClass(viewersCanPlay)}>
              <span className={switchKnobClass(viewersCanPlay)} />
            </button>
          </label>
          <label className="flex cursor-pointer items-center justify-between gap-3 text-body text-on-surface">
            <span>
              Podem controlar a fila
              <span className="block text-caption text-on-surface-variant">Quem está na sessão pode adicionar, tirar e reordenar.</span>
            </span>
            <button type="button" role="switch" aria-checked={viewersCanQueue} onClick={() => setViewersCanQueue((value) => !value)} className={switchTrackClass(viewersCanQueue)}>
              <span className={switchKnobClass(viewersCanQueue)} />
            </button>
          </label>
          <fieldset className="grid gap-2">
            <legend className="text-label text-on-surface-variant">Administradores</legend>
            <p className="text-caption text-on-surface-variant">Os mesmos poderes que você, menos encerrar a sessão.</p>
            <PartyAdminPicker
              peers={peers}
              admins={admins}
              onChange={setAdmins}
              emptyLabel="Ninguém mais na sala agora. Dá para incluir administradores com a sessão aberta."
            />
          </fieldset>
          {pending.kind !== 'file' && (
            <label className="flex cursor-pointer items-center justify-between gap-3 text-body text-on-surface">
              <span>
                Iniciar agora
                <span className="block text-caption text-on-surface-variant">
                  {startNow ? 'Você entra na sessão assim que ela abrir.' : 'A sessão vai para a lista e espera quem quiser entrar.'}
                </span>
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={startNow}
                onClick={() => setStartNow((value) => !value)}
                className={switchTrackClass(startNow)}
              >
                <span className={switchKnobClass(startNow)} />
              </button>
            </label>
          )}
        </div>

        <div className="flex justify-end gap-2 border-t border-line-soft p-4">
          <Button variant="ghost" onClick={onCancel}>Cancelar</Button>
          <Button type="submit" variant="primary" icon={joinNow ? 'play_arrow' : 'check'}>{joinNow ? 'Abrir e entrar' : 'Criar sessão'}</Button>
        </div>
      </m.form>
    </m.div>
  );
}
