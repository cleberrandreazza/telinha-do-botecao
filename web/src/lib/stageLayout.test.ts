import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  loadStageArrangement,
  saveStageArrangement,
  stageArrangementFrom,
  stageLayout,
  stageTileFit,
  moveStageOrder,
  swapStageOrder,
  STAGE_ARRANGEMENT_KEY,
  type StageTile,
} from './stageLayout.ts';

const W16x9 = 16 / 9;

function area(tiles: StageTile[]): number {
  return tiles.reduce((sum, t) => sum + t.width * t.height, 0);
}

/** Verdadeiro se dois tiles se sobrepõem (vão de encosto não conta). */
function overlaps(a: StageTile, b: StageTile): boolean {
  return a.x < b.x + b.width - 1e-6 && b.x < a.x + a.width - 1e-6 && a.y < b.y + b.height - 1e-6 && b.y < a.y + a.height - 1e-6;
}

test('stageLayout: uma live ocupa a área toda', () => {
  const { tiles, contentHeight } = stageLayout({ aspects: [W16x9], width: 800, height: 600 });
  assert.deepEqual(tiles, [{ x: 0, y: 0, width: 800, height: 600 }]);
  assert.equal(contentHeight, 600);
});

test('stageLayout: duas lives em 1016x1872 empilham', () => {
  const { tiles, contentHeight } = stageLayout({ aspects: [W16x9, W16x9], width: 1016, height: 1872 });
  assert.equal(tiles.length, 2);
  assert.equal(tiles[0].x, 0);
  assert.equal(tiles[1].x, 0);
  assert.equal(tiles[0].width, 1016);
  assert.equal(tiles[1].width, 1016);
  assert.ok(tiles[1].y > tiles[0].y, 'segunda live fica abaixo da primeira');
  assert.equal(contentHeight, 1872);
});

test('stageLayout: duas, três e quatro lives em 1856x1080 cobrem a área menos os vãos, sem sobreposição', () => {
  const gap = 2;
  for (const n of [2, 3, 4]) {
    const aspects = Array.from({ length: n }, () => W16x9);
    const { tiles, contentHeight } = stageLayout({ aspects, width: 1856, height: 1080, gap });
    assert.equal(tiles.length, n);
    assert.equal(contentHeight, 1080, `contentHeight com ${n} lives`);
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        assert.equal(overlaps(tiles[i], tiles[j]), false, `tiles ${i} e ${j} sobrepostos com ${n} lives`);
      }
    }
    // Área coberta = total menos os vãos: entre linhas (largura toda) e entre células de cada linha.
    const rowYs = [...new Set(tiles.map((t) => t.y))];
    const cellH = tiles[0].height;
    let horizontalGaps = 0;
    for (const y of rowYs) horizontalGaps += (tiles.filter((t) => t.y === y).length - 1) * gap * cellH;
    const expected = 1856 * 1080 - (rowYs.length - 1) * gap * 1856 - horizontalGaps;
    assert.ok(Math.abs(area(tiles) - expected) < 1, `área coberta com ${n} lives`);
  }
});

test('stageLayout: seis lives passam da altura e mantêm a altura de célula de quatro iguais', () => {
  const four = stageLayout({ aspects: Array(4).fill(W16x9), width: 1280, height: 720 });
  const six = stageLayout({ aspects: Array(6).fill(W16x9), width: 1280, height: 720 });
  assert.equal(six.tiles.length, 6);
  assert.equal(six.tiles[0].height, four.tiles[0].height);
  assert.ok(six.contentHeight > 720, 'o palco rola além da altura');
  assert.equal(six.tiles[5].y + six.tiles[5].height, six.contentHeight);
});

