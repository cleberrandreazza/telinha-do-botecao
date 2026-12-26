# Janelas desktop (Tauri): janelas soltas, sincronização e Pet

Leia antes de criar ou alterar qualquer `WebviewWindow`, tela aberta pelo Pet ou evento entre janelas.

## 1. Janelas soltas (pop-out)

Sempre que um componente ou modal existente precisar ser aberto como janela solta (`WebviewWindow`), **é proibido criar um novo componente de UI ou reescrever o JSX/layout**.

### Componente único e encaixe na janela

- A janela solta DEVE importar e renderizar exatamente o mesmo componente React da interface principal (ex.: `StatsPanel.tsx`, `BroadcasterSelfPip.tsx`, `ChatPanel.tsx`).
- Use uma prop booleana de modo janela no componente existente (ex.: `fillWindow?: boolean` ou `standalone?: boolean`), mantendo 100% dos tokens de tema, cores, badges e tipografia.
- Com essa prop ativa:
  - **Remova estilos de card/modal flutuante:** `rounded-xl`, `rounded-2xl`, `border`, `shadow-modal`, `animate-pop-in`, `aspect-video` fixo, `max-w-*`, `max-h-*` e fundos translúcidos (`bg-black/85`, `backdrop-blur-*`).
  - **Preencha 100% da janela:** container raiz `h-full w-full` com `bg-background` sólido, sem wrappers de centralização (`items-center justify-center`) nem margens/paddings sobrando.
- Nunca crie cabeçalhos HTML duplicados; reutilize o cabeçalho do próprio componente.

### Janela sem bordas e arrasto nativo (WebView2 + Tauri v2)

- TODA janela solta, criada em Rust ou TypeScript, DEVE usar **`decorations: false`** (igual à `main` em `tauri.conf.json`).
- Use `<AppTitlebar>` de `web/src/components/ui/AppWindowControls.tsx` como barra superior em toda tela ou janela desktop. Um clique na área livre arrasta a janela e dois maximizam ou restauram (`web/src/lib/windowDrag.ts`). Não some `data-tauri-drag-region`: os dois reagiriam ao mesmo clique e a janela voltaria ao tamanho anterior; botões, campos e elementos com `[data-no-drag]` continuam interativos.
- Use `<AppWindowControls>` do mesmo arquivo para Minimizar, Maximizar/Restaurar e Fechar. Não crie botões `X` ou de maximizar personalizados. Passe `onClose` quando o fechamento precisar de ação específica; sem ela, o controle oculta a `main` ou fecha a janela secundária atual.
- `tone="theme"` sobre superfícies do tema e `tone="overlay"` sobre vídeo ou fundos escuros. Controles Windows de `46px × 32px`, ícones de `10px`.
- A `main` também usa `decorations: false` (sem moldura do Windows). A Home e a sala não têm barra fixa: o `HoverTitlebar` (`web/src/components/ui/HoverTitlebar.tsx`) desce por cima do conteúdo ao encostar no topo. Só o contorno da janela segue a cor do tema (`useWindowBorderTheme`).

### Permissões (`src-tauri/capabilities/default.json`)

- `"windows": ["*"]` (ou o `label` explícito da nova janela) e, em `"permissions"`: `"core:window:allow-start-dragging"`, `"core:window:allow-close"`, `"core:window:allow-minimize"`, `"core:window:allow-maximize"`, `"core:window:allow-toggle-maximize"` e `"core:window:allow-is-maximized"`.
- Com `AppWindowControls` ativo, conceda também `"os:allow-platform"` (detecção de plataforma do `tauri-controls`).

### Ponte de estado

- Cada `WebviewWindow` roda em processo web isolado. A `main` publica estado/props via `@tauri-apps/api/event` (`emitTo` / `emit`); a janela solta é só *espelho reativo* (`listen`), repassando os dados para as props do componente original.
- `MediaStream` não é serializável: sincronize via frames (`canvas`/dataUrl/ImageBitmap) ou canal nativo/loopback WebRTC. Nunca deixe a janela sem conexão com a fonte ativa.

## 2. Sincronização global de estado (main ↔ janelas soltas e Pet)

A janela `main` é a **única fonte da verdade** para sala, chamadas, transmissões e Watch Party. Janelas auxiliares (`pet-tool-preview`, `pet-tool-diagnostics`, Pet e futuras) ficam 100% sincronizadas com:

