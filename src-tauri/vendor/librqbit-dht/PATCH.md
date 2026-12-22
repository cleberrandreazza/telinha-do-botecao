# librqbit-dht 5.3.1 com patch

Cópia do crates.io (Apache-2.0, https://github.com/ikatson/rqbit) com duas mudanças em
`src/dht.rs`, marcadas com `PATCH telinha`:

1. Erro em `recv_from` não encerra mais o DHT. No Windows, um peer com a porta fechada
   devolve WSAECONNRESET (10054), e um só bastava para nenhum torrent abrir até reiniciar o app.
2. Falha no bootstrap não encerra o DHT.

Teste: `torrent_engine_tests::dht_sobrevive_a_peer_com_a_porta_fechada` em `src/party_local.rs`.
Dá para remover quando uma versão publicada do librqbit trouxer a correção.
