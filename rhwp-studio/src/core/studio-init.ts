/**
 * Studio 초기화 실패 계약. initialize()는 실패를 화면에 알리고 resolve하므로, 임베드 호스트에는
 * ready()가 원인을 담아 거절해야 한다 — 성공으로 답하면 첫 loadFile에서야 초기화되지 않은
 * wasm glue의 TypeError(`__wbindgen_malloc`)가 난다.
 */
export const STUDIO_INIT_FAILED = 'STUDIO_INIT_FAILED';

export class StudioInitializationError extends Error {
  readonly code = STUDIO_INIT_FAILED;
  constructor(cause: string) {
    super(`Studio initialization failed: ${cause}`);
    this.name = 'StudioInitializationError';
  }
}

export function describeInitError(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

/** wasm 초기화를 한 번 더 해 본다(받기 실패 같은 일시 오류). 두 번째도 실패하면 두 원인을 함께 던진다. */
export async function initializeWasmWithRetry(
  initialize: () => Promise<void>,
  warn: (message: string) => void = (message) => console.warn(message),
): Promise<void> {
  try {
    await initialize();
    return;
  } catch (first) {
    warn(`[main] WASM 초기화 실패, 한 번 더 시도: ${describeInitError(first)}`);
    try {
      await initialize();
    } catch (second) {
      throw new Error(`WASM ${describeInitError(second)} (first attempt: ${describeInitError(first)})`);
    }
  }
}

/** initialize()가 남긴 실패 원인이 있으면 던진다. */
export function assertStudioInitialized(initializationError: string | null): void {
  if (initializationError !== null) throw new StudioInitializationError(initializationError);
}
