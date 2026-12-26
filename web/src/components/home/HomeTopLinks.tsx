import type { MouseEvent } from 'react';
import { DiscordIcon, GithubIcon, XIcon } from './BrandIcons';

export const GITHUB_URL = 'https://github.com/cleberrandreazza/telinha-do-botecao';
export const X_URL = 'https://x.com/mynameiscleber';

interface HomeTopLinksProps {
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

/** Barra do topo do site: atalho do Discord, GitHub e X, alinhados à direita. */
export default function HomeTopLinks({ onDiscordJump }: HomeTopLinksProps) {
  return (
    <div className="mx-auto flex w-full max-w-[1240px] items-center justify-end gap-1 px-5 pl-8 pt-4 text-on-surface-variant max-[760px]:px-2 max-[760px]:pt-2 max-[760px]:pl-2">
      <a
        href="#discord"
        onClick={onDiscordJump}
        aria-label="Usar com o Discord"
        className="flex h-11 items-center gap-2.5 rounded-xl px-3.5 text-[15px] font-semibold hover:bg-overlay/10 hover:text-on-surface"
      >
        <DiscordIcon className="h-5 w-5" />
        <span>Usar com o Discord</span>
      </a>
      <BrandLinks />
    </div>
  );
}
