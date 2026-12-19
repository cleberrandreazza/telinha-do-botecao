import React from 'react';
import ReactDOM from 'react-dom/client';
import { LazyMotion, MotionConfig, domAnimation } from 'motion/react';
import App from './App';
import PetOverlay from './components/PetOverlay';
import PetToolWindow from './components/PetToolWindow';
import { installExternalLinkOpener } from './lib/externalUrl';
import { isTauriDesktop } from './lib/utils';
import './index.css';
import { applyStoredTheme, loadThemePreference, watchSystemTheme } from './lib/theme';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { invoke } from '@tauri-apps/api/core';

type EditableField = HTMLInputElement | HTMLTextAreaElement | HTMLElement;
const currentWindowLabel = isTauriDesktop() ? getCurrentWindow().label : '';
const petWindow = currentWindowLabel === 'pet';
const petTool = currentWindowLabel === 'pet-tool-preview'
  ? 'preview'
  : currentWindowLabel === 'pet-tool-diagnostics' ? 'diagnostics' : null;
if (petWindow) document.documentElement.classList.add('pet-overlay-window');

/** Campo em que copiar e colar fazem sentido. O menu nativo do WebView não abre. */
function editableField(target: EventTarget | null): EditableField | null {
  let node: Node | null = target instanceof Node ? target : null;
  while (node) {
    if (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) {
      if (node.disabled || node.readOnly) return null;
      return node;
    }
    if (node instanceof HTMLElement && node.isContentEditable) return node;
    node = node.parentElement;
  }
  return null;
}

function fieldHasSelection(field: EditableField): boolean {
  if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
    const start = field.selectionStart ?? 0;
    const end = field.selectionEnd ?? 0;
    return start !== end;
  }
  const selection = window.getSelection();
  return Boolean(selection && !selection.isCollapsed && selection.toString().length > 0);
}

let editMenu: HTMLDivElement | null = null;

function closeEditMenu() {
  editMenu?.remove();
  editMenu = null;
}

function runEditCommand(command: 'cut' | 'copy' | 'paste' | 'selectAll') {
  document.execCommand(command);
  closeEditMenu();
}

/** Recortar, copiar, colar e selecionar. Sem Inspecionar nem More tools. */
function openEditMenu(x: number, y: number, field: EditableField) {
  closeEditMenu();
  const selected = fieldHasSelection(field);
  const menu = document.createElement('div');
  menu.setAttribute('role', 'menu');
  menu.className = 'fixed z-[80] min-w-[11rem] rounded-xl border border-line bg-surface/95 p-1 text-body text-on-surface shadow-modal backdrop-blur-xl';
  const items: Array<{ label: string; command: 'cut' | 'copy' | 'paste' | 'selectAll'; enabled: boolean }> = [
    { label: 'Recortar', command: 'cut', enabled: selected },
    { label: 'Copiar', command: 'copy', enabled: selected },
    { label: 'Colar', command: 'paste', enabled: true },
    { label: 'Selecionar tudo', command: 'selectAll', enabled: true },
  ];
  for (const item of items) {
    const button = document.createElement('button');
    button.type = 'button';
    button.role = 'menuitem';
    button.textContent = item.label;
    button.disabled = !item.enabled;
    button.className = 'flex w-full items-center rounded-lg px-3 py-2 text-left hover:bg-overlay/10 disabled:cursor-default disabled:text-overlay/35 disabled:hover:bg-transparent';
    button.addEventListener('mousedown', (event) => event.preventDefault());
    button.addEventListener('click', () => runEditCommand(item.command));
    menu.appendChild(button);
  }
  document.body.appendChild(menu);
  const rect = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - rect.width - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - rect.height - 8))}px`;
  editMenu = menu;
}

if (isTauriDesktop()) {
  installExternalLinkOpener();
  document.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    const field = editableField(event.target);
    if (!field) {
      closeEditMenu();
      return;
    }
    openEditMenu(event.clientX, event.clientY, field);
  }, true);
  document.addEventListener('pointerdown', (event) => {
    if (editMenu && !editMenu.contains(event.target as Node)) closeEditMenu();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeEditMenu();
  });
  window.addEventListener('blur', closeEditMenu);
  window.addEventListener('scroll', closeEditMenu, true);
}

applyStoredTheme();
watchSystemTheme(() => loadThemePreference());

function renderApp() {
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <LazyMotion features={domAnimation}>
        {/* O carrossel de destaque continua em CSS (.hero-anim), também com menos movimento. */}
        <MotionConfig reducedMotion="never">
          {petTool
            ? <PetToolWindow tool={petTool} />
            : petWindow
            ? <PetOverlay />
            : <App />}
        </MotionConfig>
      </LazyMotion>
    </React.StrictMode>,
  );
}

// QA no desktop: com TELINHA_MOCK no ambiente, a janela principal abre a sala mock (?mock).
if (currentWindowLabel === 'main' && !new URLSearchParams(window.location.search).has('mock')) {
  void invoke<string | null>('desktop_mock_mode')
    .then((query) => {
      if (query) window.location.replace(`${window.location.pathname}?${query}`);
      else renderApp();
    })
    .catch(() => renderApp());
} else {
  renderApp();
}
