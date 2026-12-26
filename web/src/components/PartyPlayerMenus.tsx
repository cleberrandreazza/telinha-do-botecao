import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { PartyState } from '../lib/party/partyTypes';
import { videoFitLabel, type VideoFitMode } from '../lib/videoFit';
import { PartyThumb, sessionArt } from './PartySessions';
import { PartyWaitingPeople, usePartySessionUi } from './PartySessionUi';
import Button from './ui/Button';
import Icon from './ui/Icon';
import { PlayerButton } from './ui/PlayerButton';

/**
 * Controles da direita iguais nos quatro players da sessão (filme no app, filme no navegador,
 * YouTube e Vimeo): velocidade, áudio, legendas, qualidade, episódios, fontes e enquadramento.
 * Cada player só informa o que a própria fonte sabe fazer.
 */
export type PartyMenu = 'speed' | 'audio' | 'subtitles' | 'quality';

export const PARTY_RATES = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

export interface PlayerChoice {
  id: string;
  label: string;
  hd?: boolean;
}

function HdMark({ className = '' }: { className?: string }) {
  return <span className={`text-micro font-bold text-red-500 ${className}`}>HD</span>;
}

/** Lista de escolha única, com o item atual marcado. */
export function PlayerChoices({ options, current, onPick }: { options: PlayerChoice[]; current: string; onPick: (id: string) => void }) {
  return (
    <>
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          role="menuitemradio"
          aria-checked={option.id === current}
          onClick={() => onPick(option.id)}
          className="flex h-9 w-full cursor-pointer items-center gap-2 rounded-lg px-2 text-left text-label tabular-nums hover:bg-surface-container-high"
        >
          <Icon name="check" size={16} className={option.id === current ? 'text-primary' : 'invisible'} />
          <span className="whitespace-nowrap">{option.label}</span>
          {option.hd && <HdMark />}
        </button>
      ))}
    </>
  );
}

/** Distância mínima entre o menu e as bordas do player (px). */
const MENU_EDGE_PX = 8;

/**
 * Menu que abre preso ao botão (alinhado à direita). No celular o botão fica à esquerda e o menu
 * sairia da tela: depois de abrir, mede o menu e desloca na horizontal para caber no player.
 * Em tela larga a medição dá zero e o menu fica igual.
 */
function PlayerPopover({ label, onClose, children }: { label: string; onClose: () => void; children: ReactNode }) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [shift, setShift] = useState(0);
  const [, setLayoutTick] = useState(0);

  // Girar o aparelho muda a largura do player: remede no próximo render.
  useEffect(() => {
    const onResize = () => setLayoutTick((tick) => tick + 1);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Sem dependências de propósito: a cada render mede a posição real (já com o deslocamento aplicado).
  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    // O menu fica dentro da barra do player (`player-chrome`), que tem a largura do player inteiro.
    const player = menu.closest('.player-chrome')?.getBoundingClientRect();
    const boxLeft = player?.left ?? 0;
    const boxWidth = player?.width ?? window.innerWidth;
    const rect = menu.getBoundingClientRect();
    const natural = rect.left - shift;
    const min = boxLeft + MENU_EDGE_PX;
    const max = boxLeft + boxWidth - MENU_EDGE_PX - rect.width;
    const left = Math.max(min, Math.min(natural, max));
    const next = left - natural;
    if (Math.abs(next - shift) > 0.5) setShift(next);
  });

  return (
    <>
      <button type="button" tabIndex={-1} aria-label={`Fechar ${label.toLowerCase()}`} className="fixed inset-0 z-20 cursor-default" onClick={onClose} />
      <div
        ref={menuRef}
        role="menu"
        aria-label={label}
        style={shift ? { transform: `translateX(${shift}px)` } : undefined}
        className="absolute bottom-12 right-0 z-30 max-h-[60vh] min-w-36 max-w-[calc(100vw-16px)] overflow-y-auto rounded-xl border border-line bg-surface p-1 text-on-surface shadow-modal [text-shadow:none]"
      >
        {children}
      </div>
    </>
  );
}

interface PartyBarExtrasProps {
  menu: PartyMenu | null;
  setMenu: (menu: PartyMenu | null) => void;
  /** Só quem conduz muda a velocidade da sala. */
  speed?: { rate: number; rates?: number[]; onPick: (rate: number) => void };
  audioLabel?: string;
  /** `available: false` desabilita o botão: o vídeo não tem legenda para escolher. */
  subtitles: { on: boolean; available: boolean; label?: string };
  /** Ausente quando a fonte tem uma qualidade só. */
  quality?: { options: PlayerChoice[]; current: string; hd?: boolean; onPick: (id: string) => void; footer?: ReactNode };
  onOpenEpisodes?: () => void;
  onOpenSources?: () => void;
  fit: { mode: VideoFitMode; onCycle: () => void };
}

