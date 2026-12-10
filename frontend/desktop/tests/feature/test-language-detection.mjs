import test from 'node:test';
import assert from 'node:assert/strict';
import { getLanguageForFile, isBinaryFile } from '../../src/renderer/src/lib/languageMap.ts';

test('Language Detection & Binary Guard Test Suite (Step E)', async (t) => {
  await t.test('1. Correctly maps project file extensions to Monaco language IDs', () => {
    assert.equal(getLanguageForFile('update-deck.bat'), 'bat');
    assert.equal(getLanguageForFile('install.cmd'), 'bat');
    assert.equal(getLanguageForFile('lib/main.dart'), 'dart');
    assert.equal(getLanguageForFile('pubspec.yaml'), 'yaml');
    assert.equal(getLanguageForFile('analysis_options.yml'), 'yaml');
    assert.equal(getLanguageForFile('decklink_app.iml'), 'xml');
    assert.equal(getLanguageForFile('.gitignore'), 'ignore');
    assert.equal(getLanguageForFile('README.md'), 'markdown');
    assert.equal(getLanguageForFile('src/index.ts'), 'typescript');
  });

  await t.test('2. Guards binary files (.apk, .exe, .png, .zip) from text corruption', () => {
    assert.equal(isBinaryFile('DeckLink-Android.apk'), true);
    assert.equal(isBinaryFile('app-release.apk'), true);
    assert.equal(isBinaryFile('installer.exe'), true);
    assert.equal(isBinaryFile('icon.png'), true);
    assert.equal(isBinaryFile('bundle.zip'), true);

    // Code files must NOT be flagged as binary
    assert.equal(isBinaryFile('main.dart'), false);
    assert.equal(isBinaryFile('update-deck.bat'), false);
    assert.equal(isBinaryFile('package.json'), false);
  });
});
