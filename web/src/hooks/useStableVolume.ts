import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { loadStableVolumePref, saveStableVolumePref } from '../lib/party/stableVolume';
import { partyErrorText, partyLog } from '../lib/party/partyLog';

/**
 * Volume estável (compressor) no mpv, só para vídeo do YouTube. Cada vídeo é um mpv novo:
 * quando fica pronto, reaplica a preferência se estiver ligada.
 */
export function useStableVolume(ready: boolean): { on: boolean; toggle: () => void } {
  const [on, setOn] = useState(loadStableVolumePref);
  /** Já pedimos o filtro nesta abertura: desligar precisa tirar, mesmo com o pedido a caminho. */
  const requestedRef = useRef(false);
  /** O que vale agora; `null` = nenhum vídeo do YouTube aberto. */
  const wantedRef = useRef<boolean | null>(null);
  /** Um pedido por vez: ligar e desligar rápido não pode chegar fora de ordem. */
  const queueRef = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    if (!ready) {
      // Fechou ou trocou de vídeo: o próximo mpv começa sem filtro.
      requestedRef.current = false;
      return;
    }
    // Desligado e nunca ligado nesta abertura: não chama nada.
    if (!on && !requestedRef.current) return;
    requestedRef.current = true;
    wantedRef.current = on;
    queueRef.current = queueRef.current.then(async () => {
      // Mudou enquanto esperava: o pedido seguinte resolve.
      if (wantedRef.current !== on) return;
      await invoke('native_mpv_set_stable_volume', { enabled: on });
    }).catch((reason) => {
      partyLog('mpv: volume estável falhou', { error: partyErrorText(reason) }, 'warn');
    });
    return () => { wantedRef.current = null; };
  }, [ready, on]);

  const toggle = () => {
    const next = !on;
    saveStableVolumePref(next);
    setOn(next);
  };
  return { on, toggle };
}
