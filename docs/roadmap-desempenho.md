# Roadmap de desempenho do app desktop (jogos)

> **Missão:** projeto open source e gratuito, laboratório de um algoritmo de transmissão entre várias pessoas **sem infraestrutura paga**, com qualidade de vídeo e áudio para todos que assistem. A capacidade vem dos participantes; o servidor só faz sinalização. Por isso o relay P2P (fase 3b) é o coração do projeto, e SFU em servidor está fora do escopo.

## Situação atual

O app desktop usa o **transmissor nativo** em Rust (`src-tauri/src/native_stream`): captura WGC, encode em hardware (NVENC direto ou Media Foundation), WebRTC no Rust (`str0m`), áudio WASAPI/Opus e relay nativo. O plano vigente e as provas ficam no [`ROADMAP.md`](../ROADMAP.md); este arquivo é histórico e guarda as medições do caminho anterior (captura WGC enviada à página, encoder do Chromium e ABR do navegador no app).

Objetivo: transmitir jogos com qualidade para quem assiste, sem pesar para quem transmite.
Até o pipeline novo existir, o app desktop fica travado em **30 FPS** e **1080p no máximo**.
A versão web tem metas próprias e mais modestas para quem transmite (ver "Web e desktop: tratamentos diferentes").

Cada fase entrega valor sozinha e só destrava a próxima quando bate o critério de saída medido.
Regras do `AGENTS.md` continuam valendo em todas as fases:

- Frontend: `npm test` e `npm run build` dentro de `web/`.
- Rust: `cargo check --manifest-path src-tauri/Cargo.toml`.
- `web/src/lib/diagnostics/` e `webrtc.ts` seguem `docs/diagnostics.md` e `docs/audio.md` (valor ausente fica vazio, nunca copiado de outra métrica).
- Release desktop (`vX.Y.Z` + tag) só quando pedido explicitamente.

## Ordem de execução (prioridade)

Critérios, nesta ordem:

1. O que **já prejudica todo mundo hoje**, comprovado em dados reais.
2. Custo baixo e risco baixo.
3. O que é **pré-requisito para medir** o resto (a missão exige medir antes de anunciar).
4. O que destrava a missão (relay P2P de verdade).

As fases mantêm os nomes; as seções abaixo seguem esta ordem.

### Sprint 1: esta semana (estancar o que piora a live)

0. **Branch `fix/captura-carga`: concluída e publicada na v0.1.8** (captura, ABR, relatório e interface ociosa; capturar sem espectador caiu de −21% para ~−2% de FPS no jogo). Pendências que seguiram para a `main`: folgar o ritmo com espectadores (26–27 → 30 FPS reais) e os ajustes de "depois do merge" (3 buffers, escala melhor no ultrawide, robô saindo da sala antes de fechar). Licença decidida (MIT). Próximo: a prova de conceito da fase 3 já roda e supera a Telinha no Delta Force (ver Medições, 30/11); o custo de GPU da captura foi explicado (é do WGC, igual ao do app). Próximo: 3.2.
1. **Fase 0** (1–2 dias): travar 30 FPS e 1080p no desktop e **gravar a linha de base antes de mudar qualquer outra coisa**. Sem isso, nada depois é comparável. Se o merge da `fix/captura-carga` vier antes, gravar a linha de base com e sem ela.
2. **Fase 0c + T1** (2–3 dias): ABR preso no piso e oscilação de resolução. É a maior perda de qualidade nos dados reais, vale para web e app, e o teste de reprodução (T1) prova a correção com os relatórios de 29/11.
3. **Fase 0b** (1 dia): desligar o relay. Hoje ele só soma upload, keyframes e atraso no host, e a promessa do README não se sustenta.

### Sprint 2: próxima semana (enxergar antes de otimizar)

4. **Fase R1 + R6** (3–5 dias): formato compacto e campos novos (`encoderImplementation`, QP, app ou web, ABR por amostra, parâmetros do sender, qualidade do áudio, GPU) e o script de análise. Barato, já funciona com o download manual, e sem esses campos a fase 1 seria feita às cegas.
5. **Fase T3 mínima, com o script da T2** (1 semana): você transmite e 1 a 3 espectadores na VPS assistem, no modo livre, medindo o peso no host. O modo referência com VMAF pode entrar logo depois.

### Sprint 3: 2 a 3 semanas (ganhos rápidos, medidos na bancada)

6. **Fase 1a, encoder**: H.264 em hardware, `maintain-resolution`, bitrates. Muito ganho por pouco código.
7. **Fase 1b, captura**: fim do quadro único com espera, escala melhor, buffers reaproveitados.
8. **Fase 2**: telemetria da captura nativa, em paralelo à 1b. Diz se a 1b basta.
9. **Fase R2 a R5**: envio automático, em paralelo, para quando houver mais gente testando.

### Ponto de decisão (fim do sprint 3)

Com os números da T3 e da fase 2:

- **Gargalo é CPU ou captura de quem transmite** → Fase 3 primeiro.
- **Host leve, mas o upload não aguenta vários espectadores** → Fase 3b pelo caminho 1 (repasse RTP no navegador) antes da fase 3.

### Sprint 4 em diante: arquitetura (meses)

10. **Fase 3**: decidir a licença; prova de conceito (WGC → GPU → FFmpeg LGPL com NVENC/AMF/QuickSync); depois WebRTC no Rust com um encode para todos, instalador e atualizador novos.
11. **Fase 3b**: relay de verdade, o coração da missão.
12. **Fase T4**: regressão automática no GitHub Actions e host-robô, assim que houver algo grande a proteger (idealmente junto da fase 3).
13. [x] **Fase 4**: 60 FPS automático com histerese na transmissão nativa (dez/2025).
14. **Fase 5**: escala sem infraestrutura.
15. **Fase 6**: watch party híbrido (addons Stremio + fallback WebRTC).
16. **Infraestrutura provisória**: só depois que a fase R medir quantas sessões dependem do TURN.

O que mudou em relação à ordem anterior:

- **0c subiu**: os relatórios mostraram que ela é a maior perda de qualidade hoje.
- **A bancada (T) e os campos do relatório (R1) vêm antes da fase 1**: mudar o encoder sem saber se ele é software ou hardware seria trabalho às cegas.
- **O envio automático (R2–R5) desceu para o sprint 3**: com a bancada, o projeto depende menos de usuários para descobrir problemas, e o formato precisa estar fechado antes.
- **Fase 1 dividida em 1a e 1b**: o encoder é rápido e de alto impacto; a captura dá mais trabalho.
- **3 ou 3b primeiro passa a ser decisão por dado**, não por plano.

## Status: branch `fix/captura-carga` (merge na `main` e publicada na **v0.1.8**, 30/11)

Revisada em 30/11 (segunda rodada). A branch roda no app (`appVersion` 0.1.7 nos relatórios); `cargo check` continua a confirmar no Windows antes do merge.

O que a branch já entrega (vale quando entrar na `main`):

- Flags do WebView2 contra a desaceleração da janela coberta pelo jogo (`--disable-background-timer-throttling`, `--disable-backgrounding-occluded-windows`, `--disable-renderer-backgrounding`), mantendo as flags padrão do Tauri.
- **Captura (fase 1b, parcial):** confirmação com número de sequência e no máximo 1 quadro sem confirmação; quadro pendente trocado pelo mais novo; 2 buffers; repetição do último quadro só depois de 2× o período (66 ms a 30 FPS); ultrawide limitado a uma caixa 16:9.
- **ABR (fase 0c):** `capture-stall` (FPS 0 sem banda limitada mantém o teto); `bandwidth` só conta como rede quando a banda medida (`availableOutgoingBitrate`, ou `targetBitrate`) está abaixo de 90% do teto aplicado; carência de 12 s no início da conexão; subida comparada com 90% do `sourceFps` (ou 75% do alvo sem ele); divisão do teto entre espectadores limitada pela banda medida (`directBitrateCeiling`), com no mínimo 10 s e 20% de diferença entre trocas.
- **Diagnóstico e relatório (fases 0c, 2 e R1, parcial):** `compositionLeadSec` em segundos; `schemaVersion`, `platform`, `appVersion`; host exporta um pacote com todas as conexões de envio; `encoderImplementation`, `powerEfficientEncoder`, `decoderImplementation`; `nativePipeline` acumulado e série `nativePipelineDelta` por segundo (com `sentFps` real).
- Extras: 4 FPS quando ninguém assiste, captura reabre se o WGC fechar com a janela viva, teste de desempenho do empacotamento no Rust.

Resolvido nesta rodada:

- [x] **Confirmação fora de sincronia** (`capture.rs`, `video_socket`): número de sequência no cabeçalho. Confirmado nos dados: `droppedInflight` 0, `ackWaitMs` ~8–10 ms, `drawMs` < 1 ms.
- [x] **Troca de fonte apaga a sessão nova** (`nativePipeline.ts`). Ainda sem medição com troca de fonte.
- [x] **Quadros repetidos inflam o FPS**: repetição a 2× o período e `sentFps` real; `docs/diagnostics.md` registra que, no app, o `sourceFps` inclui repetições.
- [x] **Espiral do ABR** (ver "Medições"): corrigida; quem assiste passou de 2,7–3,9 Mbps para ~4,7 Mbps em 1080p.

- [x] **`MinimumUpdateIntervalSettings` no período do FPS** (`daf698c`). Confirmado: o WGC passou de ~54 para ~30 quadros/s e o descarte por ritmo de ~27/s para ~3/s. **Não devolveu FPS ao jogo** (2 espectadores: 151,6 antes e depois); as cópias extras não eram o custo principal.
- [x] **Threads de captura em prioridade normal**, atrás de uma constante (`daf698c`).
- [x] **Pacote do host com as conexões que fecharam** (`closedConnections`, com `closedAt`, motivo e relatório completo).

Pendente antes do merge:

- [substituída] *(ritmo do caminho antigo WGC → página; o nativo tem laço próprio)* **Ritmo ainda descarta ~10% dos quadros bons:** o WGC entrega a cada ~33 ms, mas o `too_early` exige 31 ms desde o último envio; com a variação normal, um quadro que chega em 30 ms cai e o próximo só vem 33 ms depois. Resultado: 26–27 quadros enviados por segundo em vez de 30. Com espectadores, folgar a checagem (ex.: metade do período), já que o WGC faz o ritmo; manter firme só no modo ocioso de 4 FPS.
- [x] **Interface ociosa atrás do jogo** (`c229cf6`): sem foco ou minimizada, a interface para animações, o `CrtEmptyState` e a prévia local; captura, envio e áudio seguem. Medido: GPU do WebView2 parado de 21,9% para 0,3%; Superposition com o app aberto sem transmitir de 175,6 para **187,1** FPS (referência 186,8), custo zero. Contexto original: o app aberto, sem transmitir, custava ~6% de FPS (teste de isolamento). Parar o que é só visual quando a janela do app não está em foco ou está minimizada (eventos de foco e minimização do Tauri, porque com as flags do WebView2 o `visibilityState` continua `visible`): animações por `requestAnimationFrame` (começando pelo `CrtEmptyState.tsx`), animações CSS contínuas e a prévia local. Captura, envio e áudio não podem desacelerar.
- [x] `cargo check` no Windows: confirmado pela compilação do GitHub Actions na release v0.1.8.

Ajustar depois do merge:

- [substituída] *(buffers do caminho antigo; o nativo tem captura própria)* 3 buffers em vez de 2, para o "mais novo vence" valer sempre.
- [substituída] *(escala na CPU do caminho antigo; o nativo converte na GPU)* Ultrawide sempre passa pelo nearest-neighbor: a troca de escala da fase 1b ficou mais urgente.
- [ ] Mensagens de commit descritivas (o `48ca598` está como "commit").
- [ ] Robô espectador sair da sala antes de fechar o navegador: hoje as conexões fecham como `failed` em vez de `leave`.
- [substituída] *(encoder do Chromium saiu do app; o nativo reporta o encoder Rust)* `encoderImplementation`, `powerEfficientEncoder` e `decoderImplementation` vêm `null` no app: o Chromium só expõe esses campos com câmera ou microfone em uso, e a captura nativa não usa `getUserMedia`. O `null` está certo pela regra do `docs/diagnostics.md`. Para saber se o VP9 roda em software, olhar o gráfico "Video Encode" da GPU no Gerenciador de Tarefas durante a live (~0% = encode na CPU); registrar a leitura no relatório como observação manual.