test('stageLayout modo Linha: uma live por linha na altura de duas, jogando as próximas para baixo', () => {
  const { tiles, contentHeight } = stageLayout({ aspects: Array(3).fill(W16x9), width: 1280, height: 720, gap: 2, arrangement: 'line' });
  const cellHeight = (720 - 2) / 2;
  assert.deepEqual(tiles, [
    { x: 0, y: 0, width: 1280, height: cellHeight },
    { x: 0, y: cellHeight + 2, width: 1280, height: cellHeight },
    { x: 0, y: 2 * (cellHeight + 2), width: 1280, height: cellHeight },
  ]);
  assert.equal(contentHeight, 2 * (cellHeight + 2) + cellHeight);
  assert.ok(contentHeight > 720, 'a terceira live rola para baixo');
});

test('stageLayout modo Linha: uma live ocupa a área toda e duas são iguais às da grade em retrato', () => {
  assert.deepEqual(
    stageLayout({ aspects: [W16x9], width: 800, height: 600, arrangement: 'line' }),
    stageLayout({ aspects: [W16x9], width: 800, height: 600 }),
  );
  assert.deepEqual(
    stageLayout({ aspects: [W16x9, W16x9], width: 1016, height: 1872, arrangement: 'line' }),
    stageLayout({ aspects: [W16x9, W16x9], width: 1016, height: 1872 }),
  );
});

test('stageLayout modo Linha: o destaque continua mandando quando está ligado', () => {
  const input = { aspects: [W16x9, W16x9, W16x9], width: 1000, height: 600, focusIndex: 1 };
  assert.deepEqual(
    stageLayout({ ...input, arrangement: 'line' }),
    stageLayout(input),
  );
});

test('stageArrangement: valor salvo vira modo, lixo volta para "Caber na tela"', () => {
  assert.equal(stageArrangementFrom('line'), 'line');
  assert.equal(stageArrangementFrom('fit'), 'fit');
  assert.equal(stageArrangementFrom(null), 'fit');
  assert.equal(stageArrangementFrom('grades'), 'fit');
  assert.equal(stageArrangementFrom(2), 'fit');
});

test('stageArrangement: salva e carrega a ordenação; sem storage, vale o padrão', () => {
  const store = new Map<string, string>();
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
  };
  assert.equal(loadStageArrangement(storage), 'fit');
  saveStageArrangement('line', storage);
  assert.equal(store.get(STAGE_ARRANGEMENT_KEY), 'line');
  assert.equal(loadStageArrangement(storage), 'line');
  store.set(STAGE_ARRANGEMENT_KEY, 'lixo');
  assert.equal(loadStageArrangement(storage), 'fit');
  assert.equal(loadStageArrangement(null), 'fit');
  saveStageArrangement('line', null);
});

test('stageLayout: destaque ao lado quando a imagem fica maior', () => {
  // Destaque em retrato: ao lado, a coluna de miniaturas deixa a imagem maior que embaixo.
  const { tiles, contentHeight } = stageLayout({ aspects: [9 / 16, W16x9, W16x9], width: 1000, height: 600, focusIndex: 0 });
  assert.equal(contentHeight, 600);
  assert.equal(tiles[0].x, 0);
  assert.equal(tiles[0].height, 600);
  assert.ok(tiles[1].x > tiles[0].x + tiles[0].width - 1, 'miniaturas ficam à direita');
  assert.equal(tiles[1].x, tiles[2].x, 'miniaturas numa só coluna');
  assert.ok(tiles[1].y < tiles[2].y);
});

test('stageLayout: destaque embaixo quando a faixa deixa a imagem maior', () => {
  // Destaque panorâmico em área larga e baixa: a faixa de baixo dá mais área para ele.
  const { tiles, contentHeight } = stageLayout({ aspects: [4, W16x9, W16x9], width: 1000, height: 400, focusIndex: 0 });
  assert.equal(contentHeight, 400);
  assert.equal(tiles[0].width, 1000);
  assert.ok(tiles[1].y > tiles[0].y + tiles[0].height - 1, 'miniaturas ficam embaixo');
  assert.equal(tiles[1].y, tiles[2].y, 'miniaturas numa só faixa');
  assert.ok(tiles[1].x < tiles[2].x, 'miniaturas na ordem do palco');
});

