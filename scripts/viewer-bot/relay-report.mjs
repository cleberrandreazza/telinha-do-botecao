/**
 * Veredito do relay entre máquinas separadas (relay-validation.yml).
 *   node scripts/viewer-bot/relay-report.mjs <pasta com os artefatos> [--sem-host]
 * Lê result-p2.json a result-p4.json, console-p*.log e rust-host.log.
 * --sem-host: quem transmitiu foi um PC fora da esteira, sem log do host.
 * Sai com 1 só em FALHOU. Métrica ausente aparece como n/d.
 */
import { appendFile, readFile, readdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Prazo para voltar a ter imagem quando um nó cai. */
export const MAX_GAP_MS = 4_000;
/** O host alimenta dois nós direto: o relay só começa no terceiro espectador. */
export const VIEWER_IDS = ['p2', 'p3', 'p4'];
const DELIVERED = /relay de \S+ via (\S+) entregando: (?:trocando sem corte|em uso)/;
const FAILED = /relay de \S+ via (\S+) (.+): voltando ao envio direto/;
// No desktop quem recebe do pai é o nó; a tela vê sempre o loopback dele.
const LOCAL_NODE = '__local_self__';
const NODE_DELIVERED = /nó relay de (\S+) entregando por (\S+)/;
const NODE_FAILED = /pai (\S+) do nó relay de \S+ (.+): pedindo outro/;

/** Eventos de relay do console do espectador, em ordem. */
export function relayEvents(log) {
  const events = [];
  for (const line of String(log ?? '').split(/\r?\n/)) {
    const node = NODE_DELIVERED.exec(line);
    // Nó ligado ao próprio host é tronco, não espectador atrás de relay.
    const parent = node ? (node[1] === node[2] ? null : node[2]) : DELIVERED.exec(line)?.[1];
    const last = events.at(-1);
    if (parent && parent !== LOCAL_NODE && !(last?.kind === 'ok' && last.parent === parent)) events.push({ kind: 'ok', parent });
    const bad = FAILED.exec(line) ?? NODE_FAILED.exec(line);
    // Fim do teste: o outro app fechou. Se fosse no meio, o intervalo sem quadros acusa.
    if (bad && bad[1] !== LOCAL_NODE && !/^saiu/.test(bad[2])) events.push({ kind: 'falha', parent: bad[1], why: bad[2] });
  }
  return events;
}

/** Pais (diferentes de quem transmite) que o plano deu a este espectador. */
export function relayParents(result) {
  const parents = new Set();
  for (const plan of result?.plans ?? []) {
    const hop = plan.hops.find((item) => item.peerId === result.peerId);
    if (hop && hop.parentId !== plan.sharerId) parents.add(hop.parentId);
  }
  return [...parents];
}

/** `hostLog` null = quem transmitiu está fora da esteira. */
export function verdict(viewers, hostLog) {
  if (viewers.length < VIEWER_IDS.length) return { status: 'INCONCLUSIVO', why: 'faltou o resultado de um espectador' };
  const absent = viewers.find((v) => !v.result.joined);
  if (absent) return { status: 'INCONCLUSIVO', why: `${absent.result.id} não entrou na sala` };
  const noLive = viewers.find((v) => v.result.askedLive === false);
  if (noLive) return { status: 'INCONCLUSIVO', why: `${noLive.result.id} não achou a live na sala (problema da esteira, não do relay)` };
  const noDirect = viewers.find((v) => v.result.firstVideoMs === null && relayParents(v.result).length === 0);
  if (noDirect) return { status: 'INCONCLUSIVO', why: `${noDirect.result.id} não recebeu nem o envio direto` };
  const planned = viewers.filter((v) => relayParents(v.result).length > 0);
  if (!planned.length) return { status: 'INCONCLUSIVO', why: 'nenhum relay foi escolhido' };
  const black = viewers.find((v) => v.result.firstVideoMs === null);
  if (black) return { status: 'FALHOU', why: `${black.result.id} ficou sem vídeo atrás do relay` };
  const unmeasured = viewers.find((v) => typeof v.result.maxGapMs !== 'number');
  if (unmeasured) return { status: 'INCONCLUSIVO', why: `${unmeasured.result.id} parou de medir: ${unmeasured.result.error ?? 'n/d'}` };
  const frozen = viewers.find((v) => v.result.maxGapMs > MAX_GAP_MS || v.result.liveAtEnd !== true);
  if (frozen) return { status: 'FALHOU', why: `${frozen.result.id} congelou (${(frozen.result.maxGapMs / 1000).toFixed(1)} s sem quadros)` };
  const last = planned.map((v) => v.events.at(-1)).filter(Boolean);
  const served = planned.filter((v) => v.events.at(-1)?.kind === 'ok');
  if (served.length > 0) {
    if (hostLog === null) return { status: 'RELAY OK', why: 'espectador recebeu pelo relay; corte do direto no host: n/d' };
    if (served.some((v) => hostLog.includes(`peer=${v.result.peerId} motivo=relay-tree-ready`))) return { status: 'RELAY OK', why: 'espectador recebeu pelo relay e o host cortou o direto' };
    return { status: 'INCONCLUSIVO', why: 'o relay entregou, mas o host não registrou o corte do direto' };
  }
  if (last.some((event) => event.kind === 'falha')) return { status: 'PROTEÇÃO OK', why: 'o elo falhou e a live seguiu pelo direto, sem tela preta' };
  return { status: 'INCONCLUSIVO', why: 'o relay foi escolhido, mas não entregou nem falhou durante a medição' };
}

async function collect(root, found = new Map()) {
  for (const entry of await readdir(root, { withFileTypes: true }).catch(() => [])) {
    const full = join(root, entry.name);
    if (entry.isDirectory()) await collect(full, found);
    else found.set(basename(full), full);
  }
  return found;
}

async function main() {
  const files = await collect(process.argv[2] || 'reports');
  const read = (name) => (files.has(name) ? readFile(files.get(name), 'utf8') : Promise.resolve(null));
  const viewers = [];
  for (const id of VIEWER_IDS) {
    const raw = await read(`result-${id}.json`);
    if (raw) viewers.push({ result: JSON.parse(raw), events: relayEvents(await read(`console-${id}.log`)) });
  }
  const noHost = process.argv.includes('--sem-host');
  const final = verdict(viewers, noHost ? null : (await read('rust-host.log')) ?? '');
  const names = new Map(viewers.map((v) => [v.result.peerId, v.result.id]));
  const sec = (ms) => (typeof ms === 'number' ? `${(ms / 1000).toFixed(1)} s` : 'n/d');
  const name = (id) => names.get(id) ?? id;
  const lines = [
    `# Relay entre máquinas: ${final.status}`, '', final.why, '',
    '| Espectador | 1º vídeo | Maior intervalo sem quadros | Relay escolhido | O que houve |',
    '| --- | --- | --- | --- | --- |',
    ...viewers.map(({ result, events }) => `| ${result.id} | ${sec(result.firstVideoMs)} | ${sec(result.maxGapMs)} | ${relayParents(result).map(name).join(', ') || 'direto'} | ${events.map((e) => (e.kind === 'ok' ? `recebeu via ${name(e.parent)}` : `via ${name(e.parent)}: ${e.why}`)).join('; ') || result.error || 'sem troca'} |`),
    '', '_Runners ficam em datacenter: isto não prova o NAT entre duas casas._', '',
  ];
  const text = lines.join('\n');
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, text);
  if (final.status === 'FALHOU') process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
