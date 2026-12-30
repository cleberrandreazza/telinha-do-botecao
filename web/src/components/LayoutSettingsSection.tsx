import { switchKnobClass, switchTrackClass } from './ui/switchStyles';

interface LayoutSettingsSectionProps {
  desktop: boolean;
  titlebar: 'app' | 'native';
  sidebarExpanded: boolean;
  dockExpanded: boolean;
  onTitlebarChange: (value: 'app' | 'native') => void;
  onSidebarExpandedChange: (value: boolean) => void;
  onDockExpandedChange: (value: boolean) => void;
}

export default function LayoutSettingsSection({
  desktop,
  titlebar,
  sidebarExpanded,
  dockExpanded,
  onTitlebarChange,
  onSidebarExpandedChange,
  onDockExpandedChange,
}: LayoutSettingsSectionProps) {
  return (
    <div className="flex flex-col gap-4">
      <div data-setting="sidebar-expanded" className="rounded-xl bg-surface-container/60 border border-outline-variant/30 p-3 flex items-center justify-between gap-3">
        <div className="flex flex-col gap-0.5 pr-3">
          <span id="layout-sidebar-expanded-label" className="font-body-md text-body text-on-surface font-medium leading-none">Barra lateral expandida</span>
          <span className="text-caption pt-0.5 text-on-surface-variant">Deixa pessoas e eventos numa coluna aberta à esquerda, como na versão antiga. Desligado fica o trilho compacto de hoje.</span>
        </div>
        <button
          type="button"
          role="switch"
          aria-labelledby="layout-sidebar-expanded-label"
          aria-checked={sidebarExpanded}
          onClick={() => onSidebarExpandedChange(!sidebarExpanded)}
          className={switchTrackClass(sidebarExpanded)}
        >
          <span className={switchKnobClass(sidebarExpanded)} />
        </button>
      </div>

      <div data-setting="dock-expanded" className="rounded-xl bg-surface-container/60 border border-outline-variant/30 p-3 flex items-center justify-between gap-3">
        <div className="flex flex-col gap-0.5 pr-3">
          <span id="layout-dock-expanded-label" className="font-body-md text-body text-on-surface font-medium leading-none">Menu da sala expandido</span>
          <span className="text-caption pt-0.5 text-on-surface-variant">Mostra os controles da sala (câmera, tela, microfone e áudio) sempre abertos no canto, como na versão antiga. Desligado fica só a foto de perfil.</span>
        </div>
        <button
          type="button"
          role="switch"
          aria-labelledby="layout-dock-expanded-label"
          aria-checked={dockExpanded}
          onClick={() => onDockExpandedChange(!dockExpanded)}
          className={switchTrackClass(dockExpanded)}
        >
          <span className={switchKnobClass(dockExpanded)} />
        </button>
      </div>

      {desktop && (
        <div data-setting="titlebar" className="rounded-xl bg-surface-container/60 border border-outline-variant/30 p-3 flex flex-col gap-2">
          <div className="flex flex-col gap-0.5">
            <span id="layout-titlebar-label" className="font-body-md text-body text-on-surface font-medium leading-none">Barra da janela</span>
            <span className="text-caption pt-0.5 text-on-surface-variant">A nativa mostra a barra do Windows; a do app fica escondida até encostar no topo.</span>
          </div>
          <div role="radiogroup" aria-labelledby="layout-titlebar-label" className="grid grid-cols-2 gap-2">
            {([
              { value: 'app', label: 'Do app (como hoje)' },
              { value: 'native', label: 'Nativa do Windows' },
            ] as const).map((option) => {
              const active = titlebar === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => onTitlebarChange(option.value)}
                  className={
                    'px-3 py-2 rounded-lg text-body font-medium transition-colors ' +
                    (active
                      ? 'bg-primary/15 text-on-surface ring-1 ring-inset ring-primary/50'
                      : 'bg-surface-container-high/50 text-on-surface-variant hover:bg-surface-container-high')
                  }
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