test('stageLayout: foco inválido vira grade', () => {
  const grid = stageLayout({ aspects: [W16x9, W16x9], width: 800, height: 600 });
  for (const focusIndex of [-1, 2, 1.5, Number.NaN]) {
    assert.deepEqual(stageLayout({ aspects: [W16x9, W16x9], width: 800, height: 600, focusIndex }), grid, `focusIndex ${focusIndex}`);
  }
});

test('stageLayout: proporção inválida vale 16/9', () => {
  const ok = stageLayout({ aspects: [W16x9, W16x9], width: 900, height: 500 });
  const bad = stageLayout({ aspects: [0, Number.NaN], width: 900, height: 500 });
  assert.deepEqual(bad, ok);
});

test('stageLayout: lista vazia ou área sem tamanho não tem tiles', () => {
  assert.deepEqual(stageLayout({ aspects: [], width: 800, height: 600 }), { tiles: [], contentHeight: 0 });
  assert.deepEqual(stageLayout({ aspects: [W16x9], width: 0, height: 600 }), { tiles: [], contentHeight: 0 });
  assert.deepEqual(stageLayout({ aspects: [W16x9], width: 800, height: -1 }), { tiles: [], contentHeight: 0 });
});

test('stageTileFit: perto do limite de 80% muda entre cover e contain', () => {
  // Célula 1.0 e proporção 1.25: parte visível = 1/1.25 = 0.8 -> cover.
  assert.equal(stageTileFit(1.25, 100, 100), 'cover');
  // Proporção 1.26: parte visível ~0.794 -> contain.
  assert.equal(stageTileFit(1.26, 100, 100), 'contain');
  // Simétrico: imagem mais alta que larga na mesma célula de 1.0.
  assert.equal(stageTileFit(0.8, 100, 100), 'cover');
  assert.equal(stageTileFit(0.79, 100, 100), 'contain');
  // Célula larga: 1.6 contra proporção 1.25 corta menos de 80% -> contain.
  assert.equal(stageTileFit(1.25, 160, 100), 'contain');
  assert.equal(stageTileFit(16 / 9, 1, 1), 'contain');
  assert.equal(stageTileFit(Number.NaN, 100, 100), 'contain');
  assert.equal(stageTileFit(W16x9, 0, 100), 'contain');
});

test('swapStageOrder: troca dois ids e devolve lista nova', () => {
  const ids = ['a', 'b', 'c'];
  const out = swapStageOrder(ids, 'a', 'c');
  assert.deepEqual(out, ['c', 'b', 'a']);
  assert.deepEqual(ids, ['a', 'b', 'c'], 'entrada não muda');
  assert.ok(out !== ids);
});

test('swapStageOrder: id ausente ou ids iguais devolve cópia igual', () => {
  const ids = ['a', 'b'];
  assert.deepEqual(swapStageOrder(ids, 'a', 'x'), ['a', 'b']);
  assert.deepEqual(swapStageOrder(ids, 'a', 'a'), ['a', 'b']);
  assert.ok(swapStageOrder(ids, 'a', 'a') !== ids);
});

test('mover para uma posição leva a live e anda as outras', () => {
  assert.deepEqual(moveStageOrder(['a', 'b', 'c'], 'a', 2), ['b', 'c', 'a']);
  assert.deepEqual(moveStageOrder(['a', 'b', 'c'], 'c', 0), ['c', 'a', 'b']);
  assert.deepEqual(moveStageOrder(['a', 'b'], 'a', 2), ['a', 'b']);
  assert.deepEqual(moveStageOrder(['a', 'b'], 'a', -1), ['a', 'b']);
  assert.deepEqual(moveStageOrder(['a', 'b'], 'z', 0), ['a', 'b']);
});
