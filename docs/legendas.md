# Legendas do Watch Party (desktop)

O menu do player nativo mostra:

- todas as legendas que vêm no arquivo;
- do OpenSubtitles (e outros addons), só pt-BR e inglês;
- em **Português (Brasil)**, a tradução automática primeiro, depois as do arquivo e as baixadas. Se o arquivo já traz pt-BR completa, não há tradução.

A legenda baixada é acertada pelos horários de outra legenda do arquivo; sem nenhuma que sirva, pela sincronia do áudio.

O player do navegador segue o mesmo filtro, sem a tradução.

**Aparência** (botão no menu) troca cor, fundo e tamanho. Fica guardada no aparelho e só muda para a própria pessoa (`subtitleStyle.ts`). Vale nos dois players, não em YouTube e Vimeo. Legenda ASS mantém as cores dela até a pessoa escolher outra cor ou um fundo; em legenda em imagem (PGS), cor e fundo não valem.

## De onde sai o pt-BR que entra sozinho

1. **Do próprio arquivo**, se houver uma faixa pt-BR completa. Faixa "forçada" (só placas) não conta.
2. **Traduzida do inglês do arquivo**, faixa em texto (SRT, ASS ou VTT). Faixa sem idioma marcado é lida para saber se é inglês.
3. **Traduzida do inglês do OpenSubtitles**, quando o arquivo não tem inglês em texto.

A tradução entra sozinha, menos em filme falado em português. Cada PC traduz a sua: nada passa pela sala.

## Como funciona

- `src-tauri/src/mkv_subs.rs` lê as falas pelo índice do MKV, sem ler o vídeo. Só lê o que já está no disco: num torrent, o servidor local responde 425 na hora se faltar algum pedaço, em vez de baixá-lo e disputar a internet com o filme. Depois de um salto, começa no ponto novo.
- `web/src/hooks/useTranslatedSubtitle.ts` coordena: acha o inglês, traduz a partir de onde se está e atualiza a legenda no mpv quando a de lá está acabando.
- `web/src/lib/party/subtitleTranslation.ts` limpa o texto, junta frase partida em várias legendas e devolve cada pedaço ao seu horário.
- `web/src/lib/party/subtitleReference.ts` acerta os horários da legenda baixada comparando com qualquer outra legenda do arquivo, mesmo em imagem ou em outra língua. Sem nenhuma, vale a sincronia pelo áudio e o ajuste manual.
- `translator/` é o motor: um executável à parte, que fecha quando o filme acaba.

## Tradutor

- Motor: [CTranslate2](https://github.com/OpenNMT/CTranslate2) (MIT) com oneDNN (Apache 2.0), pelo crate `ct2rs`.
- Modelo: [opus-mt-tc-big-en-pt](https://huggingface.co/Helsinki-NLP/opus-mt-tc-big-en-pt), do grupo Helsinki-NLP, licença [CC-BY 4.0](https://creativecommons.org/licenses/by/4.0/), convertido para CTranslate2 int8.
- No primeiro uso o app baixa cerca de 240 MB para a pasta de dados. Tudo é conferido por SHA-256.
- Em dev: `cargo build --release` em `translator/`. O app acha o executável sozinho.

## Limites

- Tradução automática erra, principalmente em gíria e em palavra com dois sentidos.
- A legenda embutida só é lida em MKV. Nos outros formatos vale a do OpenSubtitles.
- O site e o player do navegador não traduzem.
