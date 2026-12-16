// 스타일의 글자·문단 모양 바꾸기 — `set_style_format` 과 `insert_blocks` 제목 모양이 함께 쓴다.
import type { DocumentWriter } from './write-tools.ts';

/** 문단 하나의 자리 — 본문이거나 본문 표의 칸 안. */
export interface StyleSpot {
  section: number;
  paragraph: number;
  cell?: { control: number; cell: number; cellPara: number };
}

/** `updateStyleShapes` 로 보내는 속성(글자 크기는 HWPUNIT, 문단 간격은 `paragraphLengthFromPt`). */
export interface StyleMods {
  char: { fontSize?: number; bold?: boolean; fontId?: number };
  para: { alignment?: string; lineSpacing?: number; lineSpacingType?: 'Percent'; spacingBefore?: number; spacingAfter?: number };
}

type Props = Record<string, unknown>;

const styleIdAt = (json: string) => (JSON.parse(json) as { id: number }).id;

/** 스타일 `styleId` 를 쓰는 문단들(본문과 본문 표의 칸). */
export function styleSpots(doc: DocumentWriter, styleId: number): StyleSpot[] {
  const spots: StyleSpot[] = [];
  for (let section = 0; section < doc.getSectionCount(); section += 1) {
    for (let paragraph = 0; paragraph < doc.getParagraphCount(section); paragraph += 1) {
      if (styleIdAt(doc.getStyleAt(section, paragraph)) === styleId) spots.push({ section, paragraph });
      const controls = (JSON.parse(doc.getControlTextPositions(section, paragraph)) as number[]).length;
      for (let control = 0; control < controls; control += 1) {
        let cells: number;
        try {
          cells = (JSON.parse(doc.getTableDimensions(section, paragraph, control)) as { cellCount: number }).cellCount;
        } catch {
          continue; // 표가 아닌 개체
        }
        for (let cell = 0; cell < cells; cell += 1) {
          const count = doc.getCellParagraphCount(section, paragraph, control, cell);
          for (let cellPara = 0; cellPara < count; cellPara += 1) {
            if (styleIdAt(doc.getCellStyleAt(section, paragraph, control, cell, cellPara)) === styleId) {
              spots.push({ section, paragraph, cell: { control, cell, cellPara } });
            }
          }
        }
      }
    }
  }
  return spots;
}

export function styleProps(doc: DocumentWriter, styleId: number): { charProps: Props; paraProps: Props } {
  return JSON.parse(doc.getStyleDetail(styleId)) as { charProps: Props; paraProps: Props };
}

/**
 * 직접 서식으로 따로 모양을 가진 문단·글자(번호 끈 제목, 정렬한 표 칸, 굵은 머리 행 등)는
 * 엔진의 전파가 건너뛴다. 그 가운데 **옛 스타일 값을 그대로 가진 속성**만 새 값으로 바꾼다 —
 * 일부러 다르게 둔 값은 남는다.
 */
function follow(current: Props, before: Props, pairs: ReadonlyArray<readonly [string, string, unknown]>): Props {
  const changed: Props = {};
  for (const [read, write, value] of pairs) {
    if (value !== undefined && current[read] === before[read] && current[read] !== value) changed[write] = value;
  }
  return changed;
}

/** 스타일의 모양을 바꾸고 그 스타일을 쓰는 모든 문단이 따르게 한다. 트랜잭션 안에서 부른다. */
export function updateStyleFormat(doc: DocumentWriter, styleId: number, mods: StyleMods): void {
  const before = styleProps(doc, styleId);
  const read = <T>(json: string) => JSON.parse(json) as T;
  const ok = (json: string, what: string) => {
    if (!read<{ ok?: boolean }>(json).ok) throw new Error(`${what} failed`);
  };

  // 따라 바꿀 곳은 스타일을 고치기 전에 읽어 둔다 — 묶음 모드에서는 고친 뒤의 조회가 옛 값일 수 있다.
  const paraEdits: Array<StyleSpot & { props: Props }> = [];
  const charEdits: Array<StyleSpot & { start: number; end: number; props: Props }> = [];
  const own = read<Array<{ id: number; paraShapeId: number }>>(doc.getStyleList()).find((s) => s.id === styleId);
  const spots = styleSpots(doc, styleId).map((spot) => {
    const { section, paragraph, cell } = spot;
    const para = read<Props>(cell
      ? doc.getCellParaPropertiesAt(section, paragraph, cell.control, cell.cell, cell.cellPara)
      : doc.getParaPropertiesAt(section, paragraph));
    return { spot, para };
  });
  // `getStyleDetail` 의 문단 속성은 번호 문단에서 빌려 올 수 있다 — 스타일 모양 그대로인 문단이 있으면 그 값이 기준이다.
  const stylePara = spots.find(({ para }) => para.paraShapeId === own?.paraShapeId)?.para ?? before.paraProps;
  for (const { spot, para } of spots) {
    const { section, paragraph, cell } = spot;
    // 스타일의 모양을 그대로 쓰는 문단·글자는 엔진이 옮긴다.
    if (para.paraShapeId !== own?.paraShapeId) {
      const props = follow(para, stylePara, [
        ['alignment', 'alignment', mods.para.alignment],
        ['lineSpacing', 'lineSpacing', mods.para.lineSpacing],
        ['spacingBeforeRaw', 'spacingBefore', mods.para.spacingBefore],
        ['spacingAfterRaw', 'spacingAfter', mods.para.spacingAfter],
      ]);
      if (props.lineSpacing !== undefined) props.lineSpacingType = 'Percent';
      if (Object.keys(props).length > 0) paraEdits.push({ ...spot, props });
    }

    const length = cell
      ? doc.getCellParagraphLength(section, paragraph, cell.control, cell.cell, cell.cellPara)
      : doc.getParagraphLength(section, paragraph);
    // 같은 글자 모양이 이어지는 구간마다 한 번 적용한다.
    let start = 0;
    let run: Props | null = null;
    const flush = (end: number) => {
      if (!run || run.charShapeId === before.charProps.charShapeId) return;
      const props = follow(run, before.charProps, [
        ['fontSize', 'fontSize', mods.char.fontSize],
        ['bold', 'bold', mods.char.bold],
        ['fontFamily', 'fontId', mods.char.fontId],
      ]);
      if (Object.keys(props).length > 0) charEdits.push({ ...spot, start, end, props });
    };
    for (let offset = 0; offset < length; offset += 1) {
      const next = read<Props>(cell
        ? doc.getCellCharPropertiesAt(section, paragraph, cell.control, cell.cell, cell.cellPara, offset)
        : doc.getCharPropertiesAt(section, paragraph, offset));
      if (run && next.charShapeId === run.charShapeId) continue;
      flush(offset);
      start = offset;
      run = next;
    }
    flush(length);
  }

  if (!doc.updateStyleShapes(styleId, JSON.stringify(mods.char), JSON.stringify(mods.para))) {
    throw new Error('updateStyleShapes failed');
  }
  for (const { section, paragraph, cell, props } of paraEdits) {
    const json = JSON.stringify(props);
    ok(cell
      ? doc.applyParaFormatInCell(section, paragraph, cell.control, cell.cell, cell.cellPara, json)
      : doc.applyParaFormat(section, paragraph, json), 'applyParaFormat');
  }
  for (const { section, paragraph, cell, start, end, props } of charEdits) {
    const json = JSON.stringify(props);
    ok(cell
      ? doc.applyCharFormatInCell(section, paragraph, cell.control, cell.cell, cell.cellPara, start, end, json)
      : doc.applyCharFormat(section, paragraph, start, end, json), 'applyCharFormat');
  }
}
