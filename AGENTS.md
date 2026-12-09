# AGENTS.md — Telinha do Botecao

## Missao do Projeto
Projeto **open source e totalmente gratuito**, que funciona como **laboratorio** para criar um algoritmo de transmissao entre varias pessoas **sem investir em infraestrutura**. O algoritmo precisa entregar **qualidade de video e audio para todos que estao assistindo**, sem pesar para quem transmite.
- A capacidade vem dos proprios participantes (P2P, relays entre apps desktop), nao de servidores pagos. SFU, TURN pago ou VPS de midia estao fora do escopo; o servidor so faz sinalizacao (plano gratuito do Render).
- Toda decisao de arquitetura deve ser medida (CPU e upload de quem transmite, FPS e qualidade de quem assiste) antes de ser anunciada no README.
- A sinalizacao no Render e o TURN gratuito do Open Relay sao provisorios, so para dar inicio ao projeto. A substituicao sera avaliada no futuro (ver "Infraestrutura provisoria" no roadmap).
- **Web e desktop tem tratamentos diferentes.** O app desktop (Tauri) e a plataforma de desempenho: captura nativa, encode em hardware, relay e jogos. A versao web e a porta de entrada: compatibilidade e simplicidade, com presets limitados (`clampWebPreset`), sem prometer a mesma performance para quem transmite. Quem **assiste** pela web continua precisando receber boa qualidade. Mudancas pensadas para o desktop nao podem quebrar a web; separe por `isTauriDesktop()` e meca cada plataforma separadamente (ver "Web e desktop" no roadmap).
- Roadmap atual em `docs/roadmap-desempenho.md`.

## Visao Geral
Compartilhador de tela P2P gratuito via WebRTC (sem cadastro).
- **Frontend (`web/`):** React 18, TypeScript, Vite 6, Tailwind CSS 3 + Material Design 3 tokens.
- **Sinalizacao (`server/`):** Node.js + WebSocket (`ws`) em `server/index.mjs` (porta `4000`).
- **Documentacao Tecnica (`docs/`):** Leia `docs/diagnostics.md` e `docs/audio.md` antes de alterar metricas de player, FPS, bitrate RTP ou negociacao Opus.

## Comandos Essenciais
- Instalar dependencias: `npm run install:all`
- Rodar dev (frontend :3000 + server :4000): `npm run dev`
- Rodar testes de diagnostico (em `web/`): `npm test`
- Build de producao (em `web/`): `npm run build`

## Regras para os Agentes
1. **Sempre consulte `docs/`:** Nunca altere `web/src/lib/diagnostics/` ou `webrtc.ts` sem respeitar as regras documentadas em `docs/diagnostics.md` e `docs/audio.md` (ex.: valores ausentes devem ficar vazios, nunca copiados de outra metrica).
2. **Validacao obrigatoria (`@QA`):** Toda alteracao no frontend deve passar por `npm test` e `npm run build` dentro de `web/`. Use `http://localhost:3000/?mock` para validar visualmente os estados do player sem precisar abrir transmissao real.
3. **Escopo enxuto:** Modifique apenas os arquivos estritamente necessarios para a tarefa atual. Mantenha a tipagem TypeScript estrita em `web/src/lib/types.ts`.
4. **Deploy:** Frontend vai para Vercel (`web/`, usa `VITE_SIGNAL_HOST`) e servidor para Render (`render.yaml`). Nao quebre variaveis de ambiente existentes. `git push` comum na `main` serve apenas para atualizacoes web (Vercel) e nao deve criar tags nem disparar release desktop.
5. **Release desktop:** So quando o usuario pedir explicitamente para "publicar uma nova release desktop" ou "lancar versao do app":
   1. Incremente a versao semantica (patch, ou o nivel que ele pediu) sincronizada em `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json` e `package.json`.
   2. Valide com `npm --prefix web test` e `cargo check --manifest-path src-tauri/Cargo.toml`.
   3. Crie o commit `chore(desktop): release vX.Y.Z`, a tag `vX.Y.Z` e rode `git push origin main --tags`. O GitHub Actions compila e publica o `telinha-do-botecao.exe` nessa tag.
   
# Regras de Animação (Framer Motion / Motion)

- Stack: Vite + React + TypeScript + Tailwind CSS.
- Use estritamente `framer-motion` (nunca misture com `motion/react` nem CSS `@keyframes` manuais).
- NUNCA anime `width: "auto"` ou `height: "auto"` diretamente; use medição explícita em pixels (`ResizeObserver`) ou `layout`.
- NUNCA reescreva variantes, springs ou delays existentes a menos que o usuário peça explicitamente para alterar a física da animação.
- Ao editar componentes animados, faça apenas diffs pontuais nas linhas solicitadas. Preserve o restante do arquivo intacto.
- Sempre adicione `initial={false}` em elementos internos controlados por estado para evitar bugs na montagem inicial.


## Padrão Obrigatório para Janelas Soltas (Pop-out Windows no Tauri)

