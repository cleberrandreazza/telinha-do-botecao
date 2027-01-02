# Legendas do Watch Party (desktop)

O menu do player nativo mostra:

- todas as legendas que vêm no arquivo;
- do OpenSubtitles (e outros addons), só pt-BR e inglês;
- em **Português (Brasil)**, a tradução automática primeiro, depois as do arquivo e as baixadas. Se o arquivo já traz pt-BR completa, não há tradução.

A legenda baixada é acertada pelos horários de outra legenda do arquivo; sem nenhuma que sirva, pela sincronia do áudio.

O player do navegador segue o mesmo filtro, sem a tradução. No app Linux, que usa esse player, a tradução e as legendas de texto de dentro do arquivo também aparecem no menu.

**Aparência** (botão no menu) troca cor, fundo e tamanho. Fica guardada no aparelho e só muda para a própria pessoa (`subtitleStyle.ts`). Vale nos dois players, não em YouTube e Vimeo. Legenda ASS mantém as cores dela até a pessoa escolher outra cor ou um fundo; em legenda em imagem (PGS), cor e fundo não valem.

## De onde sai o pt-BR que entra sozinho

1. **Do próprio arquivo**, se houver uma faixa pt-BR completa. Faixa "forçada" (só placas) não conta.
2. **Traduzida do inglês do arquivo**, faixa em texto (SRT, ASS ou VTT). Faixa sem idioma marcado é lida para saber se é inglês.
3. **Que veio no mesmo torrent**, ao lado do vídeo (`Subs/English.eng.srt`): a pt-BR entra direto, antes de qualquer tradução; a em inglês é traduzida. É da mesma versão do filme, então não passa por sincronia (`torrentSubtitles.ts`).
4. **Traduzida do inglês do OpenSubtitles**, quando nem o arquivo nem o torrent têm inglês em texto.

A tradução entra sozinha, menos em filme falado em português. Cada PC traduz a sua: pela sala passa só o ajuste dos tempos.

## Como funciona

- `src-tauri/src/mkv_subs.rs` lê as falas pelo índice do MKV, sem ler o vídeo. Só lê o que já está no disco: num torrent, o servidor local responde 425 na hora se faltar algum pedaço, em vez de baixá-lo e disputar a internet com o filme. Depois de um salto, começa no ponto novo.
- `web/src/hooks/useTranslatedSubtitle.ts` coordena: acha o inglês, traduz a partir de onde se está e atualiza a legenda no player quando a de lá está acabando: no mpv (Windows) ou como WebVTT no player do navegador (app Linux, em `PartyPlayer.tsx`).
- `web/src/lib/party/subtitleTranslation.ts` limpa o texto, junta frase partida em várias legendas e devolve cada pedaço ao seu horário.
- `web/src/lib/party/subtitleReference.ts` acerta os horários da legenda baixada comparando com qualquer outra legenda do arquivo, mesmo em imagem ou em outra língua. Sem nenhuma, vale a sincronia pelo áudio e o ajuste manual.
- `translator/` é o motor: um executável à parte, que fecha quando o filme acaba. A legenda traduzida é apagada ao fechar o app (sair da sessão mantém). Ao abrir, o app apaga os tradutores de outras versões e as legendas que uma queda tenha deixado.

## Tradutor

- Motor: [CTranslate2](https://github.com/OpenNMT/CTranslate2) (MIT) com oneDNN (Apache 2.0), pelo crate `ct2rs`.
- Modelo: [opus-mt-tc-big-en-pt](https://huggingface.co/Helsinki-NLP/opus-mt-tc-big-en-pt), do grupo Helsinki-NLP (Apache-2.0 / CC-BY 4.0), com LoRA de português do Brasil (v6) treinado com pares filtrados do OpenSubtitles2024 (ODC-BY) e 1.992 exemplos próprios de gírias e expressões americanas (alguns inspirados em termos do UrbanDictionary e em anotações do Genius/rapgenius), convertido para CTranslate2 int8. Arquivos publicados em [cleberandreazza/opus-mt-tc-big-en-pt-subtitulos-ptbr-ct2](https://huggingface.co/cleberandreazza/opus-mt-tc-big-en-pt-subtitulos-ptbr-ct2).
- No primeiro uso o app baixa cerca de 240 MB para a pasta de dados. Tudo é conferido por SHA-256. Quando o app traz um modelo novo, confere o que já está no PC uma vez (`conferido.txt` guarda o resultado) e baixa só o que mudou; se o download falhar, segue com o anterior.
- Em dev: `cargo build --release` em `translator/`. O app acha o executável sozinho. No Linux, `desktop-linux/pack.mjs` põe o executável dentro da pasta do app, e só o modelo é baixado.

## Limites

- Tradução automática erra, principalmente em gíria e em palavra com dois sentidos.
- A legenda embutida só é lida em MKV. Nos outros formatos vale a do OpenSubtitles.
- O site não traduz. No app Linux, só traduz filme aberto por torrent ou link direto.

## Conferir antes do play

Só quando a legenda vem do OpenSubtitles (`useTranslatedSubtitle.ts`, `subtitlePick.ts`). O play espera com "Acertando a legenda…" por no máximo 20 s, e só antes de o vídeo tocar pela primeira vez na sala. Até 5 candidatas em inglês são testadas, nesta ordem:

1. **Ajuste da sala**: se alguém já acertou, todos usam a mesma legenda com os mesmos tempos (`party-subtitle-timing`; o primeiro fica e deixa de valer ao trocar o vídeo).
2. **Horários de outra legenda do vídeo**, de qualquer língua, dentro do arquivo ou no torrent.
3. **Áudio**: 6 trechos de até 90 s, entre 20% e 80% do filme, lidos em paralelo. A abertura quase só tem música e engana.

Sem certeza, o play é liberado sem legenda, com aviso. Ela aparece quando a sincronia travar durante o filme, ou quando outra pessoa da sala acertar. Escolher a legenda no menu mostra na hora, mesmo sem certeza. Com a sincronia automática desligada, nada disso acontece: entra a primeira.

Medido com 4 filmes antigos em domínio público, de áudio mono e ruidoso (32 casos): 26 acertados, 6 sem certeza, nenhum errado. Com 4 legendas de outros filmes misturadas à certa: 25 acertos e 1 erro. Os limites foram escolhidos com esses mesmos filmes; em filme novo ainda não foi medido. O acerto pediu de 4 a 9 min de áudio: num 1080p de 2,4 GB, uns 80 a 180 MB, então internet lenta tende a passar dos 20 s.
