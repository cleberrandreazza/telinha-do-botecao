# librqbit 8.1.1 com três ajustes

Cópia do crate publicado (Apache-2.0). Mudanças, marcadas com `Telinha:` no código:

1. `src/storage/filesystem/fs.rs`, `pread_exact` no Windows: leitura além do fim do arquivo vira erro.
   Antes valia como sucesso, e abrir um torrent novo calculava o SHA-1 do filme inteiro sobre um
   arquivo de 0 byte (141 GB: 58 s até o primeiro pedaço).
2. `src/storage/filesystem/fs.rs`, `pwrite_all` no Windows: gravação parcial continua de onde parou.
3. `src/torrent_state/streaming.rs`: janela prioritária à frente do player de 32 MB para 256 MB.
