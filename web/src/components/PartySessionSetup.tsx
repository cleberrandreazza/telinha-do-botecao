import { useRef, useState } from 'react';
import { switchKnobClass, switchTrackClass } from './ui/switchStyles';
import { imageFileToPoster } from '../lib/party/partyPoster';
import type { PartyStartOptions } from '../lib/party/partyTypes';
import Button from './ui/Button';
import IconButton from './ui/IconButton';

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
export default function PartySessionSetup({ pending, onCancel, onConfirm }: { pending: PendingSessionStart; onCancel: () => void; onConfirm: (joinNow: boolean) => void }) {
  const [name, setName] = useState('');
  const [poster, setPoster] = useState('');
  // Desligado por padrão: canal de voz só quando a pessoa pede (ou escolhe "Só o canal").
  const [voiceChannel, setVoiceChannel] = useState(false);
  const [audience, setAudience] = useState<'room' | 'channel'>('room');
  // Desligado: a sessão vai para a lista e espera. Arquivo local sempre entra (quem cria é a fonte).
  const [startNow, setStartNow] = useState(false);
  const joinNow = startNow || pending.kind === 'file';
  const thumbRef = useRef<HTMLInputElement>(null);
  const cover = poster || pending.art;

  function confirm() {
    const clean = name.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 120);
    pending.start({
      ...(clean ? { name: clean } : {}),
      ...(poster ? { poster } : {}),
      voiceChannel: voiceChannel || audience === 'channel',
      audience,
      joinNow,
    });
    onConfirm(joinNow);
  }

  return (
    <div className="absolute inset-0 z-50 flex animate-fade-in items-center justify-center bg-black/70 p-4" onClick={onCancel}>
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="party-setup-title"
        onClick={(event) => event.stopPropagation()}
        onSubmit={(event) => {
          event.preventDefault();
          confirm();
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') onCancel();
        }}
        className="w-full max-w-lg animate-pop-in overflow-hidden rounded-3xl border border-line bg-surface shadow-modal"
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

        <div className="grid gap-4 p-5">
          {pending.warning && (
            <p role="status" className="rounded-lg border border-amber-400/40 bg-amber-950/60 px-3 py-2 text-label text-amber-100">{pending.warning}</p>
          )}
          <label className="grid gap-1.5">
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
              aria-checked={voiceChannel || audience === 'channel'}
              onClick={() => {
                const next = !(voiceChannel || audience === 'channel');
                setVoiceChannel(next);
                if (!next) setAudience('room');
              }}
              className={switchTrackClass(voiceChannel || audience === 'channel')}
            >
              <span className={switchKnobClass(voiceChannel || audience === 'channel')} />
            </button>
          </label>
          <fieldset className="grid grid-cols-2 gap-2">
            <legend className="sr-only">Quem vê a sessão</legend>
            {([
              ['room', 'Toda a sala', 'Aparece para todo mundo'],
              ['channel', 'Só o canal', 'Só quem está no canal de voz'],
            ] as const).map(([value, label, hint]) => (
              <button
                key={value}
                type="button"
                aria-pressed={audience === value}
                onClick={() => {
                  setAudience(value);
                  if (value === 'channel') setVoiceChannel(true);
                }}
                className={`rounded-xl border px-3 py-2.5 text-left transition-colors duration-quick ${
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
      </form>
    </div>
  );
}
