import type { ReactNode } from 'react';
import girlSprite from '../../assets/pet/slot2/active.webp';
import astroSprite from '../../assets/pet/slot3/idle.webp';
import henSprite from '../../assets/pet/slot4/idle.webp';

const LIVE = 'absolute left-3 top-3 rounded-[7px] bg-[#e11d48] px-2.5 py-1 text-[13px] font-bold leading-[18px] text-white max-[760px]:left-2 max-[760px]:top-2 max-[760px]:px-[7px] max-[760px]:py-0.5 max-[760px]:text-[11px]';
const SCREEN = 'absolute overflow-hidden rounded-[14px] border-[3px] border-[#a8562f] bg-background';
const H2 = 'font-sans text-[36px] font-extrabold leading-[1.12] tracking-[-0.03em] text-balance text-on-surface max-[760px]:text-[28px]';
const DESC = 'mb-[22px] mt-3.5 max-w-[44ch] text-[17px] leading-[26px] text-subtle max-[760px]:text-base max-[760px]:leading-6';

const PLATFORMS: [string, string, string][] = [['18', '58', '32'], ['66', '42', '40'], ['120', '60', '28']];
const COINS: [string, string][] = [['28', '46'], ['38', '46'], ['78', '30'], ['88', '30'], ['131', '48']];

interface GameScreenProps {
  sky: string;
  hill: string;
  accent: string;
  ground: string;
}

/** Tela de jogo em pixel art, desenhada com retângulos. Decorativa. */
function GameScreen({ sky, hill, accent, ground }: GameScreenProps) {
  return (
    <svg viewBox="0 0 160 100" preserveAspectRatio="xMidYMid slice" shapeRendering="crispEdges" aria-hidden="true" className="absolute inset-0 block h-full w-full">
      <rect width="160" height="100" fill={sky} />
      <path d="M0 74h16v-8h16v-10h20v10h14v8h22v-14h18v-8h18v12h20v10h16v26H0z" fill={hill} />
      {PLATFORMS.map(([x, y, w]) => (
        <rect key={`${x}-${y}`} x={x} y={y} width={w} height="8" fill={accent} />
      ))}
      {COINS.map(([x, y]) => (
        <rect key={`${x}-${y}`} x={x} y={y} width="5" height="5" fill="#ffd166" />
      ))}
      <rect y="86" width="160" height="14" fill={ground} />
      <rect y="84" width="160" height="4" fill={accent} />
    </svg>
  );
}

/** Pôr do sol com a legenda do player por cima (watch party). */
function SunsetScreen() {
  return (
    <svg viewBox="0 0 160 90" preserveAspectRatio="xMidYMid slice" aria-hidden="true" className="absolute inset-0 block h-full w-full">
      <defs>
        <linearGradient id="home-sunset" x2="0" y2="1">
          <stop stopColor="#2b1b4d" />
          <stop offset=".55" stopColor="#b4456b" />
          <stop offset="1" stopColor="#ffb95f" />
        </linearGradient>
      </defs>
      <rect width="160" height="90" fill="url(#home-sunset)" />
      <circle cx="46" cy="34" r="11" fill="#ffe9b8" />
      <path d="M0 66l26-18 20 13 24-21 27 24 22-11 41 19v18H0z" fill="#4b1d3d" />
      <path d="M0 78l40-9 50 7 70-8v22H0z" fill="#220d20" />
    </svg>
  );
}

