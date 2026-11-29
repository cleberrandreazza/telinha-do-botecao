# Roadmap de desempenho do app desktop (jogos)

> **Missão:** projeto open source e gratuito, laboratório de um algoritmo de transmissão entre várias pessoas **sem infraestrutura paga**, com qualidade de vídeo e áudio para todos que assistem. A capacidade vem dos participantes; o servidor só faz sinalização. Por isso o relay P2P (fase 3b) é o coração do projeto, e SFU em servidor está fora do escopo.

Objetivo: transmitir jogos com qualidade para quem assiste, sem pesar para quem transmite.
Até o pipeline novo existir, o app desktop fica travado em **30 FPS** e **1080p no máximo**.

Cada fase entrega valor sozinha e só destrava a próxima quando bate o critério de saída medido.
Regras do `AGENTS.md` continuam valendo em todas as fases:

- Frontend: `npm test` e `npm run build` dentro de `web/`.
- Rust: `cargo check --manifest-path src-tauri/Cargo.toml`.
- `web/src/lib/diagnostics/` e `webrtc.ts` seguem `docs/diagnostics.md` e `docs/audio.md` (valor ausente fica vazio, nunca copiado de outra métrica).
- Release desktop (`vX.Y.Z` + tag) só quando pedido explicitamente.

## Diagnóstico atual (por que jogo pesa)

O quadro da captura nativa faz este caminho:

```
WGC (GPU) → Map para CPU (BGRA) → [escala nearest na CPU] → Vec → WebSocket TCP local
→ WebView2 (ArrayBuffer) → texSubImage2D (volta à GPU) → canvas
→ captureStream → encoder do WebRTC (um por espectador)
```

- 1080p em BGRA tem 8,3 MB por quadro: ~250 MB/s a 30 FPS, ~500 MB/s a 60 FPS.
- Um único quadro em voo, com espera do byte de confirmação do JS (`capture.rs:428`, `capture.rs:622`, `nativeCapture.ts:158`). Se o ciclo passa do orçamento, o FPS cai.
- Escala `scale_nearest` na CPU, em uma única thread, com divisão `u64` por pixel (`capture.rs:722`). Gera cintilação no HUD.
- VP9 na frente da lista de codecs (`screenShare.ts:159`): no WebView2 costuma ser libvpx em software e disputa CPU com o jogo.
- Mesh: cada espectador direto é mais um encoder (`webrtc.ts:889`), e o teto de bitrate é dividido entre eles (`relayPath.ts:44`).
- Relay: várias chamadas `invoke` com base64 por quadro (`webrtc.ts:2191`), e o DataChannel usa `maxRetransmits: 0` com fragmentos de 16 KB (`relayPath.ts:13`). Perder um fragmento perde o keyframe inteiro e gera tempestade de PLI.
- O motor de relay (UCB1 + Kalman) hoje **soma** carga ao host em vez de tirar. Detalhes na seção "Avaliação do motor P2P multi-salto".

## Avaliação do motor P2P multi-salto

O README promete: "UCB1 + Kalman 1D escolhe relays desktop saudáveis e mantém um único fluxo saindo do Host para até 50 participantes". O código não entrega isso.

| Promessa | Situação real |
|---|---|
| Um único fluxo saindo do host | O host abre RTP direto, com encode próprio, para **cada** espectador |
| Multi-salto | Só existe 1 salto. A árvore do Rust não chega a ninguém |
| Até 50 participantes | O 50 é o limite de bots do `scripts/load-test.mjs`, que testa só sinalização, sem vídeo |
| Relays saudáveis | A métrica de upload mede o tráfego atual, não a capacidade |

Problemas críticos:

