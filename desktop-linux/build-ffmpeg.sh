#!/usr/bin/env bash
# Compila um FFmpeg mínimo (LGPL) só para converter áudio para Opus/WebM.
# Uso: desktop-linux/build-ffmpeg.sh <pasta-de-trabalho>
# No fim imprime o caminho de telinha-ffmpeg (e deixa LICENSE-FFMPEG.txt ao lado).
set -euo pipefail

if [ "$#" -ne 1 ]; then
  echo "uso: $0 <pasta-de-trabalho>" >&2
  exit 2
fi

WORK="$(mkdir -p "$1" && cd "$1" && pwd)"
cd "$WORK"
JOBS="${JOBS:-8}"

# Versões fixas e hashes conferidos antes de descompactar.
FFMPEG_VER="8.1.4"
FFMPEG_SHA="8155bdaf6640bfcec206d543a152832d1737a225eb64edf7d9e4f912f0f04bac"
FFMPEG_URL="https://ffmpeg.org/releases/ffmpeg-${FFMPEG_VER}.tar.xz"
FFMPEG_TAR="$WORK/ffmpeg-${FFMPEG_VER}.tar.xz"

OPUS_VER="1.5.2"
OPUS_SHA="65c1d2f78b9f2fb20082c38cbe47c951ad5839345876e46941612ee87f9a7ce1"
OPUS_URL="https://downloads.xiph.org/releases/opus/opus-${OPUS_VER}.tar.gz"
OPUS_TAR="$WORK/opus-${OPUS_VER}.tar.gz"

baixar() { # url destino hash
  local url="$1" dest="$2" hash="$3"
  if [ -f "$dest" ] && echo "${hash}  ${dest}" | sha256sum -c --status; then
    return 0
  fi
  curl -fSL --retry 3 -o "$dest" "$url"
  if ! echo "${hash}  ${dest}" | sha256sum -c --status; then
    echo "ERRO: SHA-256 não confere para $dest" >&2
    exit 1
  fi
}

baixar "$OPUS_URL" "$OPUS_TAR" "$OPUS_SHA"
baixar "$FFMPEG_URL" "$FFMPEG_TAR" "$FFMPEG_SHA"

# Opus estático (sem asm próprio, para não exigir nasm).
rm -rf "$WORK/opus-${OPUS_VER}" "$WORK/opus-dest"
tar -xzf "$OPUS_TAR" -C "$WORK"
(
  cd "$WORK/opus-${OPUS_VER}"
  ./configure --prefix="$WORK/opus-dest" --disable-shared --enable-static \
    --disable-doc --disable-extra-programs --disable-asm
  make -j"$JOBS"
  make install
)

# FFmpeg mínimo, sem GPL/nonfree e sem TLS. Sem o protocolo file: só lê o gateway local.
rm -rf "$WORK/ffmpeg-${FFMPEG_VER}"
tar -xJf "$FFMPEG_TAR" -C "$WORK"
cd "$WORK/ffmpeg-${FFMPEG_VER}"

CONFIGURE_ARGS=(
  --prefix="$WORK/ffmpeg-dest"
  --disable-everything
  --disable-autodetect
  --disable-doc
  --disable-x86asm
  --disable-ffplay
  --disable-ffprobe
  --disable-debug
  --disable-shared
  --enable-static
  --enable-ffmpeg
  --enable-avcodec
  --enable-avformat
  --enable-avfilter
  --enable-swresample
  --enable-swscale
  --disable-avdevice
  --enable-libopus
  --pkg-config-flags=--static
  --extra-cflags="-I$WORK/opus-dest/include"
  --extra-ldflags="-L$WORK/opus-dest/lib -static-libgcc"
  --extra-libs="-lm"
  --enable-protocol=http,tcp,pipe
  --enable-demuxer=matroska,mov,mpegts,ac3,eac3,dts
  --enable-decoder=ac3,eac3,dca,truehd,mlp,aac,flac,mp3,mp3float,opus,vorbis
  --enable-decoder=pcm_s16le,pcm_s16be,pcm_s24le,pcm_s24be,pcm_s32le,pcm_s32be
  --enable-decoder=pcm_f32le,pcm_f32be,pcm_f64le,pcm_f64be
  --enable-decoder=pcm_u8,pcm_u16le,pcm_u16be,pcm_u24le,pcm_u24be,pcm_u32le,pcm_u32be
  --enable-decoder=pcm_s8,pcm_alaw,pcm_mulaw
  --enable-parser=aac,ac3,dca,flac,mpegaudio,opus,vorbis
  --enable-encoder=libopus
  --enable-muxer=webm,matroska
  --enable-filter=aresample,aformat,anull,abuffer,abuffersink,pan,volume,atrim
  --enable-swresample
)
if ! PKG_CONFIG_PATH="$WORK/opus-dest/lib/pkgconfig" ./configure "${CONFIGURE_ARGS[@]}" >"$WORK/configure.log" 2>&1; then
  echo "configure falhou; veja $WORK/configure.log" >&2
  tail -n 30 "$WORK/configure.log" >&2
  exit 1
fi
make -j"$JOBS"

# Binário sem símbolos e só com libc/libm do sistema.
OUT="$WORK/telinha-ffmpeg"
cp "$WORK/ffmpeg-${FFMPEG_VER}/ffmpeg" "$OUT"
strip --strip-all "$OUT"
chmod 755 "$OUT"

# Licença LGPL do código baixado + versão + configure usada.
LIC="$WORK/LICENSE-FFMPEG.txt"
{
  echo "FFmpeg ${FFMPEG_VER} (build mínimo para telinha, licença LGPL v2.1+)"
  echo "Código-fonte: ${FFMPEG_URL}"
  echo "Opus ${OPUS_VER}: ${OPUS_URL}"
  echo "Configure: ./configure ${CONFIGURE_ARGS[*]}"
  echo
  cat "$WORK/ffmpeg-${FFMPEG_VER}/COPYING.LGPLv2.1"
  echo
  echo "Opus ${OPUS_VER}:"
  cat "$WORK/opus-${OPUS_VER}/COPYING"
} > "$LIC"

echo "$OUT"
