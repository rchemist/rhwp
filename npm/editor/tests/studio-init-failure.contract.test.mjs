import test from 'node:test';
import assert from 'node:assert/strict';

import { RhwpEditor } from '../index.js';

test('_waitReady surfaces an initialization failure at once, keeping its cause', async () => {
  let asked = 0;
  const failure = Object.assign(new Error('Studio initialization failed: WASM TypeError: Failed to fetch'), {
    code: 'STUDIO_INIT_FAILED',
  });
  const editor = new RhwpEditor({}, { request: () => { asked += 1; return Promise.reject(failure); } });
  await assert.rejects(editor._waitReady(), (error) => error === failure);
  assert.equal(asked, 1);
});

test('_waitReady still retries while the studio is not answering yet', async () => {
  let asked = 0;
  const editor = new RhwpEditor({}, {
    request: () => {
      asked += 1;
      return asked === 1 ? Promise.reject(new Error('Request timeout: ready')) : Promise.resolve(true);
    },
  });
  await editor._waitReady();
  assert.equal(asked, 2);
});
