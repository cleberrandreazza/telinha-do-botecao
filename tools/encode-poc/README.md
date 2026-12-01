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

3. O log mostra dois endereços: `http://127.0.0.1:8080/` para a mesma máquina e `http://<IP da rede>:8080/` para outra máquina da rede. Abra um deles no Chrome, no Edge ou no Safari do iPhone, em até 4 navegadores ao mesmo tempo. A página conecta sozinha; o botão `conectar` refaz a conexão daquela página: ela fecha o `RTCPeerConnection` anterior e manda a offer com o mesmo ID de espectador, que o POC usa para trocar a conexão antiga por essa, sem ocupar outra vaga (ver "Vários espectadores").
4. Na primeira vez, o Firewall do Windows pede permissão para o `encode-poc.exe`. Libere em rede privada. Sem isso, só a mesma máquina conecta.
5. Ctrl+C encerra e imprime o resumo. Com `--segundos N`, para sozinho N segundos depois da primeira conexão. Sem a opção, roda até o Ctrl+C.

`--porta` (padrão 8080) só vale com `--etapa webrtc`. `--janela` e `--vbv-ms` também valem aqui. `--audio sistema` liga o áudio (ver "Áudio do sistema"). `--bitrate-fixo N` (2–10 Mbps) desliga a adaptação do alvo (ver "Bitrate").

Limites desta prova de conceito:

- Até 4 espectadores, contando os que ainda negociam. O quinto recebe na página `sala cheia`. Quem é aceito e não conecta em 15 s sai e libera a vaga.
- Firefox fica de fora: ele oferece só H.264 Constrained Baseline (42e01f), que exigiria um segundo encode. A página mostra `este navegador só aceita H.264 Baseline`.
- O candidato ICE é o IP da rede local, porque o Firefox recusa 127.0.0.1. Sem rede, cai para 127.0.0.1. Não há STUN nem TURN, então só funciona na rede local.

### Como o quadro sai

- Só quadro novo. A thread de encode acorda quando o WGC publica um quadro. Com a tela parada, não há encode nem pacote de mídia (só o padding do str0m).
- O timestamp RTP é o `SystemRelativeTime` do quadro no WGC, convertido para 90 kHz a partir do primeiro quadro, e nunca anda para trás.
- IDR só sob demanda, na conexão de cada espectador e em cada PLI ou FIR, juntados como em "Vários espectadores". O GOP é infinito. Se a tela está parada quando o IDR é pedido, depois de 50 ms o último quadro é recodificado como IDR (`reenvio_tela_parada` no resumo).
- O encoder abre a 4 Mbps no primeiro quadro e volta a 4 Mbps quando o primeiro espectador entra numa sala vazia.

### Vários espectadores

Um encode de vídeo e um de áudio para todos. Cada espectador tem o seu `Rtc` do str0m, com ICE, DTLS, SRTP e sequência RTP próprios, e todos dividem um socket UDP (o str0m separa os datagramas por `accepts`). O mesmo quadro H.264 e o mesmo pacote Opus são escritos em cada um. Uma offer nova acrescenta um espectador; quem sai (fim do ICE, erro, `sem_conexao`) é fechado sozinho, e os outros só veem a contagem mudar. Quem entra recebe vídeo a partir do próximo IDR.

