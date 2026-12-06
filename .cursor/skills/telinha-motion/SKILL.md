---
name: telinha-motion
description: Padrões prontos de animação Motion (React 18 + Tailwind + Tauri) seguindo a Seção 8 do DESIGN.md do Telinha do Botecão.
---

# Padrões de Animação — Telinha do Botecão

Use os padrões abaixo ao implementar animações em `web/src/`. Sempre utilize `m` (com `<LazyMotion features={domAnimation}>`) importado de `"motion/react"`.

## 1. Transição Direcional de Telas (280ms)
Para navegação entre Palco → Lives → Assistir, Watch Party e abertura de detalhes do catálogo (avançar entra pela direita, voltar pela esquerda):

```tsx
import { m, AnimatePresence } from "motion/react";

const EASE_TELINHA = [0.2, 0, 0, 1] as const;

export function ScreenTransition({
  screenKey,
  direction = 1, // 1 = avançar (direita -> esquerda), -1 = voltar (esquerda -> direita)
  children,
}: {
  screenKey: string;
  direction?: 1 | -1;
  children: React.ReactNode;
}) {
  return (
    <AnimatePresence mode="wait" initial={false}>
      <m.div
        key={screenKey}
        initial={{ opacity: 0, x: direction * 16 }}
        animate={{ opacity: 1, x: 0 }}
        exit={{ opacity: 0, x: direction * -16 }}
        transition={{ duration: 0.28, ease: EASE_TELINHA }}
        className="h-full w-full"
      >
        {children}
      </m.div>
    </AnimatePresence>
  );
}
```

## 2. Modais e Diálogos (Fade + Escala)
Para confirmações de sessão, fila da sala e configurações:

```tsx
<m.div
  initial={{ opacity: 0, scale: 0.96 }}
  animate={{ opacity: 1, scale: 1 }}
  exit={{ opacity: 0, scale: 0.96 }}
  transition={{ duration: 0.2, ease: [0.2, 0, 0, 1] }}
>
  {children}
</m.div>
```

## 3. Painel Lateral Deslizante (Fontes / Chat / Gaveta)
Para painéis que abrem sobre o palco sem reenquadrar o vídeo:

```tsx
<m.aside
  initial={{ opacity: 0, x: 24 }} // use -24 para gaveta à esquerda
  animate={{ opacity: 1, x: 0 }}
  exit={{ opacity: 0, x: 24 }}
  transition={{ duration: 0.24, ease: [0.2, 0, 0, 1] }}
>
  {children}
</m.aside>
```

## 4. Cascata do Carrossel de Destaque (Filmes)
Para entrada sequencial de logo, metadados, sinopse e botão "Ver detalhes" (mantém movimento ativo mesmo com `reducedMotion`):

```tsx
const heroContainer = {
  hidden: { opacity: 0 },
  visible: {
    opacity: 1,
    transition: { staggerChildren: 0.08, delayChildren: 0.1 },
  },
};

const heroItem = {
  hidden: { opacity: 0, y: 12 },
  visible: {
    opacity: 1,
    y: 0,
    transition: { duration: 0.45, ease: [0.2, 0, 0, 1] },
  },
};
```
