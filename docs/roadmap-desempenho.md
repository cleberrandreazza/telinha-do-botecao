# Roadmap de desempenho do app desktop (jogos)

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

## Fase 0: trava em 30 FPS e linha de base (1 a 2 dias)

- [ ] `web/src/components/DesktopSourcePicker.tsx:178`: remover a opção 60 (o estado em `:30` já começa em 30).
- [ ] `web/src/components/StreamerBar.tsx:163`: no desktop, não oferecer 60 FPS durante a live.
- [ ] `src-tauri/src/capture.rs:126`: `fps.clamp(1, 60)` → `fps.clamp(1, 30)`, como defesa contra chamadas antigas.
- [ ] `DesktopSourcePicker.tsx:19`: esconder a qualidade "Nativa" (ou limitar a altura a 1080).
- [ ] `capture.rs:528`: `MinimumUpdateIntervalSettings` em ~33 ms, para o WGC não produzir quadros que seriam descartados.
- [ ] `web/src/lib/nativeCapture.ts:20`: tipo `fps: 30` no desktop, sem afrouxar o `types.ts`.
- [ ] Linha de base: 3 sessões (jogo leve, médio, pesado), exportando o JSON do diagnóstico dos dois lados.

**Critério de saída:** a live fica em 30 FPS do início ao fim, e há números de "antes" para comparar.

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

- [ ] Limitar a 2 encodes diretos; o restante vai pelo relay.
- [ ] Relay: IPC binário do Tauri v2 no lugar de base64, ou fragmentação e reordenação em JS (`webrtc.ts:2191`).
- [ ] Testar `maxPacketLifeTime` de ~80 ms no lugar de `maxRetransmits: 0` (`relayPath.ts:13`).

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

## Fase 5 (opcional): muitos espectadores

Se as salas passarem de 5 ou 6 espectadores, o relay P2P vira gargalo. Um SFU (LiveKit ou mediasoup numa VPS) recebe um único fluxo com simulcast e replica. Só vale o custo se o tamanho das salas justificar.

## Resumo

| Fase | Entrega | Esforço | Depende de |
|---|---|---|---|
| 0 | Trava em 30 FPS e 1080p, linha de base | 1–2 dias | — |
| 1 | H.264 em hardware, captura sem espera, menos encodes | 1–2 sem | 0 |
| 2 | Telemetria da captura nativa | ~1 sem | 0 (paralela à 1) |
| 3 | Captura, encode em hardware e WebRTC no Rust | 4–8 sem | 1 e 2 |
| 4 | 60 FPS automático | 2–3 sem | 3 |
| 5 | SFU | variável | 3 |
