import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMainWindowChrome } from './mainWindowChrome.ts';

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

test('pedidos rapidos sao serializados e so o mais novo vale', async () => {
  const calls: boolean[] = [];
  const first = deferred();
  const second = deferred();
  const controller = createMainWindowChrome({
    apply: (decorated) => {
      calls.push(decorated);
      return decorated ? first.promise : second.promise;
    },
    retryDelaysMs: [],
  });

  controller.request(true);
  controller.request(false);
  // O segundo pedido espera o primeiro terminar: nunca duas chamadas ao mesmo tempo.
  assert.deepEqual(calls, [true]);

  first.resolve();
  await nextTask();
  assert.deepEqual(calls, [true, false]);
  // A resposta antiga nao confirma um estado que ja nao e o desejado.
  assert.equal(controller.applied(), null);

  second.resolve();
  await nextTask();
  assert.equal(controller.applied(), false);
});

test('repetir o estado ja confirmado nao chama o processo nativo de novo', async () => {
  let calls = 0;
  const controller = createMainWindowChrome({
    apply: async () => {
      calls += 1;
    },
  });

  controller.request(true);
  await nextTask();
  controller.request(true);
  await nextTask();

  assert.equal(calls, 1);
  assert.equal(controller.applied(), true);
});

test('falha tenta de novo o pedido mais novo ate confirmar', async () => {
  let calls = 0;
  const published: Array<boolean | null> = [];
  const controller = createMainWindowChrome({
    apply: async () => {
      calls += 1;
      if (calls < 2) throw new Error('janela indisponivel');
    },
    retryDelaysMs: [10],
    wait: async () => {},
  });
  controller.subscribe((value) => published.push(value));

  controller.request(true);
  await nextTask();

  assert.equal(calls, 2);
  assert.equal(controller.applied(), true);
  assert.deepEqual(published, [true]);
});

test('sucesso atrasado nao pula a reconciliacao: ON -> OFF -> ON', async () => {
  const calls: boolean[] = [];
  const published: Array<boolean | null> = [];
  const offRelease = deferred();
  const controller = createMainWindowChrome({
    apply: (decorated) => {
      calls.push(decorated);
      return decorated ? Promise.resolve() : offRelease.promise;
    },
    retryDelaysMs: [],
  });
  controller.subscribe((value) => published.push(value));

  controller.request(true);
  await nextTask();
  assert.equal(controller.applied(), true);

  controller.request(false);
  await nextTask();
  controller.request(true); // volta para a Home com o OFF ainda pendente
  await nextTask();

  offRelease.resolve();
  await nextTask();

  // O OFF atrasado foi bem-sucedido: o controlador precisa aplicar o ON de novo.
  assert.deepEqual(calls, [true, false, true]);
  assert.equal(controller.applied(), true);
  assert.deepEqual(published, [true, null, true]);
});

test('sucesso atrasado no sentido inverso: OFF -> ON -> OFF', async () => {
  const calls: boolean[] = [];
  const published: Array<boolean | null> = [];
  const onRelease = deferred();
  const controller = createMainWindowChrome({
    apply: (decorated) => {
      calls.push(decorated);
      return decorated ? onRelease.promise : Promise.resolve();
    },
    retryDelaysMs: [],
  });
  controller.subscribe((value) => published.push(value));

  controller.request(false);
  await nextTask();
  assert.equal(controller.applied(), false);

  controller.request(true);
  await nextTask();
  controller.request(false); // volta para a Room com o ON ainda pendente
  await nextTask();

  onRelease.resolve();
  await nextTask();

  assert.deepEqual(calls, [false, true, false]);
  assert.equal(controller.applied(), false);
  assert.deepEqual(published, [false, null, false]);
});

test('falhas persistentes continuam tentando com backoff limitado', async () => {
  let calls = 0;
  const delays: number[] = [];
  const controller = createMainWindowChrome({
    apply: async () => {
      calls += 1;
      if (calls < 5) throw new Error('janela indisponivel');
    },
    retryDelaysMs: [10, 20],
    retryBackoffMs: [30, 40],
    wait: async (ms) => {
      delays.push(ms);
    },
  });

  controller.request(true);
  await nextTask();

  // 4 falhas seguidas: duas curtas, duas do backoff, e a 5a tentativa confirma.
  assert.equal(calls, 5);
  assert.equal(controller.applied(), true);
  assert.deepEqual(delays, [10, 20, 30, 40]);
});

test('pedido mais novo interrompe a espera da tentativa antiga', async () => {
  const calls: boolean[] = [];
  const waits: Array<() => void> = [];
  const controller = createMainWindowChrome({
    apply: async (decorated) => {
      calls.push(decorated);
      if (!decorated) throw new Error('sem moldura');
    },
    retryDelaysMs: [100],
    retryBackoffMs: [200],
    wait: () => new Promise<void>((resolve) => { waits.push(resolve); }),
  });

  controller.request(true);
  await nextTask();
  assert.equal(controller.applied(), true);

  controller.request(false); // falha e entra na espera de nova tentativa
  await nextTask();
  assert.deepEqual(calls, [true, false]);
  assert.equal(waits.length, 1);

  controller.request(true); // novo alvo cancela a espera pendente
  await nextTask();
  waits[0](); // liberar a espera antiga nao pode reativar o alvo obsoleto
  await nextTask();

  assert.deepEqual(calls, [true, false]);
  assert.equal(controller.applied(), true);
});

test('falha depois de um estado confirmado publica desconhecido e volta ao confirmar', async () => {
  let calls = 0;
  const delays: number[] = [];
  const published: Array<boolean | null> = [];
  const controller = createMainWindowChrome({
    apply: async (decorated) => {
      calls += 1;
      if (!decorated && calls < 4) throw new Error('janela indisponivel');
    },
    retryDelaysMs: [5],
    retryBackoffMs: [50],
    wait: async (ms) => {
      delays.push(ms);
    },
  });
  controller.subscribe((value) => published.push(value));

  controller.request(true);
  await nextTask();
  controller.request(false);
  await nextTask();

  assert.equal(calls, 4);
  assert.equal(controller.applied(), false);
  assert.deepEqual(delays, [5, 50]);
  assert.deepEqual(published, [true, null, false]);
});

test('nunca duas chamadas nativas ao mesmo tempo', async () => {
  let active = 0;
  let maxActive = 0;
  const releases: Array<() => void> = [];
  const controller = createMainWindowChrome({
    apply: () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      return new Promise<void>((resolve) => {
        releases.push(() => {
          active -= 1;
          resolve();
        });
      });
    },
    retryDelaysMs: [],
  });

  controller.request(true);
  controller.request(false);
  controller.request(true);
  await nextTask();

  assert.equal(maxActive, 1);
  assert.equal(releases.length, 1);

  while (releases.length > 0) {
    releases.shift()!();
    await nextTask();
  }
  assert.equal(maxActive, 1);
});
