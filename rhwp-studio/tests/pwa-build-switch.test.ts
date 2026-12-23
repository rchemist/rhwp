import assert from 'node:assert/strict';
import test from 'node:test';

/** 빌드 설정을 스위치 값마다 새로 읽어 PWA 플러그인 이름만 모은다. */
async function pwaPlugins(withoutPwa: string | undefined): Promise<string[]> {
  const previous = process.env.RHWP_WITHOUT_PWA;
  if (withoutPwa === undefined) delete process.env.RHWP_WITHOUT_PWA;
  else process.env.RHWP_WITHOUT_PWA = withoutPwa;
  try {
    const config = (await import(`../vite.config.ts?pwa=${withoutPwa ?? 'default'}`)).default;
    return (config.plugins ?? [])
      .flat(Infinity)
      .filter(Boolean)
      .map((plugin: { name: string }) => plugin.name)
      .filter((name: string) => name.startsWith('vite-plugin-pwa'));
  } finally {
    if (previous === undefined) delete process.env.RHWP_WITHOUT_PWA;
    else process.env.RHWP_WITHOUT_PWA = previous;
  }
}

test('빌드 스위치가 없으면 PWA(service worker)를 만든다', async () => {
  assert.ok((await pwaPlugins(undefined)).length > 0);
});

test('RHWP_WITHOUT_PWA=1 이면 PWA 플러그인이 빠진다', async () => {
  assert.deepEqual(await pwaPlugins('1'), []);
});
