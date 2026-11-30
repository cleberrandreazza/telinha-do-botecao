# encode-poc

Prova de conceito da fase 3, separada do app. Captura o monitor primário com Windows Graphics Capture, converte BGRA em NV12 na GPU (`ID3D11VideoProcessor`) e grava `saida.h264` com o FFmpeg **LGPL**, no device D3D11 da própria captura (`AV_HWDEVICE_TYPE_D3D11VA`). Na etapa `webrtc`, o mesmo H.264 vai por WebRTC para um navegador (ver "Ver no navegador").

O projeto é MIT. Esta ferramenta recusa uma build GPL e recusa `libx264`. A ordem de abertura é `h264_nvenc`, depois `h264_amf`, depois `h264_qsv`. Não há encoder de software.

O tamanho segue a caixa 16:9 do app (`output_size` em `src-tauri/src/capture.rs`): 2560×1080 vira 1920×810, sem esticar. O VUI do H.264 sai BT.709 com faixa limitada. O pool do FFmpeg usa texturas NV12 separadas: uma array texture com mais de um elemento é recusada pela NVIDIA.

## O que o log mede

A gravação dura `--segundos` (padrão 30) a partir do primeiro quadro, a 30 fps. Quadro repetido (a tela não mudou) entra no arquivo para o bitrate ser medível; nesse tick, captura e conversão saem como 0.

A cada 10 s, enquanto ainda couber na gravação, a fronteira alterna:

- ímpar: troca o bitrate (6 → 3 → 6 → … Mbps) **sem** pedir keyframe. `troca=funcionou` quando o reconfigure é aceito e o bitrate dos 2 s seguintes fica a até 45% do alvo. `idr_espontaneo=sim` se mesmo assim saiu um keyframe.
- par: só pede keyframe, sem mexer no bitrate. `keyframe=sim` se o packet seguinte tem a flag.

`--vbv-ms` (padrão 1000) é o buffer em milissegundos. O valor usado aparece na abertura e em cada troca. Para um buffer curto: `--vbv-ms 150`.

```text
cargo run --release --manifest-path tools/encode-poc/Cargo.toml -- --segundos 150 --vbv-ms 200
```

Uma etapa só, por exemplo: `... -- --segundos 150 --etapa conversao`.

O `150` cobre uma medição do CapFrameX. Ctrl+C fecha o encoder com flush.

Cada quadro imprime `captura_ms` (intervalo desde o quadro anterior do WGC), `conversao_ms` (do blit até a GPU terminar), `espera_ms` (só a espera pela GPU, parte de `conversao_ms`) e `encode_ms` (cópia para a textura do encoder, `send_frame` e `receive_packet`).

## Medir cada etapa no jogo

`--etapa captura|conversao|completo` (padrão `completo`) corta o pipeline para achar de onde vem o custo de GPU. A quarta etapa, `webrtc`, tem seção própria.

- `captura`: só recebe os quadros do WGC e os descarta. Sem blit, sem encoder, sem arquivo.
- `conversao`: captura e converte para NV12 na GPU, e descarta o resultado. Sem encoder e sem arquivo.
- `completo`: captura, converte, codifica e grava `saida.h264`, com as fronteiras de 10 s.

Rode as três com o mesmo `--segundos` e compare o uso da GPU e o tempo de GPU por quadro do jogo no CapFrameX. A diferença entre `captura` e `conversao` é o custo do blit; entre `conversao` e `completo`, o do encode. Ao fim, `resumo etapa=…` traz o total de quadros capturados e as médias de `captura_ms`, `conversao_ms` e `espera_ms` (só dos quadros novos).

## Comparar a captura com a do app

O `Settings` do WGC já é o do `capture.rs`: cursor ligado, sem borda, janelas secundárias e regiões alteradas no padrão do Windows, `Bgra8`, intervalo mínimo de 31 333 µs, pool de 1 quadro e o device que o `windows-capture` cria (hardware, só `BGRA_SUPPORT`). O que muda entre o POC e o app é o que cada um faz com o quadro. Três opções isolam isso:

- `--sem-gpu-extra` (só `--etapa captura`): não cria o `Gpu` (sem `SetMultithreadProtected`, `ID3D11VideoDevice` nem fence) e solta o quadro na hora, sem cópia.
- `--captura-igual-ao-app` (só `--etapa captura`): replica o consumo de quadro do `capture.rs`. Sem `Gpu`. Quadro que chega antes de 31 333 µs do último aceito volta sem tocar na textura. Os aceitos passam por `frame.buffer()` (textura staging nova, `CopyResource` e `Map`), conferência de `Bgra8` e cópia a 1080p na caixa 16:9 para **um único buffer reaproveitado**, e o mapeamento é solto ao sair. O resultado é descartado. Não há WebSocket, página nem encode do WebView2.

- `--janela "trecho"` (opcional, todas as etapas): captura a janela visível cujo título contém o trecho (sem diferenciar maiúsculas), em vez do monitor primário. Se não achar, lista as janelas visíveis e sai com erro. Com mais de uma, usa a primeira da lista e avisa. A linha de início diz `alvo=monitor primario` ou `alvo=janela titulo="…"`. Para comparar com a Telinha capturando o monitor, não precisa dela.

As duas primeiras não podem ser usadas juntas, e as duas falham com `conversao` ou `completo`. Para separar o custo de cada parte, rode com o mesmo `--segundos`:

```text
... -- --segundos 150 --etapa captura
... -- --segundos 150 --etapa captura --sem-gpu-extra
... -- --segundos 150 --etapa captura --captura-igual-ao-app
```

A diferença entre a primeira e a segunda é o custo do `Gpu::new`; entre a segunda e a terceira, o da cópia.

O resumo das etapas `captura` e `conversao` traz `resumo wgc quadros_chegaram=N janela=…s wgc_fps=X`: todos os quadros que o WGC entregou ao callback desde o primeiro quadro medido, divididos pelo tempo decorrido, inclusive os descartados por ritmo. `quadros_capturados` do resumo seguinte conta só os publicados, então em `--captura-igual-ao-app` é menor que `quadros_chegaram`. Esse modo ainda imprime `resumo captura-igual-ao-app descartados_por_ritmo=… copiados_com_buffer=…`.

## Ver no navegador (etapa webrtc)

