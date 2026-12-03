import { useRef, useState, type DragEvent } from 'react';
import { formatWarning } from '../lib/party/partyFormats';
import Button from './ui/Button';
import PartyCatalog from './PartyCatalog';
import Icon from './ui/Icon';

type Tab = 'file' | 'url' | 'catalog';

interface PartySourcePickerProps {
  onPickFile: (file: File) => void;
  onPickUrl: (url: string, title?: string) => void;
  error?: string | null;
  sharedPlugins?: string[];
  onSharePlugin?: (pluginId: string) => void;
}

const ACCEPT = 'video/*,.mkv,.mp4,.webm,.mov,.m4v';

/** Fluxo de escolha: arquivo do computador (vai P2P para a sala) ou link direto de vídeo. */
export default function PartySourcePicker({
  onPickFile,
  onPickUrl,
  error = null,
  sharedPlugins = [],
  onSharePlugin = () => undefined,
}: PartySourcePickerProps) {
  const [tab, setTab] = useState<Tab>('file');
  const [dragging, setDragging] = useState(false);
  const [picked, setPicked] = useState<File | null>(null);
  const [url, setUrl] = useState('');
  const [title, setTitle] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  const warning = picked ? formatWarning(picked.name) : null;

  const choose = (file: File | undefined) => {
    if (file) setPicked(file);
  };

  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    setDragging(false);
    choose(event.dataTransfer.files[0]);
  };

  const tabClass = (active: boolean) =>
    `h-8 whitespace-nowrap rounded-lg px-3 text-label font-semibold transition-colors duration-quick ${
      active ? 'bg-surface-container-highest text-on-surface' : 'text-on-surface-variant hover:text-on-surface'
    }`;

  return (
    <div className="w-full max-w-lg rounded-2xl border border-line bg-surface p-5 shadow-modal">
      <h2 className="text-callout font-semibold text-on-surface">O que a sala vai assistir?</h2>
      <p className="mt-1 text-label text-on-surface-variant">
        Escolha um vídeo. Todo mundo assiste junto, qualquer um pode pausar e o volume é de cada um.
      </p>

      <div className="mt-4 flex gap-1" role="tablist" aria-label="Origem do vídeo">
        <button type="button" role="tab" aria-selected={tab === 'file'} className={tabClass(tab === 'file')} onClick={() => setTab('file')}>
          Arquivo
        </button>
        <button type="button" role="tab" aria-selected={tab === 'url'} className={tabClass(tab === 'url')} onClick={() => setTab('url')}>
          Link
        </button>
        <button type="button" role="tab" aria-selected={tab === 'catalog'} className={tabClass(tab === 'catalog')} onClick={() => setTab('catalog')}>
          Catálogo
        </button>
        <button type="button" role="tab" disabled title="Em breve" className={`${tabClass(false)} cursor-not-allowed opacity-45`}>
          Magnet · em breve
        </button>
      </div>

      {tab === 'catalog' ? (
        <PartyCatalog sharedPlugins={sharedPlugins} onSharePlugin={onSharePlugin} onPickUrl={onPickUrl} />
      ) : tab === 'file' ? (
        <div className="mt-3">
          <div
            onDragOver={(event) => {
              event.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
            className={`flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed px-4 py-8 text-center transition-colors duration-quick ${
              dragging ? 'border-primary bg-primary/10' : 'border-line-strong bg-surface-container'
            }`}
          >
            <Icon name="upload_file" size={28} className="text-on-surface-variant" />
            {picked ? (
              <p className="max-w-full truncate text-body font-semibold text-on-surface" title={picked.name}>
                {picked.name}
              </p>
            ) : (
              <p className="text-body text-on-surface-variant">Arraste o vídeo aqui ou escolha no computador</p>
            )}
            <Button variant="secondary" size="sm" onClick={() => inputRef.current?.click()}>
              {picked ? 'Trocar arquivo' : 'Escolher arquivo'}
            </Button>
            <input
              ref={inputRef}
              type="file"
              accept={ACCEPT}
              className="hidden"
              onChange={(event) => {
                choose(event.target.files?.[0]);
                event.target.value = '';
              }}
            />
          </div>
          {warning && (
            <p role="status" className="mt-2 rounded-lg border border-amber-400/40 bg-amber-950/60 px-3 py-2 text-label text-amber-100">
              {warning}
            </p>
          )}
          <p className="mt-2 text-caption text-subtle">
            O arquivo fica no seu computador e é repartido entre quem entrar, então o seu upload não multiplica com o tamanho da sala.
          </p>
          <div className="mt-4 flex justify-end">
            <Button variant="primary" disabled={!picked} onClick={() => picked && onPickFile(picked)}>
              Começar watch party
            </Button>
          </div>
        </div>
      ) : (
        <form
          className="mt-3 flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (url.trim()) onPickUrl(url.trim(), title.trim() || undefined);
          }}
        >
          <label className="flex flex-col gap-1 text-label text-on-surface-variant">
            Link direto do vídeo (.mp4, .webm)
            <input
              value={url}
              onChange={(event) => setUrl(event.target.value)}
              placeholder="https://…/filme.mp4"
              inputMode="url"
              className="h-9 rounded-lg border border-line bg-surface-container px-3 text-body text-on-surface placeholder:text-subtle"
            />
          </label>
          <label className="flex flex-col gap-1 text-label text-on-surface-variant">
            Título (opcional)
            <input
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              maxLength={120}
              className="h-9 rounded-lg border border-line bg-surface-container px-3 text-body text-on-surface"
            />
          </label>
          <p className="text-caption text-subtle">
            Cada pessoa baixa direto do link, então ele precisa estar acessível para todos. O Telinha não busca nem indica filmes.
          </p>
          <div className="flex justify-end">
            <Button type="submit" variant="primary" disabled={!url.trim()}>
              Começar watch party
            </Button>
          </div>
        </form>
      )}

      {error && (
        <p role="alert" className="mt-3 rounded-lg border border-red-400/40 bg-red-950/50 px-3 py-2 text-label text-red-200">
          {error}
        </p>
      )}
    </div>
  );
}
