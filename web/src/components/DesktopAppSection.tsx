import { useEffect, useState } from 'react';
import { peekDesktopPrefs, readDesktopPrefs, writeDesktopPrefs, type DesktopPrefs, type DesktopPrefsPatch } from '../lib/desktopPrefs';
import { relayShareEnabled, setRelayShareEnabled } from '../lib/relayPath';
import { switchKnobClass, switchTrackClass } from './ui/switchStyles';
import { FeedbackBanner } from './ui/FeedbackBanner';

function PrefRow({
  anchor,
  title,
  desc,
  checked,
  disabled,
  onChange,
}: {
  anchor: string;
  title: string;
  desc: string;
  checked: boolean;
  disabled: boolean;
  onChange: (next: boolean) => void;
}) {
  const id = `pref-${anchor}`;
  return (
    <div data-setting={anchor} className="flex items-center justify-between p-3 rounded-xl bg-surface-container/60 border border-outline-variant/30">
      <div className="flex flex-col gap-0.5 pr-3">
        <span id={id} className="font-body-md text-body text-on-surface font-medium leading-none">{title}</span>
        <span className="text-caption pt-0.5 text-on-surface-variant">{desc}</span>
      </div>
      <button
        type="button"
        role="switch"
        aria-labelledby={id}
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={`${switchTrackClass(checked)} disabled:opacity-45 disabled:cursor-not-allowed`}
      >
        <span className={switchKnobClass(checked)} />
      </button>
    </div>
  );
}

/** "Iniciar com o Windows" e "Minimizar para a bandeja ao fechar". Aplicam na hora (são do Windows, não do Salvar). */
export default function DesktopAppSection() {
  const [prefs, setPrefs] = useState<DesktopPrefs | null>(() => peekDesktopPrefs());
  const [relayShare, setRelayShare] = useState(() => relayShareEnabled());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void readDesktopPrefs().then((value) => {
      if (alive) setPrefs(value ?? { supported: false, autostart: false, closeToTray: false });
    });
    return () => { alive = false; };
  }, []);

  const apply = async (patch: DesktopPrefsPatch) => {
    setBusy(true);
    setError(null);
    try {
      setPrefs(await writeDesktopPrefs(patch));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Não foi possível salvar esta opção.');
    } finally {
      setBusy(false);
    }
  };

  const supported = prefs?.supported === true;
  const disabled = !supported || busy;

  return (
    <>
      <PrefRow
        anchor="autostart"
        title="Iniciar com o Windows"
        desc="Abre o Telinha ao entrar no Windows, já minimizado na bandeja."
        checked={prefs?.autostart ?? false}
        disabled={disabled}
        onChange={(autostart) => void apply({ autostart })}
      />
      <PrefRow
        anchor="close-to-tray"
        title="Minimizar para a bandeja ao fechar"
        desc="O X esconde a janela em vez de fechar o app. Para sair de vez, use Sair no ícone da bandeja."
        checked={prefs?.closeToTray ?? false}
        disabled={disabled}
        onChange={(closeToTray) => void apply({ closeToTray })}
      />
      <PrefRow
        anchor="relay-share"
        title="Ajudar a repassar as lives"
        desc="Em lives com mais gente, seu app usa parte do seu upload para enviar o vídeo a outras pessoas da sala. Desligue se a sua internet for limitada."
        checked={relayShare}
        disabled={false}
        onChange={(next) => {
          try {
            setRelayShareEnabled(next);
            setRelayShare(next);
          } catch {
            setError('Não foi possível salvar esta opção.');
          }
        }}
      />
      {prefs && !supported && (
        <p className="text-caption leading-snug text-on-surface-variant">
          Iniciar com o Windows e bandeja só funcionam no app instalado, não no modo de desenvolvimento.
        </p>
      )}
      {error && <FeedbackBanner tone="error" message={error} />}
      <p className="text-caption leading-snug text-on-surface-variant">Estas opções valem na hora, sem precisar de Salvar.</p>
    </>
  );
}