- **ID do espectador.** A página gera um ID aleatório (12 bytes em hexadecimal), guarda no `sessionStorage` (vale por aba e sobrevive ao recarregar) e o manda em `X-Viewer-Id` no `POST /offer` (até 64 caracteres entre letras, números, `-` e `_`; outro valor dá 400). Uma offer com o ID de quem já está na sala substitui a conexão dele, mesmo com a sala cheia. A antiga só sai depois de a nova ser aceita (uma offer recusada não derruba ninguém) e fecha com `saida=substituido`. Offer sem ID sempre entra como espectador novo.
- **Perfil.** O fluxo sai sempre em Constrained High: High sem B-frames, com `constraint_set4/5` marcados no SPS (0x0c) sobre o Annex B, depois de qualquer encoder (FFmpeg ou Media Foundation). A marca só entra se o byte de constraint estiver livre (0x00 vira 0x0c). Isso é High válido, então os mesmos bytes servem a quem negociou 64001f (Chrome, Edge) e a quem negociou 640c1f (iPhone), cada um no pt e no `profile-level-id` da sua answer. Só quem oferece apenas 42e01f é recusado. Se o byte já estiver ocupado, ou o perfil não for High, o log avisa e o byte fica como o encoder escreveu.
- **Bitrate.** Cada estimativa (menos o áudio daquele espectador) passa por uma EMA de ~3 s; o mínimo suavizado guia a subida, o mínimo cru / perda / RTT guia a queda (ver "Bitrate"). Empate fica com o espectador de número menor; quem ainda não tem estimativa não entra na conta. Quem entra com a sala ocupada começa o BWE no bitrate em uso (o primeiro de uma sala vazia, em 4 Mbps). `--bitrate-fixo N` desliga a adaptação. Cada troca loga `limitante=vN`.
- **IDR.** Espectador novo, PLI e FIR pedem IDR para todos. Os pedidos são juntados: no máximo 1 IDR por segundo, exceto o primeiro de cada espectador novo, que sai na hora. Qualquer keyframe que passa, inclusive o da troca de bitrate, atende todos os pedidos abertos. Pedido que não virou IDR em 1 s é repetido. O IDR conta uma vez pelo pedido mais forte que atendeu (`conexao`, `pli`, `fir`, `troca_bitrate`, `espontaneo`), e cada espectador conta os pedidos que fez (`idr_pedidos`) e os IDRs que o atenderam (`idr_atendidos`).

O que isso ainda não mediu: CPU e upload de quem transmite com 2 a 4 espectadores, e a qualidade de quem assiste quando um espectador fraco puxa o alvo de todos para baixo. Com a política antiga (histerese 75%/1 s e 20%/3 s), 1–3 espectadores geravam dezenas de trocas em ~150 s e o player sentia queda de FPS; o custo no PC quase não mudava. A política abaixo e o `--bitrate-fixo` existem para isolar essa causa. Ainda falta medir de novo com 1–3 espectadores reais.

### Bitrate

A estimativa de banda do str0m (TWCC) fica ligada em cada espectador, pedindo até 10 Mbps. Sem suavização no str0m: ele só emite estimativa quando ela muda mais de 5% ou a cada 3 s. O POC suaviza cada uma (EMA com τ ≈ 3 s) antes de tirar o mínimo. O alvo fica entre 2 e 10 Mbps:

- **Piso de 15%.** Uma troca menor que 15% do bitrate em uso não reconfigura o encoder. Vale para os dois encoders. Era isso que fazia o log mostrar 6,7→6,7 e mesmo assim forçar um IDR no FFmpeg.
- **Primeira subida.** Nos primeiros 20 s de uma sala (sala vazia ou primeiro espectador), a primeira subida vai na hora até 85% do mínimo suavizado, sem esperar o intervalo. A segunda espera o intervalo. Uma queda não gasta essa primeira subida.
- **Subida** (`motivo=subida`): no máximo a cada 10 s com o FFmpeg, e a cada 3 s com o Media Foundation e com o NVENC direto, sempre até 85% do mínimo suavizado. O `--encoder auto` usa os 3 s quando escolhe um desses dois. O intervalo menor é porque a troca foi medida sem IDR: no MFT da NVIDIA e no da AMD (`idr_total=1`) e no NVENC direto (`idr_nas_trocas=0`). O FFmpeg continua soltando um IDR por troca.
- **Queda por razão** (`motivo=queda`): o mínimo cru abaixo de 70% do bitrate em uso por 2 s seguidos.
- **Queda por perda** (`motivo=perda`): algum espectador com perda de egresso acima de 2%.
- **Queda por RTT** (`motivo=rtt`): algum espectador com RTT 50 ms acima do menor RTT visto desde a última troca.
- **Teto pelo que sai** (`motivo=envio`): o alvo não passa de 90% da menor taxa que realmente saiu pelo socket nos últimos 2 s, mas só enquanto aquele espectador está com fila (o encoder entregou mais bytes do que saíram). Sem fila, a taxa enviada é a do próprio alvo e não serve de teto — senão cada corte puxaria o seguinte. O teto continua valendo por 2 s depois que a fila esvazia, para a subida não desfazer o corte na hora.
- **Fila acima de 300 ms** (`motivo=fila`): na hora, o alvo vai para esse teto, o vídeo que esse espectador ainda não enviou é descartado e um IDR é pedido só para ele. Os outros não perdem a fila. O str0m 0.26 não esvazia a fila de envio em público; o descarte troca o SSRC dele (o mid fica) e o IDR reabre a imagem.

