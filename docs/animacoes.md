# Regras de animação (Framer Motion)

- Stack: Vite + React + TypeScript + Tailwind CSS.
- Use estritamente `framer-motion` (nunca misture com `motion/react` nem CSS `@keyframes` manuais).
- NUNCA anime `width: "auto"` ou `height: "auto"` diretamente; use medição explícita em pixels (`ResizeObserver`) ou `layout`.
- NUNCA reescreva variantes, springs ou delays existentes a menos que o usuário peça explicitamente para alterar a física da animação.
- Ao editar componentes animados, faça apenas diffs pontuais nas linhas solicitadas. Preserve o restante do arquivo intacto.
- Sempre adicione `initial={false}` em elementos internos controlados por estado para evitar bugs na montagem inicial.
- Telas da janela `main` abertas pelo Pet usam `PetWindowTransition` como única camada de animação (ver `janelas-desktop.md`).
