# Roadmap de desempenho

## Gate de validação obrigatório

**Nenhuma fase pode ser marcada como concluída (`[x]`) nem avançar para a próxima entrega sem antes ser validada em execução real e documentada com provas reais** (capturas de tela, JSON de diagnóstico e/ou saída de testes).

O plano detalhado, medições e critérios de saída estão em **[docs/roadmap-desempenho.md](./docs/roadmap-desempenho.md)**.

## Pente fino (dez/2025)

Concluído neste ciclo:

- **Fase 0** — trava de 30 FPS / 1080p no desktop e linha de base registrada.
- **Fase 0c** — correções do ABR e do diagnóstico (incl. `playback.ts`, ultrawide 16:9, regras em `docs/diagnostics.md`).
- **Fase 0b** — relay experimental desligado por padrão na época; README alinhado. O repasse nativo que o substituiu (fase 3b) vem ligado na release desde a 0.1.36.
- **Fase 3.4** (itens 1–9) — transmissão nativa beta no app (WGC → NVENC/MFT → `str0m`), áudio WASAPI, TURN RFC 5766, entrada suave de espectadores; **chat de voz + webcam P2P** na sala (Mic, PTT, configurações de áudio, volume 0–200%, câmera isolada).
- **Fase 4** — 60 FPS automático com histerese na transmissão nativa: começa em **Automático (até 60 FPS)** no app; controlador Rust (`fps_controller.rs`) nos degraus **30 ↔ 40 ↔ 48 ↔ 60** com fila (`queue_ms`), perda, tempo de encode e bitrate aplicado; orçamento dinâmico no WGC (`session.rs`, `target_fps` atômico); seletor **Auto (60) | 30 | 60** em `DesktopSourcePicker`; encoders NVENC/MF a 60 Hz nominal.
- [~] **Fase 3b** — Relay P2P Nativo Zero-Transcoding entre Desktops (`native-relay`, `relay_node.rs`, `AiTopologyEngine` + str0m). *Em validação: teste real com 3 instâncias desktop deve mostrar `Via Nó Relay IA` no StatsPanel e `host_desktop_streams = 1`.*
- [x] **Limite de navegadores por transmissão** — 2 diretos (`MAX_WEB_VIEWERS_PER_STREAM`) mais as vagas que a árvore de repasse tem livres (`webTreeSlots`, contadas pelo app de quem transmite), com fila por ordem de chegada (`server/web-queue.mjs`).

Próximo marco explícito no documento: **release beta** (3.4 item 11) e testes com quem está fora da rede local.

## Palco único de lives (v0.1.46)

- [x] **Palco único, sem listagem** — as lives abrem direto no palco, em grade automática que ocupa a área toda; com mais de 4, rola mantendo o tamanho da célula. Prova: `?mock` e exe de teste aprovado pelo mantenedor (PR #65).
- [x] **Ordenação do palco** — "Caber na tela" ou "Linha", escolha salva no `localStorage` e mantida ao reabrir o app; arraste para reordenar (mouse, alça no toque, Alt+setas). Prova: `stageLayout.test.ts` (1034 testes web), `?mock` com reload e exe de teste.
- [x] **Spotlight e enquadramento** — destaque pelo botão na barra da live (clique simples na imagem não destaca), duplo clique em tela cheia, Ajustar/Preencher no `<video>` e no mpv nativo. Prova: `stageInteraction.test.ts`, `videoFit.test.ts`, `?mock` e exe de teste.
- [x] **Acesso rápido e Home** — faixa de acesso rápido durante a transmissão, botão Lives da Home direto ao palco ou à primeira live, fechar a última live volta à Home sem piscar a listagem, aviso de diagnóstico vazio. Prova: `?mock` e exe de teste.
- [ ] **Robô do relay com live completa** — assistir e adicionar a segunda live com bot real (criar/entrar já foi provado).

## Relato de problemas e fim do Watch Party (v0.1.47)

- [x] **Fim do vídeo no último segundo** — ao buscar para o fim, o player segura o `ENDED`, reenvia o aviso com o `seq` novo e a sala encerra em "Fim do vídeo", sem reiniciar do começo; "Ver de novo" e seek pausado no fim continuam funcionando. Prova: `playbackEnd.test.ts` (8 casos), `npm test --prefix web` (1053 testes), `npm run build --prefix web` e PR #68.
- [x] **Relato de problema pelo app** — seção "Reportar problema" abaixo de Diagnóstico, com escolha entre relato automático (diagnóstico resumido e sanitizado) e issue manual; o servidor cria a issue com `GITHUB_REPORT_TOKEN`, respeitando CORS, limite de 128 KB e rate limit de 5 relatos/10 min. Prova: `problemReport.test.ts` (10 testes), `problem-report.test.mjs` (18 testes), teste local do mantenedor e PR #68.
- [x] **Issue no quadro do projeto** — a issue criada entra no Projects "Telinha do Botecão" e já recebe a coluna **Bugs** (relato automático) ou **Ideias** (issue manual). Prova: teste com token clássico (`repo` + `project`), aviso quando o token não tem escopo de projeto e PR #68.

## Conexão em redes difíceis (dez/2026)

Objetivo: a live abrir mesmo com CGNAT ou roteador restrito, sem servidor pago. Em ordem:

- [x] **TURN de reserva** (v0.1.43) — entra quando a conexão direta não fecha. Prova: live local com o espectador forçado a usar só o TURN, PR #51.
- [x] **Porta da live mantida aberta** (v0.1.44) — o app renova o STUN a cada 15 s. Prova: roteador simulado (`nat_sim.rs`) e espectador real no 4G, PR #53.
- [x] **Log de falhas** (v0.1.44) — a linha `[conexao]` do servidor diz se a imagem chegou e por qual tipo de rota, sem IP. Prova: live local com 3 apps e 1 navegador, PR #53.
- [ ] **Acompanhar o log por alguns dias** — contar quantas lives abrem direto, quantas usam `relay` e quantas ficam em `video=nao`. Este número decide os próximos itens.
- [ ] **IPv6 no transmissor nativo** — hoje ele só usa IPv4. Evita o CGNAT quando os dois lados têm IPv6. *Só se o log mostrar falhas de rede ou muito uso do TURN.*
- [ ] **Repasse para quem não conecta direto** — conferir no simulador se o relay atual (fase 3b) já leva a live por uma terceira pessoa da sala; ajustar só se não levar, preferindo quem tem upload sobrando. *Só se o log mostrar necessidade.*