`--bitrate-fixo N` (2–10 Mbps, só com `--etapa webrtc`) abre o encoder nesse alvo e não adapta. Serve para confirmar se as trocas (e os IDRs do FFmpeg) são a causa da queda de FPS em quem assiste.

A decisão roda a cada volta da thread do str0m. Cada troca imprime `bitrate a->b Mbps motivo=… limitante=vN estimativa=… reconfigure=… idr=…`. O log por segundo e o resumo trazem `trocas_por_min`.

### Por que cada troca de bitrate gera IDR (FFmpeg 9.1, `libavcodec/nvenc.c`)

`nvenc_send_frame` chama `reconfig_encoder` em todo quadro. Quando `bit_rate`, `rc_max_rate` ou `rc_buffer_size` mudam, o rc não é `constqp` e o driver anuncia `NV_ENC_CAPS_SUPPORT_DYN_BITRATE_CHANGE`, a função preenche `NV_ENC_RECONFIGURE_PARAMS` com `resetEncoder = 1` e `forceIDR = 1`, fixos. Nenhuma AVOption muda isso.

No `nvEncodeAPI.h`, os dois campos são independentes e opcionais: a API do NVENC permite trocar o bitrate com `resetEncoder = 0` e `forceIDR = 0`, sem IDR. O IDR é escolha do FFmpeg, não exigência do driver. O `--encoder nvenc` confirma isso no teste de troca.

Com o FFmpeg como está, não dá para trocar sem IDR. Três caminhos, para comparar:

| Caminho | Esforço | Licença | AMD / Intel | `encode.rs` |
| --- | --- | --- | --- | --- |
| NVENC direto (`--encoder nvenc`, layouts transcritos de `nvEncodeAPI.h` 12.2) | Feito em `src/encode_nvenc.rs`. No teste de troca neste aparelho: `idr_nas_trocas=0`, `idr_nos_pedidos=5`, efetivo seguindo 4 e 8 Mbps, atraso médio 1,7 ms | MIT na transcrição dos layouts; o driver NVIDIA continua proprietário | Só NVIDIA | O webrtc abre este encoder no lugar do FFmpeg quando `--encoder auto` vê NVIDIA com a DLL, ou quando `--encoder nvenc` é pedido |
| Patch no `nvenc.c` do FFmpeg com uma AVOption que zera `resetEncoder` / `forceIDR` | Baixo no código (poucas linhas); médio na operação (manter build LGPL própria e distribuí-la) | LGPL do FFmpeg, como hoje | Só afeta o NVENC. AMF/QSV no mesmo FFmpeg, sem o patch | Quase nada: continua `avcodec_send_frame` / `AVCodecContext` |
| Media Foundation (`ICodecAPI`, `CODECAPI_AVEncCommonMeanBitRate` e `CODECAPI_AVEncCommonMaxBitRate`) | Prova de conceito em `src/encode_mf.rs`, ligada com `--encoder mf`. No teste de troca o AMD seguiu 4 e 8 Mbps com um IDR no total. No NVIDIA o pico ficou preso nos 4 Mbps da abertura e as faixas de 8 saíram por volta de 4 Mbps; a abertura agora pede o pico em 10 Mbps. FPS e CPU com ela ainda não foram medidos | API do Windows; codecs do fabricante | Sim, nos MFTs de hardware. O padrão é o MFT do fabricante no adaptador da captura (aqui, o NVIDIA). O DX12 foi descartado. `--mft-indice N` ainda força um da lista | O webrtc troca só quem abre o encoder. Keyframe sob demanda e troca de bitrate usam o mesmo caminho. O áudio e a sinalização ficam |

