import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

test('Rule 6: Never use process.cwd() or __dirname to locate project data in any service', async (t) => {
  const serviceDirs = [
    path.join(process.cwd(), 'desktop', 'src', 'main', 'ipc'),
    path.join(process.cwd(), 'desktop', 'src', 'main', 'services')
  ];

  for (const dir of serviceDirs) {
    if (!fs.existsSync(dir)) continue;
    const files = fs.readdirSync(dir).filter(f => f.endsWith('.ts') || f.endsWith('.js'));
    for (const file of files) {
      const fullPath = path.join(dir, file);
      const content = fs.readFileSync(fullPath, 'utf8');

      assert.equal(
        content.includes('process.cwd()'),
        false,
        `Service file "${file}" must NEVER use process.cwd() to resolve project paths!`
      );

      assert.equal(
        content.includes('__dirname') && !file.includes('index.ts'),
        false,
        `Service file "${file}" must NEVER use __dirname to resolve project paths!`
      );
    }
  }
});
