// Som do PC para a live no Linux. Um nó virtual do PipeWire recebe a saída de todos os
// programas, menos os deste app (senão os amigos ouvem a própria voz de volta).
// Só usa pw-cli, pw-dump e pw-link: sem dependência nativa. Sem pw-cli vivo, o nó some.
import { spawn, execFile } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';

export const NODE_NAME = 'telinha-som-do-pc';
export const NODE_DESCRIPTION = 'Telinha - som do PC';
// Prioridade baixa: sem microfone no PC, o nó não pode virar a entrada padrão da voz.
const CREATE_NODE = `create-node adapter { factory.name=support.null-audio-sink node.name=${NODE_NAME} node.description="${NODE_DESCRIPTION}" media.class=Audio/Source/Virtual audio.channels=2 audio.position=[FL FR] monitor.channel-volumes=true priority.session=1 priority.driver=1 }`;

const props = (object) => object?.info?.props ?? {};
const isType = (suffix) => (object) => object.type === `PipeWire:Interface:${suffix}`;

/** O pid principal e todos os descendentes. `parentOf`: Map pid -> ppid. */
export function descendantsOf(rootPid, parentOf) {
  const children = new Map();
  for (const [pid, ppid] of parentOf) {
    if (!children.has(ppid)) children.set(ppid, []);
    children.get(ppid).push(pid);
  }
  const tree = new Set([rootPid]);
  const pending = [rootPid];
  while (pending.length) {
    for (const child of children.get(pending.pop()) ?? []) {
      tree.add(child);
      pending.push(child);
    }
  }
  return tree;
}

/** Conversa por voz de outro programa: na live, cada amigo ouviria a própria voz de volta. */
const CALL_APPS = /discord|vesktop|legcord|webcord|equibop/i;

export function isCallApp(node, clientPropsById) {
  const own = props(node);
  const client = clientPropsById.get(own['client.id']) ?? {};
  return [own['application.process.binary'], client['application.process.binary'], own['application.name'], client['application.name']]
    .some((name) => CALL_APPS.test(String(name ?? '')));
}

/** Pid do programa dono do nó: o do próprio nó ou o do cliente que o criou. */
export function ownerPid(node, clientPropsById) {
  const own = props(node);
  const pid = own['application.process.id'] ?? clientPropsById.get(own['client.id'])?.['application.process.id'];
  return pid === undefined ? null : Number(pid);
}

/** Canais de um lado só. Os do centro, mono ou sem posição vão para os dois. */
const SIDES = { FL: 'FL', SL: 'FL', RL: 'FL', FR: 'FR', SR: 'FR', RR: 'FR' };

/**
 * Pares [saída, entrada] para um programa. Cada lado vai para o seu canal do nó virtual e o
 * centro para os dois. O grave (LFE) fica de fora: o pw-link não abaixa volume, e somado estoura.
 */
export function pairPorts(outs, ins) {
  const stereo = outs.some((port) => port.channel === 'FR');
  const pairs = [];
  for (const port of outs) {
    if (stereo && port.channel === 'LFE') continue;
    const side = stereo ? SIDES[port.channel] : undefined;
    const targets = side ? [side] : ['FL', 'FR'];
    for (const target of targets) {
      if (ins[target] !== undefined) pairs.push([port.id, ins[target]]);
    }
  }
  return pairs;
}

/**
 * Ligações que faltam, a partir de um `pw-dump`: saídas dos programas de fora do app
 * para as entradas do nó virtual. Programa sem pid conhecido fica de fora (não arrisca a voz do app).
 */
export function missingLinks(objects, ownPids) {
  const virtual = objects.find((o) => isType('Node')(o) && props(o)['node.name'] === NODE_NAME);
  if (!virtual) return { links: [], excluded: 0 };
  const ports = objects.filter(isType('Port'));
  const ins = {};
  for (const port of ports) {
    const own = props(port);
    if (own['node.id'] === virtual.id && own['port.direction'] === 'in') ins[own['audio.channel']] = port.id;
  }
  const clientProps = new Map(objects.filter(isType('Client')).map((o) => [o.id, props(o)]));
  const existing = new Set(objects.filter(isType('Link')).map((l) => `${l.info['output-port-id']}>${l.info['input-port-id']}`));
  const streams = objects.filter((o) => isType('Node')(o) && props(o)['media.class'] === 'Stream/Output/Audio');
  const links = [];
  let excluded = 0;
  for (const node of streams) {
    const pid = ownerPid(node, clientProps);
    if (pid === null || ownPids.has(pid) || isCallApp(node, clientProps)) {
      excluded += 1;
      continue;
    }
    const outs = ports
      .filter((p) => p.info && props(p)['node.id'] === node.id && props(p)['port.direction'] === 'out' && !props(p)['port.monitor'])
      .map((p) => ({ id: p.id, channel: props(p)['audio.channel'] }));
    for (const [out, input] of pairPorts(outs, ins)) {
      if (!existing.has(`${out}>${input}`)) links.push([out, input]);
    }
  }
  return { links, excluded };
}