Mexer no `NvencContext` privado pelo `priv_data` foi descartado: depende do layout interno de cada versão.

É por isso que a subida com o FFmpeg continua a cada 10 s. Cada subida ainda custa um IDR enquanto o encode passar pelo FFmpeg. Com `--encoder mf` a subida é a cada 3 s: no teste de troca, o NVIDIA H.264 Encoder MFT e o AMD mudaram 4→8 Mbps com `idr_total=1` depois que o GOP foi configurado no tipo de saída. O Microsoft AVC DX12 recusou a troca e não é escolhido por padrão. `--encoder nvenc`, e o `--encoder auto` quando o escolhe, também sobem a cada 3 s, porque `nvEncReconfigureEncoder` vai com `resetEncoder = 0` e `forceIDR = 0`.

`--encoder nvenc` carrega `nvEncodeAPI64.dll` e abre a sessão no device D3D11 da captura, síncrona, sem FFmpeg e sem fallback de software. A palavra de versão das estruturas é a que o driver anuncia. O quadro é H.264 High, preset P4, ultra low latency, sem B-frames, GOP infinito e `repeatSPSPPS`. A taxa é VBR com teto: média, `maxBitRate` e VBV (`--vbv-ms`) iguais ao alvo, QP entre 24 e 51, para um quadro parado não sair cheio de enchimento. O keyframe pedido marca `NV_ENC_PIC_FLAG_FORCEIDR` naquele quadro. A troca de bitrate não pede IDR. No teste de troca neste aparelho o efetivo seguiu 4 e 8 Mbps, `idr_nas_trocas=0`, `idr_nos_pedidos=5` e o atraso médio foi 1,7 ms. O filtro de NAL tipo 12 e a marca `constraint_set4/5` continuam depois do encode, como no `mf`.

`--encoder auto|ffmpeg|mf|nvenc` escolhe quem comprime o vídeo na etapa webrtc. O padrão é `auto`: NVENC direto se o adaptador da captura for NVIDIA e a `nvEncodeAPI64.dll` abrir; Media Foundation nos outros casos. O log traz `encoder escolhido` e `motivo`. O FFmpeg só entra com `--encoder ffmpeg`. Nas etapas de captura, conversão e completo o encode continua no FFmpeg. `--mft-listar` lista os MFTs H.264 de hardware e sai. Sem `--mft-indice`, o webrtc e o teste de troca abrem o MFT do fabricante no adaptador da captura (o NVIDIA, nesta máquina). O Microsoft AVC DX12 aparece na lista, mas não é escolhido: recusou a troca de bitrate. `--mft-indice N` força um da lista; no webrtc o LUID tem de ser o da captura, porque a textura NV12 está nessa GPU. `--teste-troca-bitrate` codifica 10 s (300 quadros a 30 fps, sem esperar o relógio) alternando 4 e 8 Mbps a cada 2 s, e depois 2 s da mesma imagem parada, sem captura e sem HTTP. `--teste-conteudo detalhe` (padrão) é listra fina com ruído; `facil` é um gradiente suave rolando, que precisa de bem menos que 4 Mbps. O resumo traz, por faixa, o efetivo antes e depois de tirar o NAL tipo 12, os IDRs, o tamanho do quadro parado, `atraso_medio_ms` e `quadros_dentro_max`. A meta do atraso é um quadro, abaixo de 10 ms. O teste precisa de placa; o `cargo test` não o executa.

