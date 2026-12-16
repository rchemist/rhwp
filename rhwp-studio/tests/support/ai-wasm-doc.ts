// insert_blocks·agent-tools 시험이 쓰는 실제 WASM 빈 문서와 가짜 호스트.
// 트랜잭션은 스냅샷 하나를 떠 두는 것으로 studio 의 undo 한 단계를 흉내 낸다.
import { existsSync, readFileSync } from 'node:fs';

import type { DocumentWriter, WriteHost } from '../../src/ai/tools/write-tools.ts';

const packageDir = new URL('../../../pkg/', import.meta.url);
const binding = new URL('rhwp.js', packageDir);
const binary = new URL('rhwp_bg.wasm', packageDir);

export const wasmAvailable = existsSync(binding) && existsSync(binary);

let loading: Promise<any> | null = null;

function loadWasm(): Promise<any> {
  loading ??= (async () => {
    (globalThis as Record<string, unknown>).measureTextWidth ??= (_font: string, text: string) => text.length * 7;
    const module = await import(binding.href);
    await module.default({ module_or_path: readFileSync(binary) });
    return module;
  })();
  return loading;
}

export async function openBlankDocument(options: { hideHeadingStyles?: boolean } = {}) {
  const { HwpDocument } = await loadWasm();
  const doc = HwpDocument.createEmpty();
  doc.createBlankDocument();
  if (options.hideHeadingStyles) {
    const original = doc.getStyleList.bind(doc);
    doc.getStyleList = () => JSON.stringify(
      (JSON.parse(original()) as Array<{ name: string }>).filter((style) => !/^(개요|제목)/.test(style.name)));
  }
  let transactions = 0;
  let undoId: number | null = null;
  const transaction = <T>(fn: () => T): T => {
    const id = doc.saveSnapshot();
    try {
      const result = fn();
      undoId = id;
      transactions += 1;
      return result;
    } catch (error) {
      doc.restoreSnapshot(id);
      throw error;
    }
  };
  const host: WriteHost = {
    read: (fn) => fn(doc as DocumentWriter),
    transaction: (_label, fn) => transaction(() => fn({ doc: () => doc as DocumentWriter })),
    createBlankDocument: async () => false,
  };
  const paragraphs = () => Array.from({ length: doc.getParagraphCount(0) as number }, (_, index) => {
    const length = doc.getParagraphLength(0, index);
    return {
      text: length > 0 ? doc.getTextRange(0, index, 0, length) as string : '',
      style: JSON.parse(doc.getStyleAt(0, index)).name as string,
      head: JSON.parse(doc.getParaPropertiesAt(0, index)).headType as string,
      bold: JSON.parse(doc.getCharPropertiesAt(0, index, 0)).bold as boolean,
      controls: (JSON.parse(doc.getControlTextPositions(0, index)) as number[]).length,
    };
  });
  const pageCount = () => JSON.parse(doc.getDocumentInfo()).pageCount as number;
  const pageText = (page: number) => (JSON.parse(doc.getPageTextLayout(page)).runs as Array<{ text: string }>)
    .map((run) => run.text).join('');
  return {
    doc, host, paragraphs, pageCount, pageText,
    transaction,
    transactions: () => transactions,
    cellText: (paragraph: number, cell: number) => doc.getTextInCell(0, paragraph, 0, cell, 0, 0, 100) as string,
    snapshot: () => ({ paragraphs: paragraphs(), pages: pageCount() }),
    undo: () => { if (undoId !== null) doc.restoreSnapshot(undoId); },
  };
}
