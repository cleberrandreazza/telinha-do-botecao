# encode-poc

Prova de conceito da fase 3, separada do app. Captura o monitor primário com Windows Graphics Capture, converte BGRA em NV12 na GPU (`ID3D11VideoProcessor`) e grava `saida.h264` com o FFmpeg **LGPL**, no device D3D11 da própria captura (`AV_HWDEVICE_TYPE_D3D11VA`).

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

`--etapa captura|conversao|completo` (padrão `completo`) corta o pipeline para achar de onde vem o custo de GPU:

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

Rust 1.85 ou mais novo. O `ffmpeg-sys-next` gera os bindings com bindgen, então o LLVM/libclang precisa estar no `PATH` (`clang --version`).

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

O agendamento, a caixa 16:9, o VBV e a recusa do texto GPL rodam sem placa. A gravação em si precisa de monitor e de NVENC, AMF ou Quick Sync. Sem os três, o processo termina com o erro de cada um e não grava.
