import { STAGE_MODES, type StageMode } from '../lib/stageMode';
import Icon from './ui/Icon';

interface StageModeSwitchProps {
  mode: StageMode;
  onChange: (mode: StageMode) => void;
  /** Mostra um ponto no modo que tem novidade (ex.: watch party aberta pela sala). */
  attention?: StageMode | null;
  hidden?: boolean;
}

/** Troca o que o palco mostra. Cada pessoa escolhe o seu modo. */
export default function StageModeSwitch({ mode, onChange, attention = null, hidden = false }: StageModeSwitchProps) {
  return (
    <div
      role="tablist"
      aria-label="Modo do palco"
      className={`absolute top-3 left-1/2 -translate-x-1/2 z-20 flex items-center gap-1 rounded-xl border border-line bg-surface/90 p-1 backdrop-blur-md shadow-modal transition-opacity duration-medium ${
        hidden ? 'pointer-events-none opacity-0' : 'opacity-100'
      }`}
    >
      {STAGE_MODES.map((item) => {
        const active = item.id === mode;
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(item.id)}
            className={`relative inline-flex h-7 items-center gap-2 rounded-lg px-3 text-label font-semibold transition-colors duration-quick ${
              active
                ? 'bg-primary-container text-on-primary'
                : 'text-on-surface-variant hover:bg-overlay/[0.06] hover:text-on-surface'
            }`}
          >
            <Icon name={item.icon} size={14} />
            {item.label}
            {!active && attention === item.id && (
              <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-primary-container ring-2 ring-surface" aria-label="novidade" />
            )}
          </button>
        );
      })}
    </div>
  );
}
