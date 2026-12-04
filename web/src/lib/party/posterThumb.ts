/**
 * Versão pequena de um pôster, quando o servidor de imagem oferece tamanhos no caminho.
 * Os addons do Stremio costumam mandar o pôster grande (500 a 1000 px) para um quadro de
 * ~150 px: o navegador decodifica tudo, e a rolagem da lista engasga. URL desconhecida volta igual.
 */
export function posterThumb(url: string | null | undefined): string | undefined {
  if (!url) return undefined;
  // TMDB: /t/p/original/abc.jpg ou /t/p/w780/abc.jpg -> w342
  const tmdb = url.replace(/(image\.tmdb\.org\/t\/p\/)(original|w\d+)\//, '$1w342/');
  if (tmdb !== url) return tmdb;
  // MetaHub (Cinemeta): /poster/large/tt123/img ou /poster/medium/... -> small
  const metahub = url.replace(/(images\.metahub\.space\/poster\/)(large|medium)\//, '$1small/');
  return metahub;
}
