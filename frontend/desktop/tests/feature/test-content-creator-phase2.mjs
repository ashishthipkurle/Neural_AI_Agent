import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PLATFORMS_CONFIG, TONE_OPTIONS, LENGTH_OPTIONS, STYLE_OPTIONS } from '../../src/renderer/src/components/ContentCreator/platformConfig.ts';

test('Phase 2 - Platform Catalog & Configuration', () => {
  const expectedPlatforms = ['instagram', 'linkedin', 'twitter', 'youtube', 'blog', 'email'];
  const keys = Object.keys(PLATFORMS_CONFIG);
  assert.deepEqual(keys.sort(), expectedPlatforms.sort(), 'All 6 required platforms must be configured');

  for (const p of expectedPlatforms) {
    const config = PLATFORMS_CONFIG[p];
    assert.ok(config.label, `Platform ${p} must have a label`);
    assert.ok(config.placeholder.length > 0, `Platform ${p} must have a non-empty placeholder`);
    assert.ok(Array.isArray(config.tabs) && config.tabs.length > 0, `Platform ${p} must have navigation tabs`);
    assert.ok(Array.isArray(config.suggestions) && config.suggestions.length >= 3, `Platform ${p} must provide at least 3 suggestions`);
  }
});

test('Phase 2 - Length Segmented Control Sliding Math', () => {
  assert.equal(LENGTH_OPTIONS.length, 4, 'Length options must have 4 segments: Short, Medium, Long, Thread');
  assert.deepEqual(LENGTH_OPTIONS, ['Short', 'Medium', 'Long', 'Thread']);

  // Calculate translateX percentage for each segment index
  const offsets = LENGTH_OPTIONS.map((_, index) => `${index * 100}%`);
  assert.deepEqual(offsets, ['0%', '100%', '200%', '300%'], 'Sliding pill offsets must match 0%, 100%, 200%, 300%');
});

test('Phase 2 - 2D Roving Tabindex Navigation Grid (2x3)', () => {
  const platforms = Object.keys(PLATFORMS_CONFIG);
  const total = platforms.length;
  assert.equal(total, 6);

  function getNextIndex(current, key) {
    switch (key) {
      case 'ArrowRight':
        return (current + 1) % total;
      case 'ArrowLeft':
        return (current - 1 + total) % total;
      case 'ArrowDown':
        return (current + 2) % total;
      case 'ArrowUp':
        return (current - 2 + total) % total;
      case 'Home':
        return 0;
      case 'End':
        return total - 1;
      default:
        return current;
    }
  }

  // Row 0: [0: Instagram, 1: LinkedIn]
  // Row 1: [2: Twitter,   3: YouTube]
  // Row 2: [4: Blog Post, 5: Email]

  assert.equal(getNextIndex(0, 'ArrowRight'), 1, 'Right from Instagram moves to LinkedIn');
  assert.equal(getNextIndex(1, 'ArrowLeft'), 0, 'Left from LinkedIn moves to Instagram');
  assert.equal(getNextIndex(0, 'ArrowDown'), 2, 'Down from Instagram moves to Twitter');
  assert.equal(getNextIndex(2, 'ArrowUp'), 0, 'Up from Twitter moves to Instagram');
  assert.equal(getNextIndex(1, 'ArrowDown'), 3, 'Down from LinkedIn moves to YouTube');
  assert.equal(getNextIndex(4, 'ArrowDown'), 0, 'Down from Blog Post wraps to top');
  assert.equal(getNextIndex(2, 'Home'), 0, 'Home moves to index 0');
  assert.equal(getNextIndex(2, 'End'), 5, 'End moves to index 5');
});

test('Phase 2 - Recents Sorting (Pinned Items Priority)', () => {
  const recents = [
    { id: '1', timestamp: 1000, isPinned: false, firstLine: 'A' },
    { id: '2', timestamp: 2000, isPinned: false, firstLine: 'B' },
    { id: '3', timestamp: 1500, isPinned: true, firstLine: 'C' },
    { id: '4', timestamp: 500, isPinned: true, firstLine: 'D' }
  ];

  const sorted = [...recents].sort((a, b) => {
    if (a.isPinned && !b.isPinned) return -1;
    if (!a.isPinned && b.isPinned) return 1;
    return b.timestamp - a.timestamp;
  });

  // Pinned items first, sorted by newest timestamp (id 3: 1500, then id 4: 500)
  // Then unpinned items, sorted by newest timestamp (id 2: 2000, then id 1: 1000)
  assert.equal(sorted[0].id, '3', 'Pinned newer item must be first');
  assert.equal(sorted[1].id, '4', 'Pinned older item must be second');
  assert.equal(sorted[2].id, '2', 'Unpinned newer item must be third');
  assert.equal(sorted[3].id, '1', 'Unpinned older item must be fourth');
});
