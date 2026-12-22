---
name: Telinha do Botecão
colors:
  background: '#0c0e13'
  surface: '#111318'
  surface-dim: '#111318'
  surface-bright: '#37393f'
  surface-tint: '#4edea3'
  surface-variant: '#33353a'
  surface-container-lowest: '#0c0e13'
  surface-container-low: '#1a1b21'
  surface-container: '#1e2025'
  surface-container-high: '#282a2f'
  surface-container-highest: '#33353a'
  primary: '#4edea3'
  primary-container: '#10b981'
  primary-fixed: '#6ffbbe'
  primary-fixed-dim: '#4edea3'
  on-primary: '#003824'
  on-primary-container: '#00422b'
  on-primary-fixed: '#002113'
  on-primary-fixed-variant: '#005236'
  inverse-primary: '#006c49'
  secondary: '#4fdbc8'
  secondary-container: '#04b4a2'
  secondary-fixed: '#71f8e4'
  secondary-fixed-dim: '#4fdbc8'
  on-secondary: '#003731'
  on-secondary-container: '#003f38'
  on-secondary-fixed: '#00201c'
  on-secondary-fixed-variant: '#005048'
  tertiary: '#ffb95f'
  tertiary-container: '#e29100'
  tertiary-fixed: '#ffddb8'
  tertiary-fixed-dim: '#ffb95f'
  on-tertiary: '#472a00'
  on-tertiary-container: '#523200'
  on-tertiary-fixed: '#2a1700'
  on-tertiary-fixed-variant: '#653e00'
  error: '#ffb4ab'
  error-container: '#93000a'
  on-error: '#690005'
  on-error-container: '#ffdad6'
  on-surface: '#e2e2e9'
  on-surface-variant: '#bbcabf'
  on-background: '#e2e2e9'
  inverse-surface: '#e2e2e9'
  inverse-on-surface: '#2e3036'
  outline: '#86948a'
  outline-variant: '#3c4a42'
  surface-base: '#0c0e13'
  surface-lowest: '#0a0c10'
  surface-card: '#141620'
  surface-card-hover: '#1a1d2b'
  surface-input: '#10121a'
  surface-border: '#1e2235'
  brand-emerald: '#10b981'
  brand-emerald-hover: '#059669'
  brand-emerald-dark: '#064e3b'
  brand-amber: '#f59e0b'
  brand-amber-hover: '#d97706'
typography:
  headline:
    fontFamily: 'Plus Jakarta Sans'
    fontSize: 17px
    fontWeight: '600'
    lineHeight: 1.25
  body:
    fontFamily: Geist
    fontSize: 13px
    fontWeight: '400'
    lineHeight: 1.5
  label:
    fontFamily: Geist
    fontSize: 11px
    fontWeight: '600'
    lineHeight: 1.25
  mono:
    fontFamily: 'JetBrains Mono'
    fontSize: 10px
    fontWeight: '600'
rounded:
  DEFAULT: 0.25rem
  lg: 0.5rem
  xl: 0.75rem
  full: 9999px
  video-container: 1rem
spacing:
  space-xs: 0.25rem
  space-sm: 0.5rem
  space-md: 0.75rem
  space-lg: 1rem
  space-xl: 1.5rem
  gutter: 0.75rem
  margin: 1rem
---

# Design System: Telinha do Botecão
**Projeto:** Telinha do Botecão — sala de transmissão P2P
**Base observada:** `web/src/index.css`, `web/tailwind.config.js`, `Room.tsx`, `StreamViewer.tsx` e `CrtEmptyState.tsx`.

## 1. Tema visual e atmosfera
A interface combina uma base escura e discreta de Material Design 3 com detalhes que lembram uma TV CRT de boteco: brilho verde esmeralda, ruído e scanlines sutis, animação de ligar/desligar e controles flutuantes translúcidos. O ambiente deve manter o vídeo como foco; o menu lateral retrátil e as ferramentas aparecem como camadas compactas sobre o canvas.

A sala é uma experiência de tela cheia (`h-screen`, `overflow-hidden`) com fundo `#0c0e13`, brilhos ambientais verde/teal e um canvas central. A estrutura real não contém placar, times, navegação de grade/histórico, perfis de convidados ou cartões de participantes destacados. O conteúdo de vídeo pertence ao stream conectado; quando ausente, a aplicação mostra o estado vazio com uma TV CRT ilustrada e ação para abrir o menu.

