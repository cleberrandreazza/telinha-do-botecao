/**
 * Junta reports/stress-*.json (um por runner) e escreve o relatório em Markdown.
 *   node scripts/viewer-bot/stress-report.mjs <pasta> [saida.md]
 * No Actions a saída vai para $GITHUB_STEP_SUMMARY.
 */
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const dir = process.argv[2] || 'reports';
const out = process.argv[3] || process.env.GITHUB_STEP_SUMMARY;

async function collect(root) {
  const found = [];
  for (const entry of await readdir(root, { withFileTypes: true }).catch(() => [])) {
    const full = join(root, entry.name);
    if (entry.isDirectory()) found.push(...await collect(full));
    else if (/^stress-.*\.json$/.test(entry.name)) found.push(full);
  }
  return found;
}

const pct = (arr, p) => {
  const v = arr.filter((x) => typeof x === 'number').sort((a, b) => a - b);
  return v.length ? v[Math.min(v.length - 1, Math.floor(p * v.length))] : null;
};
const fmt = (v, suffix = '') => (v === null || v === undefined ? '—' : `${v}${suffix}`);

const reports = [];
for (const file of await collect(dir)) reports.push(JSON.parse(await readFile(file, 'utf8')));
reports.sort((a, b) => a.job.localeCompare(b.job));

const lines = ['# Teste de estresse desktop', ''];
if (!reports.length) {
  lines.push('Nenhum relatório encontrado: todos os runners falharam antes de medir.');
} else {
  const all = reports.flatMap((r) => r.clients.map((c) => ({ ...c, profile: r.profile })));
  const withVideo = all.filter((c) => c.firstFrameMs !== null);
  const stable = withVideo.filter((c) => c.stillLive);
  lines.push(
    `- Clientes pedidos: ${reports.reduce((n, r) => n + r.clientsRequested, 0)} em ${reports.length} runner(s)`,
    `- Receberam vídeo: ${withVideo.length} · ainda no ar no fim: ${stable.length}`,
    `- Atrás de nó relay ("Via Nó Relay IA"): ${all.filter((c) => c.relayBadge).length}`,
    `- Primeira imagem: p50 ${fmt(pct(withVideo.map((c) => c.firstFrameMs), 0.5), ' ms')} · p95 ${fmt(pct(withVideo.map((c) => c.firstFrameMs), 0.95), ' ms')}`,
    `- FPS (p50 dos clientes): ${fmt(pct(all.map((c) => c.fpsP50), 0.5))} · pior p5: ${fmt(pct(all.map((c) => c.fpsP5), 0.05))}`,
    `- Bitrate recebido (p50): ${fmt(pct(all.map((c) => c.kbpsP50), 0.5), ' kbps')}`,
    `- RTT p95: ${fmt(pct(all.map((c) => c.rttP95), 0.95), ' ms')} · perda mediana: ${fmt(pct(all.map((c) => c.lossPct), 0.5), '%')}`,
    '',
    '## Por runner',
    '',
    '| Runner | Perfil de rede | Shaping | Clientes com vídeo | CPU média / p95 do runner | Memória máx. |',
    '| --- | --- | --- | --- | --- | --- |',
  );
  for (const r of reports) {
    const ok = r.clients.filter((c) => c.firstFrameMs !== null).length;
    lines.push(`| ${r.job} | ${r.profile} | ${r.shaping} | ${ok}/${r.clientsRequested} | ${fmt(r.machine.cpuAvg, '%')} / ${fmt(r.machine.cpuP95, '%')} | ${fmt(r.machine.memMaxMb, ' MB')} |`);
  }
  lines.push('', '## Por cliente', '',
    '| Cliente | Perfil | 1ª imagem | FPS p50 (p5) | kbps | Perda | RTT p50/p95 | Jitter p95 | Travadas | Resolução | Caminho | Relay | Erro |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const r of reports) {
    for (const c of r.clients) {
      lines.push(`| ${r.job}-${c.id} | ${r.profile} | ${fmt(c.firstFrameMs, ' ms')} | ${fmt(c.fpsP50)} (${fmt(c.fpsP5)}) | ${fmt(c.kbpsP50)} | ${fmt(c.lossPct, '%')} | ${fmt(c.rttP50)}/${fmt(c.rttP95)} ms | ${fmt(c.jitterP95, ' ms')} | ${c.freezes} | ${c.resolution || '—'} | ${c.candidate || '—'} | ${c.relayBadge ? 'sim' : 'não'} | ${c.error || ''} |`);
    }
  }
  const saturated = reports.filter((r) => (r.machine.cpuP95 ?? 0) >= 90);
  lines.push('');
  if (saturated.length) {
    lines.push(`> **Atenção:** CPU do runner passou de 90% em ${saturated.map((r) => r.job).join(', ')}. Os números de rede desses runners podem estar contaminados pela máquina de teste; use menos clientes por runner.`);
  }
  if (reports.some((r) => r.shaping !== 'ok' && r.profile !== 'nenhum')) {
    lines.push('> **Atenção:** em algum runner o clumsy não subiu, então o perfil de rede pedido não foi aplicado. Compare o RTT/perda com o perfil "nenhum".');
  }
  lines.push('', '_Caminho = tipo do candidato ICE local/remoto (relay = TURN; host/srflx = direto)._');
}
const text = lines.join('\n') + '\n';
if (out) await writeFile(out, text, { flag: process.env.GITHUB_STEP_SUMMARY ? 'a' : 'w' });
else console.log(text);
