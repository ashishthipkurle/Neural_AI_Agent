import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeWorkspacePath } from '../../src/main/ipc/workspaceListing.js';

test('Canonical Path Normalization Test Suite', async (t) => {
  await t.test('1. Normalizes Windows drive letter to uppercase', () => {
    const res = normalizeWorkspacePath('d:\\All Projects\\My_Elgato_Steam_deck');
    assert.ok(res.startsWith('D:\\'), `Expected D:\\, got ${res}`);
  });

  await t.test('2. Handles spaces in directory names', () => {
    const res = normalizeWorkspacePath('D:/All Projects/My AI Agent/desktop');
    assert.ok(res.includes('All Projects'));
    assert.ok(!res.includes('%20'));
  });

  await t.test('3. Strips file:/// URI prefix and decodes URI components', () => {
    const res = normalizeWorkspacePath('file:///D:/All%20Projects/My_Elgato_Steam_deck');
    assert.ok(res.startsWith('D:\\') || res.startsWith('D:/'), `Expected Windows path, got ${res}`);
    assert.ok(res.includes('All Projects'), 'Should decode %20 to space');
  });

  await t.test('4. Strips redundant trailing slashes while preserving drive root', () => {
    const res = normalizeWorkspacePath('D:\\All Projects\\folder\\\\');
    assert.equal(res.endsWith('\\'), false, 'Should strip trailing backslash');

    const root = normalizeWorkspacePath('D:\\');
    assert.ok(root === 'D:\\' || root === 'D:/', 'Should keep drive root');
  });

  await t.test('5. Handles extended path prefix \\\\?\\', () => {
    const res = normalizeWorkspacePath('\\\\?\\D:\\All Projects\\My_Elgato_Steam_deck');
    assert.ok(res.includes('All Projects'));
  });
});