## 2. Paleta de cores e funções
Os valores abaixo vêm de `web/tailwind.config.js`; os tons legacy continuam presentes no tema para compatibilidade com a tela inicial e detalhes de CRT.

### Base e superfícies
- **Fundo noturno** `#0c0e13` (`background`, `surface-container-lowest`): fundo global e canvas.
- **Superfície carvão** `#111318` (`surface`, `surface-dim`): menu lateral e painéis escuros.
- **Superfície baixa** `#1a1b21` (`surface-container-low`): áreas internas do menu e perfil.
- **Superfície elevada** `#1e2025` (`surface-container`): botões e controles secundários.
- **Superfície elevada alta** `#282a2f` (`surface-container-high`): hover e controles ativos.
- **Superfície mais alta** `#33353a` (`surface-container-highest`, `surface-variant`): trilhos e elementos de apoio.
- **Superfície brilhante** `#37393f` (`surface-bright`): elevação máxima da escala MD3.
- **Superfície card legacy** `#141620`, hover `#1a1d2b`, input `#10121a`, base `#0c0e13`, lowest `#0a0c10`, borda legacy `#1e2235`.

### Acentos e interação
- **Verde primário** `#4edea3` (`primary`): ícones, foco, estados selecionados e atividade.
- **Verde esmeralda** `#10b981` (`primary-container`, `brand.emerald`): ações principais, LEDs e brilho CRT.
- **Verde claro** `#6ffbbe` (`primary-fixed`): destaque de texto/estado ativo.
- **Verde escuro** `#059669` (`brand.emerald-hover`), `#064e3b` (`brand.emerald-dark`), `#047857` e `#00422b` (`on-primary-container`): profundidade CRT, hover e contraste.
- **Teal secundário** `#4fdbc8` (`secondary`) e `#04b4a2` (`secondary-container`): acento secundário e variações de brilho.
- **Âmbar** `#ffb95f` (`tertiary`), `#e29100` (`tertiary-container`), `#ffddb8` (`tertiary-fixed`): alerta ou acento quente pontual; `#f59e0b` e `#d97706` são tokens legacy.

### Texto, contorno e estados
- **Texto principal** `#e2e2e9` (`on-surface`, `on-background`): títulos e conteúdo.
- **Texto secundário** `#bbcabf` (`on-surface-variant`): descrições e metadados.
- **Contorno** `#86948a` (`outline`) e **contorno sutil** `#3c4a42` (`outline-variant`): bordas e separadores.
- **Erro** `#ffb4ab` (`error`), container `#93000a` (`error-container`), texto sobre erro `#690005` e `#ffdad6`.
- Tons on-color do tema: `on-primary #003824`, `on-primary-fixed #002113`, `on-primary-fixed-variant #005236`, `inverse-primary #006c49`; `on-secondary #003731`, `on-secondary-container #003f38`, `on-secondary-fixed #00201c`, `on-secondary-fixed-variant #005048`; `on-tertiary #472a00`, `on-tertiary-container #523200`, `on-tertiary-fixed #2a1700`, `on-tertiary-fixed-variant #653e00`; `inverse-surface #e2e2e9` e `inverse-on-surface #2e3036`.

## 3. Tipografia
- **Geist** é a fonte geral do corpo e labels (`font-body`, `font-label-*`); **Plus Jakarta Sans** é usada em títulos (`font-headline-*`); **JetBrains Mono** é reservada para rótulos técnicos (`font-mono`). O CSS global declara a pilha `Geist, Plus Jakarta Sans, system-ui, -apple-system, sans-serif`.
- A escala observada nos componentes é compacta e baseada em classes explícitas: título de estado vazio 17px (`sm`: 19px), títulos/nome 12–15px, corpo de descrição 13px, rótulos de sala 11px, metadados 10px, micro-rótulo de energia 8px. Usam pesos 400–700 conforme a hierarquia e tracking mais apertado nos títulos.

