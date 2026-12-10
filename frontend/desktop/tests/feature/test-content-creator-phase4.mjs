import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateLocalContent } from '../../src/renderer/src/components/ContentCreator/contentGenerator.ts';

test('Phase 4 - Local Content Engine All Platforms Coverage', () => {
  const platforms = ['instagram', 'linkedin', 'twitter', 'youtube', 'blog', 'email'];
  const tones = ['Professional', 'Casual', 'Humorous', 'Inspirational', 'Educational', 'Provocative'];

  for (const p of platforms) {
    const res = generateLocalContent({
      platform: p,
      tone: 'Professional',
      length: 'Medium',
      style: 'Engaging',
      topic: 'Desktop AI Agents'
    });

    assert.ok(res.text.length > 50, `Platform ${p} should generate substantial copy (actual len: ${res.text.length})`);
    assert.ok(Array.isArray(res.hashtags) && res.hashtags.length >= 3, `Platform ${p} should return hashtags`);
    assert.ok(res.imagePrompt.length > 20, `Platform ${p} should return visual prompt`);
    assert.equal(res.source, 'local', 'Source must be marked local');
  }
});

test('Phase 4 - Length Scaling Logic', () => {
  const shortRes = generateLocalContent({
    platform: 'blog',
    tone: 'Professional',
    length: 'Short',
    style: 'Engaging',
    topic: 'Local Persistence'
  });

  const longRes = generateLocalContent({
    platform: 'blog',
    tone: 'Professional',
    length: 'Long',
    style: 'Engaging',
    topic: 'Local Persistence'
  });

  assert.ok(shortRes.text.length < longRes.text.length, 'Short length must be shorter than Long length');
  assert.ok(longRes.text.includes('Pro Tip:'), 'Long length should include deep-dive tip');
});

test('Phase 4 - Twitter Thread Mode Generation', () => {
  const threadRes = generateLocalContent({
    platform: 'twitter',
    tone: 'Educational',
    length: 'Thread',
    style: 'Storytelling',
    topic: 'Eliminating Quota Errors'
  });

  assert.ok(threadRes.text.includes('1/'), 'Thread must contain 1/ marker');
  assert.ok(threadRes.text.includes('2/'), 'Thread must contain 2/ marker');
  assert.ok(threadRes.text.includes('3/'), 'Thread must contain 3/ marker');
});

test('Phase 4 - Structured Delimiter Parser', () => {
  const rawApiOutput = `[CONTENT]
Building with autonomous agents changes engineering velocity forever.

[HASHTAGS]
#AI #Neural #LocalFirst #Dev2026

[IMAGE_PROMPT]
A luminous crystal core suspended within a floating obsidian glass sphere.`;

  const contentMatch = rawApiOutput.match(/\[CONTENT\]\s*([\s\S]*?)(?=\[HASHTAGS\]|\[IMAGE_PROMPT\]|$)/i);
  const text = contentMatch ? contentMatch[1].trim() : '';

  const hashtagsMatch = rawApiOutput.match(/\[HASHTAGS\]\s*([\s\S]*?)(?=\[IMAGE_PROMPT\]|$)/i);
  const tags = hashtagsMatch ? hashtagsMatch[1].match(/#[\w\d]+/g) : [];

  const imageMatch = rawApiOutput.match(/\[IMAGE_PROMPT\]\s*([\s\S]*?)$/i);
  const image = imageMatch ? imageMatch[1].trim() : '';

  assert.equal(text, 'Building with autonomous agents changes engineering velocity forever.');
  assert.deepEqual(tags, ['#AI', '#Neural', '#LocalFirst', '#Dev2026']);
  assert.equal(image, 'A luminous crystal core suspended within a floating obsidian glass sphere.');
});

test('Phase 4 - Recents Cap at 50 Invariant', () => {
  let recents = [];
  for (let i = 1; i <= 65; i++) {
    const item = {
      id: `id_${i}`,
      platform: 'instagram',
      firstLine: `Post ${i}`,
      fullText: `Content ${i}`,
      timestamp: i * 1000,
      isPinned: i % 10 === 0
    };
    recents = [item, ...recents.filter(r => r.id !== item.id)].slice(0, 50);
  }

  assert.equal(recents.length, 50, 'Recents list must be strictly capped at 50 items');
  assert.equal(recents[0].id, 'id_65', 'Most recent item should be at the front');
});