`--etapa webrtc` manda o H.264 por WebRTC com o [str0m](https://github.com/algesten/str0m) 0.26 (MIT/Apache). O DTLS usa o Windows CNG (feature `wincrypto`), sem CMake nem NASM. O servidor de sinalização do projeto não entra: o próprio POC serve a página e troca offer e answer por HTTP.

1. Compile como em "Compilar no Windows".
2. Rode:

   ```text
   cargo run --release --manifest-path tools/encode-poc/Cargo.toml -- --etapa webrtc --porta 8080
   ```

3. O log mostra dois endereços: `http://127.0.0.1:8080/` para a mesma máquina e `http://<IP da rede>:8080/` para outra máquina da rede. Abra um deles no Chrome ou no Edge. A página conecta sozinha; o botão `conectar` refaz a conexão.
4. Na primeira vez, o Firewall do Windows pede permissão para o `encode-poc.exe`. Libere em rede privada. Sem isso, só a mesma máquina conecta.
5. Ctrl+C encerra e imprime o resumo. Com `--segundos N`, para sozinho N segundos depois da primeira conexão. Sem a opção, roda até o Ctrl+C.

`--porta` (padrão 8080) só vale com `--etapa webrtc`. `--janela` e `--vbv-ms` também valem aqui. `--audio sistema` liga o áudio (ver "Áudio do sistema").

Limites desta prova de conceito:

- Um navegador por vez. Uma conexão nova derruba a anterior.
- Firefox fica de fora: ele oferece só H.264 Constrained Baseline, e o encoder sai em High.
- O candidato ICE é o IP da rede local, porque o Firefox recusa 127.0.0.1. Sem rede, cai para 127.0.0.1. Não há STUN nem TURN, então só funciona na rede local.

### Como o quadro sai

- Só quadro novo. A thread de encode acorda quando o WGC publica um quadro. Com a tela parada, não há encode nem pacote de mídia (só o padding do str0m).
- O timestamp RTP é o `SystemRelativeTime` do quadro no WGC, convertido para 90 kHz a partir do primeiro quadro, e nunca anda para trás.
- IDR só sob demanda, na conexão e em cada PLI ou FIR. O GOP é infinito. Se a tela está parada quando o IDR é pedido, depois de 50 ms o último quadro é recodificado como IDR (`reenvio_tela_parada` no resumo).
- O encoder abre a 4 Mbps no primeiro quadro e volta a 4 Mbps em cada conexão.

### Bitrate

A estimativa de banda do str0m (TWCC) fica ligada, sem suavização, pedindo até 10 Mbps. `rate::decide` limita o alvo a 2–10 Mbps e aplica uma histerese assimétrica:

- Queda forte: alvo abaixo de 75% do bitrate aplicado reduz na hora, no máximo uma vez por segundo (`motivo=queda`).
- O resto (subida ou queda menor): precisa de mais de 20% de diferença e de 3 s desde a última troca (`motivo=histerese`).

A decisão roda a cada estimativa nova e a cada segundo, porque sem suavização o str0m só emite estimativa quando ela muda mais de 5% ou a cada 3 s. Cada troca imprime `bitrate a->b Mbps motivo=… estimativa=… reconfigure=… idr=…`.

### Por que cada troca de bitrate gera IDR (FFmpeg 9.1, `libavcodec/nvenc.c`)

`nvenc_send_frame` chama `reconfig_encoder` em todo quadro. Quando `bit_rate`, `rc_max_rate` ou `rc_buffer_size` mudam, o rc não é `constqp` e o driver anuncia `NV_ENC_CAPS_SUPPORT_DYN_BITRATE_CHANGE`, a função preenche `NV_ENC_RECONFIGURE_PARAMS` com `resetEncoder = 1` e `forceIDR = 1`, fixos. Nenhuma AVOption muda isso.

No `nvEncodeAPI.h`, os dois campos são independentes e opcionais: a API do NVENC permite trocar o bitrate com `resetEncoder = 0` e `forceIDR = 0`, sem IDR. O IDR é escolha do FFmpeg, não exigência do driver. Isso não foi medido aqui.

Com o FFmpeg como está, não dá para trocar sem IDR. Caminhos para avaliar:

- Um patch de duas linhas no `nvenc.c` com uma AVOption. Exige manter uma build LGPL própria do FFmpeg.
- Chamar o NVENC direto, com os headers do `ffnvcodec` (MIT) e `nvEncReconfigureEncoder` sem reset.
- Media Foundation com `ICodecAPI` (`CODECAPI_AVEncCommonMeanBitRate`), que troca o bitrate em tempo real nos MFTs de hardware.

Mexer no `NvencContext` privado pelo `priv_data` foi descartado: depende do layout interno de cada versão.

É por isso que a histerese é assimétrica. Subir custa um IDR, então só sobe com folga e devagar. Cair tarde custa perda de pacote, então cai na hora.

### Pacer, NACK e RTX

- Pacer. Com a estimativa de banda ligada, o str0m 0.26 usa o `LeakyBucketPacer` (`session.rs`) a estimativa × 1,1 (`PACING_FACTOR` em `pacer/control.rs`). Todo RTP passa por ele: mídia (inclusive o IDR), reenvios por NACK e padding. Pela conta, um IDR de 150 KB a 4,4 Mbps leva cerca de 270 ms para sair inteiro, e isso aparece como atraso no quadro do IDR, não como rajada. Para IDRs menores, teste `--vbv-ms` entre 200 e 500. O log de negociação mostra `pacer=leaky_bucket fator=1.1`.
- NACK e RTX. O POC registra só o H.264 High 3.1 (`profile-level-id=64001f`, `packetization-mode=1`) com RTX, e o str0m liga `nack`, `pli`, `fir` e `transport-cc` nele. A linha `negociado … rtx_pt=… nack=sim` confirma o que o navegador aceitou. O str0m guarda 2 000 pacotes para reenvio, cerca de 2 s a 10 Mbps.
- Contagem. O str0m usa o PT de RTX também para o padding da sondagem de banda e não expõe o contador de reenvios. O POC lê os pacotes crus (`enable_raw_packets`): cada NACK recebido marca as sequências pedidas, e um RTX enviado cuja sequência original estava pedida conta como `retransmitidos`. O resto conta como `padding_rtx`.

### O que o log e a página mostram

Na conexão:

```text
[encode-poc] negociado mid=0 pt=119 profile-level-id=64001f (perfil 0x64 nivel 3.1) rtx_pt=120 nack=sim pli=sim fir=sim transport-cc=sim pacer=leaky_bucket fator=1.1
[encode-poc] conexao profile-level-id=64001f (perfil 0x64 nivel 3.1) sps profile_idc=100 constraint=0x00 level_idc=40 (nivel 4.0)
```

A segunda linha compara o negociado com o SPS do primeiro IDR. O NVENC escolhe o nível pelo tamanho e pela taxa (4.0 em 1080p), acima do 3.1 da offer. No teste, o Chrome decodificou assim mesmo.

A cada segundo, desde a primeira conexão: `quadros`, `bytes`, `codificado` (saída do encoder, sem RTP), `alvo`, `estimativa`, `idr` e `idr_motivos` (`conexao`, `pli`, `fir`, `troca_bitrate`, `espontaneo`), `pli`, `fir`, `nack` (pacotes de NACK), `nack_pedidos` (sequências pedidas), `retransmitidos` e `padding_rtx`. No fim, `resumo webrtc` soma tudo: tempo conectado, média codificada, trocas e quedas, IDR por motivo e estimativa mínima, média e máxima.

A página mostra, do `getStats` do `inbound-rtp`: fps, resolução, Mbps recebidos, `framesDecoded`, `framesDropped`, `packetsLost`, `jitterBufferDelay` médio por quadro, `freezeCount`, `pliCount`, `firCount`, `nackCount`, `keyFramesDecoded`, decoder, codec e fmtp. Com a tela parada, o `freezeCount` sobe: como só sai quadro novo, o Chrome vê intervalos longos entre quadros e conta como congelamento.

### Áudio do sistema (`--audio sistema`)

`--audio sistema` só vale com `--etapa webrtc`. Sem a opção, nada de áudio roda e o comportamento é o de antes (a página oferece uma m-line de áudio e o POC a recusa).

- **Captura.** Loopback do dispositivo de saída padrão do Windows (WASAPI, via cpal), em f32, 48 kHz, estéreo, copiado do `src-tauri/src/loopback.rs` sem a parte de processo e janela. Sem cancelamento de eco, supressão de ruído nem controle de ganho.
- **Opus.** libopus do FFmpeg LGPL já usado (sem dependência nova): 48 kHz, estéreo, quadros de 20 ms, **192 kbps** por padrão (o teto da Telinha) em VBR `constrained`, sem DTX. `--audio-kbps N` (6 a 510) troca o bitrate para testes A/B. `packet_loss=0`: o encoder não assume perda, então não gera redundância de FEC; o SDP continua anunciando `useinbandfec=1`, mas a 192 kbps o libopus trabalha em CELT, que não tem FEC em banda. Se o FFmpeg não tiver libopus, o POC para na partida com a mensagem. Confirme em `FFMPEG_DIR`, não no `ffmpeg` do PATH, que pode ser outro binário.
- **SDP.** `opus/48000/2` com `stereo=1`, `maxaveragebitrate=192000`, `usedtx=0` e `useinbandfec=1` na answer (`docs/audio.md`). O `FormatParams` do str0m 0.26 não tem `maxaveragebitrate`, então a linha `a=fmtp` do Opus passa por `opus_answer_fmtp`. Se a offer não trouxer Opus, o POC avisa e segue só com vídeo.
- **Banda.** O str0m estima a conexão inteira. Com áudio negociado, o vídeo recebe a estimativa menos o bitrate do Opus e mais 2 kbps de folga para os cabeçalhos (`rate::audio_reserve`: 194 kbps com os 192 padrão, 130 com `--audio-kbps 128`). A folga de 2 kbps é aproximação, não medida. O BWE começa e termina com essa reserva a mais.
- **Sincronia.** Os dois relógios saem do QPC do Windows, em 100 ns: `SystemRelativeTime` do WGC (vídeo), `qpc_position` do `GetBuffer` do WASAPI (áudio, o `timestamp().capture` do cpal, lido como valor absoluto; não a hora de chegada do bloco) e `Instant` do Rust. O `callback` do cpal não entra: ele é o QPC do `IAudioClock::GetPosition`, não a hora do callback. O cpal 0.15 não expõe os campos do `StreamInstant`, então o valor sai do `Debug` dele; se o formato mudar, vale a conta antiga (agora − (`callback` − `capture`)) com um aviso no log. No primeiro bloco o log mostra `audio timestamp=qpc_position do GetBuffer` e quanto a conta antiga daria de diferença. Uma âncora única (`MediaClock`) dá a origem do RTP: ticks de 90 kHz no vídeo e de 48 kHz no áudio contados dela. No áudio o RTP é só contagem de amostras, 960 por quadro. O `wallclock` do Sender Report do str0m (`rtp_último + (agora − wallclock)`) vem de uma reta "índice da amostra → QPC" ajustada por mínimos quadrados sobre os últimos 30 s de blocos (`ClockFit`). A reta tira o jitter do timestamp de cada bloco (alguns ms) e deixa a deriva do relógio da placa contra o QPC (dezenas de ppm, limitada a ±100), que chega ao navegador pelos Sender Reports; o navegador corrige a sincronia e nenhuma amostra é mexida. A deriva estimada aparece como `deriva_ppm` no log. Um bloco a mais de 15 ms da reta fica fora do ajuste e abre um trecho novo: se os 5 blocos seguintes (~100 ms) concordam com ele, é um salto do timestamp, logado uma vez como `salto_ms`; se voltam à reta antiga, era um pico (`picos`) e o trecho é desfeito. A janela guarda os trechos separados: a inclinação é uma só, medida dentro de cada trecho, e cada trecho tem o seu deslocamento, refinado com todos os blocos que vêm depois do salto. Antes disso a regressão lia o salto como deriva: `deriva_ppm` saturava no teto e o atraso voltava a 0,5 ms/s. O wallclock acompanha o salto já no primeiro bloco. No primeiro quadro de cada trilha o log mostra `relogio … na escala do QPC`; se a captura não estiver nessa escala, avisa e o alinhamento não vale. Sem `--audio`, o RTP do vídeo continua contado a partir do primeiro quadro.
- **Amostras e lacunas.** As amostras saem na ordem em que chegam, sem corte nem inserção por causa do timestamp (a versão anterior recortava por ele, e o jitter do relógio da placa virava corte seguido de silêncio, ouvido como estalo). Só entra silêncio numa lacuna real: o bloco seguinte mais de 40 ms atrasado em relação a quando era esperado (a chegada do anterior mais a duração dele), um quadro de 20 ms a cada 20 ms de atraso, para o fluxo seguir contínuo, sem DTX. Antes o limiar contava da chegada do bloco anterior, e com blocos de 20 ms bastavam ~20 ms de atraso na entrega. O primeiro quadro da lacuna completa com silêncio o que sobrou do bloco anterior; por isso uma `lacuna` pode somar menos de 20 ms. A lacuna fecha no bloco seguinte, e o QPC dele, comparado com a reta de antes da lacuna, diz o que foi. `silencio_sem_fonte`: o QPC pulou (o WASAPI não entrega bloco com nada tocando); o silêncio é completado até o tamanho do buraco, para o RTP acompanhar o tempo real. `lacuna`: o QPC é o esperado, havia áudio e os dados atrasaram; o silêncio enviado fica e o som atrasado segue depois dele. Enquanto a lacuna está aberta, conta como `silencio_sem_fonte`. Salto de relógio de mais de 1 s sem lacuna reinicia a reta (`resync`), sem tocar nas amostras. A fila entre o loopback e o encoder guarda ~100 ms; cheia, o bloco novo sai e conta em `amostras_descartadas`, o único descarte que sobra.

No log, a cada segundo e no resumo: `pacotes` e `kbps` de áudio (pacotes RTP que o str0m enviou, com cabeçalho), `quadros_opus`, `amostras_descartadas` (fila cheia), `silencio_sem_fonte`, `lacuna`, `resync`, `saltos`, `picos`, `deriva_ppm` e `atraso_ms_medio`/`atraso_ms_max` entre a captura e a escrita no str0m. O resumo traz também `bloco_amostras=mín-máx`, o tamanho dos blocos que o loopback entregou. As amostras são por canal (um quadro de 20 ms tem 960). Em condição normal, `amostras_descartadas`, `lacuna` e `resync` ficam em zero; `silencio_sem_fonte` sobe quando nada está tocando. Cada salto confirmado sai numa linha própria (`audio salto_ms=+40.1 deriva_ppm=18`), e cada `lacuna` também (`audio lacuna atraso_bloco_ms= silencio_ms= bloco_amostras=`), com o atraso real do bloco, o silêncio que entrou e o tamanho do bloco que a fechou.

A página oferece `addTransceiver('audio', {direction: 'recvonly'})`. O botão `conectar` chama `play()` com som dentro do clique; a conexão automática do load não tem gesto e começa muda. Se o navegador recusar (`NotAllowedError`, comum no iPhone), a imagem segue e aparece **Ativar áudio**. O painel mostra kbps e pacotes por segundo, `concealedSamples` (total e por segundo), `jitterBufferDelay` médio por amostra, perda, codec, canais, fmtp e o estado do elemento. Valor que o navegador não informa aparece como `n/d`.

O que isso ainda não mediu: o som no iPhone, o alinhamento labial na prática e o custo de CPU e upload com o áudio ligado. Nada disso é anunciado antes de medir. Os testes de SDP usam offers reais do iPhone: `tests/fixtures/offer-iphone.sdp` (só vídeo) e `tests/fixtures/offer-iphone-audio.sdp` (vídeo e áudio, com Opus 111, RED 63, G.722, PCM, CN e telephone-event). Os testes da linha do tempo usam um fluxo sintético (jitter e deriva geradas, não medidas); a deriva real da sua placa aparece em `deriva_ppm`.

## Espera pela GPU

O WGC só pode ter a textura devolvida depois que a GPU terminou de lê-la. A espera não consulta mais um `ID3D11Query` em laço com a trava do contexto presa:

- Com D3D11.4 (`ID3D11Fence`): `Signal` depois do blit e `SetEventOnCompletion` num evento do Windows. A thread dorme em `WaitForSingleObject`, **fora** da trava e sem tocar no contexto. Foi o caminho usado nas medições (`modo=fence`).
- Sem D3D11.4: `ID3D11Query` lido com `D3D11_ASYNC_GETDATA_DONOTFLUSH`, uma consulta por vez (a trava só cobre cada `GetData`) e uma pausa de 250 µs entre elas.

Não há `Flush` por quadro. Ao fim, `resumo espera modo=… esperas=N acima_de_2ms=M max_ms=X` diz quantas esperas passaram de 2 ms.

O `GetData` antigo comparava o resultado com `DXGI_ERROR_WAS_STILL_DRAWING`, mas o D3D11 devolve `S_FALSE` para “ainda não terminou”, e o wrapper do `windows` trata `S_FALSE` como sucesso. Pelo código, aquele laço saía na primeira chamada sem esperar nada (só o primeiro `GetData` descarregava a fila). Isso não foi medido à parte. O caminho com query lê o HRESULT cru pela vtable para distinguir `S_OK` de `S_FALSE`.

## Sem enchimento

O CBR do NVENC fechava o bitrate com dados de enchimento: com a tela parada, cada quadro repetido saía com 25 000 bytes (6 Mbps ÷ 30 ÷ 8). Agora o NVENC usa `rc=vbr` com `maxrate` igual ao alvo (o AMF usa `vbr_peak`) e piso de QP 24 (`qp_min=24` na abertura). O QSV não foi trocado: o FFmpeg escolhe o modo pelo `bit_rate` e pelo `rc_max_rate`.

O piso é necessário. Só com VBR, o NVENC baixava o QP e passava a refinar a imagem parada: cerca de 6 700 bytes por quadro repetido. Com o piso, ficam perto de 140 bytes.

O log confirma no fim: `resumo bytes novo_medio=… repetido_medio=… repetido_max=… repetido_poucos_bytes=sim|não`. Keyframes ficam fora da média. “Poucos” é média abaixo de 2 500 bytes.

A checagem `troca=funcionou` compara o bitrate medido com o alvo. Em VBR, com a tela parada, o bitrate medido fica bem abaixo do alvo e a troca pode sair `falhou` sem que o reconfigure tenha falhado. Rode as fronteiras com movimento na tela.

## Compilar no Windows

Rust 1.89 ou mais novo (o str0m 0.26 exige). O `ffmpeg-sys-next` gera os bindings com bindgen, então o LLVM/libclang precisa estar no `PATH` (`clang --version`).

As duas formas abaixo são DLL (LGPL). Não use o pacote “full” do Gyan nem as features `gpl`, `x264` ou `all-gpl`. Confira com `ffmpeg -buildconf`: não pode aparecer `--enable-gpl` nem `--enable-libx264`.

### vcpkg

Triplet compartilhado, sem GPL:

```text
vcpkg install "ffmpeg[nvcodec,amf,qsv]:x64-windows"
set VCPKG_ROOT=C:\vcpkg
set PATH=%VCPKG_ROOT%\installed\x64-windows\bin;%PATH%
cargo build --release --manifest-path tools/encode-poc/Cargo.toml
```

`nvcodec`, `amf` e `qsv` são LGPL: o encoder mora no driver. O triplet `x64-windows-static` não serve.

### FFmpeg LGPL pré-compilado

Uma build **shared** LGPL da série que o `ffmpeg-next` 9.1 lê (a 9.1, ou a 8.x se os símbolos baterem). No [BtbN/FFmpeg-Builds](https://github.com/BtbN/FFmpeg-Builds/releases), o arquivo `win64-lgpl-shared`. Não use o `win64-gpl-shared`.

A pasta precisa ter `include/` e `lib/` (os `.lib` de importação). O `bin/` entra no `PATH` para achar as DLL na hora de rodar.

```text
set FFMPEG_DIR=C:\ffmpeg
set PATH=C:\ffmpeg\bin;%PATH%
cargo build --release --manifest-path tools/encode-poc/Cargo.toml
```

## Testes sem GPU

```text
cargo test --manifest-path tools/encode-poc/Cargo.toml
```

O agendamento, a caixa 16:9, o VBV, a recusa do texto GPL, a histerese do bitrate, o relógio RTP, a linha do tempo contínua do áudio (jitter de ±5 ms e deriva de 50 ppm sem corte nem silêncio, pausa de 2 s, saltos de +40 ms a cada 30 s com deriva de 20 ppm, pico isolado, bloco atrasado 35 ms sem lacuna), a negociação de H.264 e Opus sobre a offer real do iPhone, o parser HTTP, a leitura do SPS e a contagem de NACK e RTX rodam sem placa. A gravação em si precisa de monitor e de NVENC, AMF ou Quick Sync. Sem os três, o processo termina com o erro de cada um e não grava.
