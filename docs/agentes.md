# Trabalho com agentes

Como o orquestrador divide o trabalho entre os subagentes. O guia técnico do projeto fica no `AGENTS.md`.

## Papéis

- **Claude Opus 5.6 (`medium`):** orquestrador. Decide arquitetura, escopo, quem faz e o aceite. Investiga o que está em aberto. Corrige direto só achados pequenos, ou quando as 3 tentativas da tarefa acabaram.
- **Claude Haiku 5.5 (`low`):** escreve código com contrato pronto e lê código delicado: rede, concorrência, memória nativa/FFI e dados do usuário.
- **DeepSeek gratuito (OpenCode ou `pi`):** escreve código em tarefas curtas, com poucos arquivos. Roda na nuvem: não enviar senhas, chaves nem dados pessoais.
- **PI (Qwen local):** comandos, buscas, contexto, testes leves, leitura de mudanças simples, commits e correções com a causa já explicada. Tarefas de segurança também vão para ele.
- **Subagente não chama subagente**, a não ser que a tarefa peça.

## Delegação

- Usar `delegate_task`, com título `Modelo: tarefa`, para cada subagente aparecer como conversa própria no T3 Code.
- Só o orquestrador roda em `medium`. Os outros rodam em `low`, passado de forma explícita:

| Agente | `driverKind` | Modelo | Opção |
|---|---|---|---|
| Haiku | `claudeAgent` | `claude-haiku-5-5` | `effort: low` |
| DeepSeek (OpenCode) | `opencode` | `opencode/deepseek-v4.1-flash-free` | nenhuma |
| DeepSeek (`pi`) | `pi` | `orcarouter/deepseek/deepseek-v4.1-flash-1214-free` | nenhuma |
| Qwen local | `pi` | `overspan/qwen4-35b-iq2` | `thinking: low` |

- Modelos gratuitos mudam e têm cota. Se um acabar, passar para outro, sem repetir a chamada em laço. Modelo pago novo, só com autorização do usuário.
- **Prazo na nuvem:** sem começar em 90 s, ou mais de 5 min em tarefa curta, cancelar e trocar. Só o modelo local tem folga.
- **Todo pedido traz:** causa ou contrato já definidos, arquivos permitidos, critérios de aceite, comandos exatos, limite de linhas na resposta e a regra de limpeza.
- **Ao PI:** uma etapa por pedido, no máximo 3 ou 4 arquivos. Incluir "após 3 sondas sem avanço, pare e relate".
- Não editar uma pasta enquanto outro agente trabalha nela ou um build roda nela.

## Revisão

- Quem escreveu não revisa.
- Toda entrega passa pelos testes, pelo build e pelos critérios de aceite.
- O revisor não corrige. Ele devolve veredito, evidência (`arquivo:linha` ou saída literal) e o que não foi verificado. Item sem evidência conta como não verificado.
- **Segurança:** pedir só a proteção e testes com arquivos comuns. Não descrever nem montar arquivos de ataque. Se um filtro barrar o pedido, não insistir.

## Falhas

- Sem causa encontrada, não há correção: reproduzir antes de mexer.
- No máximo 3 tentativas por tarefa, somando todos os agentes. Depois disso, o orquestrador assume.
- Antes de investigar um relato de teste, conferir qual versão do app está aberta: ele fica na bandeja e só abre uma instância.

## Código

- Uma tarefa pequena por vez, sem refatorar fora do escopo.
- Arquivos novos com uma responsabilidade e até cerca de 250 linhas (máximo de 350). Nos arquivos grandes que já existem, pôr a lógica nova em arquivo próprio e só ligar.
- Em Rust, mudar o mínimo e reaproveitar o que existe.
- Otimização só entra com medição antes e depois.

## Limpeza

- Apagar o que a tarefa criou e não é entrega: vídeos, capturas, logs, executáveis e temporários.
- Compilar com `CARGO_INCREMENTAL=0`. Rodar `cargo clean` ao fim de uma leva, se ninguém estiver usando a pasta.
- Não apagar arquivos de outro agente nem do usuário.

## Projects

- Todo card de issue trabalhado fica no GitHub Projects 1 (`cleberrandreazza/projects/1`). O card acompanha a tarefa, não só a entrega.
- Colunas: ao começar a trabalhar, mover para `Fazendo`; ao abrir o PR (pronto para o usuário testar), mover para `Em testes`; ao juntar na release e aguardar publicação, `Aguardando publicação`; depois de lançado, `Publicado`; se a tarefa for descartada, `Não vou fazer`.
- Se a issue ainda não estiver no projeto, adicionar antes (`gh project item-add 1 --owner cleberrandreazza --url <url-da-issue>`).
- Editar o Status do item existente (não criar item duplicado):
  `gh project item-edit --id <item-id> --field-id PVTSSF_lAHOAZUP884BxXqIzhvP_2c --project-id PVT_kwHOAZUP884BxXqI --single-select-option-id <id-da-coluna>`
  IDs: `Fazendo` 47fc9ee4 · `Em testes` 2cca27d6 · `Aguardando publicação` 9b75740c · `Publicado` 98236657 · `Não vou fazer` 11d980cd · `Vou fazer` 5b02fe31.
- Conferir com `gh project item-list 1 --owner cleberrandreazza --format json` antes de encerrar. Se o `gh` não tiver permissão, avisar na entrega que o card não foi movido.

## Entrega

- Trabalho em branch própria e PR, com base na branch `release/vX.Y.Z` aberta. Só correção urgente do site ou do servidor vai direto para a `main`. Listar os arquivos no commit, sem `git add .`.
- Nunca abrir PR com base numa release em publicação: antes de abrir ou trocar a base de um PR, conferir se a `release/vX.Y.Z` é a próxima versão ainda aberta — não a que já foi mergeada na `main`, nem a que está com o workflow `Release desktop` rodando ou a tag `vX.Y.Z` já criada. Se a release já entrou em publicação, aguardar a `release/vX.Y.(Z+1)` criada sozinha ao fim dela (ou criá-la a partir da `main` atualizada) e usar essa como base.
- Juntar na `main` e lançar versão só depois de o usuário testar e aprovar. `push --force`, reescrever histórico enviado e apagar branches exigem pedido dele.
- Mudança no app: gerar um exe de teste com as mesmas variáveis do `release-desktop.yml` (`VITE_RELAY_TREE=1` e `TELINHA_TRADUTOR_SHA256`). Sem o hash, a legenda traduzida não funciona.
- Testes contra o servidor oficial exigem autorização. Usar o servidor local ou o `?mock`.
- Informar o que mudou, os testes com o resultado real e o que não foi verificado.