1. **O relay não substitui a conexão direta.** `webrtc.ts:870` cria uma conexão `sender` para todo `stream-requested`, sem pular quem está atrás de um relay, e `webrtc.ts:875` ainda abre um DataChannel de relay nela. O host envia N fluxos RTP **mais** uma cópia dos quadros codificados para o relay. O `applyUplinkCaps` só divide o bitrate entre as diretas: piora a qualidade sem tirar carga.
2. **Quem recebe pelo relay nunca decodifica.** `canPlayEncodedLocally` (`relayPath.ts:249`) só é usado em teste. Não há `VideoDecoder` nem `MediaStreamTrackGenerator` no projeto. Na folha, os pacotes chegam em `forwardRelayBytes` (`webrtc.ts:2328`) e são descartados. A imagem só aparece por causa da conexão direta.
3. **A árvore não sai do host.** `publishRoutingPlan` (`webrtc.ts:2129`) envia só `primaryRelayId`, `secondaryRelayId`, `splitEvenOdd` e `canLocalNodeRelay`, e `summarizePlan` (`server/relay-protocol.mjs:80`) também descarta `hops`. `split_even_odd` é sempre `false` (`ai_router.rs:463`), e `viewersForRelay` limita a 2 filhos (`relayPath.ts:79`). Teto real: 1 relay com 2 filhos por live. Espectadores web sempre vão direto no host.
4. **O critério de relay saudável está invertido.** `ai_router.rs:243–255` mede `upload_kbps` como o que a máquina está enviando agora, não a capacidade. Espectador parado fica abaixo de 2.500 kbps e nunca é elegível; quem já faz upload parece capaz.

Problemas no algoritmo:

5. **UCB1 sem bandit.** Todos os peers são "puxados" a cada 2 s, eleitos ou não (`ai_router.rs:319–321`). Com `pulls` iguais, o bônus de exploração se anula e sobra uma média desde o início da sessão, que nunca esquece.
6. **Kalman equivale a EMA.** Com Q=0,05 e R=1 fixos, o ganho converge para ~0,2 (`ema(α≈0,2)`).
7. **Mede o trecho errado.** RTT, jitter e perda vêm de host → candidato. A qualidade para os filhos depende do upload do candidato e de candidato → filhos, que ninguém mede.

Problemas no transporte:

8. `relayFrameThroughRust` (`webrtc.ts:2191`) passa os quadros do **próprio host** pelo jitter buffer: +45 a 250 ms na origem e PLI sem necessidade. Base64 e vários `invoke` por quadro, numa única fila (`enqueueRelay`).
9. `streamId` constante no buffer Rust (1 para saída, 2 para toda entrada, `webrtc.ts:2286`), e `RouterState` é um motor global: lives diferentes se misturam.
10. `maxRetransmits: 0` com fragmentos de 16 KB: um fragmento perdido derruba o keyframe e dispara PLI em cascata.

O que aproveitar: código Rust limpo e testado (trata `NaN`/infinito), a ideia de `createEncodedStreams` para repassar sem re-codificar, o replanejamento imediato na saída de um peer (`replanAfterPeerLeft`), o fallback quando a API falta e o load test de sinalização.

## Fase 0: trava em 30 FPS e linha de base (1 a 2 dias)

- [ ] `web/src/components/DesktopSourcePicker.tsx:178`: remover a opção 60 (o estado em `:30` já começa em 30).
- [ ] `web/src/components/StreamerBar.tsx:163`: no desktop, não oferecer 60 FPS durante a live.
- [ ] `src-tauri/src/capture.rs:126`: `fps.clamp(1, 60)` → `fps.clamp(1, 30)`, como defesa contra chamadas antigas.
- [ ] `DesktopSourcePicker.tsx:19`: esconder a qualidade "Nativa" (ou limitar a altura a 1080).
- [ ] `capture.rs:528`: `MinimumUpdateIntervalSettings` em ~33 ms, para o WGC não produzir quadros que seriam descartados.
- [ ] `web/src/lib/nativeCapture.ts:20`: tipo `fps: 30` no desktop, sem afrouxar o `types.ts`.
- [ ] Linha de base: 3 sessões (jogo leve, médio, pesado), exportando o JSON do diagnóstico dos dois lados.

**Critério de saída:** a live fica em 30 FPS do início ao fim, e há números de "antes" para comparar.