**Fases 0, 0b, 0c e entrega 3.4 (itens 1–10): concluídas no pente fino de dez/2025** (ver [`ROADMAP.md`](../ROADMAP.md)). Continua em aberto: relatórios automáticos (fase R), bancada T, relay P2P de verdade (3b) e release beta ampla (3.4 item 11).

## Medições

### 29/11 · Delta Force, tela cheia 1920×1080, 2 espectadores, antes da correção do ABR

- Rede ótima: direto UDP, perda 0, RTT 22–37 ms, `availableOutgoingBitrate` ~11,7 Mbps.
- **Espiral do ABR:** com o teto dividido entre 2 espectadores (4 Mbps), o Chromium reportou `bandwidth` pelo próprio `maxBitrate`, o ABR tratou como congestionamento e desceu 4 → 2,8 → 1,96 → 1,37 → 1,0 Mbps (piso). Quem assistia ficou ~7 min em 480–540p a ~1 Mbps.
- **Captura:** `sentFps` ~8 com o jogo rodando, com repetições dominando (24.400 repetidos contra 17.293 reais no total). A página não era o gargalo (`ackWaitMs` 9,5 ms, `drawMs` 0,7 ms): o WGC entregava poucos quadros e em rajadas, provavelmente com a GPU saturada pelo jogo.
- Relato: queda forte de FPS no jogo com a live ligada.

### 30/11 · Unigine Superposition 1080p Medium (RTX 3070 Ti, Ryzen 9 7950X3D), espectadores: celular e robôs no GitHub Actions

| Cenário | FPS médio | 1% low | vs. sem o app |
|---|---|---|---|
| Sem o app | 168,3 | 123,1 | referência |
| App, 0 espectadores | 156,6 | 115,8 | −7% / −6% |
| 2 espectadores, antes da correção do ABR | 152,5 | 100,4 | −9% / −18% |
| 2 espectadores, depois da correção do ABR | 151,6 | 91,5 | −10% / −26% |

| Quem assiste | Antes (robô + celular) | Depois (2 robôs) |
|---|---|---|
| Bitrate mediano | 2,7 e 3,9 Mbps | 4,7 Mbps |
| FPS mediano | 26 | 28 |
| Resolução (p5 → mediana) | 540p → 1080p | 720p → 1080p |

- No host, com o Superposition: ~54 quadros/s chegando do WGC, ~27/s descartados por ritmo, ~27/s reais enviados, repetição mediana 0. Aqui a captura não foi o gargalo.
- Os espectadores pesam mais no 1% low (engasgos) que na média. O "depois" ficou pior no 1% low porque os encoders voltaram a trabalhar em 1080p e com mais bitrate (CPU 12% → 14%).
- **Atenção:** a referência "sem o app" desta rodada (168,3) estava errada; a rodada de 30/11 (segunda) mediu 188,5 com duas rodadas consistentes. Os percentuais acima subestimam o custo.
- Ressalvas: uma rodada por cenário; a rodada "sem o app" registrou outro modo de apresentação ("Windowed or Borderless" contra "Fullscreen Optimized") e sensores de GPU estranhos, então repetir a referência; faltaram 1 espectador e o limite de 60 FPS; o Superposition quase não usa CPU, então subestima o custo dos encoders VP9.

### 30/11 · segunda rodada, Superposition 1080p Medium, depois do `MinimumUpdateInterval` (espectadores: robôs no GitHub Actions)

| Cenário | Rodada 1 | Rodada 2 | Média | vs. sem o app |
|---|---|---|---|---|
| Sem o app | 189,9 / 151,9 | 187,0 / 148,8 | 188,5 / 150,4 | referência |
| App, 0 espectadores | 148,6 / 105,1 | 148,0 / 106,2 | 148,3 / 105,7 | **−21% / −30%** |
| 1 espectador | 151,5 / 100,5 | — | 151,5 / 100,5 | −20% / −33% |
| 2 espectadores | 151,1 / 92,4 | 152,1 / 91,5 | 151,6 / 92,0 | −20% / −39% |

*(FPS médio / 1% low.)*

| Quem assiste | 1 espectador | 2 espectadores (cada) |
|---|---|---|
| Bitrate | 7,6 Mbps | 4,6–4,7 Mbps |
| Resolução mediana | 1080p | 1080p |
| FPS mediano | 27 | 26–27 |
| Congelamentos | 0 | 1–2, curtos (0,2–0,5 s) |

- **O custo está em "só capturar":** −21% na média e −30% no 1% low com 0 espectadores. Os espectadores somam pouco na média e pesam no 1% low (106 → 92).
- **O `MinimumUpdateInterval` funcionou na captura** (WGC ~30/s, descarte ~3/s) **mas não no FPS do jogo.**
- CPU: 5,4% sem o app, ~9–10% com 0 espectadores, ~15% com 2.
- Suspeitos do custo de "só capturar": o app renderizando interface, prévia e animações por trás do jogo (as flags do WebView2 impedem o Windows de desacelerar a janela coberta); o custo inerente do WGC capturando a tela inteira; o áudio do sistema capturado mesmo sem ninguém assistindo.
- Faltaram: CapFrameX da 2ª rodada com 1 espectador e o cenário com limite de 60 FPS.

### 30/11 · teste de isolamento, Superposition 1080p Medium, 0 espectadores

| Cenário | FPS médio | 1% low | vs. referência |
|---|---|---|---|
| Referência, sem o app | 186,8 | 147,7 | — |
| **A**: app aberto, sem transmitir | 175,6 | 138,9 | **−6% / −6%** |
| **B**: transmitindo, janela minimizada, com áudio | *sem captura* | | |
| **C** (04:03): transmitindo, minimizado, sem áudio | 155,1 | 112,5 | −17% / −24% |
| **C** (04:07): mesmo cenário | 165,2 | 121,3 | −12% / −18% |
| **D**: OBS, "Captura de tela" (WGC) com prévia, sem gravar | 148,1 | 103,2 | **−21% / −30%** |
| *Segunda rodada: app, 0 espectadores, janela visível, com áudio* | *148,3* | *105,7* | *−21% / −30%* |

- **O OBS custa o mesmo que a Telinha** (−21% / −30%). A captura nativa não é pior que a do OBS: boa parte do custo é do Windows capturando a tela com a GPU no limite. O tempo de GPU por quadro do jogo sobe de 5,15 ms para 5,3–5,6 ms com captura.
- **O app aberto, sem capturar nada, custa ~6%.** Causa provável: as flags do WebView2 impedem o Windows de desacelerar a janela coberta, e a interface continua desenhando atrás do jogo (suspeito concreto: `CrtEmptyState.tsx`, animado por `requestAnimationFrame`).
- **Minimizar e tirar o áudio ajuda:** C entre −12% e −17%, contra −21% com a janela visível e áudio. Sem o B não dá para separar janela de áudio.
- Estimativa grosseira dos −21%: ~6 pontos do app parado, 5–9 da janela visível e/ou do áudio, ~8–10 da captura em si (o que o OBS também paga).
- **A2, depois da correção da interface ociosa:** app aberto sem transmitir com **187,1 / 149,5**, igual à referência (186,8 / 147,7). Os ~6% do app parado sumiram. GPU dos processos do WebView2 sem foco: 21,9% → 0,3%.
- Lacunas: o CapFrameX da pasta `b` é cópia exata do da pasta `a`; as duas capturas de `c` divergem (155 e 165) e uma delas pode ser o B ou uma repetição. Confirmar.

### 30/11 · terceira rodada, depois da correção da interface ociosa (Superposition 1080p Medium)

**B: transmitindo, 0 espectadores, minimizado, com áudio**

| | FPS médio | 1% low | vs. referência |
|---|---|---|---|
| Referência, sem o app | 186,8 | 147,7 | — |
| Antes da correção (app capturando, 0 espectadores) | 148,3 | 105,7 | −21% / −30% |
| **B, depois da correção** | **183,3** | **137,8** | **−2% / −7%** |

**F: FPS do jogo limitado, 2 espectadores (robôs no GitHub Actions)**

| Limite | Cenário | FPS médio | 1% low | GPU | CPU |
|---|---|---|---|---|---|
| 120 | sem o app (2 rodadas) | 117,7 / 117,8 | 100,2 / 99,5 | 66% | 4,5% |
| 120 | 2 espectadores (2 rodadas) | 117,7 / 118,3 | 81,6 / 91,9 | 73–75% | 12–14% |
| 60 | sem o app (2 rodadas) | 59,1 / 59,5 | 49,1 / 49,6 | 61% | 3,5% |
| 60 | 2 espectadores (2 rodadas) | 59,3 / 59,7 | 49,5 / 49,2 | 67–73% | 10–12% |

Quem assistiu (F): 1080p na maior parte do tempo, 27–29 FPS, 4,2–4,8 Mbps cada, perda 0, 0–3 congelamentos curtos (até 0,65 s somados).

- **A maior parte dos −21% de "só capturar" era a interface do app** (prévia local na taxa do monitor e animações atrás do jogo), não a captura do Windows: depois da correção, capturar com 0 espectadores custa ~2% na média. O OBS também perdia ~21% por desenhar a prévia dele.
- **Com o jogo limitado a 60 FPS, a live com 2 espectadores não tem custo mensurável.** A 120 FPS a média se mantém, mas o 1% low cai 8–18%: a GPU ainda tem folga (~75%) e a CPU sobe de 4,5% para 12–14%, o custo dos dois encoders VP9 por software.
- **O custo que sobra é o encode na CPU.** Em jogo que usa muita CPU (Delta Force) deve pesar mais. É o argumento para a fase 1a (H.264 em hardware).
- **Orientação para quem transmite, já válida:** limitar o FPS do jogo (60 a 120) deixa a live praticamente sem custo nesta máquina.
- Ruído: o 0,1% low fica em ~16–34 em quase todas as rodadas, inclusive sem o app (transições de cena do Superposition); não usar para comparar.
- Faltou o cenário E (captura da janela do jogo); perdeu prioridade.

### 30/11 · Delta Force com a branch corrigida (tela cheia 1920×1080, preset Custom, V-sync desligado, 2 espectadores robôs)

| Cenário | FPS médio | 1% low | CPU | GPU |
|---|---|---|---|---|
| "Sem limite" (220 pelo painel da NVIDIA), sem o app | 224,1 / 224,6 | 185,1 / 210,7 | 15–16% | 72–73% |
| "Sem limite", 2 espectadores | 217,8 / 214,3 | **123,1 / 130,2** | **26%** | 84–93% |
| Limite 120, sem o app | 119,0 / 119,0 | 88,8 / 88,3 | 10% | 40–41% |
| Limite 120, 2 espectadores | 118,9 / 118,9 | **79,5 / 78,2** | **19–20%** | 46–47% |

| Quem assistiu | Limite 120 | "Sem limite" |
|---|---|---|
| Quadros reais enviados (host) | ~27–28/s | **~21–22/s** |
| Bitrate por espectador | ~3,85 Mbps | ~3,8–3,9 Mbps |
| FPS mediano | 27–28 | 21–22 |
| Resolução (p5 → mediana) | 360–540p → 1080p | 360–540p → 1080p |
| Congelamentos | 1–3, até 0,8 s | 1–2, até 0,55 s |