/** Pid -> ppid a partir de /proc. O campo do pai vem depois do último ')' do nome. */
export function parsePpid(stat) {
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  return Number(fields[1]);
}

export function readParentMap() {
  const parents = new Map();
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue;
    try {
      parents.set(Number(name), parsePpid(readFileSync(`/proc/${name}/stat`, 'utf8')));
    } catch { /* o processo acabou no meio da leitura */ }
  }
  return parents;
}

function defaultRun(cmd, args) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { maxBuffer: 64 * 1024 * 1024 }, (error, stdout) => (
      error ? reject(error) : resolve({ stdout })
    ));
  });
}

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/**
 * Controle do nó com contagem de uso: cada captura com áudio faz `retain()` e `release()`
 * quando termina. O nó só morre com a última captura (ou no `stop()`, ao recarregar ou fechar).
 */
export function createSystemAudio({ rootPid, run = defaultRun, spawnFn = spawn, readParents = readParentMap, log = console.warn }) {
  let refs = 0;
  let starting = null;
  let pwCli = null;
  let monitor = null;
  let timer = null;
  let busy = false;
  let again = false;

  const dump = async () => JSON.parse((await run('pw-dump', [])).stdout);

  async function reconcile() {
    if (!pwCli) return;
    if (busy) {
      again = true;
      return;
    }
    busy = true;
    try {
      const ownPids = descendantsOf(rootPid, readParents());
      const { links } = missingLinks(await dump(), ownPids);
      for (const [out, input] of links) {
        await run('pw-link', [String(out), String(input)]).catch((error) => log('[telinha] ligação de som não feita:', error.message));
      }
    } catch (error) {
      log('[telinha] som do PC: falha ao ligar programas:', error.message);
    } finally {
      busy = false;
      if (again) {
        again = false;
        schedule();
      }
    }
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(() => { void reconcile(); }, 150);
  }

  // O pw-cli sai quando o stdin fecha (ou seja, quando este processo morre) e leva o nó junto.
  async function waitForNode(child, timeoutMs = 4000) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      if (child.dead) throw new Error('pw-cli saiu antes do nó');
      if ((await dump()).some((o) => isType('Node')(o) && props(o)['node.name'] === NODE_NAME)) return;
      await sleep(150);
    }
    throw new Error('nó virtual não apareceu');
  }

  async function start() {
    const child = spawnFn('pw-cli', [], { stdio: ['pipe', 'ignore', 'ignore'] });
    pwCli = child;
    child.dead = false;
    child.on('exit', () => { child.dead = true; });
    child.on('error', (error) => { child.dead = true; log('[telinha] pw-cli indisponível:', error.message); });
    child.stdin.on('error', () => { child.dead = true; });
    child.stdin.write(`${CREATE_NODE}\n`);
    try {
      await waitForNode(child);
    } catch (error) {
      if (pwCli === child) stop();
      throw error;
    }
    // Recarregar ou fechar o app durante a espera já encerrou esta captura.
    if (pwCli !== child) {
      child.kill();
      throw new Error('captura encerrada antes de o nó ficar pronto');
    }
    monitor?.kill(); // sobra de um pw-cli que caiu
    monitor = spawnFn('pw-dump', ['--monitor'], { stdio: ['ignore', 'pipe', 'ignore'] });
    monitor.stdout.on('data', schedule);
    await reconcile();
    return { name: NODE_NAME, description: NODE_DESCRIPTION };
  }

  /** Liga o nó (se ainda não estiver) e conta mais um uso. */
  async function retain() {
    refs += 1;
    try {
      // Trocar de tela abre a captura nova antes de soltar a antiga: o nó é o mesmo.
      if (!pwCli || pwCli.dead) starting ??= start().finally(() => { starting = null; });
      await starting;
      return { ok: true, name: NODE_NAME, description: NODE_DESCRIPTION };
    } catch (error) {
      refs = Math.max(0, refs - 1);
      log('[telinha] som do PC indisponível, compartilhando só o vídeo:', error.message);
      return { ok: false, error: error.message };
    }
  }

  function release() {
    refs = Math.max(0, refs - 1);
    if (refs === 0) stop();
  }

  function stop() {
    refs = 0;
    clearTimeout(timer);
    timer = null;
    if (monitor) monitor.kill();
    if (pwCli) pwCli.kill();
    monitor = null;
    pwCli = null;
  }

  return { retain, release, stop };
}