## 4. Componentes e geometria
- **Botões:** controles compactos de 28–40px de altura, cantos de 8–12px (`rounded-lg`/`rounded-xl`), transições rápidas e estados de hover/foco visíveis. A ação principal do estado vazio usa `primary-container` com texto de contraste.
- **Menu lateral:** painel fixo de 290px, posicionado 12px das bordas superior, esquerda e inferior; fundo `#111318` com opacidade, blur, borda `#272a37`, raio de 16px, padding de 14px e sombra profunda. Recolhe por translação horizontal.
- **Player:** ocupa o canvas disponível, vídeo `object-contain`, fundo preto e cantos de 16px; `video-container` usa borda de 1px `#272a37`. Sobreposições e dock de controle ficam sobre o vídeo, com fundo preto translúcido, blur, contorno branco sutil e formato de cápsula.
- **Estado vazio CRT:** painel com raio de 16px (32px em `md`), borda `#272a37`, ruído verde, scanlines, reflexo e vinheta. A ilustração CRT é uma TV de moldura escura com antenas, botões/alto-falante laterais e LED verde; texto e botão de abrir menu ficam centralizados.
- **Bordas e elevação:** linhas finas e discretas separam painéis. Sombras são profundas nos painéis flutuantes; brilhos verdes suaves pontuam o player e estados ativos. As scanlines usam repetição de 4px.
- Ícones funcionais usam `Material Symbols Outlined`; a marca usa um pequeno ícone de TV em pixel art.

## 5. Layout e responsividade
- A sala usa uma coluna flex que ocupa a viewport inteira; o canvas principal centraliza `StreamViewer` ou `CrtEmptyState` e recebe padding de 10px, passando a 12px em `sm`.
- O menu é sobreposto e recolhível; fechado, há um botão de marca no canto superior esquerdo. Os controles do player flutuam próximos à borda inferior e somem após inatividade do mouse (3s), exceto quando o menu está sob interação.
- O estado vazio centraliza a TV e o texto num bloco de largura máxima de 448px (`max-w-md`) com espaçamento de 20px; a ação abre o menu lateral.
- Tailwind usa breakpoints padrão (`sm`, `md`, etc.), não redefinidos na configuração. Elementos da TV e do painel lateral crescem em `sm`; cantos do estado vazio aumentam em `md`.
- A escala espacial estendida inclui 4, 8, 12, 16 e 24px (`space-xs` a `space-xl`), gutter de 12px e margin de 16px.

## 6. Diretrizes de uso no Stitch
- Manter o vídeo como foco e reproduzir a estrutura real da sala: canvas central, marca/menu retrátil e dock de controles sobreposto.
- Preservar a paleta escura, o verde esmeralda funcional e a textura CRT de baixa intensidade; usar acentos âmbar somente quando justificados por estado.
- Não introduzir placar, times, jogadores, feed de eventos, convidados fictícios, cartões promocionais ou navegação fora do que existe nos componentes.
- O seletor de modo deve ser compacto e integrado ao dock do player, com duas opções claramente identificadas: “Jogo / Vídeo 60fps” e “Tela / Texto”. O selo “Áudio Estéreo Hi-Fi” deve ser pequeno, legível e integrado ao mesmo grupo de controles. São os únicos novos elementos solicitados.
- Usar `surface-container-*`, `primary`, `on-surface`, `on-surface-variant`, `outline-variant` e os demais tokens acima; manter foco de teclado perceptível e rótulos acessíveis.

---

## 7. Redesign v2 — macOS (em andamento)
> **Pausado em 2026-12-03:** o usuário decidiu manter a identidade atual (verde esmeralda) e só refiná-la (seção 8). As pranchas v2 em `docs/design/v2/` ficam como referência. Texto original: o sistema v2 substituiria o tema CRT/MD3 acima. Fonte da verdade do design: `docs/design/v2/` (`tokens.css`, `components.css` e as pranchas HTML). O código ainda usa o tema antigo até a migração.

