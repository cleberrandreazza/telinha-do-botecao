import React from 'react';
import ReactDOM from 'react-dom/client';
import { LazyMotion, MotionConfig, domAnimation } from 'motion/react';
import PetToolWindow from './components/PetToolWindow';
import { listen } from '@tauri-apps/api/event';
import { applyStoredTheme, applyTheme, type ThemeId } from './lib/theme';
import './index.css';

applyStoredTheme();
void listen<{ id: ThemeId; animate?: boolean }>('telinha-theme-changed', ({ payload }) => {
  applyTheme(payload.id, { animate: payload.animate !== false });
}).catch(() => {});

const tool = document.querySelector<HTMLMetaElement>('meta[name="telinha-pet-tool"]')?.content;
if (tool !== 'preview' && tool !== 'diagnostics') {
  throw new Error(`Ferramenta do Pet desconhecida: ${tool ?? '(ausente)'}`);
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <LazyMotion features={domAnimation}>
      <MotionConfig reducedMotion="never">
        <PetToolWindow tool={tool} />
      </MotionConfig>
    </LazyMotion>
  </React.StrictMode>,
);
