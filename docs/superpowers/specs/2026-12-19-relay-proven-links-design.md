# Relay só em links comprovados (passo 2) — design curto

## Por quê
O relay divide o upload de quem transmite entre os espectadores do app desktop.
Ele foi desligado na v0.1.31 porque, entre amigos atrás de NAT, o elo amigo → amigo
falha e o espectador fica com tela preta. O passo 2 faz o relay ser tentado sem
custo para quem assiste e aprender quais pares funcionam.

## Objetivos
- Trocar direto → relay **só depois** que o relay entregar quadros (troca sem corte).
- O aviso "relay entregando" chegar ao host de verdade (entre máquinas), para o
  host cortar o envio direto e economizar upload.
- Par (filho, pai) que falhou não é tentado de novo nesta live; outros pares podem.

## Fora do escopo
- Religar `RELAY_TREE_FOR_USERS` (depende do passo 3, teste entre casas).
- TURN (passo 4). Mudanças no servidor além de repassar campos de telemetria.

## Anti-objetivos
- Nenhuma tela preta ou congelamento para quem assiste por causa de uma tentativa de relay.
- Não preencher métrica ausente com outra (regras de diagnóstico).

## Abordagens
1. **Trocar só depois que funcionar + lembrar pares ruins (escolhida).** Reaproveita o
   host, que já segura o direto até `relay-path-ready` (ou 45 s). Custo: download em
   dobro por alguns segundos durante o teste.
2. Conexão de teste entre todos os pares antes do plano: protocolo novo, N² testes,
   relay demora a começar.
3. Só lista de pares ruins mantendo a troca atual: cada tentativa ruim ainda dá 12–20 s de tela preta.

## Como (decidido)
- **Espectador** (`handleRelayPlan`): atrás de relay, não fecha mais o elo direto com o
  host. Abre o elo com o pai em paralelo; o vídeo exibido continua o direto até o elo
  do pai entregar quadros (mesmo critério de `relayPathDelivering`). Então passa a
  exibir o do pai, fecha o direto e anuncia "pronto".
- **Prazo** (12 s, o do passo 1): sem quadros do pai, fecha o elo com o pai, segue no
  direto sem interrupção e anuncia a falha **do par** (sharer, pai).
- **Telemetria** (`relay-protocol.mjs` + `PeerTelemetryReport`): `relayReadySharerIds`
  e `relayFailedLinks: [{ sharerId, parentId }]` (validados, limitados). O
  `relayFailedSharerIds` do passo 1 vira o caso de falha do par.
- **Quem transmite**: ao ver `relayReadySharerIds` com seu id, repassa ao host nativo
  local `relay-path-ready` (a ponte existe nesta máquina). Pares ruins vão para
  `compute_routing_plan` (`ai_router.rs`), que não escolhe esse pai para esse filho e
  tenta outro pai ou o direto. `planWithDirectFallback` continua como rede de segurança.
- **Host nativo**: sem mudança de regra; só passa a receber o aviso.

## Testes
- Unitários: filtro de pares ruins no `ai_router`, telemetria no servidor, fallback no `relayPath`.
- `relay-bot`: cenário normal precisa mostrar o host cortando o direto via
  `relay-tree-ready` (hoje só sai `relay-tree-timeout`); cenário `RELAY_BOT_BLACKHOLE=1`
  precisa mostrar o espectador **sem nenhum intervalo sem quadros** e o par excluído
  do plano seguinte.

## Para quem implementar
Nomes, limites dos campos e o ponto exato de troca do vídeo exibido no `StreamViewer`.
