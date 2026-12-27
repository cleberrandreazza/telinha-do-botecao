<p align="center">
  <img src="web/public/favicon.svg" width="80" alt="" />
</p>

<h1 align="center">Telinha do Botecão</h1>

<p align="center">
  <strong>Compartilhe a tela e assista a filmes com os amigos. Grátis, de código aberto e sem cadastro.</strong>
</p>

<p align="center">
  <a href="https://telinha-do-botecao.vercel.app"><strong>Abrir no navegador</strong></a>
  &nbsp;·&nbsp;
  <a href="https://github.com/cleberrandreazza/telinha-do-botecao/releases/latest/download/Telinha.do.Botecao.exe"><strong>Baixar para Windows</strong></a>
  &nbsp;·&nbsp;
  <a href="https://github.com/cleberrandreazza/telinha-do-botecao/releases">Novidades</a>
  &nbsp;·&nbsp;
  <a href="https://telinha-do-botecao.vercel.app/sobre/">Perguntas frequentes</a>
</p>

<p align="center">
  <img src="docs/imagens/sala.png" width="900" alt="Tela de lives de uma sala do Telinha, com três transmissões de demonstração" />
</p>

Crie uma sala, mande o código de 6 caracteres e pronto. O vídeo das lives vai direto entre as pessoas (P2P), sem passar por um servidor nosso.

## O que dá para fazer

- **Lives:** várias telas na mesma sala, zoom de até 200% e troca de qualidade sem derrubar a transmissão.
- **Watch party:** filmes, séries, animes, YouTube e Vimeo com play, pausa e posição sincronizados, além de fila compartilhada.
- **Voz e câmera:** chat de voz com Push-to-Talk, webcam e volume da voz e da live de 0% a 200%.
- **Chat:** texto, imagens, GIFs e arquivos de até 50 MB.
- **Discord:** o app acompanha o canal de voz em que você está.
- **Pet:** um mascote na área de trabalho com atalhos para a sala, as lives e o chat.

A sala pode ter senha. Ela fica só na memória do servidor e some depois que todos saem.

## Navegador ou app?

| | Navegador | App para Windows |
|---|---|---|
| Assistir a lives, voz e chat | Sim | Sim |
| Transmitir a tela | Até 1080p a 30 FPS, só no computador | Até a resolução original a 60 FPS, com codificação na placa de vídeo |
| Watch party por link, YouTube e Vimeo | Sim | Sim |
| Watch party por torrent | Não | Sim |
| Legendas traduzidas para português | Não | Sim |
| Seguir o Discord e Pet | Não | Sim |
| Ajudar a repassar lives | Não | Sim |

### Repasse das lives

O repasse vem **ligado por padrão** no app, desde a versão 0.1.36. Em lives com mais gente, quem assiste pelo app envia o vídeo a até 3 pessoas, conforme a internet e o PC. Assim, o peso não fica todo em quem transmite. Se o repasse falhar, quem assiste volta a receber direto.

- Quem transmite e quem repassa precisam usar o app. Quem está no navegador pode receber, mas não repassa.
- Cada live atende 2 navegadores direto, e o repasse abre mais vagas. Sem vaga, o navegador espera na fila.
- O repasse usa parte do seu upload. Para desligar, use a opção **Ajudar a repassar as lives** nas **Configurações**.

### Instalação

O app é um único `.exe`, sem instalador, e avisa quando há versão nova. Se o Windows alertar na primeira abertura, clique em **Mais informações** e depois em **Executar assim mesmo**.

## Coloque o bot no seu servidor do Discord

Com o bot no servidor, o app de Windows acompanha a sua call: você entra em um canal de voz e o Telinha abre a sala daquele canal. Quem estiver no mesmo canal cai na mesma sala, sem precisar de código.

**Quem administra o servidor faz uma vez:**

1. Abra o **[convite do bot](https://discord.com/oauth2/authorize?client_id=1576204543526703144&permissions=0&scope=bot%20applications.commands)** com uma conta que tenha a permissão **Gerenciar servidor**.
2. Escolha o servidor e clique em **Autorizar**.
3. Se o canal de voz for privado, dê ao bot a permissão **Ver canal** nele.

**Cada pessoa faz no app:**

1. Em **Configurações → Integrações**, clique em **Conectar** e autorize a conta do Discord no navegador.
2. Na mesma tela, ligue **Seguir o Discord**.
3. Entre em um canal de voz. O Telinha entra, troca e sai da sala junto com você. Se você já estiver em outra sala, ele não troca sozinho.

Não entrou? Confira se o bot está no servidor e enxerga o canal. Na tela inicial, **Sincronizar com o Discord** tenta de novo.

O bot não pede permissões extras e só acompanha em que canal de voz cada pessoa está; ele não entra na call nem ouve a conversa. Para usar salas por código, lives e watch party, ele não é necessário.

## Como funciona

```mermaid
flowchart LR
  A["Quem transmite"] <-->|sinalização| S["Servidor"]
  S <-->|sinalização| B["Quem assiste"]
  A ==>|"vídeo e áudio (WebRTC)"| B
```

O servidor só apresenta as pessoas da sala umas às outras. Depois disso, vídeo e áudio vão direto por WebRTC. Se a rede bloquear a conexão direta, um servidor TURN pode intermediar o tráfego. No app, quem assiste também pode repassar a live, sem recodificar.

| Parte | Tecnologia |
|---|---|
| Interface (`web/`) | React 18, TypeScript, Vite 6, Tailwind CSS 3 |
| Sinalização (`server/`) | Node.js e WebSocket |
| App (`src-tauri/`) | Tauri 2 e Rust |
| Tradutor de legendas (`translator/`) | Executável à parte, em Rust |

## Rodando localmente

Você precisa do **Node.js 22.6 ou mais novo**.

```bash
git clone https://github.com/cleberrandreazza/telinha-do-botecao.git
cd telinha-do-botecao
npm install
npm run install:all
npm run dev
```

Abra `http://localhost:3000`. O servidor de sinalização roda na porta `4000`. Para ver uma sala de demonstração, use `http://localhost:3000/?mock`.

```bash
npm test                  # testes da interface
npm test --prefix server  # testes do servidor
npm run build             # build de produção da interface
```

Para compilar o app de Windows, siga [docs/desktop.md](docs/desktop.md). Para testar pelo celular, veja [docs/celular.md](docs/celular.md).

## Deploy

- **Interface:** publique a pasta `web/` na Vercel e defina `VITE_SIGNAL_HOST` com o host do servidor, sem `https://` e sem porta.
- **Servidor:** use o [render.yaml](render.yaml) no Render.
- **Discord (opcional):** as variáveis estão em [docs/discord.md](docs/discord.md).

## Documentação

[Missão do projeto](docs/missao.md) · [Salas](docs/rooms.md) · [Watch party](docs/media-engine.md) · [Legendas](docs/legendas.md) · [Áudio](docs/audio.md) · [Diagnóstico](docs/diagnostics.md) · [Desempenho](docs/roadmap-desempenho.md)

## In English

Telinha do Botecão is a free, open-source, no-signup **screen sharing** and **watch party** app. It runs in the browser and as a portable Windows app built with Tauri and Rust. Live video goes peer-to-peer over WebRTC, and desktop viewers can relay it to others. The interface is in Brazilian Portuguese.

## Licença

[MIT](LICENSE).
