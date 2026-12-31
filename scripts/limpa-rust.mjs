// Apaga do cache do Rust as versões antigas do nosso próprio código, que o cargo nunca remove sozinho.
// As bibliotecas ficam, porque demoram para recompilar. Uso: node scripts/limpa-rust.mjs [--dry-run] [--dias=2]
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const raiz = join(dirname(fileURLToPath(import.meta.url)), "..");
const seco = process.argv.includes("--dry-run");
const dias = Number(process.argv.find((a) => a.startsWith("--dias="))?.slice(7) ?? 2);
if (!Number.isFinite(dias) || dias < 0) throw new Error("--dias precisa ser um número a partir de 0");
const limite = Date.now() - dias * 24 * 60 * 60 * 1000;
const projetos = [["src-tauri", "telinha-do-botecao"], ["translator", "telinha-tradutor"]];

const pastas = (p) => (existsSync(p) ? readdirSync(p, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => join(p, e.name)) : []);
const tamanho = (p) => readdirSync(p, { withFileTypes: true, recursive: true })
  .reduce((soma, e) => soma + (e.isFile() ? statSync(join(e.parentPath, e.name), { throwIfNoEntry: false })?.size ?? 0 : 0), 0);

function compilando() {
  if (process.platform !== "win32") return false;
  try {
    return /^"(cargo|rustc)\.exe"/im.test(execFileSync("tasklist", ["/FO", "CSV", "/NH"], { encoding: "utf8" }));
  } catch {
    return true; // sem saber, não apaga
  }
}

if (compilando()) {
  console.log("limpa-rust: tem uma compilação rodando; não apaguei nada.");
} else {
  let bytes = 0, quantas = 0;
  for (const [projeto, pacote] of projetos) {
    const target = join(raiz, projeto, "target");
    // target/debug, target/release e também target/<plataforma>/debug
    const perfis = pastas(target).flatMap((p) => [p, ...pastas(p)]).filter((p) => /[\\/](debug|release)$/.test(p));
    for (const perfil of perfis) {
      for (const pasta of [...pastas(join(perfil, "build", pacote)), ...pastas(join(perfil, "incremental"))]) {
        if (statSync(pasta).mtimeMs >= limite) continue;
        const peso = tamanho(pasta);
        try {
          if (!seco) rmSync(pasta, { recursive: true, force: true });
          bytes += peso;
          quantas += 1;
        } catch (erro) {
          console.warn(`limpa-rust: não consegui apagar ${pasta}: ${erro.code}`);
        }
      }
    }
  }
  console.log(`limpa-rust: ${seco ? "apagaria" : "apaguei"} ${quantas} pastas com mais de ${dias} dias, ${(bytes / 1024 ** 3).toFixed(1)} GB.`);
}