export function PartyBarExtras({ menu, setMenu, speed, audioLabel, subtitles, quality, onOpenEpisodes, onOpenSources, fit }: PartyBarExtrasProps) {
  const toggle = (next: PartyMenu) => setMenu(menu === next ? null : next);
  const close = () => setMenu(null);
  return (
    <>
      {speed && (
        <div data-bar-optional className="relative shrink-0">
          <Button variant={menu === 'speed' ? 'secondary' : 'ghost'} size="sm" aria-label={`Velocidade: ${speed.rate}x`} aria-expanded={menu === 'speed'} onClick={() => toggle('speed')}>{speed.rate}x</Button>
          {menu === 'speed' && (
            <PlayerPopover label="Velocidade" onClose={close}>
              <PlayerChoices
                options={(speed.rates ?? PARTY_RATES).map((rate) => ({ id: String(rate), label: `${rate}x` }))}
                current={String(speed.rate)}
                onPick={(id) => { close(); speed.onPick(Number(id)); }}
              />
            </PlayerPopover>
          )}
        </div>
      )}
      <PlayerButton icon="headset" label={audioLabel ? `Áudio: ${audioLabel}` : 'Áudio'} variant={menu === 'audio' ? 'active' : 'ghost'} onClick={() => toggle('audio')} />
      <PlayerButton icon="closed_caption" label={!subtitles.available ? 'Sem legendas neste vídeo' : subtitles.label ? `Legendas: ${subtitles.label}` : 'Legendas'} disabled={!subtitles.available} variant={menu === 'subtitles' || subtitles.on ? 'active' : 'ghost'} onClick={() => toggle('subtitles')} />
      {quality && (
        <div className="relative shrink-0">
          <PlayerButton icon="settings" label="Qualidade" variant={menu === 'quality' ? 'active' : 'ghost'} onClick={() => toggle('quality')} />
          {quality.hd && <HdMark className="pointer-events-none absolute right-0 top-0 leading-none" />}
          {menu === 'quality' && (
            <PlayerPopover label="Qualidade" onClose={close}>
              <PlayerChoices options={quality.options} current={quality.current} onPick={(id) => { close(); quality.onPick(id); }} />
              {quality.footer}
            </PlayerPopover>
          )}
        </div>
      )}
      {onOpenEpisodes && <span data-bar-optional><PlayerButton icon="layers" label="Episódios" variant="ghost" onClick={onOpenEpisodes} /></span>}
      {onOpenSources && <span data-bar-optional><PlayerButton icon="cloud" label="Fontes" variant="ghost" onClick={onOpenSources} /></span>}
      <span data-bar-optional><PlayerButton icon={fit.mode.icon} label={videoFitLabel(fit.mode)} variant="ghost" onClick={fit.onCycle} /></span>
    </>
  );
}

/** Janela de áudio e de legendas por cima do vídeo, acima da barra. Clicar fora fecha. */
export function PartyPlayerSheet({ kind, onClose, children }: { kind: 'audio' | 'subtitles'; onClose: () => void; children: ReactNode }) {
  return (
    <div className="party-center absolute inset-x-0 bottom-24 top-0 z-40 flex items-end justify-center px-3 pt-3" onClick={onClose}>
      <div
        role="dialog"
        aria-label={kind === 'audio' ? 'Áudio' : 'Legendas'}
        onClick={(event) => event.stopPropagation()}
        className={`w-full cursor-auto overflow-hidden rounded-2xl border border-line bg-surface/95 p-4 text-left text-on-surface shadow-modal ${kind === 'audio' ? 'max-w-md' : 'h-[min(28rem,100%)] max-w-3xl'}`}
      >
        {children}
      </div>
    </div>
  );
}

/** Campo de texto, painel, menu ou janela aberta: a tecla é deles, não do player. */
export function playerIgnoresKey(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || Boolean(target.closest('input, textarea, select, aside, [role="dialog"], [role="alertdialog"], [role="menu"]'));
}

/** Espaço toca ou pausa e Esc fecha o menu, igual em todos os players. */
export function usePartyPlayerKeys({ hidden = false, onToggle, menu, setMenu }: { hidden?: boolean; onToggle: () => void; menu: PartyMenu | null; setMenu: (menu: PartyMenu | null) => void }) {
  const latest = useRef({ onToggle, menu, setMenu });
  latest.current = { onToggle, menu, setMenu };
  useEffect(() => {
    // Escondida pelo PET, a Room não reage às teclas da interface visível.
    if (hidden) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && latest.current.menu) {
        event.preventDefault();
        latest.current.setMenu(null);
        return;
      }
      if (event.code !== 'Space' || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
      if (playerIgnoresKey(event.target)) return;
      event.preventDefault();
      latest.current.onToggle();
    };
    // Captura: roda antes do Esc que fecha o painel da sessão.
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [hidden]);
}

/** Carregando: canto de baixo, sobe quando a barra aparece. */
export function PartyPlayerSpinner({ raised }: { raised: boolean }) {
  return (
    <div role="status" aria-label="Carregando o vídeo" className={`pointer-events-none absolute left-6 z-30 text-white/90 ${raised ? 'bottom-24' : 'bottom-6'}`}>
      <Icon name="progress_activity" size={28} className="animate-spin" />
    </div>
  );
}

/** Pausa e abertura do YouTube e do Vimeo: capa escurecida e título, sem as sugestões do site. */
export function PartyEmbedCover({ party, children }: { party: PartyState; children?: ReactNode }) {
  const ui = usePartySessionUi();
  return (
    <span className="party-center pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-8 overflow-hidden px-8 text-center">
      <PartyThumb sources={sessionArt(party, 'hero')} loaderClassName="hidden" className="absolute inset-0 h-full w-full object-cover" />
      <span aria-hidden className="absolute inset-0 bg-black/70" />
      <span className="relative max-w-xl text-hero font-bold text-white">{ui?.heading.main ?? party.source.title}</span>
      {children}
      <span className="relative"><PartyWaitingPeople /></span>
    </span>
  );
}