1. **Ciclo de vida da transmissão:** ao iniciar ou **encerrar** (botão da barra, fim da captura nativa WGC no Rust ou `onended` da track no navegador), a `main` DEVE imediatamente:
   - atualizar `isStreaming` e a badge `AO VIVO` na lista de participantes, notificando os peers;
   - emitir o evento para o Pet e janelas auxiliares (o boneco sai da animação de transmissão, a prévia limpa o quadro/fecha);
   - na lista de participantes, clicar no **próprio card** `AO VIVO` abre a prévia da própria transmissão (`BroadcasterSelfPip` / janela de prévia); clicar em outro usuário `AO VIVO` abre a stream remota.
2. **Presença e espectadores:** entrada/saída na sala, entrada/saída de espectadores da live local, ou troca de câmera/áudio/screen-share → emitir snapshot de presença atualizado.
3. **Watch Party:** início, pausa, troca de mídia/URL, sincronia de tempo ou encerramento → host publica o estado; limpar ao fechar.
4. **Handshake `ready`:** toda janela solta, ao montar, emite um evento de pronto (ex.: `telinha-pet-tool-ready`) e a `main` responde imediatamente com o snapshot completo.

## 3. Telas da janela main abertas pelo Pet

- Toda tela controlada pelo Pet na `main` (`SettingsModal`, `DesktopSourcePicker`, `StreamSettings`, `WatchPartyStage`/palco, modais de entrada/participantes) usa `<PetWindowTransition>` (`web/src/components/ui/PetWindowTransition.tsx`) como **única** camada de animação, com `screenKey={`${petLockedAction}-${petTransitionSeq}`}` para forçar remontagem mesmo com o `Room` já montado.
- **Sem animação duplicada:** com `externalTransition={true}`, o modal desativa `initial`/`animate`/`exit` e `backdrop-blur`/`bg-black/60` internos.
- **Ordem ao abrir (sem flickada):** `await invoke('set_main_window_mode', { compact })` (compacto `820×620` para modais; expandido `1280×800` para Watch Party e Assistir Live) → um `requestAnimationFrame` → `await invoke('show_main_window')` → só então inicia a entrada do `<PetWindowTransition>`.
- **Fechamento limpo:** fechar/`Esc`/`Cancelar` chama **apenas** `clearPetLockedAction(true)`. Nunca desmonte o modal (`setShowProfileSettings(false)`, `setShowDesktopPicker(false)` etc.) antes da saída; `finishPetWindowClose` oculta a janela (`hide_main_window`) e limpa os estados no `onExitComplete`, mantendo `petLockedAction` até lá.
- A `main` em `src-tauri/tauri.conf.json` mantém `"backgroundColor": "#0f0f12"` para evitar flash branco do WebView2.

## 4. Abertura direta de fluxos pelo Pet

Ações do Pet (`telinha-pet-action`) abrem direto na tela final, **nunca** em listas, destaques ou lobby:

- **`watch`:** palco da sala (`Room.tsx`) em `stageView: 'watch'` com o `peerId` em tela cheia (nunca `stageView: 'lobby'`).
- **`party`:** `WatchPartyStage` em `mode: 'new'` ("Colar link" / "Filmes"), nunca `mode: 'list'`.
- **`join-party`:** conecta e abre direto no player da sessão (`partyId`).
- **`live-preview`:** abre/foca a janela solta `pet-tool-preview` já conectada à captura ativa.

## 5. Janela do Pet: área clicável, posição e camada

- **Área clicável:** a janela do Pet é quase toda transparente. Só recebem clique o bicho e, abertos, a dock e o menu (`hit_regions` em `pet_overlay.rs`). O `PetOverlay` informa o que está aberto por `set_pet_panel`; mudou uma medida no TSX, mude também em `hit_regions` e `pet_content_box`.
- **Posição:** soltar o Pet grava `pet-position.json` (`free` = lugar na tela, `follow` = distância até o canto da janela acompanhada). Escolher um canto nas configurações apaga o lugar guardado daquele modo.
- **Camada ao acompanhar uma janela:** o Pet fica logo acima dela (a janela do app escolhido, achada pelo executável em `targetApp`), fora do "sempre no topo": o que cobre a janela cobre o Pet. Só o modo livre fica por cima de tudo.