## Fase 0b: desligar o relay e corrigir o README (1 dia)

O relay atual só acrescenta upload, IPC e PLI no host, justamente durante o jogo.

- [ ] Não iniciar o `startRelayLoop` (`webrtc.ts:2001`) nem o `openRelayChannel` (`webrtc.ts:875`) no desktop. Deixar atrás de uma flag desligada, sem apagar o código.
- [ ] Sem relay, o `applyUplinkCaps` não deve mais dividir o bitrate por causa de um plano (`relayPath.ts:44`). Revisar junto com o limite de encodes diretos da fase 1.
- [ ] `README.md:87`: trocar a promessa por algo como "relay experimental entre apps desktop (desligado por padrão)".
- [ ] Linha de base da fase 0 gravada **com** e **sem** relay, para confirmar a queda de carga no host.

**Critério de saída:** com o relay desligado, o upload e a CPU do host ficam iguais ou menores que antes, e ninguém perde imagem.

## Fase 1: ganhos rápidos a 30 FPS, sem mudar a arquitetura (1 a 2 semanas)

Encoder:

- [ ] Preferir **H.264** no desktop (`screenShare.ts:159`, `orderVideoCodecs`). Conferir no painel se `encoderImplementation` é de hardware (MediaFoundation) e não `libvpx`.
- [ ] `degradationPreference = 'maintain-resolution'` no desktop a 30 FPS (`webrtc.ts:57`): em 30 FPS a prioridade é nitidez.
- [ ] Bitrate 1080p30 entre 8 e 10 Mbps e 720p30 entre 4 e 5 Mbps (`BITRATE_MAP`, `webrtc.ts:105`). Revisar o piso de 25% (`senderMinBitrate`, `abr.ts:37`).

Captura (`src-tauri/src/capture.rs`):

- [ ] Acabar com o "um quadro em voo com espera": 2 ou 3 buffers em rodízio (`:428`, `:622`), ou mandar a confirmação no `onmessage`, antes do upload para a GPU (`nativeCapture.ts:158`).
- [ ] Trocar `scale_nearest` (`:722`) por filtro box ou bilinear com tabela de `sx`/`sy` pré-calculada, ou não escalar no Rust e usar `scaleResolutionDownBy` no encoder.
- [ ] Reaproveitar o buffer de `read_client` em `src-tauri/src/ws_local.rs` (hoje aloca um `Vec` a cada confirmação).

Vários espectadores:

- [ ] Medir quantos encodes diretos o PC aguenta a 1080p30 com H.264 em hardware e avisar o host acima disso. Com o relay desligado (fase 0b), não há para onde mandar o excedente até a fase 3b.

**Critério de saída** (comparado à linha de base da fase 0):

- `encodedFps` acima de 29 durante 95% do tempo no jogo pesado.
- `qualityLimitationReason = cpu` em menos de 5% das amostras.
- Encoder de hardware confirmado.
- Quem assiste: congelamento raro e sem tempestade de PLI.

## Fase 2: telemetria da captura nativa (em paralelo à fase 1, ~1 semana)

Hoje o diagnóstico só enxerga o WebRTC. O trecho do Rust até o canvas é invisível.

- [ ] No Rust, contar por segundo: quadros recebidos do WGC, descartados (motivo: em voo, cedo ou sem buffer), tempo de `Map` e cópia, tempo de escala e tempo entre envio e confirmação.
- [ ] Expor por um comando (ex.: `get_capture_stats`) e mostrar no `StatsPanel` numa seção "Captura". Sem dado, o campo fica vazio.
- [ ] Medir CPU e GPU do próprio processo, não só da máquina (o `sysinfo` já está no projeto).

**Critério de saída:** numa sessão real, dá para dizer qual etapa consome os 33 ms de cada quadro. Essa resposta confirma a fase 3.

## Fase 3: um único encode em hardware no Rust (4 a 8 semanas)

