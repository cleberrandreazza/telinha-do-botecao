# Relay só em links comprovados — Plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** o espectador troca direto → relay só depois que o relay entrega quadros, o host recebe de verdade o aviso "pronto" e pares (filho, pai) que falharam saem da árvore.

**Architecture:** o espectador mantém o elo direto e abre o do pai em paralelo; o vídeo do pai só é exibido quando entrega. "Pronto" e "par falhou" viajam na telemetria (servidor só repassa); quem transmite repassa "pronto" ao host nativo local (`relay-path-ready`) e passa os pares ruins ao `compute_routing_plan`.

**Tech Stack:** TypeScript (web/src/lib), Node ESM (server), Rust (ai_router.rs), relay-bot (Playwright + 3 instâncias desktop).

**Spec:** `docs/superpowers/specs/2026-12-19-relay-proven-links-design.md`

## Global Constraints

- Comentários e nomes de teste em PT-BR (web sem acento, servidor com acento).
- `RELAY_TREE_FOR_USERS` continua `false`; nada aqui religa o relay para usuários.
- Prazo do relay: `RELAY_PATH_DEADLINE_MS = 12_000` (já existe).
- Campos novos limitados a 8 itens no servidor (`RELAY_FAILED_MAX`).
- `relayFailedSharerIds` (passo 1, nunca lançado em exe) é **substituído** por `relayFailedLinks`.
- @QA: `npm test` + `npm run build` em `web/`; `npm test` em `server/` (2 falhas pré-existentes de voice-channels); `cargo test --lib --locked -- --skip three_viewers_drain`.
- Nó relay (quem tem filhos) mantém o comportamento atual; troca sem corte vale para o espectador folha atrás de relay.

## Review Focus

1. Pai entrega e depois cai (relay p9 sai da sala): o filho precisa voltar ao direto (o direto já foi fechado). → Task 5, teste de `peer-left` do pai reaproveita `failRelayPath`.
2. Plano muda de pai no meio do teste (p9 → p8): o elo antigo com p9 é fechado e o prazo é rearmado para p8. → Task 5.
3. Telemetria com lixo (`relayFailedLinks` não array, itens sem `parentId`, ids repetidos). → Task 1.
4. Todos os pais possíveis excluídos para um filho: o filho vai para o host em hop 1, nunca some do plano. → Task 2.
5. "Pronto" repetido a cada ciclo de telemetria: o host recebe `relay-path-ready` uma vez por par. → Task 4.

---

### Task 1: Servidor repassa `relayReadySharerIds` e `relayFailedLinks`

**Files:**
- Modify: `server/relay-protocol.mjs` (`summarizeTelemetry`, troca `relayFailedSharers` por dois helpers)
- Test: `server/relay-protocol.test.mjs`

**Interfaces:**
- Produces: telemetria resumida com `relayReadySharerIds?: string[]` e `relayFailedLinks?: { sharerId: string; parentId: string }[]` (omitidos quando vazios).

- [ ] **Step 1:** Substituir o teste 'telemetria repassa as lives cujo relay falhou para o espectador' por 'telemetria repassa os pares de relay que falharam' e adicionar 'telemetria repassa as lives cujo relay ficou pronto'. Asserções: entrada `relayFailedLinks: [{sharerId:'p1',parentId:'p2'}, {sharerId:'p1',parentId:'p2'}, {sharerId:'p1'}, 'x']` → `[{sharerId:'p1',parentId:'p2'}]`; 9 pares distintos → 8; `relayFailedLinks: 'x'` → campo ausente; `relayReadySharerIds: ['p1','p1',' ',3]` → `['p1']`.
- [ ] **Step 2:** `npm test --prefix server` → as duas falham.
- [ ] **Step 3:** Implementar `relayReadySharers(value)` (mesmas regras do antigo `relayFailedSharers`) e `relayFailedLinkPairs(value)` (array, cada item com `peerIdOrNull` em ambos, dedupe por `sharerId|parentId`, máx `RELAY_FAILED_MAX`). Remover `relayFailedSharerIds`.
- [ ] **Step 4:** `npm test --prefix server` → só as 2 falhas de voice-channels.
- [ ] **Step 5:** Commit `feat(relay): telemetria repassa relay pronto e pares que falharam`.

