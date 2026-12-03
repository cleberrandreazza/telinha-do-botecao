# Teste de estresse com clientes desktop (nuvem)

Mede como o seu host, o relay e o servidor de sinalização aguentam muita gente assistindo, com clientes **do app desktop de verdade** rodando em runners Windows do GitHub Actions. Você transmite do seu PC; os bots entram na sala pelo código.

## Como rodar

1. No app, crie uma sala **descartável e sem senha** e comece a transmitir. O repositório é público: o relatório e os artefatos ficam visíveis.
2. GitHub → **Actions → Estresse desktop (nuvem) → Run workflow**.
3. Preencha:
   - **sala**: o código;
   - **runners**: quantos runners Windows em paralelo (1 a 12);
   - **clientes**: apps por runner (1 a 6);
   - **minutos**: tempo assistindo depois que todos entraram;
   - **perfil**: `nenhum`, `wifi-ruim` (~80 ms de RTT extra, 1% de perda), `4g-ruim` (~150 ms, 2%) ou `misto` (alterna por runner).
4. Quando terminar, o relatório está no **resumo do run** (job "Relatório"). O JSON de cada runner fica como artefato `stress-rN` por 7 dias.

Bots totais = runners × clientes. Comece com 2 × 3 e suba aos poucos.

## O que o relatório mostra

Por cliente: tempo até a primeira imagem, fps (p50 e pior p5), bitrate recebido, perda, RTT, jitter, travadas, resolução, tipo de caminho ICE (`relay` = TURN; `host`/`srflx` = direto) e se aparece "Via Nó Relay IA". Por runner: CPU e memória da máquina. Se a CPU do runner passa de 90%, o relatório avisa que a medição de rede pode estar contaminada.

## Limites realistas

- Runner Windows hospedado: 4 vCPU, 16 GB, sem GPU. A decodificação é por software, então 4 a 5 apps por runner em 1080p30 é o razoável; acima disso o próprio runner vira o gargalo. O número exato sai da primeira rodada (olhe a CPU no relatório).
- O plano gratuito roda até 20 jobs ao mesmo tempo (o job de build e o de relatório contam). Em repositório público os minutos Windows são grátis; em privado cada minuto Windows vale 2.
- Os bots saem de datacenter: medem bem o upload do seu PC, o encoder e a árvore de relay, mas não a rede doméstica de quem assiste.
- Parte dos bots pode cair no TURN gratuito (provisório e com cota); a coluna "Caminho" mostra quantos.
- Perfis de rede usam o [clumsy](https://github.com/jagt/clumsy) (WinDivert) só sobre UDP. Se o driver não carregar no runner, o teste segue sem shaping e o relatório avisa. Compare com um run `nenhum` para ver o efeito.
- Nada muda no servidor: os bots são clientes desktop, que não entram no limite de espectadores web.

## Arquivos

- `.github/workflows/stress-desktop.yml`
- `scripts/viewer-bot/stress-desktop.mjs` (clientes e coleta de métricas)
- `scripts/viewer-bot/stress-report.mjs` (relatório em Markdown)
