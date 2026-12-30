import { THEMES, swatchBackground, type ThemeId, type ThemePreference } from '../lib/theme';
import Icon from './ui/Icon';
import { switchKnobClass, switchTrackClass } from './ui/switchStyles';

interface ThemeSettingsTabProps {
  preference: ThemePreference;
  onChange: (next: ThemePreference) => void;
}

export default function ThemeSettingsTab({ preference, onChange }: ThemeSettingsTabProps) {
  const manual = !preference.followSystem;
  const choose = (id: ThemeId) => onChange({ followSystem: false, id });

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between p-3 rounded-xl bg-surface-container/60 border border-outline-variant/30">
        <div className="flex flex-col gap-0.5 pr-3">
          <span id="theme-system-label" className="font-body-md text-body text-on-surface font-medium leading-none">Seguir o sistema</span>
          <span className="text-caption pt-0.5 text-on-surface-variant">Claro ou escuro, conforme o Windows. Desliga ao escolher um tema.</span>
        </div>
        <button
          type="button"
          role="switch"
          aria-labelledby="theme-system-label"
          aria-checked={preference.followSystem}
          onClick={() => onChange({ ...preference, followSystem: !preference.followSystem })}
          className={switchTrackClass(preference.followSystem)}
        >
          <span className={switchKnobClass(preference.followSystem)} />
        </button>
      </div>

      <div role="radiogroup" aria-label="Temas" className="grid grid-cols-2 gap-2">
        {THEMES.map((theme) => {
          const active = manual && preference.id === theme.id;
          return (
            <button
              key={theme.id}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => choose(theme.id)}
              className={`flex items-center gap-3 px-3 py-3 rounded-xl text-left transition-[background-color,border-color,transform] duration-fast ease-out hover:-translate-y-px active:scale-[0.98] cursor-pointer ${
                active
                  ? 'bg-primary/10 border-2 border-primary animate-select-pop'
                  : 'bg-surface-container border-2 border-transparent hover:border-outline-variant'
              }`}
            >
              <span
                aria-hidden="true"
                className="relative shrink-0 w-9 h-9 rounded-lg ring-1 ring-inset ring-outline-variant/60"
                style={{ background: swatchBackground(theme.id) }}
              />
              <span className={`flex-1 min-w-0 truncate font-body-md text-body font-medium ${active ? 'text-primary' : 'text-on-surface'}`}>{theme.label}</span>
              {active && <Icon name="check" size={18} className="text-primary shrink-0" />}
            </button>
          );
        })}
      </div>
      <span className="font-body-sm text-label text-on-surface-variant">
        A pré-visualização é imediata. Cancelar volta ao tema anterior; Salvar mantém neste computador.
      </span>
    </div>
  );
}