- **"Video Encode" da GPU em 0% durante a live** (Gerenciador de Tarefas): o VP9 codifica na CPU. O encoder de hardware não é usado.
- **No Delta Force o custo da live é CPU, não GPU.** Com limite de 120 a média fica intacta, o 1% low cai ~11% e a CPU quase dobra (10% → ~19,5%), com a GPU em ~46%. Os dois encoders VP9 levam ~10,5 ms por quadro cada.
- **Sem limite, os dois lados perdem:** o 1% low cai ~35% (~198 → ~127), a CPU vai a 26%, e a captura entrega só ~21–22 quadros reais por segundo, então quem assiste recebe ~21 FPS em vez de ~28.
- **Banda por espectador apertada:** ~8,7–9 Mbps medidos por conexão, ~3,9 Mbps por espectador. Com o movimento rápido do Delta Force, isso não sustenta 1080p: nos trechos agitados o encoder desce para 360–540p.
- **Orientação para quem transmite:** limitar o FPS do jogo com folga (aqui, 120 manteve a média e entregou ~28 FPS a quem assiste). Usar um limitador só, de preferência o do jogo; para jogar e transmitir, um limite abaixo do que o PC sustenta (ex.: 144–165 nesta máquina) deve deixar folga para os encoders. Nos testes, manter sempre o mesmo limitador e valor.
- O PC tem duas GPUs (RTX 3070 Ti e a Radeon integrada do Ryzen): ideia para a fase 1a/3, estudar o encode em hardware na integrada para deixar a RTX ao jogo.

### 30/11 · prova de conceito da fase 3 por etapas (`tools/encode-poc`, Delta Force, limite 120)

Programa separado do app: WGC → NV12 na GPU (`ID3D11VideoProcessor`) → NVENC pelo FFmpeg LGPL → arquivo `.h264`. A opção `--etapa` para o programa depois da captura, depois da conversão ou roda tudo.

| Cenário | 1% low | CPU | GPU (uso) | GPU por quadro do jogo |
|---|---|---|---|---|
| Sem nada *(rodada anterior, 120 s)* | 85,8 | 10,1% | 40,6% | 3,55 ms |
| Prova de conceito, só captura | 82,9 | 12,7% | **51,4%** | **4,17 ms** |
| Prova de conceito, captura e conversão | 81,8 | 13,0% | 53,4% | 4,31 ms |
| **Prova de conceito completa (NVENC)** | **82,8** | **13,9%** | 56,0% | 4,47 ms |
| **Telinha v0.1.8, 1 espectador (VP9)** | **78,2** | **18,5%** | 47,3% | 3,90 ms |

FPS médio em 118,6–118,8 em todos. A Telinha entregou 6,46 Mbps, 1080p e 28 FPS ao espectador.

- **A fase 3 está justificada.** Com 1 encode de cada lado, a prova de conceito já supera a Telinha para quem joga: 1% low 82,8 contra 78,2 e CPU 13,9% contra 18,5%. A vantagem cresce com mais espectadores (a Telinha faz um VP9 por espectador; a fase 3, um encode para todos).
- **O custo de GPU que sobra vem quase todo da captura** (~+10 pontos e ~0,6 ms por quadro do jogo). Conversão: ~+2 pontos. NVENC: ~+2,6 pontos.
- **Pendência:** a captura da prova de conceito gastou mais GPU (51%) que a Telinha inteira (47%), embora as duas usem o mesmo `Settings` do WGC e o mesmo intervalo de 31 ms. As duas capturaram o **monitor** (a Telinha foi transmitida escolhendo "tela" no seletor), então o alvo não explica a diferença. Suspeitos: o `Gpu::new` na captura da prova de conceito (`SetMultithreadProtected(true)`, video device, fence), que o app não faz, e ruído (uma rodada por cenário). Conferir também se as duas receberam ~30 quadros/s do WGC.
- Espera por fence (`ID3D11Fence`): abaixo de 2 ms em ~96% dos quadros, máximo de 7,8 ms, fora da thread de captura.
- VBR com `maxrate` e `qmin=24` acabou com o enchimento do CBR: quadro repetido caiu de ~25.000 para **~500 bytes**.
- Mudar o bitrate no meio do fluxo funciona sem recriar o encoder, mas **o NVENC pelo FFmpeg força um IDR a cada mudança** (57–113 KB). Na fase 3.2, mudar o bitrate com histerese e pouca frequência, ou avaliar o Media Foundation/SDK do NVENC.
- Montagem: 3 monitores; Delta Force no primário (240 Hz), que é o que a prova de conceito captura; terminal e CapFrameX nos outros dois (60 Hz). Manter igual em todas as rodadas, inclusive no "sem nada".
- Notas da rodada: o "sem nada" do dia teve só 56 s e 1% low de 73,9 (inválido; usada a referência anterior); a etapa completa rodou com `--vbv-ms 1000`.
- Achado sobre o app: `frame.buffer()` do `windows-capture` **cria uma textura staging nova a cada quadro aceito** (ver fase 1b).

**Próxima rodada:** no **Superposition** 1080p Medium, modo Game, câmera parada no mesmo ponto, limite de 120 pelo painel da NVIDIA (cena repetível; no Delta Force o mapa muda entre partidas). O Delta Force fica para a validação da fase 3.2. Captura pelo CapFrameX ou pelo PresentMon na linha de comando (o CapFrameX às vezes não salva). 120 s cada, monitor primário: sem nada ×2; `--etapa captura` ×2; `--etapa captura --sem-gpu-extra`; `--etapa captura --captura-igual-ao-app`. Opcional, sem prioridade: as mesmas com `--janela "Delta Force"` (capturar a janela pode custar menos que o monitor; é o antigo cenário E).

### 30/11 · NVENC direto com 3 espectadores (Superposition e Delta Force, limite 120, GPU em desempenho máximo)

| Jogo | 1% low | GPU por quadro | CPU (máquina) | Upload total | Enviado por espectador |
|---|---|---|---|---|---|
| Superposition | 82,2 | 5,26 ms | 6,6% | até ~20 Mbps | ~6–7 Mbps |
| **Delta Force** | **86,7** | 3,06 ms | 8,0% | **~23 Mbps, travado** | **~7,5 Mbps, travado** |

- **Para quem joga:** no Delta Force, 1% low de 86,7 com 3 espectadores (sem o app, na rodada de 29/11: 88,8; Telinha com 2 espectadores: 78–79,5). Custo da live perto de zero.
- **Para quem assiste (iPhone):** imagem e áudio bons, mas **queda de FPS e atraso que cresce com o tempo**.
- **Causa provável no log:** o alvo subiu para 9,5 Mbps (estimativas de ~11,5 por espectador, perda 0, RTT 0–2 ms), mas o enviado por espectador ficou parado em ~7,5 Mbps e o upload total em ~23 Mbps. O encoder produz mais do que o laço de envio consegue mandar; a fila cresce e o atraso aumenta sem parar. A CPU do processo está baixa (~8% de um núcleo), então o gargalo parece ser o ritmo do laço do `str0m` (despertar com granularidade grossa no Windows, um laço para todos os espectadores), não falta de CPU. Correções: medir a fila do pacer, laço de envio preciso (ou um por espectador), e nunca deixar o alvo passar do que realmente sai.

### 01/12 · NVENC direto com laço de envio preciso e proteção contra fila (Delta Force, limite 120)

- **Atraso resolvido:** com `timeBeginPeriod(1)` e o laço acordando no menor timeout do `str0m`, o envio acompanha o encoder: 10–12 Mbps por espectador com `fila_ms=0` (antes travava em ~7,5 e a fila crescia sem parar).
- **Rodada com Chrome + iPhone (120 s):** 1% low 80,3, alvo estável em 10 Mbps, nenhuma fila; a aba do Chrome decodificando (4067 quadros, "último quadro há 0 ms", buffer 11 ms).
- **Só o iPhone, sem tocar no PC (5 min de transmissão, duas capturas de 120 s):** 1% low **89,2** e 79,4 (média ~84; sem o app, em 29/11: 88,8 e 88,3), média 119,2–119,3, GPU 3,06–3,07 ms por quadro, CPU do processo ~4,7% de um núcleo; alvo de 10 Mbps estável do início ao fim, 7,0 Mbps de média codificada. **Custo para quem joga dentro do ruído das medições.**
- **Prova de conceito local concluída:** captura e encode na GPU (NVENC direto), um encode para vários espectadores, troca de bitrate sem IDR, keyframe sob demanda, áudio Opus sincronizado, envio sem fila. Próximo: funcionar pela internet com o servidor de sinalização atual e o espectador web de hoje.
- **01/12 · pela internet:** com `--etapa sala` (o programa em Rust entra numa sala real da Telinha pelo servidor do Render, com candidato `srflx` por STUN), o **iPhone no 4G conectou pelo link normal da Telinha**, sem mudança em `web/` nem `server/`. Medido (150 s, relatório do próprio site no iPhone): **conexão direta, sem TURN** (`srflx`↔`srflx`, UDP, RTT ~51 ms); H.264 1080p em 100% do tempo; bitrate mediano 4,7 Mbps (p10 3,3; alvo 9,9, o VBR gasta menos quando a cena deixa); FPS mediano 28 (p5 25); 0 pacote perdido, 0 congelamento, 1 keyframe em 150 s, 2 NACK; buffer do player ~70 ms; áudio "recebido e reproduzindo". No PC: CPU do processo 5,4% de um núcleo, 2 trocas de bitrate sem IDR. O site atual (sem nenhuma mudança) mostrou a imagem e gerou o relatório normalmente; ficaram sem resposta `peer-telemetry`, `relay-plan`, canal `telinha-relay`, chat e `relay-fanout`.
- A regra de largada derruba o alvo de todos para ~2 Mbps por alguns segundos quando alguém entra (a estimativa inicial do novo espectador é baixa). Ajustar: ignorar o recém-chegado por ~3 s, como já previsto, em vez de baixar a sala inteira.

### 30/11 · prova de conceito com 1, 2 e 3 espectadores (um encode só), Superposition 1080p, limite 120, GPU em "desempenho máximo"

| Fase | 1% low | GPU por quadro | Clock | CPU do `encode-poc` | Upload total |
|---|---|---|---|---|---|
| 1 espectador (iPhone) | 85,9 | 5,24 ms | 1890 MHz | ~0,1–0,4% da máquina | ~6 Mbps |
| 2 (iPhone + Chrome do PC) | 84,7 | 5,52 ms | 1883 MHz | ~0,1–0,4% | ~12,5 Mbps |
| 3 (iPhone + 2 Chrome do PC) | 89,2 | 5,26 ms | 1886 MHz | ~0,1–0,4% | ~19 Mbps |

- **O custo de quem transmite não cresce com os espectadores** (a promessa da fase 3). A GPU um pouco maior na fase 2 vem do Chrome decodificando no mesmo PC.
- **O upload cresce ~6 Mbps por espectador:** é o limite que a fase 3b (relays) e o simulcast resolvem.
- Chrome (`64001f`) e iPhone (`640c1f`) receberam o mesmo fluxo; derrubar o iPhone não travou os outros.
- **Problema achado: queda de FPS para quem assiste.** 17, 23 e 30 trocas de bitrate por execução (~150 s), cada uma com IDR forçado pelo FFmpeg; o iPhone decodificou 31 keyframes, o buffer do player subiu para 85–92 ms (era ~31), o Chrome teve 17–19 congelamentos. Causa: o alvo segue a menor estimativa entre os espectadores, que oscila e alterna de dono. Correções: política de bitrate mais calma (EMA, subida lenta, queda só sustentada) e, de vez, **trocar o bitrate sem IDR**.
- **Confirmação (mesmo dia):** com `--bitrate-fixo 4` e 3 espectadores, o iPhone decodificou **1 keyframe**, 0 congelamento, 0 quadro perdido, 30 FPS; a imagem perdeu nitidez. Com a política calma (EMA, subida a cada 10 s até 85% do mínimo), ainda houve 13 trocas em ~150 s (~5/min), várias **sem mudança real** (4,0→4,0, 6,7→6,7) e todas com IDR; quem assiste sentiu queda de FPS e a subida lenta deixou a imagem fraca no começo. Conclusão: nenhuma política resolve enquanto cada troca custar um IDR.

### 30/11 · fase 3.2 contra a Telinha, Superposition 1080p, limite 120, espectador iPhone (Safari/WebKit) no Wi-Fi, 120 s

| Cenário | 1% low | p99 | CPU |
|---|---|---|---|
| Sem nada | 78,7 | 99,7 | 4,3% |
| Telinha v0.1.8 (VP9 na CPU, ~8,9 ms por quadro) | 85,8 | 98,2 | **9,8%** |
| Prova de conceito (NVENC + `str0m`) | 82,0 | 102,5 | **4,5%** |