```
WGC (textura D3D11) → conversão de cor/escala na GPU (VideoProcessor) → NV12
→ encoder H.264 de hardware (Media Foundation: NVENC/AMF/QSV)
→ WebRTC nativo no Rust (str0m ou webrtc-rs)
→ o mesmo fluxo RTP para N espectadores
```

- [ ] Captura e encode sem passar pela CPU: a textura do WGC vai direto para o encoder, sem `Map` e sem `Vec` de 8 MB.
- [ ] WebRTC no Rust só para quem transmite. O SDP continua no servidor de sinalização atual (o JS só repassa offer e answer). Quem assiste continua num navegador comum.
- [ ] Um encode para todos: pacotes duplicados para cada espectador. A CPU deixa de crescer com o número de espectadores.
  - Início: bitrate pelo espectador direto mais fraco; os mais fracos vão para o relay.
  - Depois: simulcast em duas camadas (ex.: 1080p e 540p).
- [ ] Controle de taxa no Rust com REMB/TWCC. Intra-refresh no lugar de keyframe completo.
- [ ] Áudio: o loopback já está no Rust (`loopback.rs`). Codificar Opus lá, seguindo `docs/audio.md`.
- [ ] Plano B: manter o pipeline atual como "captura compatível" para GPU ou driver sem encoder de hardware.

**Critério de saída:**

- CPU de quem transmite abaixo de 10% a 1080p30, com 1 ou com 4 espectadores.
- O FPS do jogo cai menos de 5% com a live ligada.
- Qualidade percebida igual ou melhor que a da fase 1, com o mesmo bitrate.

## Fase 3b: relay de verdade (3 a 6 semanas, junto ou depois da fase 3)

Escolher **um** caminho, do mais simples ao mais robusto:

1. **Repasse RTP no navegador do relay.** O relay recebe o fluxo normal do host e, para cada filho, abre um `RTCPeerConnection` com uma track qualquer e um `RTCRtpScriptTransform` no sender que **substitui** os quadros pelos que chegaram do host. O filho recebe WebRTC padrão, sem `VideoDecoder`. Cuidados: alinhar keyframes, repassar PLI até o host, mesmo codec nos dois lados.
2. **Relay nativo no Rust.** Com o WebRTC nativo da fase 3 (str0m ou webrtc-rs), cada app desktop vira um mini-SFU que repassa pacotes RTP sem tocar no vídeo. Se a fase 3 for feita, é o melhor custo-benefício.
3. ~~SFU no servidor~~: **fora do escopo** (exige infraestrutura paga, contra a missão do projeto). Serve só como referência de comportamento a imitar no relay P2P.

Em qualquer caminho:

- [ ] O host **não** abre conexão direta para quem está atrás de um relay (`createOfferForViewer`, `webrtc.ts:870`).
- [ ] Medir a **capacidade** de upload do candidato (teste curto, `availableOutgoingBitrate` do próprio candidato ou o plano informado pelo usuário), não o tráfego atual (`ai_router.rs:243`).
- [ ] Trocar a média que nunca esquece por EMA ou janela de 30 a 60 s. Usar UCB1 só com escolha sequencial e observação parcial de verdade.
- [ ] Medir o trecho relay → filhos e usar isso na escolha.
- [ ] Publicar a árvore inteira (`hops`) pela sinalização (`webrtc.ts:2129`, `server/relay-protocol.mjs:80`).
- [ ] Um buffer e um plano por live (`streamId` por transmissão, motor por stream).
- [ ] Nada de jitter buffer na origem. Sem base64 no IPC.
- [ ] Teste real com vídeo, não só sinalização: 1 host + 4 a 8 espectadores, medindo upload e CPU do host e FPS de quem assiste pelo relay.

**Critério de saída:** com 6 espectadores desktop, o host envia no máximo 2 fluxos, quem está atrás do relay vê imagem sem conexão direta com o host, e o atraso extra por salto fica abaixo de ~100 ms.

## Fase 4: liberar 60 FPS (2 a 3 semanas, depois da fase 3)

