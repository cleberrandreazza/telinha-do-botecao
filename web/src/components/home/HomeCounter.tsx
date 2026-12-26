interface HomeCounterProps {
  /** Null enquanto o servidor não confirmou a contagem. */
  onlineNow: { total: number; web: number; desktop: number } | null;
}

/** Balcão no rodapé da primeira tela: só a contagem de quem está online agora. */
export default function HomeCounter({ onlineNow }: HomeCounterProps) {
  return (
    <footer className="border-t-[12px] border-[#a8562f] bg-[linear-gradient(#0006,transparent_16px),repeating-linear-gradient(90deg,#4a2618_0_237px,#3c1e12_237px_240px)] text-[#f6dfc4]">
      <div className="mx-auto flex max-w-[1240px] items-center justify-between px-8 py-4 max-[760px]:px-4 max-[760px]:py-3">
        {onlineNow ? (
          <p className="flex items-center gap-[9px] text-[15px] font-medium">
            <span aria-hidden="true" className="h-[9px] w-[9px] rounded-full bg-[#4edea3]" />
            {onlineNow.total} online agora
          </p>
        ) : (
          <p className="text-[15px] font-medium">Conectando...</p>
        )}
      </div>
    </footer>
  );
}
