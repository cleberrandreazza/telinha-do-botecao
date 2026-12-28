/**
 * Layout puro do palco de lives (sem React). Calcula onde cada live cai, em px, dentro de uma área
 * de `width` x `height`. Grade por padrão; com destaque, a live em foco fica grande e as outras
 * viram miniaturas (ao lado ou embaixo, o que deixar a imagem do destaque maior).
 *
 * A ordenação (`arrangement`) é preferência da pessoa, salva no localStorage: `fit` ("Caber na
 * tela") é a grade automática atual; `line` ("Linha") empilha uma live por linha na altura que
 * ela tem com duas lives e vai jogando as próximas para baixo (o palco rola).
 */

export interface StageTile {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface StageLayout {
  tiles: StageTile[];
  /** Altura do conteúdo. Passa de `height` quando o palco rola (mais de 4 lives na grade; 3+ no modo Linha). */
  contentHeight: number;
}

/** Ordenação do palco escolhida pela pessoa: cabe tudo na tela ou empilha em linhas. */
export type StageArrangement = 'fit' | 'line';

/** Chave da preferência no localStorage. */
export const STAGE_ARRANGEMENT_KEY = 'telinha-stage-arrangement';

/** Só `line` liga o modo Linha; qualquer outro valor (inclusive lixo) vale `fit`. */
export function stageArrangementFrom(value: unknown): StageArrangement {
  return value === 'line' ? 'line' : 'fit';
}

type ArrangementStorage = Pick<Storage, 'getItem' | 'setItem'>;

/** Storage padrão: o `localStorage` do browser, ou `null` se indisponível. */
function defaultArrangementStorage(): ArrangementStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/** Ordenação salva; sem nada salvo ou com valor inválido, vale "Caber na tela". */
export function loadStageArrangement(storage?: ArrangementStorage | null): StageArrangement {
  const store = storage === undefined ? defaultArrangementStorage() : storage;
  if (!store) return 'fit';
  try {
    return stageArrangementFrom(store.getItem(STAGE_ARRANGEMENT_KEY));
  } catch {
    return 'fit';
  }
}

/** Salva a ordenação para ela sobreviver a fechar e abrir o app. Falhas são silenciosas. */
export function saveStageArrangement(next: StageArrangement, storage?: ArrangementStorage | null): void {
  const store = storage === undefined ? defaultArrangementStorage() : storage;
  if (!store) return;
  try {
    store.setItem(STAGE_ARRANGEMENT_KEY, next);
  } catch {
    // storage indisponível
  }
}

export interface StageLayoutInput {
  /** Proporção (largura/altura) de cada live, na ordem do palco. */
  aspects: readonly number[];
  width: number;
  height: number;
  gap?: number;
  focusIndex?: number | null;
  /** `fit` (padrão): grade automática que cabe na tela. `line`: uma live por linha, rolando. */
  arrangement?: StageArrangement;
}

const FALLBACK_ASPECT = 16 / 9;
/** Acima disso a grade mostra no máximo 4 lives para escolher o número de colunas. */
const MAX_VISIBLE = 4;
/** Diferença de nota abaixo da qual vale o layout com menos colunas. */
const SCORE_TIE = 0.01;
const SIDE_COLUMN_RATIO = 0.2;
const BOTTOM_STRIP_RATIO = 0.18;

function safeAspect(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : FALLBACK_ASPECT;
}

/** Área da maior imagem com a proporção `aspect` que cabe, inteira, numa célula `w` x `h`. */
function fittedArea(aspect: number, w: number, h: number): number {
  if (w <= 0 || h <= 0) return 0;
  if (w / h > aspect) return h * h * aspect;
  return (w * w) / aspect;
}

/** Divide `total` em `count` partes iguais com `gap` entre elas (largura ou altura). */
function splitEqual(total: number, gap: number, count: number): number {
  return (total - gap * (count - 1)) / count;
}

function gridLayout(aspects: number[], width: number, height: number, gap: number): StageLayout {
  const n = aspects.length;
  const visible = Math.min(n, MAX_VISIBLE);

  let bestColumns = 1;
  let bestScore = -Infinity;
  let bestCellHeight = height;

  for (let columns = 1; columns <= visible; columns++) {
    const rows = Math.ceil(visible / columns);
    const cellHeight = (height - gap * (rows - 1)) / rows;
    let score = 0;
    for (let i = 0; i < visible; i++) {
      const row = Math.floor(i / columns);
      const rowCount = Math.min(columns, visible - row * columns);
      const w = splitEqual(width, gap, rowCount);
      score += Math.sqrt(fittedArea(aspects[i], w, cellHeight));
    }
    // Empate (até 0,01) fica com menos colunas: só troca se a nota subir de fato.
    if (score - bestScore > SCORE_TIE) {
      bestScore = score;
      bestColumns = columns;
      bestCellHeight = cellHeight;
    }
  }

  const columns = bestColumns;
  const cellHeight = bestCellHeight;
  const rows = Math.ceil(n / columns);
  const tiles: StageTile[] = [];
  for (let i = 0; i < n; i++) {
    const row = Math.floor(i / columns);
    const col = i % columns;
    const rowCount = Math.min(columns, n - row * columns);
    const w = splitEqual(width, gap, rowCount);
    tiles.push({
      x: col * (w + gap),
      y: row * (cellHeight + gap),
      width: w,
      height: cellHeight,
    });
  }

  const contentHeight = (rows - 1) * (cellHeight + gap) + cellHeight;
  return { tiles, contentHeight };
}

/** Modo Linha: uma live por linha, na altura que cada uma tem quando são duas; as próximas rolam. */
function lineLayout(n: number, width: number, height: number, gap: number): StageLayout {
  const cellHeight = n === 1 ? height : (height - gap) / 2;
  const tiles: StageTile[] = [];
  for (let i = 0; i < n; i++) {
    tiles.push({ x: 0, y: i * (cellHeight + gap), width, height: cellHeight });
  }
  const contentHeight = n === 0 ? 0 : (n - 1) * (cellHeight + gap) + cellHeight;
  return { tiles, contentHeight };
}

function focusLayout(aspects: number[], width: number, height: number, gap: number, focusIndex: number): StageLayout {
  const n = aspects.length;
  const others = n - 1;
  const focusAspect = aspects[focusIndex];

  // Opção ao lado: coluna de 20% da largura à direita; o destaque ocupa o resto.
  const columnWidth = width * SIDE_COLUMN_RATIO;
  const sideFocus: StageTile = { x: 0, y: 0, width: width - columnWidth - gap, height };
  const sideArea = fittedArea(focusAspect, sideFocus.width, sideFocus.height);

  // Opção embaixo: faixa de 18% da altura; o destaque ocupa o resto.
  const stripHeight = height * BOTTOM_STRIP_RATIO;
  const bottomFocus: StageTile = { x: 0, y: 0, width, height: height - stripHeight - gap };
  const bottomArea = fittedArea(focusAspect, bottomFocus.width, bottomFocus.height);

  const useBottom = bottomArea > sideArea;
  const focusTile = useBottom ? bottomFocus : sideFocus;

  const thumbs: StageTile[] = [];
  if (useBottom) {
    const thumbWidth = splitEqual(width, gap, others);
    for (let j = 0; j < others; j++) {
      thumbs.push({ x: j * (thumbWidth + gap), y: height - stripHeight, width: thumbWidth, height: stripHeight });
    }
  } else {
    const thumbHeight = splitEqual(height, gap, others);
    for (let j = 0; j < others; j++) {
      thumbs.push({ x: width - columnWidth, y: j * (thumbHeight + gap), width: columnWidth, height: thumbHeight });
    }
  }

  const tiles: StageTile[] = [];
  let next = 0;
  for (let i = 0; i < n; i++) {
    tiles.push(i === focusIndex ? focusTile : thumbs[next++]);
  }
  return { tiles, contentHeight: height };
}

/**
 * Calcula o palco. Lista vazia ou área sem tamanho: nenhum tile.
 * Proporção inválida (não finita ou <= 0) vale 16/9.
 */
export function stageLayout({ aspects, width, height, gap = 2, focusIndex = null, arrangement = 'fit' }: StageLayoutInput): StageLayout {
  const n = aspects.length;
  if (n === 0 || !(width > 0) || !(height > 0)) return { tiles: [], contentHeight: 0 };

  const safe = aspects.map(safeAspect);
  const focusValid = focusIndex !== null && Number.isInteger(focusIndex) && focusIndex >= 0 && focusIndex < n;
  if (focusValid && n > 1) return focusLayout(safe, width, height, gap, focusIndex);
  if (arrangement === 'line') return lineLayout(n, width, height, gap);
  return gridLayout(safe, width, height, gap);
}

/**
 * Se a live cabe cortada ("cover") ou inteira ("contain") na célula. Cover quando a parte visível
 * após o corte é pelo menos 80% da imagem. Entrada inválida: contain.
 */
export function stageTileFit(aspect: number, width: number, height: number): 'cover' | 'contain' {
  if (!(Number.isFinite(aspect) && aspect > 0 && width > 0 && height > 0)) return 'contain';
  const cell = width / height;
  const visible = Math.min(cell / aspect, aspect / cell);
  return visible >= 0.8 ? 'cover' : 'contain';
}

/** Troca a posição de dois ids. Id ausente ou ids iguais: devolve uma cópia sem mudança. */
export function swapStageOrder(ids: readonly string[], a: string, b: string): string[] {
  const out = [...ids];
  const ia = out.indexOf(a);
  const ib = out.indexOf(b);
  if (a === b || ia < 0 || ib < 0) return out;
  out[ia] = b;
  out[ib] = a;
  return out;
}

/** Leva a live para a posição `toIndex`; as outras andam. Posição ou live inválida não muda nada. */
export function moveStageOrder(ids: readonly string[], id: string, toIndex: number): string[] {
  if (!ids.includes(id) || toIndex < 0 || toIndex >= ids.length) return [...ids];
  const out = ids.filter((other) => other !== id);
  out.splice(toIndex, 0, id);
  return out;
}
