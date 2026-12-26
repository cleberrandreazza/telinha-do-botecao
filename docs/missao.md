# Missão e princípios do projeto

Projeto **open source e totalmente gratuito**, que funciona como **laboratório** para criar um algoritmo de transmissão entre várias pessoas **sem investir em infraestrutura**. O algoritmo precisa entregar **qualidade de vídeo e áudio para todos que estão assistindo**, sem pesar para quem transmite.

- A capacidade vem dos próprios participantes (P2P, relays entre apps desktop), não de servidores pagos. SFU, TURN pago ou VPS de mídia estão fora do escopo; o servidor só faz sinalização (plano gratuito do Render).
- Toda decisão de arquitetura deve ser medida (CPU e upload de quem transmite, FPS e qualidade de quem assiste) antes de ser anunciada no README.
- A sinalização no Render e o TURN gratuito do Open Relay são provisórios, só para dar início ao projeto. A substituição será avaliada no futuro (ver "Infraestrutura provisória" em `roadmap-desempenho.md`).
- **Web e desktop têm tratamentos diferentes.** O app desktop (Tauri) é a plataforma de desempenho: captura nativa, encode em hardware, relay e jogos. A versão web é a porta de entrada: compatibilidade e simplicidade, com presets limitados (`clampWebPreset`), sem prometer a mesma performance para quem transmite. Quem **assiste** pela web continua precisando receber boa qualidade. Mudanças pensadas para o desktop não podem quebrar a web; separe por `isTauriDesktop()` e meça cada plataforma separadamente (ver "Web e desktop" em `roadmap-desempenho.md`).

## Deploy

- Frontend vai para Vercel (`web/`, usa `VITE_SIGNAL_HOST`) e servidor para Render (`render.yaml`). Não quebre variáveis de ambiente existentes.
- `git push` comum na `main` serve apenas para atualizações web (Vercel) e não deve criar tags nem disparar release desktop.

## Release desktop

Cada versão tem uma branch `release/vX.Y.Z`, criada sozinha quando a anterior é publicada, já com a versão nos manifestos e a nota em branco. O passo a passo está em [`desktop.md`](desktop.md#lançar-uma-versão).

- As branches que vão para produção entram nela por PR.
- Juntar o PR dela na `main` **lança a versão** para todo mundo. Só com pedido explícito do usuário para lançar.