| Quem assiste | Telinha (VP9) | Prova de conceito (H.264 `640c1f`) |
|---|---|---|
| FPS | mediana 29, p5 24 | 30 cravado |
| Resolução | 1080p em ~91% do tempo, quedas a 360–720p | 1080p o tempo todo |
| Bitrate | ~7,7 Mbps | ~8 Mbps em cena agitada, 4,8 Mbps de média (VBR) |
| Atraso no buffer do player | ~47 ms | ~31 ms por quadro |
| Perda, NACK | 0 | 0 |

- **Quem transmite:** a prova de conceito custa ~0,2 ponto de CPU; a Telinha, ~5,5. O 1% low dos três ficou dentro do ruído.
- **GPU não comparável nesta rodada:** nos cenários 1 e 2 a placa ficou a ~1430 MHz, no 3 a ~1885 MHz. Próximas rodadas: "preferir desempenho máximo" no painel da NVIDIA para o Superposition.
- **Impressão a olho (iPhone):** as duas boas; a prova de conceito mais fluida e leve, cores idênticas, sem queda de FPS. Faltou áudio.
- Prova de conceito: 5 IDRs (1 conexão, 1 PLI ao trancar o celular, 3 trocas de bitrate); estimativa caiu uma vez a 3,1 Mbps e voltou; espera do fence chegou a 78 ms uma vez (a observar).
- O iPhone oferece só `640c1f` e `42e01f` (o Chrome desktop oferece `64001f`) e também **H.265**.
- O Superposition estava em "Benchmarking" (cena em movimento) e não no modo Game parado; manter o mesmo modo nas próximas.

### 30/11 · custo da captura da prova de conceito, Superposition 1080p Medium, limite 120 (NVIDIA), 120 s cada

| Cenário | FPS médio | 1% low | p99 | CPU | GPU (uso, mediana) | GPU por quadro (mediana) | Clock da GPU |
|---|---|---|---|---|---|---|---|
| Sem nada 1 | 119,8 | 83,8 | 102,1 | 4,4% | 67% | 5,31 ms | 1887 MHz |
| Sem nada 2 *(inválido: clock caiu)* | 119,9 | 86,6 | 102,3 | 4,1% | 75% | 6,32 ms | **1430 MHz (mín. 1110)** |
| Só captura 1 | 119,6 | 74,3 *(1 travada de 168 ms)* | 102,3 | 5,9% | 73% | 5,49 ms | 1887 MHz |
| Só captura 2 | 119,9 | 85,2 | 101,7 | 5,9% | 74% | 5,52 ms | 1886 MHz |
| Captura sem `Gpu::new` (`--sem-gpu-extra`) | 116,7 | 29,7 *(travadas de até 635 ms; clock a 330 MHz num instante)* | 99,4 | 5,9% | 74% | 5,53 ms | 1865 MHz |
| Captura igual ao app (`--captura-igual-ao-app`) | 119,8 | 81,7 | 101,7 | 6,3% | 75% | 5,52 ms | 1882 MHz |

WGC entregou 28,1–29,5 quadros/s nos quatro cenários com captura.

- **As três variantes da captura custam o mesmo:** ~+0,2 ms de GPU por quadro do jogo (+4%), ~+7 pontos de uso da GPU e ~+1,5 ponto de CPU. Nem o `Gpu::new` (`SetMultithreadProtected`, video device, fence) nem a cópia para a CPU fazem diferença mensurável. O custo é do próprio WGC.
- **Os 51% contra 47% do Delta Force foram ruído** de uma rodada única. A fase 3 pode usar o device da captura para a conversão e o encode, como a prova de conceito já faz.
- O 1% low e o p99 ficam dentro do ruído entre as rodadas. Travadas isoladas (168 ms, 635 ms) aparecem em cenários diferentes e não se repetem; a de `--sem-gpu-extra` veio com queda de clock, não da captura.
- **Lição de método:** o "uso da GPU" em % depende do clock. Se a GPU baixar o clock (sem nada 2), o uso sobe sem haver mais trabalho. Comparar pelo tempo de GPU por quadro (`GpuActive`) e conferir o clock antes de aceitar uma rodada.

### Próxima medição

1. Depois da fase 1a, repetir o Delta Force (limite 120 e sem limite, 2 espectadores) e o F a 120 FPS no Superposition, medindo **os dois lados**: 1% low e CPU de quem transmite; resolução, bitrate e QP de quem assiste.
2. Opcional: Delta Force com limite de 144 ou 165, para achar o ponto em que a live deixa de custar.
3. Sem prioridade: cenário E (Telinha capturando a janela do jogo em janela sem borda).

## Web e desktop: tratamentos diferentes

A versão web **não precisa** entregar a mesma performance do app desktop para quem transmite. Cada plataforma tem um papel:

| | App desktop (Tauri) | Web (navegador) |
|---|---|---|
| Papel | Plataforma de desempenho: jogos, várias pessoas, relay | Porta de entrada: abrir o link e usar, sem instalar |
| Transmitir | Meta das fases 1 a 5: 1080p30 sólido, depois 60 FPS automático | Presets limitados (`clampWebPreset`, `desktopPrompt.ts:74`), `getDisplayMedia` do navegador, sem promessa de jogo pesado. Sugerir o app (`DesktopAppPrompt`) quando a pessoa quer mais |
| Assistir | Pode virar relay (fase 3b) | **Precisa receber boa qualidade**: a missão vale para todos que assistem. Nunca vira relay; na fase 5, recebe de relays desktop |
| Captura e encode | WGC nativo, encode em hardware, WebRTC no Rust (fase 3) | O que o navegador oferecer |
| Relay | Sim (fase 3b) | Não |

Regras para todas as fases:

- [ ] Toda mudança pensada para o desktop fica atrás de `isTauriDesktop()` e **não pode piorar a web**. A web roda os mesmos testes (`npm test`, `npm run build`) e entra na bancada (T2) como caso próprio.
- [ ] Parâmetros podem ser diferentes por plataforma: codec preferido, bitrate, `degradationPreference`, limites do ABR. Na web, priorizar o que funciona em todos os navegadores (Chrome, Edge, Firefox, Safari).
- [ ] Os relatórios marcam a plataforma (fase R1), e as metas e os critérios de saída são medidos **separadamente** para web e desktop. Um número do app nunca vale como número da web no README, e o contrário também.
- [ ] Correções que valem para os dois, como a do ABR (fase 0c), entram nos dois e são medidas nos dois.
- [ ] Na web, o esforço vai para estabilidade e compatibilidade (não travar, não quebrar o áudio, avisar com clareza o limite), não para espremer desempenho.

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

- [x] `web/src/components/DesktopSourcePicker.tsx:178`: remover a opção 60 (o estado em `:30` já começa em 30).
- [x] `web/src/components/StreamerBar.tsx:163`: no desktop, não oferecer 60 FPS durante a live.
- [x] `src-tauri/src/capture.rs:126`: `fps.clamp(1, 60)` → `fps.clamp(1, 30)`, como defesa contra chamadas antigas.
- [x] `DesktopSourcePicker.tsx:19`: esconder a qualidade "Nativa" (ou limitar a altura a 1080).
- [x] `capture.rs:528`: `MinimumUpdateIntervalSettings` em ~33 ms, para o WGC não produzir quadros que seriam descartados.
- [x] `web/src/lib/nativeCapture.ts:20`: tipo `fps: 30` no desktop, sem afrouxar o `types.ts`.
- [x] Linha de base: 3 sessões (jogo leve, médio, pesado), exportando o JSON do diagnóstico dos dois lados.

**Critério de saída:** a live fica em 30 FPS do início ao fim, e há números de "antes" para comparar.

## Fase 0c: correções do ABR e do diagnóstico (2 a 3 dias)

Origem: relatórios reais de 29/11 (dois de quem assiste, 9 e 20 min, e um de quem transmite, 36 s). A rede estava ótima (direto UDP srflx, RTT 31–37 ms, perda ~0, jitter 4–9 ms) e a decodificação também (2–3 ms, sem descarte). O problema estava no host.

O que os dados mostraram:

- **ABR preso no piso.** O bitrate recebido seguiu os degraus do ABR (8 → 5,6 → 3,9 → 2,7 → 2,0 Mbps) e ficou em ~2 Mbps por 20 min, sem perda que justificasse. Para subir, o ABR exige FPS de 90% do alvo (≥ 27 em 30) por 15 avaliações (`abr.ts:30–34`), mas a fonte entrega ~25 FPS. Qualquer corte vira permanente.
- **Gatilhos dos cortes:** um buraco de 20,4 s sem quadro (FPS ~0 conta como queda) e o `qualityLimitationReason = bandwidth` que o Chrome reporta enquanto estima a banda no início da conexão.
- **Resolução oscilando** entre 720p e 1080p a cada 5–60 s (~30 trocas em 20 min, 19 keyframes com só 2 PLIs), com 17 congelamentos (5,8 s) perto das trocas. Efeito do bitrate preso com `balanced`.
- **Fonte abaixo de 30 FPS** em quem transmite (mediana 26,8, p5 10), ultrawide 2560×1080 codificado inteiro com o teto de 1080p, VP9 com 13,7 ms por quadro (p95 24 ms).
- **Alarme falso no diagnóstico:** `composition-delay` em 86–96% das amostras.

Tarefas:

- [x] `abr.ts`: medir o "FPS bom" contra o FPS que a fonte entrega (`sourceFps`), não contra o alvo configurado. Alternativa: limite de aumento em ~75%.
- [x] `abr.ts`: ignorar `bandwidth` nos primeiros ~10 s de cada conexão (estimativa de banda ainda subindo) (12 s na prática).
- [x] `abr.ts`: só tratar `bandwidth` como rede quando a banda medida estiver abaixo do teto aplicado. O Chromium reporta `bandwidth` também pelo próprio `maxBitrate`, e o ABR descia em espiral até o piso (Delta Force, 29/11: 4 → 1 Mbps com 11,7 Mbps disponíveis). Divisão do teto entre espectadores limitada pela banda medida.
- [x] `abr.ts`: não contar FPS ~0 como queda quando a fonte (`sourceFps`) também parou (`capture-stall`).
- [x] Atualizar `docs/diagnostics.md` com as regras novas do ABR e os testes em `diagnostics.test.ts`.
- [x] Teto de bitrate pelos pixels reais da captura (ultrawide ganha proporcionalmente) ou limitar também a largura (caixa 16:9 no app).
- [x] `playback.ts:247`: `leadSeconds` subtrai valores em ms e compara com `0.05` s. Converter para segundos.
- [x] Em quem assiste, `availableOutgoingBitrate` fixo em 300000: valor ausente fica `null`, como manda `docs/diagnostics.md`.

**Critério de saída:** numa live de 20 min sem perda de rede, o bitrate volta ao teto depois de um corte e a resolução não troca mais de 2 vezes por minuto.

## Fase 0b: desligar o relay e corrigir o README (1 dia)

> **Atualização:** esta fase desligou o relay antigo. O repasse nativo da fase 3b vem ligado na release desde a 0.1.36 (`VITE_RELAY_TREE=1`); `RELAY_TREE=off` no servidor o desliga.

O relay atual só acrescenta upload, IPC e PLI no host, justamente durante o jogo.

- [x] Não iniciar o `startRelayLoop` (`webrtc.ts:2001`) nem o `openRelayChannel` (`webrtc.ts:875`) no desktop. Deixar atrás de uma flag desligada, sem apagar o código.
- [x] Sem relay, o `applyUplinkCaps` não deve mais dividir o bitrate por causa de um plano (`relayPath.ts:44`). Revisar junto com o limite de encodes diretos da fase 1.
- [x] `README.md`: promessa atualizada — relay experimental entre apps desktop **desligado por padrão**.
- [x] Linha de base da fase 0 gravada **com** e **sem** relay, para confirmar a queda de carga no host.

**Critério de saída:** com o relay desligado, o upload e a CPU do host ficam iguais ou menores que antes, e ninguém perde imagem.

## Fase T: bancada de testes sem depender de usuários (T1 no sprint 1, T2/T3 no sprint 2, T4 depois)

Objetivo: medir cada mudança com números repetíveis antes de pedir relatório a alguém. Os relatórios de usuários (fase R) passam a confirmar o que a bancada mediu, em vez de ser a única forma de achar problemas. Tudo com custo zero; a VPS e os runners servem só para testar e não entram no produto.

