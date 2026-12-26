import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { DISCORD_SYNC_MESSAGES, type DiscordSyncResult } from '../lib/discordFollow';
import type { DiscordGuild } from '../lib/discordGuild';
import Icon from './ui/Icon';

const DISCORD_PATH = 'M20.317 4.3698a19.7913 19.7913 0 00-4.8851-1.5152.0741.0741 0 00-.0785.0371c-.211.3753-.4447.8648-.6083 1.2495-1.8447-.2762-3.68-.2762-5.4868 0-.1636-.3933-.4058-.8742-.6177-1.2495a.077.077 0 00-.0785-.037 19.7363 19.7363 0 00-4.8852 1.515.0699.0699 0 00-.0321.0277C.5334 9.0458-.319 13.5799.0992 18.0578a.0824.0824 0 00.0312.0561c2.0528 1.5076 4.0413 2.4228 5.9929 3.0294a.0777.0777 0 00.0842-.0276c.4616-.6304.8731-1.2952 1.226-1.9942a.076.076 0 00-.0416-.1057c-.6528-.2476-1.2743-.5495-1.8722-.8923a.077.077 0 01-.0076-.1277c.1258-.0943.2517-.1923.3718-.2914a.0743.0743 0 01.0776-.0105c3.9278 1.7933 8.18 1.7933 12.0614 0a.0739.0739 0 01.0785.0095c.1202.099.246.1981.3728.2924a.077.077 0 01-.0066.1276 12.2986 12.2986 0 01-1.873.8914.0766.0766 0 00-.0407.1067c.3604.698.7719 1.3628 1.225 1.9932a.076.076 0 00.0842.0286c1.961-.6067 3.9495-1.5219 6.0023-3.0294a.077.077 0 00.0313-.0552c.5004-5.177-.8382-9.6739-3.5485-13.6604a.061.061 0 00-.0312-.0286zM8.02 15.3312c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9555-2.4189 2.157-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.9555 2.4189-2.1569 2.4189zm7.9748 0c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9554-2.4189 2.1569-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.946 2.4189-2.1568 2.4189Z';

interface Status {
  kind: 'idle' | 'busy' | 'ok' | 'failed';
  /** Aviso do resultado (ok ou failed). */
  text?: string;
}

/** copy: copia o código da sala; sync: sincroniza na sala do canal (sala do Discord); offer: canal disponível numa sala temporária. */
type TopMode = 'copy' | 'sync' | 'offer';

const LABELS: Record<TopMode, string> = {
  copy: 'Copiar código da sala',
  sync: 'Sincronizar com o Discord',
  offer: 'Você está em um canal do Discord. Ir para a sala dele',
};

/** rail: coluna à esquerda (desktop). bar: faixa no topo (celular e janela estreita). */
type TopLayout = 'rail' | 'bar';

interface TopButtonProps {
  mode: TopMode;
  roomCode: string;
  onSyncDiscord?: () => Promise<DiscordSyncResult>;
  guild?: DiscordGuild | null;
  layout?: TopLayout;
}

/** Largura do aviso na faixa: cabe na tela com 8 px de margem. */
const BAR_BUBBLE_MAX_WIDTH = 320;

