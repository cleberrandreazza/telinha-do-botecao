# Roadmap de desempenho

O plano detalhado, medições e critérios de saída estão em **[docs/roadmap-desempenho.md](./docs/roadmap-desempenho.md)**.

## Pente fino (dez/2025)

Concluído neste ciclo:

- **Fase 0** — trava de 30 FPS / 1080p no desktop e linha de base registrada.
- **Fase 0c** — correções do ABR e do diagnóstico (incl. `playback.ts`, ultrawide 16:9, regras em `docs/diagnostics.md`).
- **Fase 0b** — relay experimental desligado por padrão; README alinhado.
- **Fase 3.4** (itens 1–9) — transmissão nativa beta no app (WGC → NVENC/MFT → `str0m`), áudio WASAPI, TURN RFC 5766, entrada suave de espectadores; **chat de voz + webcam P2P** na sala (Mic, PTT, configurações de áudio, volume 0–200%, câmera isolada).

Próximo marco explícito no documento: **release beta** (3.4 item 10) e testes com quem está fora da rede local.