### T1. Reprodução de relatórios (sem rede)

- [ ] Teste que alimenta o `evaluateAbr` com a sequência segundo a segundo de um relatório real (FPS, `sourceFps`, `qualityLimitationReason`, bitrate) e confere as decisões. Os relatórios de 29/11 viram o primeiro caso: com aquela sequência, o ABR precisa voltar ao teto em até X segundos.
- [ ] Cada relatório novo com problema vira mais um caso. Roda dentro do `npm test`.
- [ ] Guardar no repositório só a sequência mínima extraída (sem apelidos nem IDs), não o JSON inteiro.
- [ ] Depois: modelo simples de rede (upload, perda) no `scripts/load-test.mjs` para testar a escolha de relays.

### T2. Espectadores automáticos com vídeo falso (Linux ou no seu PC)

- [ ] Script Playwright que abre host e N espectadores em Chromium headless na mesma sala.
- [ ] Fonte de vídeo fixa: `--use-fake-device-for-media-stream`, `--use-file-for-fake-video-capture=<trecho>.y4m`, `--auto-select-desktop-capture-source`.
- [ ] Rede ruim de propósito: `tc netem` por espectador (network namespace ou container) com perda, atraso, jitter e limite de banda. No Windows, clumsy. A emulação de rede do DevTools não afeta o UDP do WebRTC.
- [ ] Cada espectador grava o que recebeu; `ffmpeg` com `libvmaf` calcula VMAF/SSIM/PSNR contra o original. Áudio: faixa conhecida comparada com ViSQOL, mais `concealedSamples`.
- [ ] Relatórios de todos exportados sozinhos ao final e analisados por `scripts/analyze-report.mjs` (fase R6).

### T3. Bancada principal: você transmite, a VPS assiste

```
Seu PC (Windows, app desktop)                     VPS gratuita (Linux ARM)
 ├─ carga de GPU repetível (Superposition)         ├─ 1 a N espectadores headless (script da T2)
 ├─ vídeo de referência em tela cheia ──captura──► ├─ gravam o que receberam
 └─ relatório do host                              ├─ VMAF contra o mesmo vídeo
                                                   └─ relatórios dos espectadores
```

Testa a pergunta central: captura WGC, WebView2, encode no hardware real, o jogo disputando a GPU, upload real e rota real de internet.

- [ ] VPS: plano gratuito do Oracle Cloud (VM ARM, até 4 núcleos e 24 GB, ~10 TB/mês de saída). Não tem GPU nem Windows: lá rodam só os espectadores, `ffmpeg` e `tc netem`.
- [ ] Modo referência: um vídeo fixo em tela cheia no seu PC (`mpv`, sempre com o mesmo player, sem escala e com o mesmo vsync), com número do quadro e relógio gravados na imagem. A VPS tem o mesmo arquivo e calcula VMAF. O relógio na imagem mede o atraso de ponta a ponta (as duas máquinas sincronizadas por NTP).
- [ ] Carga de GPU ao mesmo tempo: Unigine Superposition ou Heaven numa janela ou num segundo monitor.
- [ ] Modo livre: transmitir o jogo de verdade. Mede FPS (fonte, encode, quem assiste), congelamentos, bitrate, resolução, QP, CPU e GPU do host e queda de FPS do jogo. Sem VMAF; o QP é o substituto aproximado da qualidade.
- [ ] Espectadores ruins simulados na VPS com `tc netem` por espectador (ex.: um com 2% de perda, outro com 3 Mbps).
- [ ] Um espectador forçado a passar pelo TURN (`iceTransportPolicy: 'relay'`): a VPS tem IP público e conecta direto com facilidade, o que não representa quem está atrás de NAT restrito.
- [ ] Medir o host: FPS do benchmark com e sem a live, CPU e GPU do processo, FPS da fonte e do encode, e quantos espectadores o PC aguenta.
- [ ] Depois (opcional): no modo de teste, o app desenha o número do quadro num canto (shader de `nativeFrameSurface.ts`) e salva um quadro sem compressão a cada 5 s; a VPS salva o quadro recebido de mesmo número. Dá VMAF por amostragem até com o jogo real.

Bateria fixa de trechos (1 a 2 min cada), para comparar versões:

| Trecho | O que estressa |
|---|---|
| FPS rápido (tiro em primeira pessoa, giro de câmera) | Movimento: pior caso de bitrate |
| Corrida | Movimento contínuo com fundo passando |
| MOBA ou estratégia | Texto e HUD pequenos: nitidez |
| Cena escura (terror, noite) | Faixas de cor e blocos no escuro |
| Folhagem, partículas, chuva | O que mais quebra os encoders |
| Navegador ou desktop | Controle: o caso que já funciona |
| Ultrawide 2560×1080 | O caso dos relatórios de 29/11 |
| Origem a 60 FPS | Para a fase 4 |

Cuidados:

- [ ] Os vídeos **não** vão para o repositório (direito autoral e tamanho). No repositório ficam o script, a lista de trechos e o hash de cada arquivo. Os arquivos ficam no seu PC e na VPS.
- [ ] Credenciais e IP da VPS fora do repositório.
- [ ] Oracle: cadastro pede cartão, a região pode ficar sem capacidade ARM, e instância gratuita ociosa por dias pode ser recolhida. Ligar nos dias de teste ou manter o host-robô (T4) rodando.
- [ ] Para resultados publicáveis, usar material aberto (vídeos de teste da Xiph, Netflix Open Content), que outras pessoas conseguem reproduzir.

### T4. Host-robô e regressão automática

- [ ] Opção inversa: a VPS transmite (vídeo falso, encode por software) e você assiste. Uma sala de teste ligada 24 horas para testar o lado de quem assiste e, na fase 3b, o relay (VPS host → seu PC relay → espectadores na VPS). Não representa o host real (sem jogo, sem WebView2, sem GPU).
- [ ] GitHub Actions (gratuito em repositório público): rodar a T2 em cada push ou PR, com limites que bloqueiam piora, por exemplo FPS p5 ≥ 25, congelamentos ≤ 2, VMAF ≥ 80. Lá o encode é sempre por software.

| Nível | Responde | Não responde |
|---|---|---|
| T1. Reproduzir relatórios | O ABR ou o relay decide certo? | Nada de mídia real |
| T2. Playwright, vídeo falso e netem | Qualidade (VMAF) para N espectadores com rede ruim | Captura do app e GPU |
| T3. Você transmite, VPS assiste | Peso no host, qualidade e atraso numa rota real | Diversidade de redes e NAT difícil |
| T4. Host-robô e Actions | Regressões automáticas e o lado de quem assiste | Encode em hardware |

**Critério de saída:** com um comando, a bateria fixa roda no seu PC com espectadores na VPS e gera, por trecho, VMAF, atraso, FPS (fonte, encode, quem assiste), congelamentos e o peso no host, comparável entre duas versões do app.

## Fase R: relatórios automáticos (R1 e R6 no sprint 2; R2 a R5 no sprint 3)

Hoje o relatório depende de cada pessoa gerar e mandar: muitos se perdem, chegam em formatos diferentes, em horários diferentes, e não dá para cruzar host e espectador da mesma live. Sem infraestrutura paga: o servidor de sinalização só repassa e o armazenamento é um canal privado do Discord, pelo bot que já existe (`server/discord-bot.mjs`).

### R1. Formato do relatório

- [x] `schemaVersion` em todo relatório. *(branch `fix/captura-carga`: pacote do host; quem assiste pelo site ainda no formato antigo)*
- [ ] Campos estáticos uma única vez no cabeçalho; histórico em colunas (`{ timestamp: [...], decodedFps: [...] }`); gzip antes do envio. Hoje são ~6 MB para 20 min porque cada amostra repete `audio`, `captureFormat` e a negociação.
- [ ] Bloco `summary` calculado no cliente, com as mesmas fórmulas para todos: FPS p5/p50, tempo por resolução, trocas de resolução, keyframes sem PLI, congelamentos, bitrate por minuto, distribuição de `qualityLimitationReason`, estado do ABR.
- [ ] Três camadas: resumo por minuto da sessão inteira (hoje só ficam as últimas 600 amostras), detalhe dos últimos 5 a 10 min e janelas de ±30 s em volta de cada incidente.
- [ ] Campos novos:

| Campo | Para quê |
|---|---|
| App ou web, versão do app, modo de captura (nativa ou `getDisplayMedia`), superfície | Separar o app do navegador |
| `encoderImplementation`, `powerEfficientEncoder`, `decoderImplementation` | Confirmar encode em hardware ou software |
| QP (`qpSum / framesEncoded`, nos dois lados) | Medir a qualidade da imagem, não só o bitrate |
| Estado do ABR por amostra (teto, decisão, motivo) | Ver cortes e travamentos do ABR direto |
| Parâmetros do sender (`maxBitrate`, `minBitrate`, `scaleResolutionDownBy`, `degradationPreference`, `contentHint`, codec) | Saber o que foi pedido ao encoder |
| Áudio: `concealedSamples`, `concealmentEvents`, `insertedSamplesForDeceleration`, `removedSamplesForAcceleration`, jitter buffer de áudio | Medir cortes e chiados no som (seguir `docs/audio.md`) |
| GPU, núcleos, memória, resolução e frequência do monitor | Separar "PC fraco" de "algoritmo ruim" |
| CPU total, CPU do processo, rede (`sysinfo` no app) | Ver o jogo disputando recursos com a live |
| Captura nativa (fase 2): quadros do WGC, descartes, envio→confirmação | Explicar a fonte abaixo de 30 FPS |
| Relay: ligado, papel, PLIs gerados | Ver se o relay gera keyframes |
| Eventos `user-mark` com texto opcional | O momento em que a pessoa sentiu o problema |

### R2. Identidade da live e relógio comum

- [ ] O servidor cria um `liveId` quando alguém começa a transmitir e o espalha pela sala (`server/index.mjs`). Todo relatório leva `liveId`, papel e `linkId` (par host↔espectador).
- [ ] O heartbeat da sinalização (`web/src/lib/signaling.ts:136`) carrega a hora do servidor. O cliente estima a diferença de relógio (ida e volta / 2) e grava todos os timestamps na hora do servidor.
- [ ] ID anônimo de instalação (UUID aleatório), para agrupar sessões da mesma máquina sem identificar a pessoa.

### R3. Servidor e Discord

- [ ] `POST /report/chunk` no `server/index.mjs`: valida `schemaVersion` e tamanho (até ~2 MB comprimido), limita a frequência por instalação e por IP (IP não é gravado) e repassa pelo bot.
- [ ] Uma thread por live no canal privado (ex.: "Sala ABCD · host · 29/11 21:03 · 4 espectadores"), com o resumo final no topo e os pedaços de todos os participantes dentro.
- [ ] O servidor não guarda nada (plano gratuito do Render, 512 MB).
- [ ] Variáveis novas: `DISCORD_REPORT_CHANNEL_ID` e `REPORT_SAMPLE_RATE` (100% no laboratório, ajustável sem nova versão). Não mexer nas variáveis existentes.
- [ ] Respeitar o limite do Discord (~5 mensagens por 5 s por canal). Acima de 10 a 20 pessoas por sala, juntar pedaços antes de postar.

### R4. Coletor automático e opção nas configurações

- [ ] `SettingsModal.tsx`: chave "Enviar relatórios de transmissão automaticamente", com explicação do que é enviado (métricas técnicas; nada de imagem, som, IP ou apelido) e link "Ver o último relatório enviado".
- [ ] Perguntar uma única vez (primeira live ou primeira vez assistindo). Padrão desligado (LGPD); pode mudar a qualquer momento.
- [ ] Envio a cada 5 min, em cada incidente (congelamento, mudança do ABR, `user-mark`), no fim da conexão e no `pagehide` (só o resumo, por `sendBeacon`, limite de ~64 KB).
- [ ] Atalho "Marcar problema agora" (ex.: Ctrl+Shift+M ou botão no player).
- [ ] Sem a opção ligada, o botão de download manual continua como hoje (`export.ts:178`, `json_export.rs`).

### R5. Fila de saída

