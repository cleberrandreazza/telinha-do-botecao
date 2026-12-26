import type { MouseEvent } from 'react';
import { DiscordIcon, GithubIcon, XIcon } from './BrandIcons';

export const GITHUB_URL = 'https://github.com/cleberrandreazza/telinha-do-botecao';
export const X_URL = 'https://x.com/mynameiscleber';

interface HomeTopLinksProps {
  /** Null enquanto o servidor não confirmou a contagem. */
  onlineNow: { total: number; web: number; desktop: number } | null;
  onDiscordJump: (e: MouseEvent<HTMLAnchorElement>) => void;
}

/** Logos do GitHub e do X, sem texto. */
export function BrandLinks({ className = '' }: { className?: string }) {
  return (
    <nav className={`flex gap-1 ${className}`}>
      <a
        href={GITHUB_URL}
        target="_blank"
        rel="noopener noreferrer"
        aria-label="GitHub"
        title="GitHub"
        className="grid h-11 w-11 place-items-center rounded-xl hover:bg-overlay/10 hover:text-on-surface"
      >
        <GithubIcon className="h-[22px] w-[22px]" />
      </a>
      <a
        href={X_URL}
        target="_blank"
        rel="noopener noreferrer"
        aria-label="X (@mynameiscleber)"
        title="X"
        className="grid h-11 w-11 place-items-center rounded-xl hover:bg-overlay/10 hover:text-on-surface"
      >
        <XIcon className="h-[22px] w-[22px]" />
      </a>
    </nav>
  );
}

/** Barra do topo do site: quem está online à esquerda; atalho do Discord, GitHub e X à direita. */
export default function HomeTopLinks({ onlineNow, onDiscordJump }: HomeTopLinksProps) {
  return (
    <div className="mx-auto flex w-full max-w-[1240px] items-center gap-1 px-5 pl-8 pt-4 text-on-surface-variant max-[760px]:px-2 max-[760px]:pt-2 max-[760px]:pl-4">
      <p className="mr-auto flex items-center gap-2 whitespace-nowrap text-[15px] font-medium max-[760px]:text-sm">
        {onlineNow ? (
          <>
            <span aria-hidden="true" className="h-2 w-2 rounded-full bg-primary" />
            <span>{onlineNow.total} online<span className="max-[760px]:hidden"> agora</span></span>
          </>
        ) : 'Conectando...'}
      </p>
      <a
        href="#discord"
        onClick={onDiscordJump}
        aria-label="Usar com o Discord"
        className="flex h-11 items-center gap-2.5 rounded-xl px-3.5 text-[15px] font-semibold hover:bg-overlay/10 hover:text-on-surface"
      >
        <DiscordIcon className="h-5 w-5" />
        <span><span className="max-[760px]:hidden">Usar com o </span>Discord</span>
      </a>
      <BrandLinks />
    </div>
  );
}
