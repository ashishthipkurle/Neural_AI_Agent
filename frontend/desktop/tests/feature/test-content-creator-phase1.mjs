import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// Import configs
import {
  PLATFORMS_CONFIG,
  TONE_OPTIONS,
  LENGTH_OPTIONS,
  STYLE_OPTIONS
} from '../../src/renderer/src/components/ContentCreator/platformConfig.ts';

test('Content Creator - Phase 1 Foundations Test Suite', async (t) => {
  await t.test('1. Platform Configuration & Character Limits match specifications', () => {
    assert.equal(PLATFORMS_CONFIG.instagram.maxChars, 2200, 'Instagram limit must be 2200');
    assert.equal(PLATFORMS_CONFIG.instagram.maxHashtags, 30, 'Instagram max hashtags must be 30');
    assert.equal(PLATFORMS_CONFIG.linkedin.maxChars, 3000, 'LinkedIn limit must be 3000');
    assert.equal(PLATFORMS_CONFIG.twitter.maxChars, 280, 'Twitter/X limit must be 280');
    assert.equal(PLATFORMS_CONFIG.youtube.maxChars, 5000, 'YouTube description limit must be 5000');

    // Tab labels
    assert.deepEqual(PLATFORMS_CONFIG.instagram.tabs, ['Caption', 'Hashtags', 'Image prompt']);
    assert.deepEqual(PLATFORMS_CONFIG.linkedin.tabs, ['Post', 'Hashtags', 'Image prompt']);
    assert.deepEqual(PLATFORMS_CONFIG.twitter.tabs, ['Thread', 'Hashtags', 'Image prompt']);
    assert.deepEqual(PLATFORMS_CONFIG.youtube.tabs, ['Script', 'Title & description', 'Thumbnail prompt']);
    assert.deepEqual(PLATFORMS_CONFIG.blog.tabs, ['Article', 'SEO', 'Cover image prompt']);
    assert.deepEqual(PLATFORMS_CONFIG.email.tabs, ['Subject & body', 'Variants', 'Header image prompt']);
  });

  await t.test('2. Tones, Lengths, and Styles options completeness', () => {
    assert.equal(TONE_OPTIONS.length, 6);
    assert.ok(TONE_OPTIONS.includes('Provocative'));
    assert.ok(TONE_OPTIONS.includes('Inspirational'));

    assert.equal(LENGTH_OPTIONS.length, 4);
    assert.deepEqual(LENGTH_OPTIONS, ['Short', 'Medium', 'Long', 'Thread']);

    assert.equal(STYLE_OPTIONS.length, 6);
    assert.ok(STYLE_OPTIONS.includes('Storytelling'));
    assert.ok(STYLE_OPTIONS.includes('Listicle'));
  });

  await t.test('3. CSS Tokens & Aurora Glass styling definitions', () => {
    const cssPath = fs.existsSync('./frontend/desktop/src/renderer/src/components/ContentCreator/aurora-glass.css')
      ? './frontend/desktop/src/renderer/src/components/ContentCreator/aurora-glass.css'
      : '../../src/renderer/src/components/ContentCreator/aurora-glass.css';
    const cssContent = fs.readFileSync(path.resolve(cssPath), 'utf-8');

    // Dark theme tokens
    assert.ok(cssContent.includes('--cc-bg: #060811;'), 'Dark bg must be #060811');
    assert.ok(cssContent.includes('--cc-primary: #3b6cf0;'), 'Dark primary must be #3b6cf0');
    assert.ok(cssContent.includes('--cc-violet: #6d4ff0;'), 'Dark violet must be #6d4ff0');
    assert.ok(cssContent.includes('--cc-cyan: #22d3ee;'), 'Dark cyan must be #22d3ee');
    assert.ok(cssContent.includes('--cc-ready-green: #34e0a1;'), 'Live ready green must be #34e0a1');

    // Light theme tokens
    assert.ok(cssContent.includes('--cc-bg: #f4f7fd;'), 'Light bg must be #f4f7fd');
    assert.ok(cssContent.includes('--cc-primary: #2f5fe0;'), 'Light primary must be #2f5fe0');
    assert.ok(cssContent.includes('--cc-violet: #6a49f0;'), 'Light violet must be #6a49f0');
    assert.ok(cssContent.includes('--cc-cyan: #22c1dd;'), 'Light cyan must be #22c1dd');

    // Radii tokens
    assert.ok(cssContent.includes('--cc-radius-panel: 22px;'));
    assert.ok(cssContent.includes('--cc-radius-btn: 12px;'));
    assert.ok(cssContent.includes('--cc-radius-card: 14px;'));
    assert.ok(cssContent.includes('--cc-radius-composer: 22px;'));
    assert.ok(cssContent.includes('--cc-radius-send: 15px;'));

    // Animations & reduced motion
    assert.ok(cssContent.includes('cc-drift-1'));
    assert.ok(cssContent.includes('cc-drift-2'));
    assert.ok(cssContent.includes('cc-drift-3'));
    assert.ok(cssContent.includes('prefers-reduced-motion: reduce'));
    assert.ok(cssContent.includes('cc-reduce-effects'));
  });
});
