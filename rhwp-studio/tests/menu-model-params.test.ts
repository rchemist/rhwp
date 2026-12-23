import test from 'node:test';
import assert from 'node:assert/strict';

import { readMenuModel } from '../src/automation/menu-dom.ts';

// readMenuModel이 쓰는 표면만 흉내 낸 최소 요소. 선택자는 ".class" 와 ".class tag" 만 지원한다.
interface FakeEl {
  tag: string;
  classes: string[];
  dataset: Record<string, string>;
  text: string;
  kids: FakeEl[];
}

function el(
  classes: string,
  { tag = 'div', dataset = {}, text = '', kids = [] }: Partial<Omit<FakeEl, 'classes'>> = {},
): FakeEl {
  return { tag, classes: classes.split(' ').filter(Boolean), dataset, text, kids };
}

const descendants = (node: FakeEl): FakeEl[] => node.kids.flatMap((k) => [k, ...descendants(k)]);

function find(node: FakeEl, selector: string): FakeEl[] {
  const [cls, tag] = selector.trim().split(/\s+/);
  const byClass = descendants(node).filter((d) => d.classes.includes(cls.slice(1)));
  return tag ? byClass.flatMap((d) => descendants(d).filter((c) => c.tag === tag)) : byClass;
}

function wrap(node: FakeEl): unknown {
  return {
    dataset: node.dataset,
    get textContent() {
      return [node.text, ...descendants(node).map((d) => d.text)].join('');
    },
    get children() {
      return node.kids.map(wrap);
    },
    classList: { contains: (c: string) => node.classes.includes(c) },
    querySelector: (sel: string) => {
      const found = find(node, sel)[0];
      return found ? wrap(found) : null;
    },
    querySelectorAll: (sel: string) => find(node, sel).map(wrap),
  };
}

const template = (templateId: string, text: string, bold = false) =>
  el('md-item', {
    dataset: { cmd: 'page:apply-hf-template', isHeader: 'true', applyTo: '0', templateId },
    kids: [el('md-label', bold ? { kids: [el('', { tag: 'b', text })] } : { text })],
  });

/** index.html 의 머리말 서브메뉴처럼 컨테이너에 `disabled` 가 박힌 메뉴. */
function headerMenu(): HTMLElement {
  const sub = (classes: string, label: string, kids: FakeEl[]) =>
    el(classes, { kids: [el('md-label', { text: label }), el('md-sub-panel', { kids })] });
  const page = el('menu-item', {
    dataset: { menu: 'page' },
    kids: [
      el('menu-title', { text: '쪽' }),
      el('menu-dropdown', {
        kids: [
          sub('md-sub disabled', '머리말', [
            sub('md-sub', '양쪽', [template('1', '왼쪽 쪽 번호'), template('6', '왼쪽 쪽 번호', true)]),
          ]),
          el('md-item', { dataset: { cmd: 'page:break' }, kids: [el('md-label', { text: '쪽 나누기' })] }),
        ],
      }),
    ],
  });
  return wrap(el('menu-bar', { kids: [page] })) as HTMLElement;
}

test('메뉴 모델은 항목의 data-* 값을 params 로 싣고 굵은 항목을 표시한다', () => {
  const [header, pageBreak] = readMenuModel(headerMenu(), () => true)[0].items;
  const [plain, bold] = header.submenu![0].submenu!;

  assert.deepEqual(plain.params, { isHeader: 'true', applyTo: '0', templateId: '1' });
  assert.deepEqual(bold.params, { isHeader: 'true', applyTo: '0', templateId: '6' });
  assert.equal(plain.bold, undefined);
  assert.equal(bold.bold, true);
  assert.equal('params' in pageBreak, false);
});

test('서브메뉴 활성은 남은 disabled 클래스가 아니라 하위 항목으로 정한다', () => {
  const on = readMenuModel(headerMenu(), () => true)[0].items[0];
  assert.equal(on.enabled, true);
  assert.equal(on.submenu![0].enabled, true);

  const off = readMenuModel(headerMenu(), () => false)[0].items[0];
  assert.equal(off.enabled, false);
});
