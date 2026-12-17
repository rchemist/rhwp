/**
 * 쪽 맨 아래에 제목만 남은 자리를 쪽 번호와 함께 찾는다(읽기 전용).
 *
 * 쪽에 그려진 글 조각(`getPageTextLayout`)의 본문 좌표(`secIdx`·`paraIdx`)로 쪽에서 가장 아래 문단을 찾고,
 * 그 문단이 제목(개요·제목 스타일) 또는 '다음 문단과 함께'이고 다음 쪽에 이어지지 않으면 알린다.
 * 쪽 SVG의 글 위치를 제목과 맞춰 보는 방식과 달리 렌더 형태(무리·클립)와 목차 제목 글에 기대지 않는다.
 */
import type { ToolSchema } from './schema-validate.ts';

/** 점검에 필요한 문서 질의 — `DocumentReader`·`HwpDocument` 의 부분집합. */
export interface HeadingBreakReader {
  getDocumentInfo(): string;
  getPageTextLayout(page: number): string;
  getStyleAt?(section: number, paragraph: number): string;
  getParaPropertiesAt?(section: number, paragraph: number): string;
}

export interface HeadingBreakFinding {
  kind: 'heading-alone';
  /** 제목이 쪽 맨 아래에 홀로 남은 쪽, 1부터. */
  page: number;
  section: number;
  paragraph: number;
  text: string;
  message: string;
}

interface RunLike {
  text?: string;
  y?: number;
  h?: number;
  secIdx?: number;
  paraIdx?: number;
  parentParaIdx?: number;
  cellPath?: unknown[];
}

export const HEADING_BREAK_SCHEMA: ToolSchema = {
  type: 'object', properties: {}, required: [], additionalProperties: false,
};

const HEADING_STYLE = /^(?:개요|Outline|제목|Heading)\s*\d/;

function keepsWithNext(doc: HeadingBreakReader, section: number, paragraph: number): boolean {
  try {
    const style = JSON.parse(doc.getStyleAt!(section, paragraph)) as { name?: string };
    if (HEADING_STYLE.test(style.name ?? '')) return true;
    const props = JSON.parse(doc.getParaPropertiesAt!(section, paragraph)) as { keepWithNext?: boolean };
    return props.keepWithNext === true;
  } catch {
    return false;
  }
}

const bodyRuns = (doc: HeadingBreakReader, page: number): RunLike[] =>
  ((JSON.parse(doc.getPageTextLayout(page)) as { runs?: RunLike[] }).runs ?? [])
    // 본문 좌표가 없는 조각(머리말·꼬리말·도형)은 본문 맨 아래를 정하지 않는다.
    .filter((run) => run.paraIdx !== undefined || run.parentParaIdx !== undefined);

export function findHeadingBreaks(doc: HeadingBreakReader): HeadingBreakFinding[] {
  if (!doc.getStyleAt || !doc.getParaPropertiesAt) return [];
  const info = JSON.parse(doc.getDocumentInfo()) as { pageCount?: number };
  const pageCount = Number.isSafeInteger(info.pageCount) ? info.pageCount! : 0;
  const findings: HeadingBreakFinding[] = [];
  for (let page = 0; page < pageCount - 1; page += 1) {
    const runs = bodyRuns(doc, page);
    let last: RunLike | null = null;
    let lastBottom = -Infinity;
    for (const run of runs) {
      const bottom = (run.y ?? 0) + (run.h ?? 0);
      if (bottom > lastBottom) { last = run; lastBottom = bottom; }
    }
    // 표 칸 글이 맨 아래면 표가 맨 아래다.
    if (!last || last.cellPath?.length || last.paraIdx === undefined) continue;
    const section = last.secIdx ?? 0;
    const paragraph = last.paraIdx;
    if (!keepsWithNext(doc, section, paragraph)) continue;
    // 문단이 다음 쪽으로 이어지면 홀로 남은 것이 아니다.
    const continues = bodyRuns(doc, page + 1).some(
      (run) => !run.cellPath?.length && (run.secIdx ?? 0) === section && run.paraIdx === paragraph,
    );
    if (continues) continue;
    const text = runs
      .filter((run) => !run.cellPath?.length && (run.secIdx ?? 0) === section && run.paraIdx === paragraph)
      .map((run) => run.text ?? '').join('').trim();
    findings.push({
      kind: 'heading-alone', page: page + 1, section, paragraph, text,
      message: `"${text.slice(0, 40)}" is the last line of page ${page + 1}, alone; the text it introduces starts on the next page.`,
    });
  }
  return findings;
}