- [ ] Envio que falha vai para uma fila local (IndexedDB na web, pasta de dados no app), com reenvio por espera crescente e na próxima abertura.
- [ ] Fila com limite (ex.: 5 MB ou 7 dias).

### R6. Análise

- [ ] `scripts/fetch-reports.mjs`: baixa pelo bot os pedaços de uma thread e monta a live inteira, host e espectadores alinhados.
- [ ] `scripts/analyze-report.mjs`: gera o diagnóstico (ABR no piso, oscilação de resolução, fonte abaixo do alvo, congelamentos por causa).

**Critério de saída:** uma live com host e 3 espectadores, todos com a opção ligada, gera uma thread no Discord com os 4 relatórios completos, no mesmo formato e alinhados no tempo, sem ninguém clicar em nada.

## Fase 1: ganhos rápidos a 30 FPS, sem mudar a arquitetura (sprint 3, 1 a 2 semanas)

**1a. Encoder** (primeiro, alto impacto e pouco código):

> Condição medida no Delta Force (30/11): o VP9 roda na CPU ("Video Encode" em 0%), e é ele que derruba o 1% low de quem transmite. Mas cada espectador já recebe só ~3,9 Mbps, e com o **mesmo bitrate** o H.264 do NVENC costuma ter imagem pior que o VP9 por software. A 1a só vale se for **medida dos dois lados**: 1% low e CPU de quem transmite, e resolução, bitrate e QP de quem assiste. O que resolve os dois lados de uma vez é um encode só para todos (fase 3).

- [substituída] *(encoder do navegador no app; o nativo usa H.264 em hardware, NVENC/MF)* Preferir **H.264** no desktop (`screenShare.ts:159`, `orderVideoCodecs`). Conferir no painel se `encoderImplementation` é de hardware (MediaFoundation) e não `libvpx`.
- [substituída] *(WebRTC do navegador no app; o nativo não usa)* `degradationPreference = 'maintain-resolution'` no desktop a 30 FPS (`webrtc.ts:57`): em 30 FPS a prioridade é nitidez.
- [substituída] *(bitrate do encoder do navegador no app; o nativo tem política própria no Rust)* Bitrate 1080p30 entre 8 e 10 Mbps e 720p30 entre 4 e 5 Mbps (`BITRATE_MAP`, `webrtc.ts:105`). Revisar o piso de 25% (`senderMinBitrate`, `abr.ts:37`).

**1b. Captura** (`src-tauri/src/capture.rs`):

- [substituída] *(captura WGC → página do caminho antigo; o nativo captura direto no Rust)* *(parcial na branch `fix/captura-carga`: espera de 1 quadro, mais novo vence, 2 buffers; falta a confirmação com número de sequência e 3 buffers)* Acabar com o "um quadro em voo com espera": 2 ou 3 buffers em rodízio (`:428`, `:622`), ou mandar a confirmação no `onmessage`, antes do upload para a GPU (`nativeCapture.ts:158`).
- [substituída] *(escala na CPU do caminho antigo; o nativo converte na GPU)* Trocar `scale_nearest` (`:722`) por filtro box ou bilinear com tabela de `sx`/`sy` pré-calculada, ou não escalar no Rust e usar `scaleResolutionDownBy` no encoder.
- [substituída] *(caminho antigo; o nativo usa textura D3D11 na GPU)* Reaproveitar a textura staging: `frame.buffer()` do `windows-capture` cria uma `CreateTexture2D` a cada quadro aceito (achado da prova de conceito, 30/11). Criar uma staging própria, copiar com `CopyResource` e mapear. Vale enquanto a fase 3 não substituir este caminho.
- [substituída] *(`ws_local.rs` do transporte antigo removido)* Reaproveitar o buffer de `read_client` em `src-tauri/src/ws_local.rs` (hoje aloca um `Vec` a cada confirmação).

Vários espectadores:

- [substituída] *(o nativo codifica uma vez para todos; sem encode direto por espectador)* Medir quantos encodes diretos o PC aguenta a 1080p30 com H.264 em hardware e avisar o host acima disso. Com o relay desligado (fase 0b), não há para onde mandar o excedente até a fase 3b.

**Critério de saída** (comparado à linha de base da fase 0):

- `encodedFps` acima de 29 durante 95% do tempo no jogo pesado.
- `qualityLimitationReason = cpu` em menos de 5% das amostras.
- Encoder de hardware confirmado.
- Quem assiste: congelamento raro e sem tempestade de PLI.

## Fase 2: telemetria da captura nativa (em paralelo à fase 1, ~1 semana)

Hoje o diagnóstico só enxerga o WebRTC. O trecho do Rust até o canvas é invisível.

- [substituída] *(telemetria do pipeline antigo WGC → página; o nativo mede pelo `stats.rs`)* *(parcial na branch `fix/captura-carga`: `nativePipeline` com totais acumulados; falta por amostra, tempo de `Map` e de escala)* No Rust, contar por segundo: quadros recebidos do WGC, descartados (motivo: em voo, cedo ou sem buffer), tempo de `Map` e cópia, tempo de escala e tempo entre envio e confirmação.
- [substituída] *(o nativo expõe `native_stream_stats` no relatório)* Expor por um comando (ex.: `get_capture_stats`) e mostrar no `StatsPanel` numa seção "Captura". Sem dado, o campo fica vazio.
- [ ] Medir CPU e GPU do próprio processo, não só da máquina (o `sysinfo` já está no projeto).

**Critério de saída:** numa sessão real, dá para dizer qual etapa consome os 33 ms de cada quadro. Essa resposta confirma a fase 3.

## Fase 3: um único encode em hardware no Rust (4 a 8 semanas)

```
WGC (textura D3D11) → conversão de cor/escala na GPU (ID3D11VideoProcessor) → NV12
→ encoder de hardware pelo FFmpeg LGPL (NVENC / AMF / QuickSync; AV1 onde existir)
→ WebRTC nativo no Rust (str0m ou webrtc-rs)
→ o mesmo fluxo RTP para N espectadores
```

Por que esta fase: no Delta Force (30/11) o VP9 por software roda na CPU ("Video Encode" em 0%), derruba o 1% low de quem transmite, e cada espectador ganha um encode próprio com só ~3,9 Mbps. Um encode em hardware, repartido entre todos, resolve os dois lados.

### Referência: Mira Screenshare (`github.com/mira-screen-share/sharer`)

App de compartilhamento em Rust que já implementa o desenho desta fase (último commit em novembro de 2024): WGC → shaders HLSL convertem BGRA→NV12 na GPU → NV12 para a CPU → FFmpeg (`ac-ffmpeg`; x264, NVENC ou VP9 via `config.toml`) → `webrtc-rs` → espectador em navegador comum.

- **Aprender:** uma trilha de vídeo (`TrackLocalStaticSample`) compartilhada por todas as conexões, ou seja, um encode para todos (`src/output/webrtc_output.rs`); keyframe ao conectar e em PLI/FIR (`src/output/webrtc_peer.rs`); conversão NV12 por shader (`src/capture/yuv_convert/`), alternativa ao `ID3D11VideoProcessor`; encoder configurável por arquivo.
- **Fazer melhor:** o Mira não adapta o bitrate (o REMB só vai para o log), não é zero-copy (NV12, e no modelo do NVENC até BGRA, passa pela CPU), usa x264 `ultrafast` baseline como padrão e não tem simulcast nem relay.
- **Licença:** o Mira é **GPL-3.0** (o `Cargo.toml` e o `LICENSE.txt`; o selo MIT do README está errado). Com a Telinha em MIT, **não copiar código do Mira**: usar como referência de desenho e reescrever. As bibliotecas que ele usa (`webrtc-rs`, `windows`, `windows-capture`) e as nossas (`str0m`, `ffmpeg-next`) têm licença permissiva e podem ser usadas livremente. Copiar código do Mira só se o projeto mudar para GPL-3.0 (o que também liberaria o x264).

### Referência: Pears / Holepunch (`docs.pears.com`, `github.com/holepunchto`)

Pilha P2P da Holepunch (a mesma do Keet) para achar e conectar computadores sem servidor central. Lida em 30/11 pelos README no GitHub (o site `docs.pears.com` não abriu neste ambiente).

| Peça | O que faz | Licença |
|---|---|---|
| **HyperDHT** | DHT para achar um computador pela chave pública ou por um tópico; faz *holepunching* UDP ("roda servidor em computador de casa") e cifra a conexão com Noise | MIT |
| **Hyperswarm** | Camada acima da HyperDHT: entrar num tópico (ex.: o código da sala) e receber conexões com os outros que entraram | MIT |
| **blind-relay** | Um computador da rede repassa o fluxo entre dois outros que não conseguiram se conectar direto, "parecido com o TURN" | Apache-2.0 |
| **@hyperswarm/dht-relay** | Leva a DHT a quem não tem UDP (ex.: navegador) por um fluxo como WebSocket; **experimental, "não usar em produção"** | ISC |
| **Bare / Pear** | Runtime JavaScript para desktop e celular e plataforma para distribuir apps P2P | Apache-2.0 |

- **Licenças compatíveis com o MIT** do projeto.
- **Bootstrap:** os nós iniciais padrão são servidos pela Holepunch "em nome do bem comum". Dá para rodar uma DHT isolada com nós próprios (`DHT.bootstrapper`), e qualquer app desktop pode ser um nó.

**Onde pode servir aqui:**

- **Sinalização e descoberta entre apps desktop** (infraestrutura provisória): o código da sala vira um tópico do Hyperswarm, e os apps se acham e trocam offer/answer e candidatos do `str0m` pelo canal cifrado, sem o servidor do Render. É exatamente "sinalização P2P" do item de infraestrutura.
- **Atravessar NAT entre desktops** (fases 3b e 5): o *holepunching* da HyperDHT e o `blind-relay` (um participante repassando para outro) são a ideia de "relays desktop da própria sala no lugar do TURN", já implementada e testada.

**Limites (por que não substitui o WebRTC):**

- **Só JavaScript** (Node ou Bare). O app é Rust com WebView: entraria como processo auxiliar (sidecar) ou exigiria reescrever as partes usadas em Rust. Nenhuma implementação Rust é citada nos README.
- **Navegador não fala UDP:** quem assiste pela web continua só por WebRTC. O `dht-relay` para navegador é experimental.
- **Feito para fluxo de dados confiável** (streams UDX, replicação do Hypercore), não para mídia em tempo real: sem RTP, sem descarte de quadro atrasado, sem controle de banda para vídeo. O vídeo e o áudio continuam no WebRTC (`str0m`); a Pears entraria só para **achar e conectar** os participantes.

**Próximo passo, se for adiante:** uma prova de conceito pequena, separada do app, com dois PCs em redes diferentes (ex.: celular roteando 4G) entrando no mesmo tópico e trocando offer/answer do `str0m` pela HyperDHT. Medir a taxa de sucesso do *holepunching* e do `blind-relay` contra o STUN/TURN de hoje.

### 3.0 Pré-requisitos (decisões)

- [x] **Licença do projeto: MIT** (`LICENSE` na raiz, 30/11). Consequência: o FFmpeg entra só em versão **LGPL**, carregado como DLL, e o **x264 fica fora** (é GPL). Texto original do item: criar o `LICENSE` antes de entrar qualquer biblioteca de terceiros. **MIT ou Apache-2.0** com FFmpeg LGPL é o caminho mais simples para um laboratório aberto (não permite x264); **GPL-3.0** permite o x264 e obriga derivados a ficarem abertos.
- [x] **Portátil ou instalador:** instalador liberado se melhorar o projeto. Isso tira o obstáculo das DLLs do FFmpeg.
- [ ] **Instalador e atualizador:** instalador NSIS pelo Tauri, com as DLLs do FFmpeg; o `src-tauri/src/updater.rs` hoje troca só o `.exe` e precisa baixar e rodar o instalador novo (avaliar o plugin de atualização do Tauri, com verificação de assinatura). Ajustar o `release-desktop.yml` para gerar e publicar o instalador.

### 3.1 Prova de conceito (antes de reescrever o app)