O modo de taxa do MFT é pedido antes do `SetOutputType`. Na etapa webrtc, o NVIDIA abre em CBR: na matriz de modos só o CBR aplicou a troca no meio do fluxo (5,35/8,43/3,99/8,04/3,92, sem IDR, sem filler, quadro parado de cerca de 46 bytes). Os VBR ficaram presos no bitrate inicial. O AMD abre em PeakConstrainedVBR, que acompanhou 4 e 8 Mbps no teste anterior. O log mostra `rc escolhido` e `motivo`. Outro fabricante, sem medida, fica no PeakConstrainedVBR. `--mft-modo N` (só no teste de troca) ainda força 0 CBR, 1 PeakConstrainedVBR, 2 UnconstrainedVBR, 4 LowDelayVBR, 5 GlobalVBR ou 6 GlobalLowDelayVBR; sem essa opção o teste continua pedindo PeakConstrainedVBR com pico de 10 Mbps. Cada troca imprime `modo_lido`, `media_lida` e `pico_lido`. O webrtc tira os NAL de enchimento (tipo 12) antes do envio e o log traz `filler_removido_bytes`. `CODECAPI_AVLowLatencyMode` vai antes do tipo; a linha `mft aplicado` diz se a baixa latência pegou.

O keyframe sob demanda do MFT pede `CODECAPI_AVEncVideoForceKeyFrame` com `VT_UI4 = 1` na thread do encode, imediatamente antes do `ProcessInput`. O log mostra `IsSupported` e `IsModifiable`. Se esse quadro e o seguinte não forem IDR, a tentativa seguinte é o atributo `MFSampleExtension_VideoEncodePictureType = IDR` na amostra; depois `CODECAPI_AVEncMPVGOPSize = 1` por um quadro, voltando a 0; depois drenar o MFT (`MFT_MESSAGE_COMMAND_DRAIN` e `NOTIFY_START_OF_STREAM`); por último, recriar o MFT. A linha `keyframe via=` diz qual funcionou e, na drenagem e na recriação, o tempo. O último SPS e o último PPS, vistos no fluxo ou em `MF_MT_MPEG_SEQUENCE_HEADER`, são inseridos antes de um IDR que não os traga, com `constraint_set4/5` no SPS. O `--teste-troca-bitrate` troca o bitrate nos segundos 2, 4, 6 e 8 e pede keyframe nos segundos 1, 3, 5, 7 e 9, para os dois não caírem no mesmo quadro. O resumo separa `idr_nas_trocas` (IDR no quadro da troca ou no seguinte; meta 0) de `idr_nos_pedidos` (IDR no quadro do pedido ou no seguinte; meta 5). Vale para `--encoder mf` e `--encoder nvenc`.

### Trabalho futuro: encode na GPU integrada

Adiado. O NVIDIA MFT passou a trocar o bitrate sem IDR, então tirar o encode da RTX deixou de ser necessário para o teste. A ideia, se voltar, é levar o quadro até a Radeon (`--encoder mf` no MFT AMD) e deixar a RTX para o jogo. Três caminhos, do que o código de hoje permite:

