import type { ParaProperties } from '../core/types.ts';
import { paragraphLengthFromPt } from '../core/paragraph-spacing.ts';

/** 한 번에 옮기는 왼쪽 여백(pt). */
const INDENT_STEP_PT = 10;
const MAX_PARA_LEVEL = 6;

/** 개요 스타일의 수준(1~7). 개요 스타일이 아니면 null. */
export function outlineStyleLevel(styleName: string): number | null {
  const match = styleName.match(/^개요\s*([1-7])$/);
  return match ? Number(match[1]) : null;
}

/** 들여쓰기(1)·내어쓰기(-1) 한 단계에 해당하는 문단 모양 변경. 더 옮길 수 없으면 null. */
export function indentStep(current: ParaProperties, direction: 1 | -1): Partial<ParaProperties> | null {
  if (current.headType === 'Number' || current.headType === 'Outline') {
    const level = current.paraLevel ?? 0;
    const next = Math.min(MAX_PARA_LEVEL, Math.max(0, level + direction));
    return next === level ? null : { paraLevel: next };
  }
  const pt = (current.marginLeftPx ?? current.marginLeft ?? 0) * 0.75;
  const next = direction === 1 ? pt + INDENT_STEP_PT : Math.min(pt, Math.max(0, pt - INDENT_STEP_PT));
  return next === pt ? null : { marginLeft: paragraphLengthFromPt(next) };
}