- [x] *(`tools/encode-poc`, testado com NVENC na RTX 3070 Ti; faltam AMF e QuickSync)* Programa Rust separado: WGC → textura D3D11 → NV12 na GPU → **FFmpeg LGPL** (`ffmpeg-next`, contexto `AV_HWDEVICE_TYPE_D3D11VA`) com NVENC, AMF ou QuickSync → arquivo `.h264`.
- [ ] Ordem de tentativa no início: NVENC → AMF → QuickSync; sem nenhum, cair para o caminho atual (WebView2 com VP9) como "captura compatível".
- [ ] Parâmetros de tempo real: sem B-frames; presets do meio (ex.: NVENC p4–p5 com `tune=ull`), não os extremos (`p1`, `ultrafast`), porque com ~4 Mbps por espectador a qualidade aparece; intra-refresh e IDR só sob pedido (espectador novo, PLI), em vez de keyframe periódico.
- [ ] *(NVENC: (a) sim; (b) funciona, mas força IDR a cada mudança; (c) sim. Faltam AMF e QuickSync)* Verificar: (a) a textura do WGC entra no encoder sem passar pela CPU, nos três fabricantes; (b) dá para **mudar o bitrate no meio do fluxo** sem recriar o encoder (o WebRTC precisa disso continuamente; o suporte varia entre os encoders do FFmpeg); (c) keyframe sob demanda.
- [x] *(30/11, ver Medições: no Delta Force já supera a Telinha; no Superposition a captura custa ~0,2 ms de GPU por quadro, igual em todas as variantes)* Medir no Delta Force com o CapFrameX: sem nada, com a Telinha atual e com a prova de conceito. Meta: custo no jogo perto de zero.
- [ ] Se o FFmpeg falhar em (a), (b) ou (c) em algum fabricante, testar o **Media Foundation** (já vem no Windows, sem DLL nem licença; aceita textura D3D11 e muda bitrate pelo `ICodecAPI`) como alternativa.

### 3.2 WebRTC nativo e um encode para todos

- [x] *(30/11, `tools/encode-poc --etapa webrtc`: `str0m` 0.26 com `wincrypto`, H.264 High `64001f` com RTX/NACK/PLI/FIR/transport-cc, 1080p decodificado no Chromium; pacer do `str0m` a 1,1× a estimativa, inclusive para o IDR; histerese assimétrica: queda abaixo de 75% reduz na hora, subida exige mais de 20% e 3 s. Falta medir com perda (celular no Wi-Fi) e o custo no jogo)* Enviar o fluxo da prova de conceito pelo `str0m` para **um** navegador, codificando **só quadros novos** (quadro repetido não vira encode), com o controle de congestionamento (TWCC/REMB) ajustando o bitrate do encoder.
- [ ] WebRTC no Rust só para quem transmite. O SDP continua no servidor de sinalização atual (o JS só repassa offer e answer). Quem assiste continua num navegador comum.
- [ ] Um encode para todos: pacotes duplicados para cada espectador. A CPU deixa de crescer com o número de espectadores.
  - Início: bitrate pelo espectador direto mais fraco; os mais fracos vão para o relay.
  - Depois: simulcast em duas camadas (ex.: 1080p e 540p).
- [ ] *(30/11, prova de conceito com `--audio sistema`: loopback com `cpal`, libopus do FFmpeg LGPL, 48 kHz estéreo, VBR restrito, sem DTX; iPhone negociou Opus com `stereo=1`. A **192 kbps ficou igual à Telinha** de ouvido (DAC Fosi K7); 128 kbps perceptivelmente pior. Sincronia correta. Primeira versão estalava por recortar amostras quando o timestamp do bloco variava; corrigido tratando o áudio como sequência contínua (0 descarte, 0 lacuna a 192 kbps em 180 s). Estimador de deriva refeito (timestamp pelo `qpc_position` do WASAPI, trechos separados por saltos, teto de ±100 ppm): em 10 min, sincronia correta do início ao fim, deriva real ~16–17 ppm nos trechos estáveis, 0 descarte, 0,07% de amostras escondidas no iPhone. Antes do app: ler o `pu64QPCPosition` direto do `IAudioCaptureClient::GetBuffer` (hoje vem do texto do `Debug` do `cpal`); classificar pausa longa (>1 s) como `silencio_sem_fonte`, não `lacuna`)* Áudio: o loopback já está no Rust (`loopback.rs`). Codificar Opus lá, seguindo `docs/audio.md`. Padrão: **192 kbps**.
- [ ] Plano B: manter o pipeline atual como "captura compatível" para GPU ou driver sem encoder de hardware.

- [ ] **PRIORIDADE antes do app — trocar o bitrate sem IDR.** Com vários espectadores, o IDR forçado a cada troca virou a principal perda de qualidade (teste de 30/11, ~30 IDRs em 150 s). No FFmpeg 9.1, `reconfig_encoder` (`libavcodec/nvenc.c`) liga `resetEncoder = 1` e `forceIDR = 1` sempre que o bitrate, o maxrate ou o VBV mudam, e nenhuma opção desliga isso; na API do NVENC os dois campos são opcionais. Caminhos: patch pequeno no FFmpeg (build LGPL própria, patch publicado), NVENC direto com os headers `ffnvcodec` (MIT, só NVIDIA), ou Media Foundation com `ICodecAPI`. Decidir depois de medir quantas trocas acontecem numa sessão real.
- [ ] **Navegadores que bloqueiam UDP direto.** No teste de 30/11, o Brave (configuração de WebRTC do PC) não conectou à prova de conceito, que só oferece candidato host UDP; no Chrome anônimo e no celular funciona. Antes de trocar o app, o lado nativo precisa de uma saída para esses espectadores (TURN, ICE por TCP ou o pipeline atual como plano B) e o relatório deve registrar quando o ICE não conecta.
- [ ] **Teste de troca de bitrate por encoder (30/11, `--teste-troca-bitrate`, 1280×720 com detalhe em movimento, 4↔8 Mbps a cada 2 s):**

  | Encoder | GPU | Bitrate efetivo (4/8/4/8/4) | IDR nas trocas | Observações |
  |---|---|---|---|---|
  | FFmpeg `h264_nvenc` | RTX 3070 Ti | 4,5 / 9,5 / 4,5 / 9,6 / 4,5 | **sim, 1 por troca** | o `qmax` padrão 31 fazia cena difícil ignorar o bitrate; corrigido para 51 |
  | **NVIDIA H.264 Encoder MFT** | RTX 3070 Ti | 5,4 / 8,4 / 4,0 / 8,0 / 3,9 | **não (1 IDR no total)** | GOP configurado pelo tipo de saída; mas aplicou rc=0 (CBR?) e baixa latência desligada: conferir enchimento e atraso |
  | **AMDh264Encoder MFT** | Radeon integrada | 7,3 / 9,9 / 4,1 / 9,9 / 4,2 | **não (1 IDR no total)** | GOP infinito, baixa latência, High; passa ~20% do alvo na subida |
  | Microsoft AVC DX12 Encoder | RTX e Radeon | — | — | recusa trocar o bitrate no meio (`SetValue` 0x80070057) e GOP 90: descartado |

  **Modos de controle de taxa no NVIDIA MFT (30/11, 1280×720, 4↔8 Mbps):** só o **CBR (0)** aplica a troca no meio do fluxo (5,35 / 8,43 / 3,99 / 8,04 / 3,92 Mbps, sem IDR). Os cinco modos VBR (1, 2, 4, 5, 6) deram resultados idênticos entre si: leem a média nova e continuam em ~4 Mbps. O CBR desse driver **não enche** quadros: no gradiente fácil saiu 0,05–0,5 Mbps, quadro parado com ~46 bytes, nenhum NAL de filler. Atraso do encoder 1–2 ms, 1 quadro dentro. Padrão: **CBR no NVIDIA MFT**; no AMD MFT o `PeakConstrainedVBR` já funcionou.

  **Keyframe sob demanda no NVIDIA MFT (teste real, 3 espectadores, 30/11):** `CODECAPI_AVEncVideoForceKeyFrame` não é modificável, `MFSampleExtension_VideoEncodePictureType`, GOP ao vivo e drenar o fluxo não geram IDR. Só **recriar o MFT** funciona, com ~38–45 ms de pausa para todos a cada pedido. Com isso, Chrome (entrou primeiro) e iPhone (entrou por último) receberam vídeo, e **no iPhone a imagem ficou boa** (fluida e nítida, com o bitrate chegando a 8 Mbps); os trechos com poucos quadros no log foram o Superposition fechado com o servidor ainda rodando; 9 trocas de bitrate sem nenhum IDR; custo no PC igual (1% low 85,6, GPU 5,28 ms). Para quem só tem NVIDIA, o caminho limpo segue sendo o **NVENC direto** (`NV_ENC_PIC_FLAG_FORCEIDR` por quadro e `nvEncReconfigureEncoder` sem IDR).

  **NVENC direto (30/11, `--encoder nvenc`, API 13.1 pela `nvEncodeAPI64.dll` do driver, sem FFmpeg):** com troca de bitrate e pedido de keyframe desencontrados, **`idr_nas_trocas=0`** e **`idr_nos_pedidos=5`** (IDR no próprio quadro, sempre com SPS/PPS); efetivo 4,9 / 8,9 / 3,2 / 9,0 / 3,1 Mbps (VBR gasta menos que 4 quando o conteúdo deixa); atraso do encoder 1,7 ms, 1 quadro dentro. **É o encoder para NVIDIA:** os dois recursos limpos, sem DLL extra. Media Foundation fica para AMD e Intel; FFmpeg deixa de ser necessário.

  **Conclusão:** o **Media Foundation** troca o bitrate sem keyframe na NVIDIA e na AMD, já vem no Windows e dispensa as DLLs do FFmpeg (e o instalador por causa delas). Passa a ser o encoder preferido da fase 3; o FFmpeg fica como alternativa. Falta conferir no NVIDIA MFT o modo de controle de taxa, a baixa latência e o tamanho do quadro repetido, e testar Intel (QuickSync MFT). O encode na GPU integrada AMD vira otimização opcional, não requisito. Para quando for feito: (a) capturar com o WGC num device criado na GPU integrada (o Windows copia entre as GPUs, como em notebook híbrido; exige fork do `windows-capture` ou WGC direto pela crate `windows`, porque o `create_d3d_device()` do crate não deixa escolher o adaptador) é o melhor a longo prazo; (b) cópia do NV12 pela CPU (~3,1 MB por quadro em 1080p, ~93 MB/s a 30 FPS) só se compensar na medição; (c) recurso compartilhado entre adaptadores não serve entre fabricantes diferentes em D3D11.
- [ ] Nível H.264 no SDP: o navegador oferece `64001f` (nível 3.1) e o encoder escreve nível 4.0 no SPS para 1080p. O Chromium decodifica; conferir Safari e Android antes da troca no app.

### 3.4 Plano de entrega: transmissão nativa como beta no app (a partir de 01/12)

A prova de conceito (`tools/encode-poc`) provou todos os objetivos da fase 3 (ver Medições, 30/11 e 01/12). Entrega no app desktop em etapas, uma por vez no Cursor, sem quebrar o pipeline atual nem a web:

1. [x] **Mover o código** da prova de conceito para `src-tauri` como módulo `native_stream` (captura, conversão, encoders, `str0m`, áudio, sinalização da sala).
2. [x] **Opção "Transmissão nativa (beta)"** nas configurações, desligada por padrão, só no desktop (`isTauriDesktop()`); a web não muda.
   - Dez 2026: a opção saiu. No app a transmissão nativa é o único modo; quando o encoder de hardware não abre, a reserva é a captura do navegador (`getDisplayMedia`). O Modo compatível (captura crua desenhada num canvas) foi removido: o transporte de ~6 MB por quadro pelo WebSocket local do WebView2 (~23 MB/s) limitava a captura a ~4 quadros reais por segundo, e o canvas repetia o último quadro até 30, escondendo o travamento das métricas.
