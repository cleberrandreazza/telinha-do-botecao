/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  darkMode: 'class',
  theme: {
    extend: {
      fontFamily: {
        sans: ['"Plus Jakarta Sans"', 'system-ui', 'sans-serif'],
        body: ['Geist', 'system-ui', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'monospace'],
        'headline-sm': ['"Plus Jakarta Sans"'],
        'headline-md': ['"Plus Jakarta Sans"'],
        'headline-lg': ['"Plus Jakarta Sans"'],
        'label-md': ['Geist'],
        'label-lg': ['Geist'],
        'label-mono': ['Geist'],
        'body-sm': ['Geist'],
        'body-md': ['Geist'],
        'body-lg': ['Geist'],
      },
      colors: {
        // Cores lidas de variáveis CSS (index.css, :root) para o app trocar de tema em tempo real.
        // O valor é "R G B"; o `<alpha-value>` mantém bg-primary/10 e afins funcionando.
        'overlay': 'rgb(var(--c-overlay) / <alpha-value>)', // véu de hover: branco no escuro, preto no claro
        // MD3 Surface hierarchy
        'surface': 'rgb(var(--c-surface) / <alpha-value>)',
        'surface-dim': 'rgb(var(--c-surface-dim) / <alpha-value>)',
        'surface-bright': 'rgb(var(--c-surface-bright) / <alpha-value>)',
        'surface-tint': 'rgb(var(--c-surface-tint) / <alpha-value>)',
        'surface-variant': 'rgb(var(--c-surface-variant) / <alpha-value>)',
        'surface-container-lowest': 'rgb(var(--c-surface-container-lowest) / <alpha-value>)',
        'surface-container-low': 'rgb(var(--c-surface-container-low) / <alpha-value>)',
        'surface-container': 'rgb(var(--c-surface-container) / <alpha-value>)',
        'surface-container-high': 'rgb(var(--c-surface-container-high) / <alpha-value>)',
        'surface-container-highest': 'rgb(var(--c-surface-container-highest) / <alpha-value>)',
        'background': 'rgb(var(--c-background) / <alpha-value>)',

        // MD3 Primary
        'primary': 'rgb(var(--c-primary) / <alpha-value>)',
        'primary-container': 'rgb(var(--c-primary-container) / <alpha-value>)',
        'primary-fixed': 'rgb(var(--c-primary-fixed) / <alpha-value>)',
        'primary-fixed-dim': 'rgb(var(--c-primary-fixed-dim) / <alpha-value>)',
        'on-primary': 'rgb(var(--c-on-primary) / <alpha-value>)',
        'on-primary-container': 'rgb(var(--c-on-primary-container) / <alpha-value>)',
        'on-primary-fixed': 'rgb(var(--c-on-primary-fixed) / <alpha-value>)',
        'on-primary-fixed-variant': 'rgb(var(--c-on-primary-fixed-variant) / <alpha-value>)',
        'inverse-primary': 'rgb(var(--c-inverse-primary) / <alpha-value>)',

        // MD3 Secondary
        'secondary': 'rgb(var(--c-secondary) / <alpha-value>)',
        'secondary-container': 'rgb(var(--c-secondary-container) / <alpha-value>)',
        'secondary-fixed': 'rgb(var(--c-secondary-fixed) / <alpha-value>)',
        'secondary-fixed-dim': 'rgb(var(--c-secondary-fixed-dim) / <alpha-value>)',
        'on-secondary': 'rgb(var(--c-on-secondary) / <alpha-value>)',
        'on-secondary-container': 'rgb(var(--c-on-secondary-container) / <alpha-value>)',
        'on-secondary-fixed': 'rgb(var(--c-on-secondary-fixed) / <alpha-value>)',
        'on-secondary-fixed-variant': 'rgb(var(--c-on-secondary-fixed-variant) / <alpha-value>)',

        // MD3 Tertiary
        'tertiary': 'rgb(var(--c-tertiary) / <alpha-value>)',
        'tertiary-container': 'rgb(var(--c-tertiary-container) / <alpha-value>)',
        'tertiary-fixed': 'rgb(var(--c-tertiary-fixed) / <alpha-value>)',
        'tertiary-fixed-dim': 'rgb(var(--c-tertiary-fixed-dim) / <alpha-value>)',
        'on-tertiary': 'rgb(var(--c-on-tertiary) / <alpha-value>)',
        'on-tertiary-container': 'rgb(var(--c-on-tertiary-container) / <alpha-value>)',
        'on-tertiary-fixed': 'rgb(var(--c-on-tertiary-fixed) / <alpha-value>)',
        'on-tertiary-fixed-variant': 'rgb(var(--c-on-tertiary-fixed-variant) / <alpha-value>)',

        // MD3 Error
        'error': '#ffb4ab',
        'error-container': '#93000a',
        'on-error': '#690005',
        'on-error-container': '#ffdad6',

        // MD3 Neutral / On-surface
        'on-surface': 'rgb(var(--c-on-surface) / <alpha-value>)',
        'on-surface-variant': 'rgb(var(--c-on-surface-variant) / <alpha-value>)',
        'on-background': 'rgb(var(--c-on-background) / <alpha-value>)',
        'inverse-surface': 'rgb(var(--c-inverse-surface) / <alpha-value>)',
        'inverse-on-surface': 'rgb(var(--c-inverse-on-surface) / <alpha-value>)',
        'outline': 'rgb(var(--c-outline) / <alpha-value>)',
        'outline-variant': 'rgb(var(--c-outline-variant) / <alpha-value>)',

        // ── Papéis (use estes nos componentes) ──
        'line': 'rgb(var(--c-line) / <alpha-value>)',          // borda padrão de painel, cartão e campo
        'line-soft': 'rgb(var(--c-line-soft) / <alpha-value>)',     // divisória entre linhas/seções
        'line-strong': 'rgb(var(--c-line-strong) / <alpha-value>)',   // borda no hover
        'subtle': 'rgb(var(--c-subtle) / <alpha-value>)',        // texto de apoio legível (7:1 no fundo escuro)
        'placeholder': 'rgb(var(--c-placeholder) / <alpha-value>)',   // só placeholder
        'primary-container-hover': 'rgb(var(--c-primary-container-hover) / <alpha-value>)', // hover do botão principal (texto escuro)
        'live': '#e11d48',          // AO VIVO (texto branco 4,7:1)

        // Legacy Home screen surface tokens
        'surface-base': 'rgb(var(--c-surface-base) / <alpha-value>)',
        'surface-lowest': 'rgb(var(--c-surface-lowest) / <alpha-value>)',
        'surface-card': 'rgb(var(--c-surface-card) / <alpha-value>)',
        'surface-card-hover': 'rgb(var(--c-surface-card-hover) / <alpha-value>)',
        'surface-input': 'rgb(var(--c-surface-input) / <alpha-value>)',
        'surface-border': 'rgb(var(--c-surface-border) / <alpha-value>)',

        // Legacy compat (for Home screen)
        'brand': {
          emerald: '#10b981',
          'emerald-hover': '#059669',
          'emerald-dark': '#064e3b',
          amber: '#f59e0b',
          'amber-hover': '#d97706',
        },
      },
      spacing: {
        'space-xs': '0.25rem',
        'space-sm': '0.5rem',
        'space-md': '0.75rem',
        'space-lg': '1rem',
        'space-xl': '1.5rem',
        'gutter': '0.75rem',
        'margin': '1rem',
        // Altura fixa dos cabeçalhos de painel (lista, chat, modais): linhas alinhadas.
        'panel-head': '3.5rem',
      },
      /* ── Tipografia: 8 tamanhos com nome (substituem text-[Npx]) ── */
      fontSize: {
        micro: ['10px', '14px'],    // selos, contadores
        caption: ['11px', '14px'],  // legendas, rótulos em caixa alta, horários
        label: ['12px', '16px'],    // rótulos de controle, botões pequenos
        body: ['13px', '18px'],     // texto padrão
        callout: ['15px', '20px'],  // mensagens do chat, campos grandes
        title: ['17px', '22px'],    // título de painel/estado
        'title-lg': ['22px', '28px'],
        hero: ['32px', '38px'],     // título da Home
      },
      /* ── Duas sombras: só para o que flutua ── */
      boxShadow: {
        float: '0 8px 24px -6px rgba(0, 0, 0, 0.55), 0 0 0 1px rgba(255, 255, 255, 0.04)',
        modal: '0 24px 60px -12px rgba(0, 0, 0, 0.7), 0 0 0 1px rgba(255, 255, 255, 0.05)',
        // Aliases antigos apontam para as duas sombras do sistema.
        glow: '0 8px 24px -6px rgba(0, 0, 0, 0.55), 0 0 0 1px rgba(255, 255, 255, 0.04)',
        'card-glow': '0 24px 60px -12px rgba(0, 0, 0, 0.7), 0 0 0 1px rgba(255, 255, 255, 0.05)',
        pill: '0 8px 24px -6px rgba(0, 0, 0, 0.55), 0 0 0 1px rgba(255, 255, 255, 0.04)',
      },
      /* ── Movimento: três durações e uma curva ── */
      transitionDuration: {
        DEFAULT: '120ms', // toda transição sem duração explícita
        quick: '120ms',   // hover, press
        fast: '200ms',    // fechar, sumir
        medium: '320ms',  // abrir painel/modal
      },
      transitionTimingFunction: {
        DEFAULT: 'cubic-bezier(0.2, 0.8, 0.2, 1)',
        out: 'cubic-bezier(0.2, 0.8, 0.2, 1)',
        in: 'cubic-bezier(0.4, 0, 1, 1)',
      },
      keyframes: {
        'fade-in': { from: { opacity: '0' }, to: { opacity: '1' } },
        'pop-in': {
          '0%': { opacity: '0', transform: 'scale(0.94) translateY(14px)' },
          '60%': { opacity: '1' },
          '100%': { opacity: '1', transform: 'none' },
        },
        'pop-out': { from: { opacity: '1', transform: 'none' }, to: { opacity: '0', transform: 'scale(0.96) translateY(8px)' } },
        'fade-out': { from: { opacity: '1' }, to: { opacity: '0' } },
        'rise-in': { from: { opacity: '0', transform: 'translateY(8px)' }, to: { opacity: '1', transform: 'none' } },
        'select-pop': { '0%': { transform: 'scale(0.96)' }, '55%': { transform: 'scale(1.025)' }, '100%': { transform: 'scale(1)' } },
        'slide-in-right': { from: { opacity: '0', transform: 'translateX(16px)' }, to: { opacity: '1', transform: 'none' } },
        // Zoom lento do fundo em destaque (efeito Ken Burns). Só transform: barato para a GPU.
        'slow-zoom': { from: { transform: 'scale(1)' }, to: { transform: 'scale(1.08)' } },
      },
      animation: {
        'fade-in': 'fade-in 200ms cubic-bezier(0.2, 0.8, 0.2, 1) both',
        'pop-in': 'pop-in 380ms cubic-bezier(0.16, 1, 0.3, 1) both',
        'pop-out': 'pop-out 180ms cubic-bezier(0.4, 0, 1, 1) both',
        'fade-out': 'fade-out 180ms cubic-bezier(0.4, 0, 1, 1) both',
        'rise-in': 'rise-in 280ms cubic-bezier(0.16, 1, 0.3, 1) both',
        'select-pop': 'select-pop 260ms cubic-bezier(0.34, 1.56, 0.64, 1) both',
        'slide-in-right': 'slide-in-right 320ms cubic-bezier(0.2, 0.8, 0.2, 1) both',
        'slow-zoom': 'slow-zoom 40s ease-in-out infinite alternate',
      },
    },
  },
  plugins: [],
}