function FeatureText({ title, desc, items }: { title: string; desc: string; items: string[] }) {
  return (
    <div>
      <h2 className={H2}>{title}</h2>
      <p className={DESC}>{desc}</p>
      <ul className="grid gap-3">
        {items.map((item) => (
          <li key={item} className="flex gap-3 text-on-surface">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="#ffb95f" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="mt-0.5 flex-none">
              <path d="m5 12 5 5 9-10" />
            </svg>
            <span>{item}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Linha de recurso: texto e imagem lado a lado; `flip` troca os lados no computador. */
function FeatureRow({ flip = false, picture, children }: { flip?: boolean; picture: ReactNode; children: ReactNode }) {
  return (
    <div className={`grid grid-cols-1 items-center gap-6 min-[761px]:gap-[72px] ${flip ? 'min-[761px]:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]' : 'min-[761px]:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]'}`}>
      <div aria-hidden="true" className={`relative aspect-[16/10] ${flip ? 'min-[761px]:order-2' : ''}`}>{picture}</div>
      {children}
    </div>
  );
}

/** Lives, watch party e o bloco com Voz, Chat e Pet. Só no site. */
export default function HomeFeatures() {
  return (
    <section className="border-b border-[#a8562f]/20 bg-[color-mix(in_srgb,rgb(var(--c-background))_94%,#a8562f)]">
      <div className="mx-auto grid max-w-[1240px] gap-24 px-8 pb-20 pt-[88px] max-[760px]:gap-14 max-[760px]:px-4 max-[760px]:py-12">
        <FeatureRow
          picture={
            <>
              <div className={`${SCREEN} left-0 top-0 h-[80%] w-[80%]`}>
                <GameScreen sky="#1b2a4a" hill="#24406b" accent="#4edea3" ground="#14532d" />
                <span className={LIVE}>AO VIVO</span>
              </div>
              <div className={`${SCREEN} bottom-0 right-0 h-[42%] w-[42%]`}>
                <GameScreen sky="#3b1d4f" hill="#5b2a6e" accent="#ffb95f" ground="#4a2618" />
                <span className={LIVE}>AO VIVO</span>
              </div>
              <img src={henSprite} alt="" className="absolute bottom-[1%] left-[4%] h-[34%]" />
              <img src={girlSprite} alt="" className="absolute bottom-0 left-[32%] h-[36%]" />
            </>
          }
        >
          <FeatureText
            title="Lives: mostre sua tela para a turma"
            desc="Jogo, programa ou a tela inteira. O vídeo vai direto entre vocês."
            items={['Várias pessoas ao vivo na mesma sala', 'Zoom de até 200% para ver os detalhes', 'Troca de qualidade sem derrubar a live', 'Até 60 FPS na resolução original pelo app']}
          />
        </FeatureRow>

        <FeatureRow
          flip
          picture={
            <>
              <div className={`${SCREEN} left-0 top-0 h-[84%] w-full`}>
                <SunsetScreen />
                <div className="absolute inset-x-0 bottom-0 flex items-center gap-3 bg-[linear-gradient(transparent,#000c)] py-3.5 pl-[18px] pr-[44%] pt-[26px] text-[13px] tabular-nums text-white">
                  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth={4} aria-hidden="true" className="flex-none">
                    <path d="M8 5v14M16 5v14" />
                  </svg>
                  <span>42:10</span>
                  <i className="h-[5px] flex-1 rounded-[9px] bg-[linear-gradient(90deg,#4edea3_42%,#fff5_42%)]" />
                </div>
              </div>
              <span className="absolute right-[22%] top-[44%] rounded-xl bg-[#ffe9b8] px-3.5 py-[9px] text-[15px] font-semibold leading-5 text-[#3a1d10] max-[760px]:px-[11px] max-[760px]:py-[7px] max-[760px]:text-[13px]">
                Pausa aí, vou pegar a pipoca!
              </span>
              <img src={astroSprite} alt="" className="absolute bottom-0 right-0 h-[40%]" />
              <img src={henSprite} alt="" className="absolute bottom-0 right-[22%] h-[28%]" />
            </>
          }
        >
          <FeatureText
            title="Watch party: assistam juntos sem contar até três"
            desc="Play, pausa e avanço valem para a sala inteira."
            items={['Filmes, séries, animes, YouTube e Vimeo', 'Fila compartilhada para escolher o próximo', 'Legendas traduzidas para português no app']}
          />
        </FeatureRow>

        <div className="grid grid-cols-1 gap-12 border-t border-[#a8562f]/20 pt-12 min-[761px]:grid-cols-3 min-[761px]:gap-12 max-[760px]:gap-6 max-[760px]:pt-9">
          <div>
            <b className="mb-1 block text-lg text-on-surface">Voz e câmera</b>
            <p className="max-w-[36ch] text-subtle">Converse na própria sala e ajuste o volume da voz e da live.</p>
          </div>
          <div>
            <b className="mb-1 block text-lg text-on-surface">Chat</b>
            <p className="max-w-[36ch] text-subtle">Mensagens, imagens, GIFs e arquivos de até 50 MB.</p>
          </div>
          <div>
            <b className="mb-1 block text-lg text-on-surface">Pet</b>
            <p className="max-w-[36ch] text-subtle">Um mascote na área de trabalho, com atalhos para a sala. Só no app.</p>
          </div>
        </div>
      </div>
    </section>
  );
}
