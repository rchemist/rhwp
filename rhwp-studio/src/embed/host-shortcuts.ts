/**
 * 호스트 소유 단축키(`host-shortcut-v1`) — 맥 작업대 같은 임베드 호스트가 문서 수명주기
 * 단축키를 대신 받는 통로.
 *
 * 호스트는 connect 메시지의 `hostShortcuts` 로 원하는 아이디만 선언한다. 선언된 단축키는
 * studio 안의 **모든** 키보드 경로(InputHandler·전역 단축키·셀 선택 Ctrl+Shift+S 포함,
 * 문서 로드 전과 한글 IME 키에서도)에서 문서 capture 단계에서 가로채진다:
 * preventDefault로 브라우저 기본 동작과(WKWebView에서는 네이티브 메뉴 가속기로 새는 것까지)
 * 막고, studio 자체 커맨드 실행 대신 호스트에게 `hostShortcut` 이벤트를 보낸다.
 *
 * allowlist는 studio 단축키 맵이 만드는 파일 수명주기 아이디와, studio에는 커맨드가 없는
 * 호스트 전용 `file:close` 로 이루어진다. `file:page-setup`(F7, 수정자 없음)과
 * export-As 계열은 대화상자·다운로드 표면이라 대신 받지 않는다.
 */

/** 호스트가 대신 받을 수 있는 커맨드 아이디. 이 외의 값은 정규화에서 버린다. */
export const HOST_SHORTCUT_COMMAND_IDS: readonly string[] = [
  'file:save',
  'file:save-as',
  'file:open',
  'file:print',
  'file:new-doc',
  'file:close',
];

const HOST_SHORTCUT_ID_SET = new Set(HOST_SHORTCUT_COMMAND_IDS);

/**
 * connect 메시지로 실려 온 `hostShortcuts` 값을 allowlist로 정규화한다.
 * 문자열이 아닌 값·allowlist 밖 아이디·중복은 버리고, 순서는 첫 등장을 유지한다.
 */
export function normalizeHostShortcutIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string' || entry.length === 0 || entry.length > 128) continue;
    if (!HOST_SHORTCUT_ID_SET.has(entry) || seen.has(entry)) continue;
    seen.add(entry);
    ids.push(entry);
  }
  return ids;
}

/** KeyboardEvent에서 호스트 단축키 판정에 쓰는 부분 — 순수 함수 테스트용 구조적 타입. */
export interface HostShortcutKeyEventLike {
  key: string;
  code: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

/**
 * 눌린 키를 호스트가 선언한 커맨드 아이디로 옮긴다. 해당하지 않으면 null.
 *
 * studio 단축키 맵과 같은 조합을 쓴다(한글 IME 키 포함, `code` 물리키 폴백 포함 — IME
 * 조합 중에는 `key`가 한글 자모나 'Process' 로 오고 물리키만 `code` 로 남는다).
 * 수정자는 ctrl|meta를 같은 "주 수정자"로 본다(macOS Cmd, 그 외 Ctrl —
 * chrome-mode의 isEmbedSwallowedFileShortcut 과 같은 관습).
 */
export function resolveHostShortcutId(
  event: HostShortcutKeyEventLike,
  claimed: ReadonlySet<string>,
): string | null {
  const key = event.key.toLowerCase();
  const code = event.code;
  const primary = event.ctrlKey || event.metaKey;
  let id: string | null = null;
  if (primary && !event.altKey) {
    if (!event.shiftKey) {
      // 저장 / 열기 / 인쇄 / 탭 닫기
      if (key === 's' || key === 'ㄴ' || code === 'KeyS') id = 'file:save';
      else if (key === 'o' || key === 'ㅐ' || code === 'KeyO') id = 'file:open';
      else if (key === 'p' || key === 'ㅔ' || code === 'KeyP') id = 'file:print';
      else if (key === 'w' || key === 'ㅈ' || code === 'KeyW') id = 'file:close';
    } else if (key === 's' || key === 'ㄴ' || key === 'ㅆ' || code === 'KeyS') {
      id = 'file:save-as';
    }
  } else if (event.altKey && !primary && !event.shiftKey) {
    // 새 문서 — 전역 단축키 핸들러의 Alt+N/ㅜ 와 같은 조합
    if (key === 'n' || key === 'ㅜ' || code === 'KeyN') id = 'file:new-doc';
  }
  return id !== null && claimed.has(id) ? id : null;
}

/** connect에서 정규화된 선언 목록을 받아 capture 키다운을 호스트 이벤트로 바꾼다. */
export interface HostShortcutRouter {
  /** 현재 선언된 아이디(호스트가 연결을 정리하면 빈다). */
  readonly claimed: ReadonlySet<string>;
  /** 연결마다 다시 설정한다. 선언이 비면 라우터는 비활성된다. */
  configure(ids: readonly string[], post: ((commandId: string) => void) | null): void;
  /** 연결 정리 — 선언과 발신 함수를 모두 떼어 아무것도 가로채지 않게 한다. */
  reset(): void;
  /**
   * 문서 capture 단계 키다운 핸들러에서 부른다. 선언된 단축키였으면 preventDefault +
   * stopImmediatePropagation으로 다른 모든 키보드 경로를 막고 호스트에게 보낸 뒤 true.
   */
  handleCaptureKeydown(event: KeyboardEvent): boolean;
}

export function createHostShortcutRouter(): HostShortcutRouter {
  let claimed: ReadonlySet<string> = new Set();
  let post: ((commandId: string) => void) | null = null;
  return {
    get claimed() {
      return claimed;
    },
    configure(ids, postFn) {
      const next = new Set(normalizeHostShortcutIds(ids));
      claimed = next;
      post = next.size > 0 ? postFn : null;
    },
    reset() {
      claimed = new Set();
      post = null;
    },
    handleCaptureKeydown(event) {
      if (claimed.size === 0) return false;
      const id = resolveHostShortcutId(event, claimed);
      if (id === null) return false;
      event.preventDefault();
      event.stopImmediatePropagation();
      post?.(id);
      return true;
    },
  };
}
