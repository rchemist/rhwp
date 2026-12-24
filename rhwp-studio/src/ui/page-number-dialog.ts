import { ModalDialog } from './dialog';
import type { EventBus } from '@/core/event-bus';
import type { PageNumberPosition, WasmBridge } from '@/core/wasm-bridge';
import type { CommandServices } from '@/command/types';
import { applyThroughRouter } from './dialog-apply';

import { t } from '../i18n/index.ts';

/** 새로 매길 때의 기본 자리: 가운데 아래. */
const DEFAULT_POSITION = 5;

/** 구역의 쪽 번호 위치를 정한다. 머리말·꼬리말 내용은 건드리지 않는다. */
export class PageNumberDialog extends ModalDialog {
  private positionSelect!: HTMLSelectElement;
  private dashInput!: HTMLInputElement;
  private readonly current: PageNumberPosition;

  constructor(
    private wasm: WasmBridge,
    private eventBus: EventBus,
    private sectionIndex: number,
    private services?: CommandServices,
  ) {
    super(t('dialog.pageNumber.title'), 300);
    this.current = wasm.getPageNumberPosition(sectionIndex);
  }

  protected createBody(): HTMLElement {
    const body = document.createElement('div');
    body.style.padding = '16px';

    const row = document.createElement('label');
    row.style.display = 'flex';
    row.style.alignItems = 'center';
    row.style.gap = '8px';
    row.append(t('dialog.pageNumber.position.label'));

    this.positionSelect = document.createElement('select');
    this.positionSelect.className = 'dialog-select';
    // 값은 엔진의 쪽 번호 위치 값이다.
    const positions: Array<[number, string]> = [
      [0, t('dialog.pageNumber.position.none')],
      [1, t('dialog.pageNumber.position.topLeft')],
      [2, t('dialog.pageNumber.position.topCenter')],
      [3, t('dialog.pageNumber.position.topRight')],
      [4, t('dialog.pageNumber.position.bottomLeft')],
      [5, t('dialog.pageNumber.position.bottomCenter')],
      [6, t('dialog.pageNumber.position.bottomRight')],
      [7, t('dialog.pageNumber.position.outsideTop')],
      [8, t('dialog.pageNumber.position.outsideBottom')],
      [9, t('dialog.pageNumber.position.insideTop')],
      [10, t('dialog.pageNumber.position.insideBottom')],
    ];
    for (const [value, label] of positions) this.positionSelect.add(new Option(label, String(value)));
    this.positionSelect.value = String(this.current.exists ? this.current.position ?? 0 : DEFAULT_POSITION);
    row.append(this.positionSelect);

    const dashRow = document.createElement('label');
    dashRow.style.display = 'flex';
    dashRow.style.alignItems = 'center';
    dashRow.style.gap = '6px';
    dashRow.style.marginTop = '12px';
    this.dashInput = document.createElement('input');
    this.dashInput.type = 'checkbox';
    this.dashInput.checked = this.current.dash === true;
    dashRow.append(this.dashInput, t('dialog.pageNumber.dash.label'));

    body.append(row, dashRow);
    return body;
  }

  show(): void {
    super.show();
    this.positionSelect.focus();
  }

  protected onConfirm(): boolean {
    const position = Number(this.positionSelect.value);
    if (position === 0 && !this.current.exists) return true;
    // 창에 없는 번호 모양(로마 숫자 등)은 문서의 값을 지킨다.
    const apply = () => this.wasm.setPageNumberPosition(
      this.sectionIndex, position, this.current.format ?? 0, this.dashInput.checked,
    );
    return applyThroughRouter({
      services: this.services,
      label: 'PageNumberDialog',
      operationType: 'setPageNumberPosition',
      operation: (ih) => { apply(); return ih.getCursorPosition(); },
      fallback: () => { apply(); this.eventBus.emit('document-changed'); },
    });
  }
}
