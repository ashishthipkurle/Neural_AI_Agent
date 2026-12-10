import test from 'node:test';
import assert from 'node:assert/strict';
import { setupGroundTruthFixture, getFixturePath } from '../../test-fixtures/setup-fixture.mjs';
import { detectProjectFeatures } from '../../src/main/ipc/projectDetector.js';

test('Project Recognition & Manifest Detection Test Suite (Step E)', async (t) => {
  const fixtureRoot = setupGroundTruthFixture();

  await t.test('1. Recognizes Flutter app (decklink_app), Node/Electron server (decklink-server), and Windows batch scripts', () => {
    const info = detectProjectFeatures(fixtureRoot);

    assert.equal(info.hasFlutter, true, 'Must detect Flutter via pubspec.yaml');
    assert.equal(info.hasNodeElectron, true, 'Must detect Node/Electron via package.json');
    assert.equal(info.hasBatchScripts, true, 'Must detect Windows batch scripts via .bat files');

    assert.ok(info.projectTypes.some(p => p.includes('Flutter app')), 'Must include Flutter app');
    assert.ok(info.projectTypes.some(p => p.includes('Node/Electron server')), 'Must include Node/Electron server');
    assert.ok(info.projectTypes.some(p => p.includes('Windows batch scripts')), 'Must include Windows batch scripts');

    assert.ok(info.greeting.includes('Opened My_Elgato_Steam_deck:'));
    assert.ok(info.greeting.includes('files indexed.'));
    assert.ok(info.fileCount > 10, 'File count must be indexed');
  });
});