- [ ] FPS ajustável em tempo real no Rust (atômico no lugar do `frame_budget` fixo do `boot_capture`).
- [ ] Bitrate por resolução e FPS (ex.: 1080p60 com 12 a 14 Mbps).
- [ ] `setStreamFrameRate` (`webrtc.ts:673`) chama `restartAbr` com o novo FPS-alvo.
- [ ] Controlador de promoção com histerese, ao lado do `abr.ts`. Começa em 30 e sobe para 60 quando, por 10 a 15 s seguidos:

| Sinal | Condição |
|---|---|
| `encodedFps` | Pelo menos 95% de 30 |
| `qualityLimitationReason` | `none` |
| `availableOutgoingBitrate` | Pelo menos 1,3 × o teto de 60 FPS |
| Perda / RTT | Perda abaixo de 1% e RTT estável |
| CPU local | Abaixo de ~70% |
| Encoder | Hardware (`powerEfficientEncoder = true`) |

  Volta a 30 com `cpu` ou `bandwidth` por ~4 s, ou `encodedFps` abaixo de 75% de 60. Depois de cada queda, espera mais antes de tentar de novo (30 s, 60 s...). Sem dado, não promove.
- [ ] Interface: "Automático" (padrão), "Travar 30" e "Forçar 60".

**Critério de saída:** em 60 FPS, os mesmos critérios de carga da fase 3, com no máximo +50% de CPU em relação a 30 FPS.

## Fase 5: escala sem infraestrutura (o algoritmo do laboratório)

Com o relay de verdade funcionando (fase 3b), o objetivo é crescer a árvore P2P sem servidor de mídia:

- [ ] Árvore com vários saltos, cada relay desktop repassando para 2 a 4 filhos conforme a capacidade medida.
- [ ] Simulcast ou SVC no host (ex.: 1080p e 540p), e cada relay repassa a camada que o filho aguenta, sem re-codificar.
- [ ] Espectadores web atrás de relays desktop (hoje vão sempre direto no host).
- [ ] Reparo rápido: um relay que cai tem um substituto já escolhido, e os filhos trocam de pai sem tela preta (keyframe sob demanda).
- [ ] Teto de saltos pelo atraso total medido, não por fórmula fixa.
- [ ] Teste real com vídeo em salas de 10, 20 e 50 pessoas antes de anunciar qualquer número no README.

## Infraestrutura provisória (avaliar no futuro)

A sinalização no Render (plano gratuito) e o TURN público do Open Relay (`webrtc.ts`, `ICE_SERVERS`) entraram só para dar início ao projeto. Quando o algoritmo estiver maduro, avaliar a substituição:

- [ ] Medir quantas sessões dependem de TURN (candidato `relay` no par ICE escolhido) e a qualidade nesses casos.
- [ ] Sinalização: alternativas sem custo ou autohospedáveis por quem usa (ex.: o próprio app desktop como ponto de encontro, ou sinalização P2P depois da entrada na sala).
- [ ] TURN: usar relays desktop da própria sala como ponto de passagem para quem está atrás de NAT restrito, ou permitir configurar um TURN próprio (coturn) sem quebrar o padrão.
- [ ] Manter `VITE_SIGNAL_HOST` e `render.yaml` funcionando durante a transição.

## Resumo

| Fase | Entrega | Esforço | Depende de |
|---|---|---|---|
| 0 | Trava em 30 FPS e 1080p, linha de base | 1–2 dias | — |
| 0b | Desligar o relay e corrigir o README | 1 dia | 0 |
| 1 | H.264 em hardware, captura sem espera, limite de encodes | 1–2 sem | 0 |
| 2 | Telemetria da captura nativa | ~1 sem | 0 (paralela à 1) |
| 3 | Captura, encode em hardware e WebRTC no Rust | 4–8 sem | 1 e 2 |
| 3b | Relay de verdade (repasse RTP, sem conexão direta) | 3–6 sem | 3 (ou 1, no caminho do navegador) |
| 4 | 60 FPS automático | 2–3 sem | 3 |
| 5 | Árvore P2P multi-salto com simulcast, sem servidor de mídia | variável | 3b |