### Task 2: `compute_plan` evita pares excluídos

**Files:**
- Modify: `src-tauri/src/ai_router.rs`
- Test: mesmo arquivo, `mod tests`

**Interfaces:**
- Produces: `#[derive(Deserialize)] #[serde(rename_all = "camelCase")] pub struct ExcludedRelayLink { pub peer_id: String, pub parent_id: String }`; `compute_routing_plan(..., excluded_links: Option<Vec<ExcludedRelayLink>>)`; campo `excluded_links: HashSet<(String, String)>` no engine, aplicado em `compute_plan`.

- [ ] **Step 1:** Testes: `par_excluido_nao_vira_filho_daquele_pai` (qa_relay, 3 desktops a,b,c; excluir (c, primário) → hop de c tem outro pai ou o host, nunca o primário); `filho_sem_pai_permitido_fica_no_host` (excluir c de todos os pais candidatos → hop de c existe com `parent_id == host`, `hop == 1`).
- [ ] **Step 2:** `cargo test --lib --locked ai_router` → falham (não compila / asserções).
- [ ] **Step 3:** No filtro de `parent` dentro do loop `for peer_id in rest`, recusar `hop.peer_id` quando `(peer_id, hop.peer_id)` está excluído; quando nenhum pai serve, `place(..., &host_id, 1)` em vez de omitir. `compute_routing_plan` grava o conjunto antes de `compute_plan`.
- [ ] **Step 4:** `cargo test --lib --locked -- --skip three_viewers_drain` → tudo passa.
- [ ] **Step 5:** Commit `feat(relay): árvore evita pares que falharam`.

### Task 3: `planWithDirectFallback` por par

**Files:**
- Modify: `web/src/lib/relayPath.ts`, `web/src/lib/relayPath.test.ts`, `web/src/lib/types.ts`

**Interfaces:**
- Produces: `relayLinkId(peerId: string, parentId: string): string` (`"peer|parent"`); `planWithDirectFallback(plan, failedLinks: ReadonlySet<string>, hostId)` — reparenta só o hop cujo `relayLinkId(hop.peerId, hop.parentId)` está no conjunto. `PeerTelemetryReport` troca `relayFailedSharerIds` por `relayFailedLinks?: { sharerId: string; parentId: string }[]` e ganha `relayReadySharerIds?: string[]`.

- [ ] **Step 1:** Ajustar os 2 testes do passo 1 para o conjunto de pares e adicionar 'par que falhou com outro pai nao tira o espectador do relay atual' (falha `c|p9`, plano atual põe c sob p8 → plano igual, mesmo objeto).
- [ ] **Step 2:** `npm test --prefix web` → falham.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** `npm test --prefix web` → passa.
- [ ] **Step 5:** Commit `feat(relay): plano B por par filho/pai`.

### Task 4: Quem transmite usa os pares e repassa "pronto"

**Files:**
- Modify: `web/src/lib/webrtc.ts` (`relayAnnouncements`, `viewersWithFailedRelay` → `failedRelayLinks(): Set<string>`, `publishRoutingPlan`, tratamento de `peer-telemetry`)
- Test: `web/src/lib/relayPath.test.ts` para o helper puro abaixo

**Interfaces:**
- Consumes: Task 1 (campos), Task 2 (`excludedLinks` no invoke), Task 3 (`relayLinkId`, `planWithDirectFallback`).
- Produces: helper puro em `relayPath.ts`: `failedLinksForSharer(announcements: Iterable<[peerId, { relayFailedLinks: {sharerId,parentId}[] }]>, sharerId): Set<string>`.

