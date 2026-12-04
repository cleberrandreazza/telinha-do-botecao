# Media engine — fase 2A

O player da watch party continua um `<video>`. Quem manda play, pausa e seek é o relógio da sala (`expectedPosition` e `planCorrection` em `web/src/lib/party/partyClock.ts`, salto a partir de 1,5 s). Esta fase não cria outro relógio.

## O que entra

- **Arquivo único (MP4, M4V, WebM).** No desktop, o gateway em `127.0.0.1` continua servindo Range e o cache de até 5 GB. Na web, o `<video>` busca o link direto. Arquivo local da sala segue em P2P, sem passar pelo gateway.
- **HLS VOD (`.m3u8`).** O `hls.js` (1.7) liga no mesmo `<video>`. Não há proxy de playlist no gateway: cada cliente baixa a playlist e os segmentos da origem. Se o `hls.js` não couber no navegador, ou se ele falhar de vez e o navegador anunciar `application/vnd.apple.mpegurl`, o player usa o suporte nativo. HLS ao vivo é recusado: a sala não sincroniza live.
- **Legenda `.vtt`.** Continua em `<track>` no mesmo elemento. O gateway ainda pode gravar a legenda de um arquivo único; o HLS não reescreve a playlist por causa dela.
- **Troca de fonte e saída.** Trocar o `src` destrói a instância do `hls.js` e esvazia o elemento. Sair da sessão ou da sala incrementa a geração do playback e chama `party_local_stop` / `party_local_clear`, como antes.

## Gateway

`party_guard` confere a URL antes de cada conexão e de novo a cada redirecionamento (no máximo 3). A conexão usa o IP já conferido (`resolve` do cliente HTTP), sem guardar cookie e sem seguir o redirecionamento sozinha.

Sempre recusado:

- usuário ou senha na URL
- esquema que não seja `http` ou `https`
- metadata (`169.254.169.254`, `169.254.170.2`, `100.100.100.200`, `fd00:ec2::254`, nomes `metadata.google.internal` e equivalentes)
- link-local (`169.254.0.0/16`, `fe80::/10`), CGNAT `100.64.0.0/10`, multicast, broadcast e `0.0.0.0`
- nome que resolve ao mesmo tempo para IP público e IP privado

Loopback, RFC1918 e ULA só passam com `allowLocal`. Quem apertou play numa URL cujo host já é um desses IPs liga essa flag. Quem entra depois não liga: o gateway desse computador não busca a rede local por causa de um link da sala. Link colado (kind `url`) não usa o gateway; o `<video>` abre o endereço, inclusive um servidor da LAN.

Playlist `.m3u8` é recusada pelo gateway de propósito. O player abre ela direto.

A sala não guarda usuário/senha de URL nem a configuração do addon (isso fica no `localStorage` do computador). A query string do próprio arquivo ou da playlist continua no estado da sala, porque os outros clientes precisam do mesmo endereço para baixar o vídeo. Cookie de addon não é enviado (`withCredentials` desligado, cliente HTTP sem cookie).

## Limitações

- Sem torrent, sem DASH e sem libmpv.
- HLS ao vivo não toca nesta fase.
- O filtro de segmento do `hls.js` recusa IP literal proibido ou local (salvo opt-in) e nome de metadata. Um segmento com nome de domínio é pedido pelo `hls.js`; o gateway não vê esse pedido.
- No caminho do `<video>` (web, ou HLS no desktop), o navegador resolve o DNS. O pin de IP vale para o gateway de arquivo único.
- Dois clientes só ficam sincronizados no HLS se os dois conseguirem baixar a mesma playlist VOD. CORS ou codec incompatível aparece como erro no player, não como um seek mudo.
- Não houve sessão manual com dois navegadores nesta mudança. A sincronia coberta por teste é a do relógio, que o HLS usa no mesmo elemento.

## Evidência (3 dez 2026)