### Decisions log
| Data | Decisão | Por quê |
|---|---|---|
| 2026-12-02 | Visual "macOS puro", escuro: grafite + azul do sistema `#0a84ff` como único acento; sai o verde esmeralda e o CRT | Pedido do usuário: algo moderno que lembre apps do macOS |
| 2026-12-02 | Liquid Glass (bilalgursen) em modo híbrido: componentes WebGL só fora do vídeo (Home, diálogos, menus, configurações); sobre o vídeo, vidro em CSS (`backdrop-filter`) | A lib desenha cada controle em WebGL2 e disputaria a GPU com encoder/decoder durante a transmissão |
| 2026-12-02 | Migrar o frontend para React 19 + Tailwind v4 + alias `@/` | Requisito da lib Liquid Glass |
| 2026-12-02 | Três espessuras de vidro (thin/regular/thick); opacas com "reduzir transparência" | Legibilidade sobre jogos coloridos e acessibilidade |
| 2026-12-02 | Fonte do sistema: SF Pro no Mac, Inter de reserva no Windows | SF não pode ser distribuída; Inter é a mais próxima e livre |
| 2026-12-02 | Ícones só Lucide, traço 1,75 (sai Material Symbols) | Um só conjunto; SF Symbols não é licenciado para web |
| 2026-12-02 | Anel de foco duplo (contorno escuro + azul) | O anel simples sumia sobre o botão azul |
| 2026-12-02 | Barra de chamada no modelo do Discord: sobre a base do vídeo com degradê, 3 zonas (quem/status · tela, câmera, mic, Sair em pílula vermelha · volume, stats, tela cheia), botões de 36px | Pedido do usuário ("algo como o Discord") |
| 2026-12-02 | Rodapé fixo da lista com você (avatar, mic, áudio, configurações) | Controles pessoais sempre visíveis, como no Discord |

| 2026-12-02 | ~~Sala em cartões soltos (vãos de 12px, cantos de 16px, 280/340px)~~ substituída pela linha abaixo | Usuário rejeitou: "cara de layout feito por IA", vãos, cantos e painéis largos |
| 2026-12-02 | ~~Layout "A · Janela macOS"~~ substituído pela linha "padrão Discord" abaixo. Era: (escolhido entre 3 opções): barra de título de 44px; lista de 232px, vídeo e chat de 296px encostados com divisória de 1px; estrutura com cantos retos, arredondado só nos controles; vídeo +15% | Escolha do usuário; resolve vãos, cantos e largura, com cara de app nativo |
| 2026-12-02 | Lista compacta: linhas de 32px, avatar de 24px em tons sóbrios, AO VIVO como texto vermelho; o nome tem prioridade e a legenda encolhe | Densidade e menos cara de template |
| 2026-12-02 | Dentro das gavetas, lista no **padrão Discord** (canal de voz). Antes era a tela inteira; a estrutura foi substituída pelo modo cinema (abaixo): lista única de pessoas sob "🔊 Sala", sem separar ao vivo de quem só está na sala; pílula AO VIVO ao lado do nome; linhas de 36px com 4px entre elas; quem fala tem anel verde e nome claro | Usuário rejeitou o layout A: "cara de Teams", muita informação no topo, usuários colados, separação desnecessária |
| 2026-12-02 | ~~Topo da lista com nome + menu; cabeçalho do vídeo fixo~~ substituído pelo topo sobreposto do modo cinema | Usuário: a tela principal precisa ficar o mais livre possível |
| 2026-12-02 | Painel "Voz conectada" (ping, convidar, desligar) acima do rodapé com você (mic, fone, ajustes); botão de sair vira "desligar" vermelho | Padrão Discord |
| 2026-12-02 | **Modo cinema** (escolhido entre 3 opções: cinema, trilho, teatro): parado, a Sala é 100% vídeo. Ao mexer o mouse, aparecem por cima o topo (nome, pílulas de live clicáveis, quem está na sala, Pessoas, Chat) e a barra de chamada; somem após 3s | O app é para assistir lives; a tela tem que ficar o mais livre possível |
| 2026-12-02 | Pessoas e Chat abrem como gavetas de vidro grosso sobre o vídeo (esquerda 280px, direita 320px), sem encolhê-lo. "Voz conectada" e seus controles ficam no rodapé da gaveta de Pessoas | Não reenquadrar o vídeo ao abrir um painel |
| 2026-12-02 | Topo e barra ficam fixos quando não há vídeo (vazia, transmitindo) ou com gaveta aberta; a faixa de reconexão aparece mesmo parado | Ninguém fica sem saída quando não há o que assistir |
| 2026-12-02 | Na grade de 4 telas, os controles gerais (compartilhar, mic, sair) vão para o topo; cada tela mantém só volume e tela cheia embaixo | Controles embaixo cobriam as barras das telas de baixo |
| 2026-12-02 | Webcams flutuam sobre o vídeo (canto superior direito, arrastáveis, minimizáveis) | Escolha do usuário |
| 2026-12-02 | Painéis fixos (participantes, chat) são opacos; vidro fica para o que flutua sobre o vídeo | Texto longo legível e menos custo de blur |
| 2026-12-02 | Grade de 2–4 telas: cada bloco tem só volume e tela cheia; os controles gerais saem do vídeo para uma faixa abaixo da grade | Flutuando sobre a grade, cobriam as barras das telas de baixo |
| 2026-12-02 | AO VIVO na lista nunca é cortado pelo "…" do nome | Some justo nos nomes longos |
| 2026-12-02 | Selo de qualidade compacto (ponto + "1080p · 30") na barra de chamada | Libera espaço para o nome de quem transmite |
| 2026-12-02 | Estados da Sala aprovados e desenhados: `docs/design/v2/3.1`–`3.8` (galeria em `index-sala.html`) | craft-states |
| 2026-12-05 | Live aberta tem voltar no canto ("Palco / Lives", some com os controles, escondido em tela cheia); fora da tela da live ela segue num mini player 16:9 no canto inferior direito, por cima do Palco, das Lives e da watch party: clique volta à tela cheia, X fecha todas | Pedido do usuário: vendo uma live não dava para ver as outras lives nem as sessões |
| 2026-12-05 | Várias lives abertas: grade quase quadrada (2 → lado a lado, 3–4 → 2×2, 5–9 → 3×3) no palco e no mini; o mini mostra "alex e mais 2" | Pedido do usuário: aceitar mais de 2 lives |
| 2026-12-05 | Entrar numa sessão nova da watch party fecha as lives abertas; voltar para a sessão em que já estava não fecha | Pedido do usuário |
| 2026-12-05 | Destaque dos filmes: zoom do fundo mais forte (1,02 → 1,24 com deslize), troca em fade de 1,2 s, texto do slide que sai sobe e apaga e o novo entra em cascata (logo, linha, sinopse, botão); logo cresce devagar; "Ver detalhes" em pílula com sombra; rolar a lista dá parallax (fundo a 30% da rolagem, texto sobe e apaga). Segue mesmo com "menos movimento" no sistema | Pedido do usuário |
### Open questions
- Nenhuma no momento. Próximas telas do escopo: Chat + participantes (detalhes), Home, Configurações/stats/seletor de fonte.


