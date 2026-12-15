import test from 'node:test';
import assert from 'node:assert/strict';

import { readMenuModel } from '../src/automation/menu-dom.ts';

// readMenuModel이 쓰는 표면만 흉내 낸 최소 요소(children·classList·dataset·querySelector*·textContent).
interface FakeEl {
  classes: string[];
  dataset: Record<string, string>;
  text: string;
  kids: FakeEl[];
}

function el(classes: string, opts: { cmd?: string; menu?: string; text?: string; kids?: FakeEl[] } = {}): FakeEl {
  const dataset: Record<string, string> = {};
  if (opts.cmd) dataset.cmd = opts.cmd;
  if (opts.menu) dataset.menu = opts.menu;
  return { classes: classes.split(' ').filter(Boolean), dataset, text: opts.text ?? '', kids: opts.kids ?? [] };
}

function descendants(node: FakeEl): FakeEl[] {
  return node.kids.flatMap((k) => [k, ...descendants(k)]);
}

function matches(node: FakeEl, selector: string): boolean {
  // 이 시험에 필요한 단일 클래스 선택자(".md-label" 등)만 지원한다.
  const parts = selector.trim().split(/\s+/);
  return parts.length === 1 && node.classes.includes(parts[0].slice(1));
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
      const found = descendants(node).find((d) => matches(d, sel));
      return found ? wrap(found) : null;
    },
    querySelectorAll: (sel: string) => descendants(node).filter((d) => matches(d, sel)).map(wrap),
  };
}

const item = (cmd: string, label: string, extra = '') =>
  el(`md-item ${extra}`, { cmd, kids: [el('md-label', { text: label })] });

test('메뉴 모델은 켜진 토글을 checked로, 구분선을 separator로 내고 고아 구분선은 버린다', () => {
  const view = el('menu-item', {
    menu: 'view',
    kids: [
      el('menu-title', { text: '보기' }),
      el('menu-dropdown', {
        kids: [
          el('md-sep'), // 맨 앞 고아 구분선
          item('view:zoom-in', '확대'),
          el('md-sep'),
          el('md-sep'), // 연속 구분선
          item('view:ctrl-mark', '조판 부호', 'active'),
          item('view:para-mark', '문단 부호'),
          el('md-sep'), // 맨 끝 고아 구분선
        ],
      }),
    ],
  });
  const root = el('menu-bar', { kids: [view] });
  const model = readMenuModel(wrap(root) as HTMLElement, () => true);

  assert.equal(model.length, 1);
  assert.equal(model[0].label, '보기');
  assert.deepEqual(model[0].items, [
    { commandId: 'view:zoom-in', label: '확대', enabled: true },
    { label: '', enabled: false, separator: true },
    { commandId: 'view:ctrl-mark', label: '조판 부호', enabled: true, checked: true },
    { commandId: 'view:para-mark', label: '문단 부호', enabled: true },
  ]);
});