3. [x] **Seletor de tela e janela** com a captura nativa e áudio por janela (o `loopback.rs` já faz o loopback por processo).
4. [x] **Encoder escolhido sozinho, sem opção para o usuário:** NVENC direto se a GPU da captura for NVIDIA e a `nvEncodeAPI64.dll` abrir; Media Foundation (MFT de hardware do mesmo adaptador) para AMD e Intel; se nada servir, **volta sozinho para o pipeline atual** (WebView2/VP9) e avisa no diagnóstico.
5. [x] **Taxa de quadros travada em 30 FPS** na transmissão nativa até a fase 4 (substituída pelo seletor **Auto (60) | 30 | 60**).
6. [x] **Mensagens da sala:** chat, `peer-telemetry` (`isCurrentlyBroadcasting` corrigido) e entrada tardia/F5 de espectadores (`peer-joined` / `room-joined` / `stream-requested`).
7. [x] **Compatibilidade multi-navegador e entrega do 1º IDR:** H.264 Constrained Baseline nível 4.2 (`42e02a` / `42002a`) com SPS/PPS antes de todo IDR, dimensões pares e `IdrGate` aguardando entrega efetiva pós-DTLS + retry imediato em PLI/FIR. Validado conectando de primeira no **Chrome, Brave e Edge** (além de escala nativa `1:1` no player).
8. [x] **Relatório `telinha-stats` do lado Rust** com os mesmos campos do relatório atual (encoder, bitrate, fila, IDR por motivo, par ICE, áudio), seguindo `docs/diagnostics.md`.
9. [x] **Pendências da prova de conceito antes da tag beta:**
   - [x] Ler o `pu64QPCPosition` direto do `IAudioCaptureClient::GetBuffer` no WASAPI (`audio.rs` / `loopback.rs`, sem depender do `Debug` do `cpal`);
   - [x] Classificar pausa longa (`> 1 s`) como `silencio_sem_fonte`, não `lacuna`;
   - [x] Regra de largada ignorando a estimativa baixa do recém-chegado por `~3 s` (`JOIN_GRACE` em `viewers.rs`);
   - [x] Saída por **TURN** funcional no `str0m` — cliente RFC 5766 em `turn.rs`, com fallback limpo quando credenciais faltam;
   - [x] Tirar o FFmpeg do caminho padrão (manter apenas NVENC direto + Media Foundation).
10. [x] **Chat de voz + webcam na sala (P2P `room-comms`):** Mic, Push-to-Talk (ícone estilo Discord configurável), perfis de isolamento/estúdio, ducking, volume da voz e da live **0–200%**, webcam isolada com faixa de câmeras e contador de espectadores sincronizado na sinalização (`watchingSharerId`).
11. [ ] **Release beta** e teste com pessoas de fora da rede antes de virar padrão.


### 3.3 Depois

- [ ] **H.265 (HEVC) por hardware:** o Safari do iPhone já oferece H.265 no WebRTC (teste de 30/11) e o NVENC codifica HEVC. Melhor imagem com o mesmo bitrate para quem assiste em aparelho compatível; negociar por espectador, com H.264 como base.
- [ ] **AV1 por hardware** onde existir (RTX 40, Radeon RX 7000, GPU integrada do Ryzen 7000, Intel Arc): melhor imagem com o mesmo bitrate. Quem assiste pelo Chrome decodifica AV1; conferir Safari.
- [ ] **GPU integrada** para o encode (ex.: Radeon do Ryzen 7000 com AV1), deixando a placa dedicada só para o jogo; só no Rust, onde dá para escolher o adaptador. Otimização para quem tem, não o caminho padrão.
- [ ] ~~**x264**~~ fora com a licença MIT (FFmpeg com x264 é GPL). Só volta se o projeto mudar para GPL; atenção também a patentes de H.264 por software.

**Critério de saída:**

- CPU de quem transmite abaixo de 10% a 1080p30, com 1 ou com 4 espectadores.
- O FPS do jogo cai menos de 5% com a live ligada (Delta Force e Superposition, sem limite e com limite de 120).
- Qualidade para quem assiste igual ou melhor que a de hoje com o mesmo bitrate (resolução, QP; VMAF na bancada T3).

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

## Fase 4: liberar 60 FPS (concluída, dez/2025)

**Objetivo (decidido em 01/12):** 60 FPS **automático** na transmissão nativa, com histerese e opções de travar 30 ou forçar 60.

### Entregue

- [x] **Controlador de FPS com histerese** (`src-tauri/src/native_stream/fps_controller.rs`): modo **Automático** começa em **60 FPS**; degraus **30 ↔ 40 ↔ 48 ↔ 60**; queda imediata por `max_queue_ms > 100`, `max_loss ≥ 0,02` ou `avg_encode_ms > 15`; queda sustentada por FPS entregue baixo só com gargalo real (`avg_encode_ms > 10`, `max_queue_ms > 50` ou `max_loss ≥ 0,01`); subida após **5 s** estáveis com `delivered_fps ≥ 80%` do degrau atual, fila ≤ 40 ms, perda < 1% e bitrate mínimo por degrau (6/8/10 Mbps); backoff crescente após quedas.
- [x] **Integração no laço WebRTC** (`webrtc.rs`): a cada segundo, `evaluate` alimentado com espectadores conectados, FPS codificado, encode, fila, perda e `applied_bps`; atualiza `session.target_fps` (atômico).
- [x] **Captura WGC e encoders até 60 Hz** (`session.rs`, `encode.rs`, NVENC/MF): `MinimumUpdateInterval` de **8 ms**; orçamento dinâmico em `on_frame_arrived` (`budget` zero a 60 FPS, senão preso a `target_fps`); NVENC/MF com taxa nominal **60 FPS** e GOP ~2 s.
- [x] **UI no seletor nativo** (`DesktopSourcePicker.tsx`, `nativeSharePath.ts`, `App.tsx`): segmentado **Auto (60) | 30 | 60** (padrão automático); `fpsMode` em `start_native_transmission`.
- [x] **Sincronia A/V no espectador** (`webrtc.ts`): `playoutDelayHint` / `jitterBufferTarget` só na faixa de **vídeo** (áudio livre para o sincronizador do Chromium).

**Pendente (fora do escopo desta entrega, caminho WebView2/ABR):** promoção por `encodedFps`/`qualityLimitationReason` no navegador; bitrate por resolução×FPS dedicado; métricas de GPU Engine por quadro.

**Critério de saída (a medir em campo):** em 60 FPS, os mesmos critérios de carga da fase 3, com no máximo +50% de CPU em relação a 30 FPS.

## Fase 5: escala sem infraestrutura (o algoritmo do laboratório)

Com o relay de verdade funcionando (fase 3b), o objetivo é crescer a árvore P2P sem servidor de mídia:

- [ ] Árvore com vários saltos, cada relay desktop repassando para 2 a 4 filhos conforme a capacidade medida.
- [ ] Simulcast ou SVC no host (ex.: 1080p e 540p), e cada relay repassa a camada que o filho aguenta, sem re-codificar.
- [ ] Espectadores web atrás de relays desktop (hoje vão sempre direto no host).
- [ ] Reparo rápido: um relay que cai tem um substituto já escolhido, e os filhos trocam de pai sem tela preta (keyframe sob demanda).
- [ ] Teto de saltos pelo atraso total medido, não por fórmula fixa.
- [ ] Teste real com vídeo em salas de 10, 20 e 50 pessoas antes de anunciar qualquer número no README.

## Fase 6: watch party híbrido (protocolo de addons Stremio + fallback WebRTC)

Permitir que a sala assista filmes e séries em grupo com qualidade original (sem re-encode e sem gargalo de upload do host para quem usa o app desktop), mantendo fallback automático via transmissão de tela para participantes no navegador web.

**Princípio neutro de integração:** o app não embute fontes, catálogos privados nem links de conteúdo; apenas implementa suporte ao protocolo aberto de addons HTTP/JSON compatível com Stremio (URLs configuradas pelo próprio usuário).

### Etapas de entrega

1. [ ] **Cliente de addons compatíveis com Stremio (`web/`):**
   - Campo nas configurações para adicionar/remover URLs de `manifest.json` de addons externos;
   - Interface de busca e listagem de metadados/fontes (`/catalog`, `/meta`, `/stream`, `/subtitles`) no palco da sala.
2. [ ] **Motor de streaming sequencial local no Rust (`src-tauri` com `librqbit`):**
   - Comandos Tauri para iniciar/parar stream HTTP local (`http://127.0.0.1:PORT/...` com suporte a HTTP Range Requests / seek);
   - Limite de cache em disco (ex.: máx. 5 GB) com limpeza automática ao fechar o player ou sair da sala;
   - Suporte a legendas externas `.vtt` retornadas pelos addons.
3. [ ] **Modo híbrido (sincronização P2P + fallback WebRTC):**
   - **Participantes desktop:** sincronização de estado (`infoHash`, `fileIdx`, `play`, `pause`, `currentTime`) via WebSocket da sala com correção automática de deriva (> 1,5 s), zero re-encode e upload próximo de zero;
   - **Participantes web (sem app desktop):** fallback opcional para o host compartilhar a janela/aba do player pelo pipeline nativo (WGC + NVENC/MFT) já existente.

**Critério de saída:** uma sala com pelo menos um desktop assistindo via stream local sincronizado e um navegador via fallback ou direto, sem que o README prometa catálogo embutido — só o protocolo de addons configurável pelo usuário.

## Infraestrutura provisória (avaliar no futuro)

A sinalização no Render (plano gratuito) e o TURN público do Open Relay (`webrtc.ts`, `ICE_SERVERS`) entraram só para dar início ao projeto. Quando o algoritmo estiver maduro, avaliar a substituição:

- [ ] Medir quantas sessões dependem de TURN (candidato `relay` no par ICE escolhido) e a qualidade nesses casos.
- [ ] Sinalização: alternativas sem custo ou autohospedáveis por quem usa (ex.: o próprio app desktop como ponto de encontro, ou sinalização P2P depois da entrada na sala). Candidato: Hyperswarm/HyperDHT (ver "Referência: Pears / Holepunch" na fase 3), só entre apps desktop; a web continua precisando de um ponto de entrada.
- [ ] TURN: usar relays desktop da própria sala como ponto de passagem para quem está atrás de NAT restrito, ou permitir configurar um TURN próprio (coturn) sem quebrar o padrão. Referência pronta: `blind-relay` da Holepunch (Apache-2.0).
- [ ] Manter `VITE_SIGNAL_HOST` e `render.yaml` funcionando durante a transição.

## Resumo (em ordem de prioridade)

| Ordem | Fase | Entrega | Esforço | Depende de |
|---|---|---|---|---|
| 1 | 0 | Trava em 30 FPS e 1080p, linha de base | 1–2 dias | — |
| 2 | 0c + T1 | Correções do ABR e do diagnóstico, provadas com relatórios reais | 2–3 dias | 0 |
| 3 | 0b | Desligar o relay e corrigir o README | 1 dia | 0 |
| 4 | R1 + R6 | Formato do relatório, campos novos e script de análise | 3–5 dias | 0 |
| 5 | T2 + T3 | Bancada: você transmite, a VPS assiste | ~1 sem | R1 |
| 6 | 1a | Encoder: H.264 em hardware, `maintain-resolution`, bitrates | 2–4 dias | T3, R1 |
| 7 | 1b | Captura sem espera, escala melhor | ~1 sem | T3 |
| 8 | 2 | Telemetria da captura nativa | ~1 sem | 0 (paralela à 1b) |
| 9 | R2–R5 | Envio automático, alinhado e agrupado por live | 2–3 sem | R1 |
| — | decisão | 3 ou 3b primeiro, pelos números da T3 e da fase 2 | — | 1, 2 |
| 10 | 3 | Captura, encode em hardware e WebRTC no Rust | 4–8 sem | 1 e 2 |
| 11 | 3b | Relay de verdade (repasse RTP, sem conexão direta) | 3–6 sem | 3 (ou 1, no caminho do navegador) |
| 12 | T4 | Regressão automática no Actions e host-robô | ~1 sem | T2 |
| 13 | 4 | 60 FPS automático com histerese (transmissão nativa) | concluída | 3 |
| 14 | 5 | Árvore P2P multi-salto com simulcast, sem servidor de mídia | variável | 3b |
| 15 | 6 | Watch party híbrido: addons Stremio, `librqbit` local, sync na sala, fallback WebRTC | variável | 3 (nativo), sinalização |
| 16 | Infra | Avaliar a troca da sinalização e do TURN | — | R (medir uso do TURN) |