## 8. Refinamento da UI atual (aplicado em 2026-12-03)
Identidade mantida (verde esmeralda, escuro); CRT removido. Base: `web/tailwind.config.js` + `web/src/index.css`. Auditoria completa: `claude/auditoria-ui-atual.md` no projeto.

| Data | Decisão | Por quê |
|---|---|---|
| 2026-12-03 | Manter a identidade atual e só padronizar; remover CRT (scanlines, TV ilustrada, ligar/desligar) | Escolha do usuário após 3 rodadas de redesign |
| 2026-12-03 | Botão principal verde com texto escuro `on-primary` (5,2:1); hover `primary-container-hover` | Branco no verde dava 2,5:1 |
| 2026-12-03 | Ícones só Lucide via `ui/Icon` (nomes antigos mapeados); fonte Material Symbols removida | Ícones viravam texto quando a fonte não carregava |
| 2026-12-03 | Anel de foco global (`:focus-visible`, verde, offset 2px) e `prefers-reduced-motion` | Foco existia em só 8 de 25 componentes |
| 2026-12-03 | Tokens: 8 tamanhos de texto (`micro`…`hero`), cores de papel (`line`, `line-soft`, `line-strong`, `subtle`, `placeholder`, `live`), 2 sombras (`float`, `modal`), durações `quick/fast/medium` + uma curva | Eliminar 176 hex, 17 tamanhos e 464 valores soltos |
| 2026-12-03 | Espaço em passos de 4px (meios-passos 1.5→2, 2.5→3, 3.5→3); cabeçalhos de painel com 56px (`h-panel-head`) | Linhas de lista e chat alinhadas |
| 2026-12-03 | `ui/Button` (primary/secondary/ghost/danger; 28/36/44) e `ui/IconButton`; dock com variantes: só "Sair" é vermelho cheio | Dois vermelhos iguais lado a lado no dock |
| 2026-12-03 | Lista de pessoas: ícones numa coluna à direita, selo único para AO VIVO/Assistindo | Linhas desalinhadas |
| 2026-12-03 | Chat entra deslizando; modais com fade + escala; sem `transition-all` | Fluidez e custo de GPU com vídeo |
| 2026-12-04 | Watch party, detalhe do título: logo/nome, linha ano · duração · classificação · IMDb, gêneros, sinopse com "Ler mais"; botão principal na cor do tema (`ui/Button` primary), nunca branco | Referência do usuário (estilo Stremio) + "manter a cor do tema escolhido" |
| 2026-12-04 | Sem elenco e sem trailers no detalhe | Decisão do usuário: a maioria dos addons manda só nomes, sem foto |
| 2026-12-04 | Escolha de fonte em painel arredondado à direita: chips por addon e por qualidade, card com qualidade, arquivo, seeders · tamanho · origem e idiomas (bandeiras viram códigos); tocar no card começa para a sala | Referência do usuário + fluxo da feature/canais |
| 2026-12-04 | Busca de fontes sem overlay que trava a tela: esqueletos no painel, aviso de lentidão após 4 s, falhas por addon numa linha no rodapé | craft-states |
| 2026-12-04 | Projeto de telas da watch party: canvas "Watch party — projeto de telas" | Pedido do usuário |
| 2026-12-04 | Cabeçalho único nas telas da watch party: voltar redondo, caminho discreto e título (`PartyHeader`) | Usuário: breadcrumb antigo ruim |
| 2026-12-04 | Destaque (sessões e lives): o item com mais gente fica no topo com zoom lento de 40 s; não se repete na lista de baixo | Pedido do usuário |
| 2026-12-04 | Nenhuma troca de tela seca: entrada com fade + 10 px (280 ms), painel de fontes desliza, modais com escala; só opacity/transform | Pedido do usuário |
| 2026-12-04 | Player da watch party no padrão das lives: vídeo ocupa a área, controles por cima com degradê, somem parados; botões da barra reaproveitam os das lives (`PlayerButton`) | Pedido do usuário |
| 2026-12-04 | "Sair da sessão" na barra (todos); "Encerrar para todos" no topo, só para quem criou, com confirmação | Os dois juntos confundiam |
| 2026-12-04 | Nova sessão: sempre 3 caixas sem descrição (arquivo, link, filmes) + botão Confirmar; arquivo e links aparecem embaixo com editar/remover; vários links com ordem (o primeiro abre, os outros vão para a fila) | Pedido do usuário |
| 2026-12-04 | Todos os caminhos terminam na mesma confirmação (nome, capa, canal de voz, quem vê) com Cancelar e Abrir sessão | Pedido do usuário |
| 2026-12-04 | Fila da sala: um único botão "Selecionar conteúdo" que abre em modal a mesma escolha da nova sessão (sem arquivo), com "Tocar em seguida" ou "Adicionar à fila" | Pedido do usuário; a fonte pode ser link ou addon |
| 2026-12-04 | Telas da watch party com direção: avançar entra pela direita, voltar entra pela esquerda | Pedido do usuário: nenhuma troca de tela seca, e a direção mostra onde se está no fluxo |
| 2026-12-04 | Palco e lives no mesmo padrão: palco → lives → assistir entra pela direita, fechar e voltar entram pela esquerda; a watch party mantém as próprias entradas | Pedido do usuário; o YouTube não aceita animação por cima do iframe |
| 2026-12-04 | No navegador, sessão de torrent sem link direto fica bloqueada: destaque e convite trocam "Entrar" por "Baixar o app", cartões e fontes aparecem travados com "Só no app desktop", e o join recusa | Pedido do usuário; só o app desktop tem o motor BitTorrent, no navegador a pessoa entrava e caía num erro |
| 2026-12-04 | Catálogo no estilo dos streamings: abas Início · Filmes · Séries e "Categorias" com os catálogos da aba; a busca fica atrás da lupa do cabeçalho e os resultados entram no lugar das fileiras (sem tela própria) | Pedido do usuário |
| 2026-12-04 | Fileiras horizontais num só componente (ui/ScrollRail): sem barra nativa, setas alinhadas ao recuo do conteúdo, folga para o hover; títulos de card em uma linha | Pedido do usuário: barra nativa, cards desalinhados e setas fora de lugar |
| 2026-12-04 | Sem title nativo: IconButton mostra a dica pelo HoverHint | Pedido do usuário |
| 2026-12-04 | Abrir o detalhe empurra a listagem (sai para a esquerda com fade enquanto o detalhe entra) | Pedido do usuário: nenhuma troca seca |
| 2026-12-05 | Criar sessão não entra nela por padrão: vai para a lista, pausada; "Iniciar agora" (switch, desligado) entra direto. Arquivo local sempre entra (quem cria é a fonte) | Pedido do usuário |
| 2026-12-05 | Barra lateral minimizada: ícones Canais de voz / Ao vivo / Watch party com contador; o detalhe abre num painel por cima do palco (hover, foco ou clique). O cartão de voz continua igual | Pedido do usuário (opção C de três) |
| 2026-12-05 | Canal de voz vazio some (espera a vaga de quem está reconectando); sair do canal encerra a própria transmissão | Pedido do usuário; antes o canal ficava vazio na lista e a live seguia sem público |
| 2026-12-05 | Integração com o Discord removida por inteiro (login, salas do Discord, Seguir, Rich Presence, bot, convites, aviso de versão no canal); a seção Integrações saiu das Configurações | Pedido do usuário |
| 2026-12-04 | Filmes: destaque em carrossel automático (8 s, barra no ponto ativo, pausa com mouse/foco, setas junto dos pontos); pôsteres entram em sequência, sobem no hover sem corte e carregam com esqueletos do mesmo tamanho | Pedido do usuário: a seção estava parada e recortava os pôsteres |
| 2026-12-21 | Player nativo da watch party: na 1ª carga o player fica escondido (fundo, logo no centro, loader no canto inferior esquerdo) até tocar para todos; texto discreto ao lado do loader após 10 s; o topo continua | Pedido do usuário (print de referência) |
| 2026-12-21 | Pausa do player nativo: só o logo do filme, sem título e sinopse; sem logo, só o título | Pedido do usuário: sinopse vinha em inglês |
| 2026-12-21 | Barra do player nativo mostra o trecho pronto à frente (cache do mpv, 256MiB/120 s); sem mapa do torrent inteiro | Pedido do usuário; o librqbit não expõe os pedaços baixados |
| 2026-12-21 | Falha da sincronia automática de legenda não vira aviso na tela; o estado fica no menu. Sucesso ("Legenda sincronizada") continua | Pedido do usuário |
| 2026-12-21 | Menu de legendas: idioma em destaque com fundo elevado e barra verde (sai o branco), ponto verde no idioma em uso; opções dizem a origem ("Baixada · <addon>", "No arquivo do vídeo" + faixa/formato) e "Combina com o arquivo" quando veio pelo hash; sincronia num rodapé de duas linhas (chave + estado em texto claro; ajuste − / +, Zerar, velocidade, teclas G/H) | Mock aprovado pelo usuário ("ficou top") |
| 2026-12-21 | Menu inferior com a barra lateral recolhida: fechado é só a foto de perfil (40px, dentro dos 64px da barra); o clique expande para o cartão atual de 232px; fecha com clique fora, Esc ou clique no status. No máximo dois selos na foto (áudio embaixo; transmissão ou câmera em cima; sem aviso de conexão) e anel verde ao falar. Mock: `docs/design/menu-inferior.html` | Pedido do usuário: foto de perfil como versão pequena; o cartão aberto cobria o vídeo e o rodapé |
| 2026-12-21 | Menu lateral sempre com 64px, sem versão larga. No topo, copiar o código (sala temporária) ou logo do Discord que força a sincronização. Só dois painéis: Pessoas e Eventos (sai "Ao vivo"). Em Pessoas, clicar em quem está ao vivo soma a live ao palco com o painel aberto, e o X deixa de assistir; prévia e volume da voz no cartão ao passar o mouse. Eventos abre direto o player. O "Modo teatro" sai: só recolhia esta barra. Mock: `docs/design/menu-lateral.html` | Pedido do usuário. Substitui a barra minimizada de 2026-12-05 |
| 2026-12-21 | Voltar do palco de lives deixa de assistir a todas. Continuar vendo fora do palco é só pelo botão do mini player | Pedido do usuário. Substitui o "segue no mini player" de 2026-12-05 |
| 2026-12-21 | Entrar num evento que já está rolando: a cena de carregamento (fundo e logo do filme) fica até o vídeo chegar no ponto da sala, com "Entrando no ponto da sala · 20:14" e o tempo andando, sem som. Limite de 20 s. Quem já assiste não é avisado nem espera; a pessoa só aparece carregando em Pessoas | Pedido do usuário. Antes o player do navegador abria no começo do filme, e o play da sala ficava preso até a pessoa carregar |
| 2026-12-21 | Vídeo da watch party que não abre: sem cartão de erro. Mesma cena do carregamento (fundo e logo do filme), o app tenta de novo sozinho e só avisa "Está demorando mais que o normal"; esgotadas as tentativas, texto simples com "Escolher outra fonte" (quem gerencia a sala) e "Tentar de novo". Após 15 s carregando já dá para trocar de fonte. `PlayerErrorState` perde a borda vermelha | Pedido do usuário: um popup de erro desse nível não pode chegar ao cliente |
| 2026-12-21 | Sala da watch party: Fila e Pessoas num painel só, à direita, na altura toda e por cima do vídeo; o degradê segue inteiro por baixo e só os botões andam. "Sair" fica no topo à esquerda e "Encerrar para todos" no menu ⋯ do anfitrião, com confirmação. "Fila" vira botão da barra. Tirar da fila tem "Desfazer". Mock: `docs/design/sala-watch-party.html` | Aprovado pelo usuário. Substitui a faixa fixa da fila, o diálogo de permissões e as posições de 2026-12-04; o cabeçalho agora aparece também em tela cheia, junto com a barra |
| 2026-12-21 | Play da watch party continua branco, sem fundo verde. "Encerrar" também na lista de sessões; se quem criou saiu da sala e não há mais ninguém na sessão, qualquer um da sala encerra. Carregando ou com erro, o botão "Fila" vai para o topo | Pedido do usuário: evento vazio ficava preso e a fila sumia sem a barra de baixo |
| 2026-12-21 | Os quatro players da sessão usam os mesmos controles e menus (`PartyPlayerMenus.tsx`), nesta ordem: velocidade, áudio, legendas, qualidade, episódios, fontes, enquadramento, Fila, tela cheia. YouTube e Vimeo ganham enquadramento, e a marca do site sai por recorte do iframe, nunca por tarja | Pedido do usuário: as tarjas do Vimeo apareciam como degradês soltos e cada player tinha opções diferentes. Áudio no YouTube só informa que o site não deixa trocar |
| 2026-12-21 | Chat da sala deixa a coluna da direita e vira um ícone flutuante de 44px no canto inferior direito, que cresce até um cartão de 340 × 440px. Com vídeo, o ícone fica acima da barra e some com os controles; mensagem nova só toca o som e soma no contador, sem prévia (com os controles escondidos, o ícone volta por 5 s). Um só botão de envio, "Enviar arquivo" (imagem aparece no chat). Download com estado no próprio cartão: conectando, progresso com cancelar, baixado ("Abrir pasta" no app, "Baixar de novo" no navegador), falhou com "Tentar de novo" e indisponível quando quem enviou saiu. Fecha no X, com Esc ou clicando fora, e o rascunho é mantido. Com Fila aberta, fica à esquerda dela; sem espaço, um fecha o outro. No celular abre em tela inteira; em tela cheia vai junto com o vídeo. Mock: `docs/design/chat-flutuante.html` | Pedido do usuário: o chat não pode ocupar toda a lateral direita. Posição escolhida por ele; no download, a pessoa não sabia se tinha baixado |
| 2026-12-21 | Carregamento do filme é uma cena só (`PartyOpeningScene.tsx`) na busca do vídeo, no player do navegador e no nativo: fundo sem escurecer, logo no centro, loader de 28px embaixo à esquerda e texto ao lado após 10 s, contados desde o começo da busca (download parado avisa na hora) | Pedido do usuário (print de referência): a busca escurecia o fundo, punha o texto sob o logo e o loader mudava de lugar |
| 2026-12-21 | Pet: o arraste vai até a borda pela parte visível do bicho (antes contava a janela transparente inteira e parava uns 290px abaixo do topo). Perto do topo os menus abrem para baixo da dock. "Sempre no topo" volta para cima de janelas em tela cheia; "Apenas na área de trabalho" fica atrás de todas as janelas, mesmo ao clicar, e continua visível com Win+D | Pedido do usuário |