- **(a) Capturar já na Radeon. É o caminho de longo prazo.** O Windows Graphics Capture aceita o device da sessão e, em notebook híbrido, copia da GPU da tela para esse device. O `windows-capture` 2.0.1 não deixa escolher o adaptador: `create_d3d_device()` chama `D3D11CreateDevice` sem adaptador (`D3D_DRIVER_TYPE_HARDWARE`) e `GraphicsCaptureApiHandler::start` usa só essa função. `Settings` não tem device nem adaptador. Para usar (a) o device teria de nascer na Radeon (`D3D_DRIVER_TYPE_UNKNOWN` com o `IDXGIAdapter1`) e chegar ao `Direct3D11CaptureFramePool`. A cópia entre GPUs ficaria com o Windows.
- **(b) Capturar na RTX e copiar o NV12 pela CPU.** Staging na RTX, `Map`, `UpdateSubresource` numa textura do device da Radeon, com o tempo por quadro no log. Não mexe no `windows-capture`. 1280×720 NV12 são cerca de 1,4 MB por quadro. É o caminho mais curto com o crate como está, e foi deixado de lado junto com o resto.
- **(c) Recurso compartilhado entre adaptadores.** Handle NT do D3D11 (`D3D11_RESOURCE_MISC_SHARED_NTHANDLE`) só abre em outro device do mesmo adaptador. Entre RTX e Radeon não vale. O D3D12 tem heap cross-adapter, mas a captura e o MFT são D3D11: seria um device a mais e ainda uma cópia.

Nada disso está implementado.

### Pacer, NACK e RTX

- Pacer. Com a estimativa de banda ligada, o str0m 0.26 usa o `LeakyBucketPacer` (`session.rs`) a estimativa × 1,1 (`PACING_FACTOR` em `pacer/control.rs`). Todo RTP passa por ele: mídia (inclusive o IDR), reenvios por NACK e padding. Pela conta, um IDR de 150 KB a 4,4 Mbps leva cerca de 270 ms para sair inteiro, e isso aparece como atraso no quadro do IDR, não como rajada. Para IDRs menores, teste `--vbv-ms` entre 200 e 500. O log de negociação mostra `pacer=leaky_bucket fator=1.1`.
- NACK e RTX. O POC registra só H.264 3.1 em High (`64001f`) e Constrained High (`640c1f`), com `packetization-mode=1` e RTX, e o str0m liga `nack`, `pli`, `fir` e `transport-cc` nele. A linha `negociado … rtx_pt=… nack=sim` confirma o que o navegador aceitou. O str0m guarda 2 000 pacotes para reenvio, cerca de 2 s a 10 Mbps.
- Contagem. O str0m usa o PT de RTX também para o padding da sondagem de banda e não expõe o contador de reenvios. O POC lê os pacotes crus (`enable_raw_packets`): cada NACK recebido marca as sequências pedidas, e um RTX enviado cuja sequência original estava pedida conta como `retransmitidos`. O resto conta como `padding_rtx`.

### O que o log e a página mostram

Na negociação de cada espectador (`vN`) e na conexão:

```text
[encode-poc] v1 negociado mid=0 pt=106 profile-level-id=64001f (perfil 0x64 nivel 3.1) rtx_pt=107 nack=sim pli=sim fir=sim transport-cc=sim pacer=leaky_bucket fator=1.1
[encode-poc] espectador v1 conectado perfil=64001f audio=não espectadores=1 alvo=4Mbps
[encode-poc] primeiro IDR da sala: sps ...
```

A última linha mostra o SPS do primeiro IDR depois de a sala ficar ocupada, com o `constraint` marcado. O NVENC escolhe o nível pelo tamanho e pela taxa (4.0 em 1080p), acima do 3.1 da offer. No teste, o Chrome decodificou assim mesmo.

A cada segundo, desde a primeira conexão, uma linha geral e uma por espectador:

- `webrtc seg=` geral: `espectadores`, `quadros`, `bytes`, `codificado` (saída do encoder, sem RTP), `alvo`, `limitante` (o espectador do mínimo suavizado), `trocas_por_min`, `idr`, `idr_motivos`, `idr_pedidos` (pedidos de todos, antes da junção) e `acordou` (vezes que o laço de envio acordou naquele segundo).
- `webrtc seg= espectador=vN`: `estado`, `perfil`, `estimativa`, `enviado` (RTP de vídeo, RTX e áudio que o str0m mandou a ele), `entregue` (bytes de mídia aceitos pelo `write`, sem RTP), `socket` (bytes que saíram no `send_to`), `fila_ms` (a diferença acumulada ÷ a taxa que saiu naquele segundo; cabeçalho e padding deixam o socket maior que o entregue quando a fila está vazia, e aí a conta fica em zero), `acordou`, `pacotes`, `por_despertar` (pacotes desse espectador ÷ despertares do laço), `nack` (pacotes de NACK), `nack_pedidos` (sequências pedidas), `retransmitidos`, `padding_rtx`, `pli`, `fir`, `perda` e `rtt` (do RTCP do navegador, pelo `PeerStats` do str0m), `idr_pedidos` e `idr_atendidos`.

- CPU e upload na linha geral: `upload` é a soma do RTP de todos os espectadores (vídeo, RTX, padding e áudio, com cabeçalho), inclusive de quem saiu naquele segundo. `cpu_nucleo` e `cpu_maquina` vêm do `GetProcessTimes` (kernel + usuário) do próprio processo: 100% de `cpu_nucleo` é um núcleo cheio e pode passar disso; `cpu_maquina` é o mesmo dividido pelos núcleos lógicos. A medida cobre o processo inteiro (captura, conversão, encode, str0m e áudio), não a GPU, e começa na primeira conexão.

No fim, `resumo webrtc` traz o total (espectadores, `simultaneos_max`, `assistido_s` com alguém conectado, média codificada, `upload_bytes` e `upload_medio` sobre o tempo assistido, `cpu_nucleo`, `cpu_maquina` e `nucleos` desde a primeira conexão, `trocas_bitrate`, `trocas_por_min`, quedas, IDR por motivo, `idr_pedidos`), e uma linha `resumo espectador=vN` para cada um: perfil, áudio, tempo conectado, bytes e média enviados, estimativa mínima, média e máxima, NACK, PLI, FIR, IDRs pedidos e atendidos, perda média e o motivo da saída.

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

O CBR do NVENC fechava o bitrate com dados de enchimento: com a tela parada, cada quadro repetido saía com 25 000 bytes (6 Mbps ÷ 30 ÷ 8). Agora o NVENC usa `rc=vbr` com `maxrate` igual ao alvo (o AMF usa `vbr_peak`), piso de QP 24 e teto 51 (opções `qmin`/`qmax` do encoder). O teto padrão do `AVCodecContext` é 31; o `set_vbr` do FFmpeg 9.1 liga `enableMaxQP` quando piso e teto estão os dois definidos, e com 31 o QP não sobe o bastante numa cena difícil. O QSV não foi trocado: o FFmpeg escolhe o modo pelo `bit_rate` e pelo `rc_max_rate`.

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

O agendamento, a caixa 16:9, o VBV, a recusa do texto GPL, a política de bitrate (EMA, subida a cada 10 s, queda em 2 s, oscilação ±30% com no máximo uma troca por 10 s, `--bitrate-fixo`), o relógio RTP, a linha do tempo contínua do áudio (jitter de ±5 ms e deriva de 50 ppm sem corte nem silêncio, pausa de 2 s, saltos de +40 ms a cada 30 s com deriva de 20 ppm, pico isolado, bloco atrasado 35 ms sem lacuna), a negociação de H.264 e Opus sobre a offer real do iPhone, os vários espectadores (o alvo pela menor estimativa, a junção de IDRs, a sala cheia, a recusa de quem só aceita Baseline, e dois navegadores str0m na mesma máquina, um com 64001f e outro com 640c1f, nas duas ordens, recebendo os mesmos bytes até um deles sair), o parser HTTP, a leitura do SPS e a contagem de NACK e RTX rodam sem placa. A gravação em si precisa de monitor e de NVENC, AMF ou Quick Sync. Sem os três, o processo termina com o erro de cada um e não grava.
