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

O `150` cobre uma medição do CapFrameX. Ctrl+C fecha o encoder com flush.

Cada quadro imprime `captura_ms` (intervalo desde o quadro anterior do WGC), `conversao_ms` (blit até o query da GPU) e `encode_ms` (cópia para a textura do encoder, `send_frame` e `receive_packet`).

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
