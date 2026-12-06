---
name: telinha-audit
description: Audita e padroniza componentes visuais, sliders de volume, botões, cores e espaçamentos do Telinha do Botecão contra a Seção 8 do DESIGN.md.
---

# Auditoria e Padronização de UI — Telinha do Botecão

Sempre que for solicitado a revisar, auditar ou padronizar componentes e espaçamentos em `web/src/`, execute obrigatoriamente este fluxo em 3 fases:

## Fase 1: Varredura Global (Sem editar ainda)
1. Leia a **Seção 8 ("Refinamento da UI atual")** do `DESIGN.md` na raiz e inspecione os componentes canônicos existentes em `web/src/components/ui/` (ex.: `Button`, `IconButton`, `Icon`, `ScrollRail`, `HoverHint`).
2. Faça uma busca global (`grep`) em `web/src/` para localizar todas as ocorrências do padrão alvo (ex.: todos os controles de volume / `<input type="range">`, modais, cabeçalhos de painel, cards, ou classes de espaçamento fora dos múltiplos de 4px).
3. Gere um relatório curto listando:
   - **O padrão canônico** (como deve ser, baseado no `DESIGN.md` e nos componentes de `ui/`).
   - **Cada arquivo divergente** encontrado e exatamente o que está fora do padrão (ex.: slider sem borda no thumb, sem porcentagem, espaçamento `gap-2.5`/`p-3.5`, hex hardcoded, `transition-all`).

## Fase 2: Unificação em `web/src/components/ui/`
1. Se o elemento repetido ainda não tiver um componente único em `web/src/components/ui/` (como um `VolumeSlider` padronizado com thumb com borda escura, trilha translúcida e rótulo de `%` opcional), extraia-o para `ui/` usando os tokens do `tailwind.config.js` e `index.css`.
2. Substitua todas as implementações manuais/duplicadas pelo componente único de `ui/`, garantindo que as props preservem o comportamento específico de cada tela (ex.: volume individual de stream vs volume geral do player).

## Fase 3: Verificação e QA
1. Rode uma nova busca global para garantir que nenhuma variação antiga restou em `web/src/`.
2. Execute `npm test` e `npm run build` dentro de `web/` para confirmar que nada quebrou (@QA).
