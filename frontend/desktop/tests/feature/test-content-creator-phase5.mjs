import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// Relative luminance calculation for WCAG AA compliance
function hexToRgb(hex) {
  const sanitized = hex.replace('#', '');
  const r = parseInt(sanitized.substring(0, 2), 16) / 255;
  const g = parseInt(sanitized.substring(2, 4), 16) / 255;
  const b = parseInt(sanitized.substring(4, 6), 16) / 255;
  return [r, g, b];
}

function getsRGB(c) {
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function getLuminance(hex) {
  const [r, g, b] = hexToRgb(hex);
  return 0.2126 * getsRGB(r) + 0.7152 * getsRGB(g) + 0.0722 * getsRGB(b);
}

function getContrastRatio(hex1, hex2) {
  const lum1 = getLuminance(hex1);
  const lum2 = getLuminance(hex2);
  const brightest = Math.max(lum1, lum2);
  const darkest = Math.min(lum1, lum2);
  return (brightest + 0.05) / (darkest + 0.05);
}

test('Phase 5 - WCAG AA Contrast Verification (Dark & Light Themes)', () => {
  // Dark Theme
  const darkBg = '#060811';
  const darkText = '#f4f1fa';
  const darkMuted = '#a29eb6';

  const darkTextRatio = getContrastRatio(darkText, darkBg);
  const darkMutedRatio = getContrastRatio(darkMuted, darkBg);

  assert.ok(darkTextRatio >= 7.0, `Dark text contrast must exceed AAA 7.0:1 (actual: ${darkTextRatio.toFixed(2)}:1)`);
  assert.ok(darkMutedRatio >= 4.5, `Dark muted text contrast must exceed AA 4.5:1 (actual: ${darkMutedRatio.toFixed(2)}:1)`);

  // Light Theme
  const lightBg = '#f4f7fd';
  const lightText = '#14192e';
  const lightMuted = '#6b6682';

  const lightTextRatio = getContrastRatio(lightText, lightBg);
  const lightMutedRatio = getContrastRatio(lightMuted, lightBg);

  assert.ok(lightTextRatio >= 7.0, `Light text contrast must exceed AAA 7.0:1 (actual: ${lightTextRatio.toFixed(2)}:1)`);
  assert.ok(lightMutedRatio >= 4.5, `Light muted text contrast must exceed AA 4.5:1 (actual: ${lightMutedRatio.toFixed(2)}:1)`);
});

test('Phase 5 - CSS Tokens & Motion Overrides Invariants', () => {
  const cssPath = path.resolve('frontend/desktop/src/renderer/src/components/ContentCreator/aurora-glass.css');
  assert.ok(fs.existsSync(cssPath), 'aurora-glass.css must exist');
  const css = fs.readFileSync(cssPath, 'utf8');

  // Verify prefers-reduced-motion media query
  assert.ok(css.includes('@media (prefers-reduced-motion: reduce)'), 'CSS must include prefers-reduced-motion media query');
  assert.ok(css.includes('.cc-reduce-effects'), 'CSS must include .cc-reduce-effects override class');
  assert.ok(css.includes('backdrop-filter: none !important'), 'Reduce effects must disable backdrop blurs');
  assert.ok(css.includes('--cc-primary:'), 'CSS must define --cc-primary variable');
  assert.ok(css.includes('--cc-violet:'), 'CSS must define --cc-violet variable');
  assert.ok(css.includes('--cc-cyan:'), 'CSS must define --cc-cyan variable');
});

test('Phase 5 - ARIA and Accessibility Markup Audit', () => {
  const sidebarPath = path.resolve('frontend/desktop/src/renderer/src/components/ContentCreator/ContentCreatorSidebar.tsx');
  const composerPath = path.resolve('frontend/desktop/src/renderer/src/components/ContentCreator/ContentCreatorComposer.tsx');
  const stagePath = path.resolve('frontend/desktop/src/renderer/src/components/ContentCreator/ContentCreatorStage.tsx');
  const viewPath = path.resolve('frontend/desktop/src/renderer/src/components/ContentCreator/ContentCreatorView.tsx');

  const sidebarContent = fs.readFileSync(sidebarPath, 'utf8');
  const composerContent = fs.readFileSync(composerPath, 'utf8');
  const stageContent = fs.readFileSync(stagePath, 'utf8');
  const viewContent = fs.readFileSync(viewPath, 'utf8');

  // Radiogroups and tabindices
  assert.ok(sidebarContent.includes('role="radiogroup"'), 'Sidebar must define radiogroups');
  assert.ok(sidebarContent.includes('role="radio"'), 'Sidebar options must have role="radio"');
  assert.ok(sidebarContent.includes('aria-checked='), 'Radio items must have aria-checked');
  assert.ok(sidebarContent.includes('tabIndex={isSelected ? 0 : -1}'), 'Roving tabindex must be implemented on radio options');

  // Live region for screen readers
  assert.ok(viewContent.includes('role="status"'), 'View must include live status region');
  assert.ok(viewContent.includes('aria-live="polite"'), 'Status region must have aria-live="polite"');

  // Textarea accessibility
  assert.ok(composerContent.includes('aria-label='), 'Composer textarea must have accessible aria-label');
  assert.ok(stageContent.includes('aria-label='), 'Stage must have accessible aria-label');
});