- [ ] **Step 1:** Teste 'pares que falharam sao filtrados pela live de quem transmite' (dois espectadores, pares de duas lives → só os da live pedida, como `relayLinkId`).
- [ ] **Step 2:** Falha; **Step 3:** implementar o helper. Em `publishRoutingPlan`: `compute_routing_plan` recebe `excludedLinks: [...pares].map(→ {peerId, parentId})` e o resultado passa por `planWithDirectFallback(computed, pares, myPeerId)`. Em `peer-telemetry`, guardar `relayFailedLinks` e `relayReadySharerIds`; se o host nativo está transmitindo e `relayReadySharerIds` inclui `myPeerId`, chamar `push_native_signal` com `{type:'relay-path-ready', peerId}` **uma vez** por `peerId|pai atual no plano` (conjunto `relayReadyForwarded`, limpo em `peer-left`).
- [ ] **Step 4:** `npm test` + `npx tsc -b` em `web/`.
- [ ] **Step 5:** Commit `feat(relay): quem transmite repassa relay pronto ao host e exclui pares ruins`.

### Task 5: Espectador troca sem corte

**Files:**
- Modify: `web/src/lib/webrtc.ts` (`handleRelayPlan`, `handleOfferBody`/ontrack do elo com o pai, `failRelayPath`, `maybeAnnounceRelayPathReady`, `refreshRelayPlan`, `peer-left`)

**Interfaces:**
- Consumes: Task 3 (`relayLinkId`).
- Produces: estado `relayFailedLinks: Map<sharerId, Set<parentId>>` (substitui `relayFailedSharers`), `relayReadySharers: Set<string>`; telemetria envia `relayFailedLinks` e `relayReadySharerIds`.

Regras (o "como"):
- Ramo `behindRelayHop && !relayBypassed` (bypass = pai atual está na lista de falhas desta live): **não** fecha `receiver:sharerId`; marca `pendingRelaySwitch: Map<sharerId, parentId>`; fecha elo com pai anterior se o pai mudou; arma o prazo. `awaitingRelayParentOffer` só é usado quando não há direto saudável.
- Ontrack do elo `receiver:parentId` com troca pendente: **não** chama `onStream`. Quando `relayPathDelivering(sharerId, parentId)` (checar no ontrack e no `unmute` do track), emitir `onStream({peerId: sharerId, stream do pai})` (liberar `notifiedPeers` para isso), fechar `receiver:sharerId`, apagar a pendência, limpar o prazo, adicionar a `relayReadySharers` e chamar `refreshRelayPlan`. O `push_native_signal` local de `maybeAnnounceRelayPathReady` sai (a Task 4 faz o caminho real).
- `failRelayPath`: fecha só o elo do pai; se o direto ainda está `connected`, nada mais (sem pedir offer); senão, `requestDirectUntilHealthy` como hoje. Registra o par.
- `peer-left` do pai depois da troca: tratar como falha do par (`failRelayPath`).
- Nos logs: `[WebRTC] relay de X via Y entregando: trocando sem corte` e o de falha atual.

- [ ] **Step 1:** `npx tsc -b` limpo e `npm test` + `npm run build` em `web/` (sem teste unitário: lógica presa a `RTCPeerConnection`; a prova é a Task 6).
- [ ] **Step 2:** Commit `feat(relay): espectador troca direto→relay só quando o relay entrega`.

### Task 6: Provas no relay-bot e verificação final

**Files:**
- Modify: `scripts/viewer-bot/relay-bot.mjs`

- [ ] **Step 1:** Cenário normal: falhar se `reports/rust-host.log` não tiver `motivo=relay-tree-ready` (mensagem `relay pronto não chegou ao host`).
- [ ] **Step 2:** Cenário `RELAY_BOT_BLACKHOLE=1`: amostrar `totalVideoFrames` de p2/p3 a cada 1 s desde antes da convergência por 40 s; falhar se houver janela de 3 s sem quadro novo (`plano B: pX ficou Ns sem quadros`). Falhar se o log de falha do mesmo par aparecer mais de uma vez no console do filho (par não foi excluído).
- [ ] **Step 3:** Build QA: `VITE_SIGNALING_URL=ws://127.0.0.1:3001 npm run tauri:build`; rodar os dois cenários → ambos `Fase 3b validada`.
- [ ] **Step 4:** Rodar todas as suítes do Global Constraints; recompilar o exe padrão (`npm run tauri:build`) e conferir que `web/dist` não contém `127.0.0.1:3001`.
- [ ] **Step 5:** Commit `test(relay): relay-bot prova troca sem corte e relay pronto no host`. Sem push nem release sem pedir.
