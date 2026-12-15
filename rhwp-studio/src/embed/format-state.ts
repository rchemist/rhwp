import type { CharProperties, ParaProperties } from '../core/types.ts';

/**
 * 캐럿 자리 서식 상태(`format-state-v1`). 임베드 호스트(맥 작업대 서식 막대)가
 * 캐럿의 굵기·기울임·글꼴·크기·맞춤 등을 표시하려고 읽는다.
 *
 * 값의 출처는 InputHandler의 커서 조회(`getCharProperties`·`getParaProperties`)와
 * 같고, studio 자체 툴바가 `cursor-format-changed`로 받는 것과 같은 스냅숏이다.
 * 값 단위는 변환해서 보낸다: 글자 크기는 HWPUNIT(1pt=100)가 아니라 pt,
 * 맞춤은 EditorContext·ParaProperties와 같은 문자열.
 */

export type FormatAlignV1 = 'left' | 'center' | 'right' | 'justify' | 'distribute' | 'split';

export interface RhwpFormatStateV1 {
  schemaVersion: 1;
  /** 문서가 없으면 false이고 나머지 값은 전부 null(불리언은 false)이다. */
  hasDocument: boolean;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strikethrough: boolean;
  /** 캐럿 문단의 스타일 이름(예: 바탕글, 없으면 null). */
  styleName: string | null;
  /** 글꼴 이름(없으면 null). */
  fontFamily: string | null;
  /** 글자 크기 pt(없으면 null). */
  fontSizePt: number | null;
  /** 글자색 `#RRGGBB`(없으면 null). */
  textColor: string | null;
  /** 형광펜(음영)색 `#RRGGBB`(없으면 null). */
  highlightColor: string | null;
  /** 문단 맞춤(없으면 null). */
  align: FormatAlignV1 | null;
  /** 줄 간격(Percent면 % 값, 그 밖 HWPUNIT, 없으면 null). */
  lineSpacing: number | null;
  /** 글머리표·문단 번호 여부. */
  bullet: boolean;
  numbering: boolean;
}

export interface RhwpFormatChangedEventV1 {
  schemaVersion: 1;
  state: RhwpFormatStateV1;
}

const ALIGN_VALUES: readonly string[] = [
  'left', 'center', 'right', 'justify', 'distribute', 'split',
];

function asAlign(value: unknown): FormatAlignV1 | null {
  return typeof value === 'string' && (ALIGN_VALUES as readonly string[]).includes(value)
    ? (value as FormatAlignV1)
    : null;
}

function asColor(value: unknown): string | null {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value) ? value : null;
}

function asFontFamily(char: CharProperties): string | null {
  if (typeof char.fontName === 'string' && char.fontName.length > 0) return char.fontName;
  if (Array.isArray(char.fontFamilies)) {
    const first = char.fontFamilies.find((name) => typeof name === 'string' && name.length > 0);
    if (first !== undefined) return first;
  }
  return typeof char.fontFamily === 'string' && char.fontFamily.length > 0 ? char.fontFamily : null;
}

/**
 * 캐럿 자리 글자·문단 서식을 호스트용 상태로 묶는다. InputHandler의 조회가 던지면
 * 호출부에서 잡는다 — 여기서 try/catch로 null을 만들지 않는다(호출부가 hasDocument를
 * 먼저 가른다).
 */
export function buildFormatState(
  char: CharProperties | null,
  para: ParaProperties | null,
  hasDocument: boolean,
  styleName: string | null = null,
): RhwpFormatStateV1 {
  const c: CharProperties = char ?? {};
  const p: ParaProperties = para ?? {};
  if (!hasDocument) {
    return {
      schemaVersion: 1,
      hasDocument: false,
      bold: false,
      italic: false,
      underline: false,
      strikethrough: false,
      styleName: null,
      fontFamily: null,
      fontSizePt: null,
      textColor: null,
      highlightColor: null,
      align: null,
      lineSpacing: null,
      bullet: false,
      numbering: false,
    };
  }
  const headType = typeof p.headType === 'string' ? p.headType : 'None';
  return {
    schemaVersion: 1,
    hasDocument: true,
    bold: c.bold === true,
    italic: c.italic === true,
    underline: c.underline === true,
    strikethrough: c.strikethrough === true,
    styleName: typeof styleName === 'string' && styleName.length > 0 ? styleName : null,
    fontFamily: asFontFamily(c),
    fontSizePt: typeof c.fontSize === 'number' && Number.isFinite(c.fontSize)
      ? Math.round(c.fontSize) / 100
      : null,
    textColor: asColor(c.textColor),
    highlightColor: asColor(c.shadeColor),
    align: asAlign(p.alignment),
    lineSpacing: typeof p.lineSpacing === 'number' && Number.isFinite(p.lineSpacing)
      ? p.lineSpacing
      : null,
    bullet: headType === 'Bullet',
    numbering: headType === 'Number' || headType === 'Outline',
  };
}
