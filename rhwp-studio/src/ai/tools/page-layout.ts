/**
 * 쪽 배치의 눈에 띄는 결함을 쪽 번호와 함께 찾는다(읽기 전용).
 *
 * 엔진이 쪽마다 이미 가진 배치 값만 쓴다 — 쪽 정보(`getPageInfo`: 여백으로 본문 상자),
 * 쪽에 그려진 글 조각(`getPageTextLayout`), 쪽의 표·도형 상자(`getPageControlLayout`). SVG 모양에 기대지 않는다.
 *  - `past-bottom`: 표나 본문 글줄이 본문 아래 끝을 넘어 잘린다.
 *  - `cell-clip`: 표 칸 안 글이 표 바깥으로 나가 잘린다(칸 안에서 줄바꿈되지 못한 긴 글 등).
 *  - `blank-bottom`: 본문 아래가 크게 비어 있다(마지막 쪽, 구역·쪽 나눔으로 일부러 끊은 쪽은 뺀다).
 *  - `blank-gap`: 본문 가운데에 큰 빈 띠가 있다.
 * 오탐을 줄이려 글상자·도형 안 글, 머리말·꼬리말, 글 뒤/앞 개체(워터마크)는 세지 않는다.
 */
import type { ToolSchema } from './schema-validate.ts';

/** 점검에 필요한 문서 질의 — `DocumentReader`·`HwpDocument` 의 부분집합. */
export interface PageLayoutReader {
  getDocumentInfo(): string;
  getPageTextLayout(page: number): string;
  getPageInfo?(page: number): string;
  getPageControlLayout?(page: number): string;
  getParaPropertiesAt?(section: number, paragraph: number): string;
}

export interface PageLayoutFinding {
  kind: 'past-bottom' | 'cell-clip' | 'blank-bottom' | 'blank-gap';
  /** 1부터. */
  page: number;
  message: string;
  /** 결함이 있는 세로 범위와 쪽 높이(px). 앱이 doc_render 줄 범위를 고르는 데 쓴다. */
  top: number;
  bottom: number;
  pageHeight: number;
}

export const PAGE_LAYOUT_SCHEMA: ToolSchema = {
  type: 'object', properties: {}, required: [], additionalProperties: false,
};

/** 좌표 오차(px). */
const SLACK = 2;
/** 본문 높이에 대한 비율: 이보다 넓게 비면 알린다. */
const BLANK_BOTTOM = 0.3;
const BLANK_GAP = 0.2;

interface Run {
  text?: string;
  x?: number; y?: number; w?: number; h?: number;
  charX?: number[];
  secIdx?: number; paraIdx?: number; parentParaIdx?: number;
  cellPath?: { controlIndex: number }[];
}

interface Control {
  type?: string;
  x: number; y: number; w: number; h: number;
  secIdx?: number; paraIdx?: number; controlIdx?: number;
  wrap?: string;
  headerFooter?: unknown;
  /** 칸·글상자 안에 든 표(바깥 표의 경로). */
  cellPath?: unknown[];
}

interface Box { top: number; bottom: number; left: number; right: number }

const clip = (text: string): string => (text.length > 30 ? `${text.slice(0, 30)}…` : text);
const inside = (outer: Box, inner: Box): boolean =>
  inner.left >= outer.left - SLACK && inner.right <= outer.right + SLACK
  && inner.top >= outer.top - SLACK && inner.bottom <= outer.bottom + SLACK;

const runBox = (run: Run): Box => {
  const x = run.x ?? 0;
  const y = run.y ?? 0;
  // 칸 안에서 줄이 안 바뀌는 글은 상자 폭이 칸에 맞춰져 있어도 글자 끝 위치는 밖으로 나간다.
  const reach = Math.max(run.w ?? 0, run.charX?.length ? run.charX[run.charX.length - 1] : 0);
  return { top: y, bottom: y + (run.h ?? 0), left: x, right: x + reach };
};
const controlBox = (c: Control): Box => ({ top: c.y, bottom: c.y + c.h, left: c.x, right: c.x + c.w });

const isBodyRun = (run: Run): boolean => run.paraIdx !== undefined || run.parentParaIdx !== undefined;
/** 본문 흐름 밖에 있어 본문 상자와 견주지 않는 개체. */
const isDecoration = (c: Control): boolean =>
  c.headerFooter !== undefined || c.wrap === 'behindText' || c.wrap === 'inFrontOfText';

function pageData(doc: PageLayoutReader, page: number) {
  const info = JSON.parse(doc.getPageInfo!(page)) as {
    height: number; sectionIndex?: number;
    marginHeader: number; marginTop: number; marginBottom: number; marginFooter: number;
  };
  const runs = ((JSON.parse(doc.getPageTextLayout(page)) as { runs?: Run[] }).runs ?? []).filter(isBodyRun);
  const controls = (JSON.parse(doc.getPageControlLayout!(page)) as { controls?: Control[] }).controls ?? [];
  // 본문 상자: 위는 머리말 여백+위 여백, 아래는 쪽 높이에서 꼬리말 여백+아래 여백을 뺀 자리(엔진 PageAreas 규칙).
  const top = info.marginHeader + info.marginTop;
  const bottom = info.height - info.marginFooter - info.marginBottom;
  return { info, runs, controls: controls.filter((c) => !isDecoration(c)), top, bottom, height: info.height };
}

