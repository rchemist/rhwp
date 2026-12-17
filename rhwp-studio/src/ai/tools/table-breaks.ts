/**
 * 표가 쪽을 넘어갈 때 보기 싫게 나뉜 자리를 쪽 번호와 함께 찾는다(읽기 전용).
 *
 * 쪽에 그려진 글 조각의 칸 경로(`cellPath`)로 쪽마다 표의 어느 행이 그려졌는지 보고,
 *  - `header-alone`: 되풀이되는 머리 행만 쪽 아래에 남고 본문은 다음 쪽이다.
 *  - `row-split`: 머리 행이 아닌 한 행의 글이 두 쪽에 걸려 있다(칸 한가운데서 잘렸다).
 * 를 알린다. 글이 없는 칸은 조각이 없어 보이지 않으므로, 행에 글이 한 칸이라도 있어야 잡힌다.
 */
import type { ToolSchema } from './schema-validate.ts';

/** 점검에 필요한 문서 질의 — `DocumentReader`·`HwpDocument` 의 부분집합. */
export interface TableBreakReader {
  getDocumentInfo(): string;
  getPageTextLayout(page: number): string;
  getTableDimensions?(section: number, parentPara: number, controlIndex: number): string;
  getCellInfo?(section: number, parentPara: number, controlIndex: number, cellIndex: number): string;
  getCellProperties?(section: number, parentPara: number, controlIndex: number, cellIndex: number): string;
  getTableProperties?(section: number, parentPara: number, controlIndex: number): string;
}

export interface TableBreakFinding {
  kind: 'header-alone' | 'row-split';
  /** 문제가 보이는 쪽, 1부터. */
  page: number;
  /** 표 위치(구역·문단·컨트롤, 0부터)와 표가 나온 순서(그 쪽에서 첫 표가 1). */
  table: { section: number; paragraph: number; control: number };
  /** 머리 행 개수(`header-alone`) 또는 잘린 행 번호, 0부터(`row-split`). */
  rows: number[];
  message: string;
}

interface RunLike {
  secIdx?: number;
  paraIdx?: number;
  parentParaIdx?: number;
  cellPath?: Array<{ controlIndex: number; cellIndex: number }>;
}

interface TableFacts {
  /** 칸 번호 → 그 칸이 시작하는 행. */
  rowOfCell: Map<number, number>;
  headerRows: number;
  repeatHeader: boolean;
}

export const TABLE_BREAK_SCHEMA: ToolSchema = {
  type: 'object', properties: {}, required: [], additionalProperties: false,
};

function tableFacts(
  doc: TableBreakReader, section: number, paragraph: number, control: number, cells: Set<number>,
): TableFacts | null {
  try {
    const props = JSON.parse(doc.getTableProperties!(section, paragraph, control)) as { repeatHeader?: boolean };
    const rowOfCell = new Map<number, number>();
    for (const cell of cells) {
      const info = JSON.parse(doc.getCellInfo!(section, paragraph, control, cell)) as { row?: number };
      if (typeof info.row === 'number') rowOfCell.set(cell, info.row);
    }
    // 머리 행: 0행부터 이어지는 `isHeader` 칸의 행. 글이 없어 안 보이는 칸도 세려고 전 칸을 훑는다.
    const { cellCount } = JSON.parse(doc.getTableDimensions!(section, paragraph, control)) as { cellCount: number };
    const headerRowSet = new Set<number>();
    for (let cell = 0; cell < cellCount; cell += 1) {
      const header = (JSON.parse(doc.getCellProperties!(section, paragraph, control, cell)) as { isHeader?: boolean }).isHeader;
      if (!header) continue;
      const info = JSON.parse(doc.getCellInfo!(section, paragraph, control, cell)) as { row?: number; rowSpan?: number };
      for (let row = info.row ?? 0; row < (info.row ?? 0) + Math.max(1, info.rowSpan ?? 1); row += 1) headerRowSet.add(row);
    }
    let headerRows = 0;
    while (headerRowSet.has(headerRows)) headerRows += 1;
    return { rowOfCell, headerRows, repeatHeader: props.repeatHeader === true };
  } catch {
    return null; // 표가 아닌 글상자 등
  }
}

export function findTableBreaks(doc: TableBreakReader): TableBreakFinding[] {
  if (!doc.getTableDimensions || !doc.getCellInfo || !doc.getCellProperties || !doc.getTableProperties) return [];
  const info = JSON.parse(doc.getDocumentInfo()) as { pageCount?: number };
  const pageCount = Number.isSafeInteger(info.pageCount) ? info.pageCount! : 0;

  // 표 키 → 쪽마다 그려진 칸 집합.
  const perTable = new Map<string, { at: [number, number, number]; pages: Map<number, Set<number>> }>();
  for (let page = 0; page < pageCount; page += 1) {
    const runs = (JSON.parse(doc.getPageTextLayout(page)) as { runs?: RunLike[] }).runs ?? [];
    for (const run of runs) {
      const first = run.cellPath?.[0];
      if (!first || run.cellPath!.length !== 1) continue; // 본문 표의 칸만(중첩 표는 겉 표 칸으로 본다)
      const at: [number, number, number] = [run.secIdx ?? 0, run.parentParaIdx ?? run.paraIdx ?? 0, first.controlIndex];
      const key = at.join(':');
      const entry = perTable.get(key) ?? { at, pages: new Map<number, Set<number>>() };
      const cells = entry.pages.get(page) ?? new Set<number>();
      cells.add(first.cellIndex);
      entry.pages.set(page, cells);
      perTable.set(key, entry);
    }
  }

  const findings: TableBreakFinding[] = [];
  for (const { at, pages } of perTable.values()) {
    if (pages.size < 2) continue;
    const all = new Set<number>();
    for (const cells of pages.values()) for (const cell of cells) all.add(cell);
    const facts = tableFacts(doc, at[0], at[1], at[2], all);
    if (!facts) continue;
    const table = { section: at[0], paragraph: at[1], control: at[2] };
    const ordered = [...pages.keys()].sort((a, b) => a - b);
    const rowsOn = (page: number) => new Set([...pages.get(page)!].map((cell) => facts.rowOfCell.get(cell) ?? -1));
    const seenBody = new Map<number, number>(); // 본문 행 → 처음 그려진 쪽
    ordered.forEach((page, index) => {
      const rows = rowsOn(page);
      const body = [...rows].filter((row) => row >= facts.headerRows);
      if (facts.repeatHeader && facts.headerRows > 0 && body.length === 0 && index < ordered.length - 1) {
        findings.push({
          kind: 'header-alone', page: page + 1, table, rows: [...rows].sort((a, b) => a - b),
          message: `Only the header row(s) of a table are at the bottom of page ${page + 1}; the table body starts on the next page.`,
        });
      }
      for (const row of body) {
        const earlier = seenBody.get(row);
        if (earlier !== undefined && earlier !== page) {
          findings.push({
            kind: 'row-split', page: earlier + 1, table, rows: [row],
            message: `A table row is split across pages ${earlier + 1} and ${page + 1} (cut through the middle of its cells).`,
          });
        } else if (earlier === undefined) {
          seenBody.set(row, page);
        }
      }
    });
  }
  return findings;
}