/** Um botão do topo do menu lateral, com o próprio aviso e estado. */
function TopButton({ mode, roomCode, onSyncDiscord, guild, layout = 'rail' }: TopButtonProps) {
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  /** Foto que não carregou: volta o logo do Discord. */
  const [brokenIcon, setBrokenIcon] = useState<string | null>(null);
  const [hinted, setHinted] = useState(false);
  const [place, setPlace] = useState<{ left: number; top: number; width?: number }>({ left: 0, top: 0 });
  const button = useRef<HTMLButtonElement>(null);
  const reset = useRef(0);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      window.clearTimeout(reset.current);
    };
  }, []);

  const measure = () => {
    const rect = button.current?.getBoundingClientRect();
    if (!rect) return;
    if (layout === 'bar') {
      // Faixa do topo: o aviso desce abaixo do botão e não sai da tela.
      const width = Math.min(BAR_BUBBLE_MAX_WIDTH, window.innerWidth - 16);
      const left = Math.max(8, Math.min(rect.left, window.innerWidth - 8 - width));
      setPlace({ left, top: rect.bottom + 8, width });
      return;
    }
    setPlace({ left: rect.right + 10, top: rect.top + rect.height / 2 });
  };
  const settle = (ok: boolean, text: string) => {
    if (!alive.current) return;
    measure();
    setStatus({ kind: ok ? 'ok' : 'failed', text });
    window.clearTimeout(reset.current);
    reset.current = window.setTimeout(() => setStatus({ kind: 'idle' }), ok ? 1_600 : 4_000);
  };
  const run = async () => {
    if (status.kind === 'busy') return;
    window.clearTimeout(reset.current);
    if (mode === 'copy') {
      try {
        await navigator.clipboard.writeText(roomCode);
        settle(true, 'Código copiado');
      } catch {
        settle(false, `Não deu para copiar. Código: ${roomCode}`);
      }
      return;
    }
    measure();
    setStatus({ kind: 'busy' });
    const result = (await onSyncDiscord?.().catch((): DiscordSyncResult => 'failed')) ?? 'failed';
    settle(result === 'ok', DISCORD_SYNC_MESSAGES[result]);
  };

  const label = mode !== 'copy' && guild ? `${LABELS[mode]} (${guild.name})` : LABELS[mode];
  const guildIcon = guild?.iconUrl && guild.iconUrl !== brokenIcon ? guild.iconUrl : null;
  const text = status.kind === 'busy' ? 'Sincronizando com o Discord…' : status.kind === 'idle' ? label : status.text;
  // A oferta fica destacada de forma discreta e parada, sem animação.
  const highlight = mode === 'offer' && status.kind === 'idle';
  const tone = status.kind === 'ok' ? 'text-primary'
    : status.kind === 'failed' ? 'text-red-300'
      : highlight ? 'bg-overlay/[0.06] text-on-surface'
        : 'text-on-surface-variant hover:text-on-surface';

  return (
    <>
      <button
        ref={button}
        type="button"
        aria-label={label}
        aria-busy={status.kind === 'busy'}
        onClick={() => void run()}
        onMouseEnter={() => { measure(); setHinted(true); }}
        onMouseLeave={() => setHinted(false)}
        onFocus={() => { measure(); setHinted(true); }}
        onBlur={() => setHinted(false)}
        className={`relative grid h-10 w-10 cursor-pointer place-items-center rounded-xl transition-colors duration-quick hover:bg-overlay/[0.06] ${tone}`}
      >
        {status.kind === 'ok' ? <Icon name="check" size={20} />
          : status.kind === 'failed' ? <Icon name="close" size={20} />
            : status.kind === 'busy' ? <Icon name="sync" size={20} className="animate-spin" />
              : mode === 'copy' ? <Icon name="content_copy" size={20} />
                : (
                  <>
                    {guildIcon
                      ? <img src={guildIcon} alt="" draggable={false} referrerPolicy="no-referrer" onError={() => setBrokenIcon(guildIcon)} className="h-9 w-9 rounded-[10px] object-cover" />
                      : <svg width={20} height={20} viewBox="0 0 24 24" fill="currentColor" aria-hidden><path d={DISCORD_PATH} /></svg>}
                    <span className={`absolute ${guildIcon ? '-bottom-0.5 -right-0.5' : 'bottom-[3px] right-[3px]'} grid h-[15px] w-[15px] place-items-center rounded-full bg-surface`} aria-hidden>
                      <Icon name="sync" size={10} strokeWidth={2.5} />
                    </span>
                  </>
                )}
      </button>
      <span className="sr-only" role="status">{status.kind === 'idle' ? '' : text}</span>
      {(hinted || status.kind !== 'idle') && createPortal(
        <div
          aria-hidden
          // Faixa: largura só até o limite (o texto curto não ocupa a faixa toda).
          style={layout === 'bar' ? { left: place.left, top: place.top, maxWidth: place.width } : place}
          className={layout === 'bar'
            // Faixa: o aviso desce do botão, quebra linha e cabe na largura da tela.
            ? 'pointer-events-none fixed z-[60] rounded-lg border border-line bg-surface-container-low px-3 py-2 text-caption text-on-surface shadow-float'
            : 'pointer-events-none fixed z-[60] -translate-y-1/2 whitespace-nowrap rounded-lg border border-line bg-surface-container-low px-3 py-2 text-caption text-on-surface shadow-float'}
        >
          {text}
        </div>,
        document.body,
      )}
    </>
  );
}

interface RoomTopActionProps {
  roomCode: string;
  discordMode: boolean;
  /** Canal do Discord disponível numa sala temporária: mostra o botão de sincronizar acima do de copiar. */
  discordOffer?: boolean;
  /** Servidor do Discord da sala ou da oferta. */
  discordGuild?: DiscordGuild | null;
  onSyncDiscord?: () => Promise<DiscordSyncResult>;
  layout?: TopLayout;
}

/**
 * Topo do menu lateral. Sala do Discord: só sincroniza. Sala temporária: copia o código e, com
 * canal disponível, mostra também a oferta de sincronizar logo acima.
 */
export default function RoomTopAction({ roomCode, discordMode, discordOffer = false, discordGuild = null, onSyncDiscord, layout = 'rail' }: RoomTopActionProps) {
  const showOffer = !discordMode && discordOffer;
  return (
    <div className={layout === 'bar' ? 'flex items-center gap-1' : 'flex flex-col items-center gap-2'}>
      {showOffer && <TopButton mode="offer" guild={discordGuild} roomCode={roomCode} onSyncDiscord={onSyncDiscord} layout={layout} />}
      <TopButton mode={discordMode ? 'sync' : 'copy'} guild={discordGuild} roomCode={roomCode} onSyncDiscord={onSyncDiscord} layout={layout} />
    </div>
  );
}
