import type { ReactNode } from 'react';
import { DISCORD_BOT_INVITE_URL } from '../../lib/discordBot';
import { DiscordIcon } from './BrandIcons';

const STEPS: { title: string; body: ReactNode }[] = [
  {
    title: 'Coloque o bot no servidor',
    body: (
      <>
        Só uma vez, por alguém com a permissão <strong>Gerenciar servidor</strong>. Se o canal de voz for privado, dê ao bot a permissão <strong>Ver canal</strong>.
      </>
    ),
  },
  {
    title: 'Conecte sua conta no app para Windows',
    body: (
      <>
        Em <strong>Configurações → Integrações</strong>, clique em <strong>Conectar</strong> e ligue <strong>Seguir o Discord</strong>. Cada pessoa faz a sua.
      </>
    ),
  },
  {
    title: 'Entre em um canal de voz',
    body: <>O Telinha entra, troca e sai da sala junto com você.</>,
  },
];

/** Seção "Usar com o Discord": convite do bot e os três passos. Só no site. */
export default function HomeDiscordGuide() {
  return (
    <section id="discord" className="mx-auto grid w-full max-w-[1240px] scroll-mt-0 items-center gap-10 px-4 pb-14 pt-12 min-[761px]:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] min-[761px]:gap-[88px] min-[761px]:px-8 min-[761px]:pb-24 min-[761px]:pt-[88px]">
      <div>
        <h2 className="font-sans text-[36px] font-extrabold leading-[1.12] tracking-[-0.03em] text-balance text-on-surface max-[760px]:text-[28px]">
          Entre na call e a sala abre sozinha
        </h2>
        <p className="mb-7 mt-4 max-w-[46ch] text-[17px] leading-[26px] text-subtle max-[760px]:text-base max-[760px]:leading-6">
          Com o bot no servidor, o app acompanha seu canal de voz no Discord. Quem está na mesma call cai na mesma sala, sem código.
        </p>
        <a
          href={DISCORD_BOT_INVITE_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex h-[54px] items-center justify-center gap-2.5 rounded-[14px] bg-[#5865f2] px-6 text-[17px] font-semibold text-white hover:bg-[#4752d8] max-[760px]:w-full"
        >
          <DiscordIcon className="h-[22px] w-[22px]" />
          Adicionar o bot ao servidor
        </a>
        <p className="mt-4 max-w-[50ch] text-sm leading-[21px] text-subtle">
          O bot só vê em que canal de voz cada um está. Ele não entra na call nem ouve a conversa. Para usar salas por código, ele não é necessário.
        </p>
      </div>

      <ol className="list-none p-0">
        {STEPS.map((step, index) => (
          <li key={step.title} className={`relative pl-16 max-[760px]:pl-14 ${index < STEPS.length - 1 ? 'pb-8' : ''}`}>
            <span aria-hidden="true" className="absolute left-0 top-0 grid h-10 w-10 place-items-center rounded-xl border-b-4 border-[#a8562f] bg-[#4a2618] font-bold text-[#ffe9b8]">
              {index + 1}
            </span>
            {index < STEPS.length - 1 && (
              <span aria-hidden="true" className="absolute bottom-2 left-[19px] top-12 w-0.5 bg-[#3c1e12]" />
            )}
            <b className="block text-lg leading-[26px] text-on-surface">{step.title}</b>
            <p className="mt-1 max-w-[50ch] text-subtle">{step.body}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}
