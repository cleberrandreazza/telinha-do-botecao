# App Linux (Electron) e pacote .deb

A versão Linux é uma casca Electron em `desktop-linux/` que usa a mesma interface (`web/`) e o mesmo backend Rust.

## Montar

Na raiz do repositório, com Node 22 no `PATH`:

```sh
# 1. Interface
npm ci --prefix web && npm run build --prefix web

# 2. Backend Rust (release) e tradutor opcional
cargo build --release --features tauri/custom-protocol --manifest-path src-tauri/Cargo.toml
cargo build --release --manifest-path translator/Cargo.toml

# 3. Dependências da casca Electron
npm ci --prefix desktop-linux
node desktop-linux/node_modules/electron/install.js   # baixa o Electron

# 4. Pasta pronta para rodar
node desktop-linux/pack.mjs /tmp/telinha-app
```

Variáveis opcionais do `pack.mjs`: `TELINHA_FFMPEG` (binário FFmpeg LGPL só com áudio) e `TELINHA_NVIDIA_VAAPI` (pacote `nvidia-vaapi-driver` extraído com `dpkg-deb -x`).

## Pacote .deb

Precisa de `dpkg-deb`. Não instala nada nem usa `sudo`:

```sh
node desktop-linux/deb.mjs /tmp/telinha-app /tmp/telinha-saida
# imprime /tmp/telinha-saida/telinha-do-botecao_<versao>_amd64.deb
```

O pacote instala em `/opt/telinha-do-botecao`, cria o link `/usr/bin/telinha-do-botecao`, o atalho `.desktop` com o esquema `telinha://`, o ícone e o perfil AppArmor em `/etc/apparmor.d/telinha-do-botecao` (carregado no `postinst` só se o AppArmor estiver ativo e aceitar o perfil). A versão vem de `src-tauri/tauri.conf.json`; as dependências saem de uma lista base mais o que o `ldd` do backend mostrar (ex.: `libwebkit2gtk-4.1-0`).

O fluxo `.github/workflows/linux-deb.yml` faz tudo isso no Ubuntu 24.04 e ainda instala, abre (`desktop-linux/smoke.mjs`) e remove o pacote. O `.deb` fica guardado 7 dias na execução; nada é publicado.

Instalar depois (com o usuário, só se for testar):

```sh
sudo apt install ./telinha-do-botecao_<versao>_amd64.deb
```

**Onde compilar:** os programas só rodam em sistemas com a glibc de quem compilou ou mais nova. Para publicar, compilar tudo no Ubuntu 24.04. O `.deb` declara a versão mínima sozinho. `desktop-linux/build-ffmpeg.sh <pasta>` gera o FFmpeg de áudio.

## Testes

```sh
npm test --prefix desktop-linux
```

## Transmissão nativa

A live do Linux é capturada e comprimida pelo Rust, como no Windows. O modo do navegador (`getDisplayMedia`) fica de reserva quando a placa não serve; nele o erro chega com o prefixo `modo-compativel:`.

- **Escolha da fonte:** no Wayland o app não lista telas nem janelas. `pick_native_source` abre o seletor do sistema (portal ScreenCast) e devolve um número que vale para uma captura só. Trocar de fonte pergunta de novo.
- **Quadros:** PipeWire, com a imagem direto na placa (DMABUF → OpenGL → CUDA → NVENC) ou pela memória comum se o formato não servir. Hoje só NVIDIA; AMD e Intel usam a reserva.
- **60 FPS:** o GNOME limita a captura quando recebe um teto de FPS, e um monitor de 60 Hz sai a cerca de 40. O app pede sem teto e controla o ritmo (`pacer.rs`).
- **Som:** o Rust lê o nó virtual `telinha-som-do-pc`. `desktop-linux/native-share.mjs` liga o nó no começo da live e solta no fim.
- **Fim da live:** janela fechada e "parar" na barra do sistema chegam pelo `Closed` da sessão do portal; o PipeWire só pausa.
- **Eventos do Rust:** a ponte repassa só os listados em `EVENTS` (`src-tauri/src/electron_bridge.rs`). Evento novo que a interface ouve precisa entrar lá.
- **NVIDIA, quem assiste:** `main.mjs` desliga a decodificação da live pela placa (piscava no Wayland) e o atalho de memória do vídeo (trocava as cores).
- **Relay:** o app Linux ainda não repassa live de outros.

Medido em 2 jan 2027 numa sessão isolada do GNOME 50 com NVIDIA, dois apps na mesma máquina: 60 FPS em 1080p e 720p, sem quadro perdido, cores corretas e som estéreo. A tela real com jogo ainda não foi medida.
