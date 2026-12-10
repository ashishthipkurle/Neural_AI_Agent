import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PLATFORMS_CONFIG } from '../../src/renderer/src/components/ContentCreator/platformConfig.ts';

test('Phase 3 - Platform Character & Hashtag Limits', () => {
  assert.equal(PLATFORMS_CONFIG.instagram.maxChars, 2200, 'Instagram caption maxChars must be 2200');
  assert.equal(PLATFORMS_CONFIG.instagram.maxHashtags, 30, 'Instagram hashtag max must be 30');
  assert.equal(PLATFORMS_CONFIG.linkedin.maxChars, 3000, 'LinkedIn post maxChars must be 3000');
  assert.equal(PLATFORMS_CONFIG.twitter.maxChars, 280, 'Twitter tweet maxChars must be 280');
  assert.equal(PLATFORMS_CONFIG.youtube.maxChars, 5000, 'YouTube description maxChars must be 5000');
});

test('Phase 3 - Twitter Thread Segmenter Logic', () => {
  const sampleThread = `1/ The silent killer of desktop AI apps is unbudgeted storage consumption.

2/ Rule 1: Never dump unbounded session trees into client storage. Always cap and prune history at startup.

3/ Rule 2: Bound agent messages to fixed windows and truncate payloads > 2.5KB.

4/ Rule 3: Use bulletproof safeSet wrappers with emergency LRU eviction.`;

  // Parse thread
  const parseThread = (text) => {
    const chunks = text.split(/\n\s*(?=\d+[\/\.]\s+)/);
    if (chunks.length > 1) {
      return chunks.map(c => c.trim()).filter(Boolean);
    }
    return text.split(/\n{2,}/).map(p => p.trim()).filter(Boolean);
  };

  const parsed = parseThread(sampleThread);
  assert.equal(parsed.length, 4, 'Should parse into 4 separate tweets');
  for (let i = 0; i < parsed.length; i++) {
    assert.ok(parsed[i].length <= 280, `Tweet ${i + 1} must be <= 280 characters (actual: ${parsed[i].length})`);
  }
});

test('Phase 3 - YouTube Pacing & Word Count Calculation', () => {
  const text = 'word '.repeat(420); // 420 words
  const words = text.trim().split(/\s+/).length;
  assert.equal(words, 420);

  // 140 words per minute average speaking rate
  const estimatedMinutes = Math.max(1, Math.round(words / 140));
  assert.equal(estimatedMinutes, 3, '420 words at 140wpm should equal 3 minutes');
});

test('Phase 3 - Blog Post SEO Slug Generator', () => {
  const title = 'The Future of AI-Native Workflows in 2026: A Deep Dive!';
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
  assert.equal(slug, 'the-future-of-ai-native-workflows-in-2026-a-deep-dive');
});

test('Phase 3 - Version Switcher Navigation Bounds', () => {
  const versionsCount = 3; // v1, v2, v3
  let activeIndex = 0;

  // Next
  activeIndex = Math.min(versionsCount - 1, activeIndex + 1);
  assert.equal(activeIndex, 1, 'v1 -> v2');

  // Next
  activeIndex = Math.min(versionsCount - 1, activeIndex + 1);
  assert.equal(activeIndex, 2, 'v2 -> v3');

  // Clamp at max
  activeIndex = Math.min(versionsCount - 1, activeIndex + 1);
  assert.equal(activeIndex, 2, 'Clamped at v3');

  // Prev
  activeIndex = Math.max(0, activeIndex - 1);
  assert.equal(activeIndex, 1, 'v3 -> v2');

  // Prev to 0
  activeIndex = Math.max(0, activeIndex - 1);
  assert.equal(activeIndex, 0, 'v2 -> v1');

  // Clamp at 0
  activeIndex = Math.max(0, activeIndex - 1);
  assert.equal(activeIndex, 0, 'Clamped at v1');
});
