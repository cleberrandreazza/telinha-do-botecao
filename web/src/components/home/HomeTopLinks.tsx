import type { MouseEvent } from 'react';
import { DiscordIcon, GithubIcon, XIcon } from './BrandIcons';

export const GITHUB_URL = 'https://github.com/cleberrandreazza/telinha-do-botecao';
export const X_URL = 'https://x.com/mynameiscleber';

interface HomeTopLinksProps {
  /** Só no site: o atalho para a seção do Discord. No app desktop fica só GitHub e X. */
  showDiscordJump: boolean;
  onDiscordJump?: (e: MouseEvent<HTMLAnchorElement>) => void;
}

/** Barra do topo: atalho do Discord (site), GitHub e X, alinhados à direita. */
export default function HomeTopLinks({ showDiscordJump, onDiscordJump }: HomeTopLinksProps) {
  return (
    <div className="mx-auto flex w-full max-w-[1240px] items-center justify-end gap-1 px-5 pl-8 pt-4 text-[#c6d0dc] max-[760px]:px-2 max-[760px]:pt-2 max-[760px]:pl-2">
      {showDiscordJump && (
        <a
          href="#discord"
          onClick={onDiscordJump}
          aria-label="Usar com o Discord"
          className="flex h-11 items-center gap-2.5 rounded-xl px-3.5 text-[15px] font-semibold hover:bg-[#ffffff1c] hover:text-white"
        >
          <DiscordIcon className="h-5 w-5" />
          <span>Usar com o Discord</span>
        </a>
      )}
      <nav className="flex gap-1">
        <a
          href={GITHUB_URL}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="GitHub"
          title="GitHub"
          className="grid h-11 w-11 place-items-center rounded-xl hover:bg-[#ffffff1c] hover:text-white"
        >
          <GithubIcon className="h-[22px] w-[22px]" />
        </a>
        <a
          href={X_URL}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="X (@mynameiscleber)"
          title="X"
          className="grid h-11 w-11 place-items-center rounded-xl hover:bg-[#ffffff1c] hover:text-white"
        >
          <XIcon className="h-[22px] w-[22px]" />
        </a>
      </nav>
    </div>
  );
}