| Comando | Resultado |
| --- | --- |
| `cargo test --manifest-path src-tauri/Cargo.toml --lib -- --test-threads=1` | 270 passed, 0 failed, 1 ignored (teste de Chrome real já existente) |
| `npm test` em `web/` | 368 passed, 0 failed |
| `npm run build` em `web/` | `tsc -b` e `vite build` ok |
| `node --test server/party.test.mjs` | 6 passed, 0 failed |

Os testes novos cobrem a classificação de IP, o opt-in local, redirecionamento, recusa de credencial, a decisão “HLS direto / MP4 pelo gateway”, a mensagem de CORS, rede e codec, e uma única tentativa de recuperação do `hls.js`.


## Fase 2B — YouTube e fila compartilhada

### YouTube

- A fonte de sala usa `kind: "youtube"` e guarda somente o ID de vídeo validado (11 caracteres). Links aceitos: `youtube.com/watch?v=`, `youtu.be/`, `/shorts/`, `/embed/` e `/live/`. Link de playlist sem vídeo não é fonte de reprodução nesta etapa.
- Cada participante cria seu próprio player pela **YouTube IFrame Player API**. O anfitrião e o servidor de sinalização não recebem nem retransmitem bytes do vídeo; o estado compartilhado contém o ID, o relógio e os comandos da sala.
- O player do YouTube é um adaptador separado. Não usa `party_local_start`, o gateway Rust nem `hls.js`. MP4, WebM, VTT, HLS VOD e arquivo local continuam no caminho existente.
- Os controles oficiais do YouTube permanecem visíveis. Play/pause e busca da interface do Telinha são comandos globais; eventos de play/pause e saltos identificados na barra do player oficial também são refletidos na sala. Volume continua local.
- O autoplay pode ser bloqueado individualmente pelo navegador. Vídeos privados, removidos, com restrição regional/etária ou com incorporação desativada podem falhar para alguns participantes. Anúncios são servidos independentemente pelo YouTube e podem provocar diferenças temporárias de posição.

### Fila

- A fila pertence ao estado da Watch Party, não ao player. Cada item contém uma fonte validada, ID gerado pelo servidor e os dados públicos de quem adicionou.
- Todos os participantes da sessão podem adicionar links YouTube, links HTTP(S) de mídia e fontes de addons, escolhendo **Tocar em seguida** (inserir no começo) ou **Adicionar ao final**. O atalho **Explorar addons** mantém a reprodução atual ativa e permite adicionar uma fonte resolvida do catálogo.
- Somente o anfitrião pode reordenar, remover, limpar, pular manualmente ou usar **Tocar agora** em um item específico (o escolhido sai da fila e os demais preservam a ordem). Se o anfitrião sair da sessão, o servidor transfere essa função ao próximo participante.
- O limite atual é 50 itens. Arquivos locais P2P não entram na fila nesta fase: enfileirá-los exige definir quem mantém o arquivo disponível e como o swarm é reanexado quando a reprodução avança.
- Quando um vídeo termina, os participantes podem notificar o servidor. O servidor compara `expectedSeq` com a sequência atual para que eventos de fim concorrentes avancem a fila uma única vez. A próxima fonte começa em zero usando o mesmo relógio da sala.
- Itens de fila precisam de uma URL HTTP(S) pública ou de um ID YouTube. Torrent sem link direto e destinos locais/privados são recusados pela interface e revalidados pelo caminho de reprodução de cada cliente.

### Validação pendente antes de considerar a fase concluída

Executar no ambiente local:

- `node --test server/party.test.mjs`
- `npm test` dentro de `web/`
- `npm run build` dentro de `web/`
- Teste manual com dois clientes: YouTube play/pause/seek, autoplay bloqueado em um dos clientes, adicionar URL e addon, reordenar, remover, tocar agora, próximo manual e avanço automático.
- Teste manual com dois clientes HLS VOD após o estado já documentado na Fase 2A. O teste de dois clientes da Fase 2A não foi realizado e continua sendo uma pendência separada.