Sempre que um componente ou modal existente precisar ser aberto como uma janela solta (`WebviewWindow` no Tauri), **É ESTRITAMENTE PROIBIDO criar um novo componente de UI ou reescrever o JSX/layout**. Siga obrigatoriamente esta arquitetura:

1. **Componente Único (Single Source of Truth) e Encaixe na Janela:**
   - A janela solta DEVE importar e renderizar exatamente o mesmo componente React já usado na interface principal (ex: `StatsPanel.tsx`, `BroadcasterSelfPip.tsx`, `ChatPanel.tsx`, etc.).
   - Use uma prop booleana de modo janela no componente existente (ex: `fillWindow?: boolean` ou `standalone?: boolean`), mantendo 100% dos tokens de tema, cores, badges e tipografia originais.
   - Quando essa prop estiver ativa (`true`):
     - **Remova estilos de card/modal flutuante:** retire `rounded-xl`, `rounded-2xl`, `border`, `shadow-modal`, `animate-pop-in`, `aspect-video` fixo, `max-w-*`, `max-h-*` e fundos translúcidos (`bg-black/85`, `backdrop-blur-*`).
     - **Preencha 100% da janela:** o container raiz do componente deve ocupar `h-full w-full` com `bg-background` sólido, sem wrappers externos de centralização (`items-center justify-center`) ou margens/paddings sobrando.
   - Nunca crie cabeçalhos HTML duplicados; reutilize o cabeçalho do próprio componente.

2. **Janela Sem Bordas (Frameless) e Arrasto Nativo no Windows (WebView2 + Tauri v2):**
   - TODA janela solta (`WebviewWindow`), criada em Rust ou TypeScript, DEVE usar **`decorations: false`** (igual à janela principal em `tauri.conf.json`).
   - Use `<AppTitlebar>` de `web/src/components/ui/AppWindowControls.tsx` como barra superior padrão em toda tela ou janela desktop. O componente aplica `data-tauri-drag-region` e inicia `startDragging()` ao clicar na área livre; botões, campos e elementos com `[data-no-drag]` continuam interativos.
   - Use `<AppWindowControls>` do mesmo arquivo para Minimizar, Maximizar/Restaurar e Fechar em toda tela ou janela desktop. Não crie botões `X` ou de maximizar personalizados em cabeçalhos desktop. Passe `onClose` quando o fechamento precisar executar uma ação específica do fluxo; sem essa prop, o controle oculta a janela `main` ou fecha a janela secundária atual.
   - Configure `tone="theme"` para controles sobre superfícies do tema e `tone="overlay"` sobre vídeo ou fundos escuros. O wrapper usa controles Windows de `46px × 32px`, com ícones de `10px`.

3. **Permissões Obrigatórias (`src-tauri/capabilities/default.json`):**
   - Garanta que `src-tauri/capabilities/default.json` tenha `"windows": ["*"]` (ou o `label` explícito da nova janela) e inclua `"core:window:allow-start-dragging"`, `"core:window:allow-close"`, `"core:window:allow-minimize"`, `"core:window:allow-maximize"`, `"core:window:allow-toggle-maximize"` e `"core:window:allow-is-maximized"` em `"permissions"`.
   - Se `AppWindowControls` estiver ativo, conceda também `"os:allow-platform"` para a detecção de plataforma feita por `tauri-controls`.

4. **Ponte de Estado (State Bridge) em Tempo Real:**
   - Como cada `WebviewWindow` no Tauri roda em um processo web isolado, a janela principal (`main`) deve publicar o estado/props do componente via `@tauri-apps/api/event` (`emitTo` / `emit`), enquanto a janela solta atua apenas como *espelho reativo* (via `listen`), repassando os dados recebidos diretamente para as props do componente original.
   - Para mídia/vídeo (`MediaStream`), como objetos de stream não são serializáveis em eventos JSON, sincronize via frames (`canvas`/dataUrl/ImageBitmap) ou canal nativo/loopback WebRTC — nunca deixe a janela sem conexão com a fonte ativa.

5. **Telas da janela principal abertas pelo Pet:**
   - Toda tela controlada pelo Pet na janela `main` deve usar `PetWindowTransition` (`web/src/components/ui/PetWindowTransition.tsx`) para entrada e saída. Ao fechar, mantenha `petLockedAction` até o `onExitComplete`, então oculte a janela e limpe a ação.
   - Antes de revelar a janela para uma ação do Pet, aplique `set_main_window_mode` no tamanho correto (compacto `820×620` para modais e expandido `1280×800` para Watch Party/Assistir Live), aguarde um `requestAnimationFrame` e chame `show_main_window`; inicie a entrada de `PetWindowTransition` somente depois que a janela estiver visível.
   - A janela `main` deve usar `backgroundColor: "#0f0f12"` para evitar o flash branco do WebView2 durante resize e exibição.

## Sincronização Global de Estado da Sala (Host ↔ Janelas Soltas & Pet)

A janela principal (`main`) é a **única fonte da verdade** para o estado da sala, chamadas, transmissões e Watch Party. Qualquer janela auxiliar (`pet-tool-preview`, `pet-tool-diagnostics`, janela do Pet ou futuras janelas soltas) deve permanecer 100% sincronizada com os seguintes eventos em tempo real:

1. **Ciclo de Vida da Transmissão (Início e Encerramento):**
   - Ao iniciar ou **encerrar** uma transmissão (seja pelo botão da barra, pelo encerramento da captura nativa no Rust/WGC ou pelo fim da track `onended` no navegador), a janela principal DEVE imediatamente:
     - Atualizar a flag local de transmissão (`isStreaming: false`) e remover a badge `AO VIVO` da listagem de participantes (notificando os peers da sala);
     - Emitir o evento atualizado para o Pet e para as janelas auxiliares para que o boneco saia da animação de transmissão e a prévia limpe o quadro/feche;
     - Na listagem de participantes, clicar no **próprio card** enquanto `AO VIVO` deve abrir a **Prévia da própria transmissão** (`BroadcasterSelfPip` / janela de prévia), enquanto clicar em outro usuário `AO VIVO` abre a visualização da stream remota.

2. **Presença na Sala e Espectadores da Live:**
   - Sempre que alguém entrar/sair da sala, entrar/sair para assistir à live do usuário local (contagem/lista de espectadores) ou alternar câmera/áudio/screen-share, a janela principal deve emitir o snapshot atualizado de presença para o Pet e janelas auxiliares.

3. **Watch Party:**
   - Mudanças de estado do Watch Party (início, pausa, troca de mídia/URL, sincronia de tempo ou encerramento da sessão) devem ser publicadas pelo host para manter o Pet e eventuais janelas soltas sempre sincronizados, limpando o estado assim que o Watch Party for fechado.

4. **Handshake de Inicialização (`ready`):**
   - Toda janela solta, ao montar (`useEffect`), DEVE emitir um evento de pronto (ex: `telinha-pet-tool-ready`) para a janela `main`, e a `main` DEVE responder imediatamente com o snapshot completo do estado atual — nunca deixando uma janela recém-aberta esperando a próxima mudança para exibir dados.


5. **Telas da janela principal abertas pelo Pet (Sem Flickada e Transição Única):**
   - Toda tela controlada pelo Pet na janela `main` (`SettingsModal`, `DesktopSourcePicker`, `StreamSettings`, `WatchPartyStage`/palco, modais de entrada/participantes) DEVE usar `<PetWindowTransition>` (`web/src/components/ui/PetWindowTransition.tsx`) como única camada de animação de entrada e saída (`screenKey={`${petLockedAction}-${petTransitionSeq}`}` para forçar remontagem animada mesmo quando o `Room` já estiver montado por baixo).
   - **Proibido duplicar animações internas:** quando `externalTransition={true}` for passado a um modal (`SettingsModal`, `DesktopSourcePicker`, `StreamSettings`), desative `initial`/`animate`/`exit` e `backdrop-blur`/`bg-black/60` internos do modal, deixando 100% da animação por conta do `<PetWindowTransition>`.
   - **Ordem sem flickada ao abrir:** primeiro aplique `await invoke('set_main_window_mode', { compact })` (compacto `820×620` para modais; expandido `1280×800` para Watch Party e Assistir Live), aguarde um `requestAnimationFrame` para a janela assumir o tamanho/posição final, chame `await invoke('show_main_window')` e só então inicie a entrada do `<PetWindowTransition>`.
   - **Fechamento limpo:** ao clicar em fechar/`Esc`/`Cancelar`, chame **apenas** `clearPetLockedAction(true)` — **nunca** desmonte o modal (`setShowProfileSettings(false)`, `setShowDesktopPicker(false)`, etc.) antes da saída terminar; deixe `finishPetWindowClose` ocultar a janela (`hide_main_window`) e limpar os estados somente no `onExitComplete` do `<PetWindowTransition>`.
   - A janela `main` em `src-tauri/tauri.conf.json` deve manter `"backgroundColor": "#0f0f12"` para evitar flash branco do WebView2.


## Abertura Direta de Fluxos pelo Pet (Sem Telas Intermediárias)

Sempre que o usuário acionar um destino específico pelo Pet (`telinha-pet-action`), a interface DEVE abrir diretamente na tela final daquela ação — **nunca em telas intermediárias de lista, destaque ou lobby**:

- **`action: 'watch'` (Assistir live de um participante):** deve abrir o palco da sala (`Room.tsx`) diretamente em `stageView: 'watch'` com o `peerId` selecionado em tela cheia (nunca em `stageView: 'lobby'` / "Lives em destaque na sala").
- **`action: 'party'` (Iniciar Watch Party):** deve abrir `WatchPartyStage` diretamente em `mode: 'new'` ("Colar link" / "Filmes"), nunca em `mode: 'list'`.
- **`action: 'join-party'` (Entrar em Watch Party ativo):** deve conectar e abrir diretamente no player da sessão (`partyId`), sem passar pela lista de sessões.
- **`action: 'live-preview'` (Prévia da própria transmissão):** deve abrir/focar diretamente a janela solta `pet-tool-preview` já conectada à captura ativa.