/** 이 쪽이 구역·쪽 나눔으로 시작하는지 — 앞 쪽의 빈 아래를 일부러 만든 것으로 본다. */
function startsOnPurpose(doc: PageLayoutReader, page: number, previousSection: number | undefined): boolean {
  const next = pageData(doc, page);
  if (previousSection !== undefined && next.info.sectionIndex !== previousSection) return true;
  const first = next.runs
    .filter((run) => !run.cellPath?.length && run.paraIdx !== undefined)
    .sort((a, b) => (a.y ?? 0) - (b.y ?? 0))[0];
  if (!first || !doc.getParaPropertiesAt) return false;
  try {
    const props = JSON.parse(doc.getParaPropertiesAt(first.secIdx ?? 0, first.paraIdx!)) as { pageBreakBefore?: boolean };
    return props.pageBreakBefore === true;
  } catch {
    return false;
  }
}

function checkPage(doc: PageLayoutReader, page: number, last: boolean): PageLayoutFinding[] {
  const { info, runs, controls, top, bottom, height } = pageData(doc, page);
  const findings: PageLayoutFinding[] = [];
  const add = (kind: PageLayoutFinding['kind'], message: string, from: number, to: number): void => {
    findings.push({ kind, page: page + 1, message, top: from, bottom: to, pageHeight: height });
  };
  const bodyHeight = bottom - top;
  if (!(bodyHeight > 0)) return findings;

  // 글상자·도형·그림 안 글은 본문 글줄이 아니다.
  const frames = controls.filter((c) => c.type !== 'table').map(controlBox);
  const tables = controls.filter((c) => c.type === 'table' && !c.cellPath?.length);

  const past: number[] = [];
  for (const table of tables) {
    if (controlBox(table).bottom > bottom + SLACK) past.push(table.y);
  }
  for (const run of runs) {
    if (run.cellPath?.length || !(run.text ?? '').trim()) continue;
    const box = runBox(run);
    if (box.bottom > bottom + SLACK && !frames.some((frame) => inside(frame, box))) past.push(box.top);
  }
  if (past.length) {
    add('past-bottom', 'Content (a table or a line) runs past the bottom of the page body and is cut off.',
      Math.min(...past), height);
  }

  // 칸 안 글이 그 표 바깥으로 나간 것.
  const clipped: Run[] = [];
  for (const run of runs) {
    if (!run.cellPath?.length || !(run.text ?? '').trim()) continue;
    const owner = tables.find((table) => table.paraIdx === run.parentParaIdx
      && table.controlIdx === run.cellPath![0].controlIndex && (table.secIdx ?? 0) === (run.secIdx ?? 0));
    if (!owner) continue;
    const table = controlBox(owner);
    const box = runBox(run);
    if (box.right > table.right + SLACK || box.bottom > table.bottom + SLACK) clipped.push(run);
  }
  if (clipped.length) {
    const spans = clipped.map(runBox);
    add('cell-clip', `Text does not fit its table cell and is cut off: "${clip(clipped.map((r) => r.text).join(''))}".`,
      Math.min(...spans.map((s) => s.top)), Math.max(...spans.map((s) => s.bottom)));
  }

  // 빈 자리: 글(빈 줄 빼고)·표·도형이 차지한 세로 범위의 틈.
  const spans = [
    ...runs.filter((run) => (run.text ?? '').trim()).map(runBox),
    ...controls.map(controlBox),
  ].sort((a, b) => a.top - b.top);
  let filled = top;
  for (const span of spans) {
    if (span.top - filled > bodyHeight * BLANK_GAP) {
      const percent = Math.round(((span.top - filled) / bodyHeight) * 100);
      add('blank-gap', `A blank band of ${percent}% of the page body.`, filled, span.top);
    }
    filled = Math.max(filled, span.bottom);
  }
  if (spans.length && !last && bottom - filled > bodyHeight * BLANK_BOTTOM
    && !startsOnPurpose(doc, page + 1, info.sectionIndex)) {
    const percent = Math.round(((bottom - filled) / bodyHeight) * 100);
    add('blank-bottom', `The bottom ${percent}% of the page body is blank.`, filled, bottom);
  }
  return findings;
}

export function findPageLayoutProblems(doc: PageLayoutReader): PageLayoutFinding[] {
  if (!doc.getPageInfo || !doc.getPageControlLayout) return [];
  const info = JSON.parse(doc.getDocumentInfo()) as { pageCount?: number };
  const pageCount = Number.isSafeInteger(info.pageCount) ? info.pageCount! : 0;
  const findings: PageLayoutFinding[] = [];
  for (let page = 0; page < pageCount; page += 1) {
    findings.push(...checkPage(doc, page, page === pageCount - 1));
  }
  return findings;
}
