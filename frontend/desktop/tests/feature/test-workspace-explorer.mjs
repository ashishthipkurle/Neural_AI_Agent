import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { setupGroundTruthFixture, getFixturePath } from '../../test-fixtures/setup-fixture.mjs';
import { listDirSafe } from '../../src/main/ipc/workspaceListing.js';

test('Ground Truth Fixture & Explorer Expansion Test Suite', async (t) => {
  const fixtureRoot = setupGroundTruthFixture();

  await t.test('1. Fixture exists in directory with spaces in path', () => {
    assert.ok(fixtureRoot.includes('All Projects'), 'Path must contain space ("All Projects")');
    assert.ok(fs.existsSync(fixtureRoot), 'Fixture root must exist');
    assert.ok(fs.existsSync(path.join(fixtureRoot, 'decklink_app')), 'decklink_app must exist');
    assert.ok(fs.existsSync(path.join(fixtureRoot, 'decklink-server')), 'decklink-server must exist');
    assert.ok(fs.existsSync(path.join(fixtureRoot, 'update-deck.bat')), 'update-deck.bat must exist');
    assert.ok(fs.existsSync(path.join(fixtureRoot, 'DeckLink-Android.apk')), 'DeckLink-Android.apk must exist');
  });

  await t.test('2. Root listing includes folders and scripts correctly', async () => {
    const entries = await listDirSafe(fixtureRoot);
    const names = entries.map(e => e.name);

    assert.ok(names.includes('decklink_app'), 'Must list decklink_app');
    assert.ok(names.includes('decklink-server'), 'Must list decklink-server');
    assert.ok(names.includes('Prompt'), 'Must list Prompt');
    assert.ok(names.includes('build-apk.bat'), 'Must list build-apk.bat');
    assert.ok(names.includes('build-installer.bat'), 'Must list build-installer.bat');
    assert.ok(names.includes('DeckLink-Android.apk'), 'Must list DeckLink-Android.apk');
    assert.ok(names.includes('install.bat'), 'Must list install.bat');
    assert.ok(names.includes('run-server.bat'), 'Must list run-server.bat');
    assert.ok(names.includes('update-deck.bat'), 'Must list update-deck.bat');

    // Folders must come before files
    const firstFileIndex = entries.findIndex(e => e.kind === 'file');
    const lastDirIndex = entries.findLastIndex(e => e.kind === 'dir');
    assert.ok(lastDirIndex < firstFileIndex, 'Folders must sort before files');
  });

  await t.test('3. Expanding decklink_app returns all Flutter ground-truth entries with dimmed dotfiles/build', async () => {
    const decklinkAppDir = path.join(fixtureRoot, 'decklink_app');
    const entries = await listDirSafe(decklinkAppDir, fixtureRoot);
    const names = entries.map(e => e.name);

    const expectedEntries = [
      '.dart_tool', '.idea', 'android', 'build', 'ios', 'lib',
      'linux', 'macos', 'test', 'web', 'windows',
      '.flutter-plugins', '.flutter-plugins-dependencies', '.gitignore',
      '.metadata', 'analysis_options.yaml', 'decklink_app.iml',
      'pubspec.lock', 'pubspec.yaml', 'README.md'
    ];

    for (const expected of expectedEntries) {
      assert.ok(names.includes(expected), `decklink_app must contain ${expected}`);
    }

    // Verify dimmed status
    const dartTool = entries.find(e => e.name === '.dart_tool');
    assert.equal(dartTool?.isIgnored, true, '.dart_tool must be marked isIgnored');
    assert.equal(dartTool?.isHidden, true, '.dart_tool must be marked isHidden');

    const buildDir = entries.find(e => e.name === 'build');
    assert.equal(buildDir?.isIgnored, true, 'build must be marked isIgnored');

    const libDir = entries.find(e => e.name === 'lib');
    assert.equal(libDir?.isIgnored, false, 'lib must NOT be ignored');
  });

  await t.test('4. Expanding lib returns data, features, networking, app.dart, main.dart', async () => {
    const libDir = path.join(fixtureRoot, 'decklink_app', 'lib');
    const entries = await listDirSafe(libDir, fixtureRoot);
    const names = entries.map(e => e.name);

    assert.ok(names.includes('data'), 'lib must contain data');
    assert.ok(names.includes('features'), 'lib must contain features');
    assert.ok(names.includes('networking'), 'lib must contain networking');
    assert.ok(names.includes('app.dart'), 'lib must contain app.dart');
    assert.ok(names.includes('main.dart'), 'lib must contain main.dart');
  });

  await t.test('5. Expanding decklink-server returns .config, .vite, assets, node_modules, out, src', async () => {
    const serverDir = path.join(fixtureRoot, 'decklink-server');
    const entries = await listDirSafe(serverDir, fixtureRoot);
    const names = entries.map(e => e.name);

    assert.ok(names.includes('.config'), 'Must include .config');
    assert.ok(names.includes('.vite'), 'Must include .vite');
    assert.ok(names.includes('assets'), 'Must include assets');
    assert.ok(names.includes('node_modules'), 'Must include node_modules');
    assert.ok(names.includes('out'), 'Must include out');
    assert.ok(names.includes('src'), 'Must include src');
    assert.ok(names.includes('.gitignore'), 'Must include .gitignore');
    assert.ok(names.includes('package.json'), 'Must include package.json');

    const nodeModules = entries.find(e => e.name === 'node_modules');
    assert.equal(nodeModules?.isIgnored, true, 'node_modules must be marked isIgnored');
  });

  await t.test('6. Empty folder returns empty array [] (rendered as "(empty)" in UI)', async () => {
    const emptyDir = path.join(fixtureRoot, 'decklink_app', 'test');
    const entries = await listDirSafe(emptyDir, fixtureRoot);
    assert.equal(entries.length, 0, 'Empty folder must return 0 entries');
  });

  await t.test('7. Unreadable / non-existent folder throws descriptive error', async () => {
    const nonExistent = path.join(fixtureRoot, 'non_existent_folder_xyz');
    await assert.rejects(
      async () => await listDirSafe(nonExistent),
      /Can't read this folder: ENOENT/
    );
  });
});
