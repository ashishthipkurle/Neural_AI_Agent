import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execSync } from 'node:child_process';

export function getFixturePath() {
  return path.join(os.tmpdir(), 'All Projects', 'My_Elgato_Steam_deck');
}

export function setupGroundTruthFixture() {
  const root = getFixturePath();
  if (
    fs.existsSync(path.join(root, 'DeckLink-Android.apk')) &&
    fs.existsSync(path.join(root, 'decklink-server', 'package.json')) &&
    fs.existsSync(path.join(root, 'decklink_app', 'android')) &&
    fs.existsSync(path.join(root, 'decklink_app', 'test')) &&
    fs.existsSync(path.join(root, 'decklink-server', '.config'))
  ) {
    return root;
  }
  fs.mkdirSync(root, { recursive: true });

  // 1. Root batch files and apk
  fs.writeFileSync(path.join(root, 'build-apk.bat'), '@echo off\r\necho Building DeckLink APK...\r\n');
  fs.writeFileSync(path.join(root, 'build-installer.bat'), '@echo off\r\necho Building Installer...\r\n');
  fs.writeFileSync(path.join(root, 'install.bat'), '@echo off\r\necho Installing DeckLink...\r\n');
  fs.writeFileSync(path.join(root, 'run-server.bat'), '@echo off\r\necho Starting server...\r\n');
  fs.writeFileSync(path.join(root, 'update-deck.bat'), '@echo off\r\necho Updating decklink stream deck...\r\n');
  fs.writeFileSync(path.join(root, 'DeckLink-Android.apk'), Buffer.from('PK\x03\x04MockApkZipData'));

  // Prompt/ dir
  fs.mkdirSync(path.join(root, 'Prompt'), { recursive: true });
  fs.writeFileSync(path.join(root, 'Prompt', 'notes.md'), '# Development notes\r\n');

  // 2. decklink_app (Flutter)
  const appDir = path.join(root, 'decklink_app');
  fs.mkdirSync(path.join(appDir, '.dart_tool'), { recursive: true });
  fs.writeFileSync(path.join(appDir, '.dart_tool', 'package_config.json'), '{}');

  fs.mkdirSync(path.join(appDir, '.idea'), { recursive: true });
  fs.writeFileSync(path.join(appDir, '.idea', 'workspace.xml'), '<project></project>');

  fs.mkdirSync(path.join(appDir, 'android'), { recursive: true });
  fs.mkdirSync(path.join(appDir, 'build'), { recursive: true });
  fs.mkdirSync(path.join(appDir, 'ios'), { recursive: true });
  
  // lib/
  const libDir = path.join(appDir, 'lib');
  fs.mkdirSync(path.join(libDir, 'data'), { recursive: true });
  fs.writeFileSync(path.join(libDir, 'data', 'repo.dart'), '// Data repository\n');

  fs.mkdirSync(path.join(libDir, 'features'), { recursive: true });
  fs.writeFileSync(path.join(libDir, 'features', 'button_grid.dart'), '// Button grid feature\n');

  fs.mkdirSync(path.join(libDir, 'networking'), { recursive: true });
  fs.writeFileSync(path.join(libDir, 'networking', 'client.dart'), '// Network client\n');

  fs.writeFileSync(path.join(libDir, 'app.dart'), '// App widget\n');
  fs.writeFileSync(path.join(libDir, 'main.dart'), 'void main() => runApp(const MyApp());\n');

  fs.mkdirSync(path.join(appDir, 'linux'), { recursive: true });
  fs.mkdirSync(path.join(appDir, 'macos'), { recursive: true });
  fs.mkdirSync(path.join(appDir, 'test'), { recursive: true });
  fs.mkdirSync(path.join(appDir, 'web'), { recursive: true });
  fs.mkdirSync(path.join(appDir, 'windows'), { recursive: true });

  fs.writeFileSync(path.join(appDir, '.flutter-plugins'), 'mock_plugin=path\n');
  fs.writeFileSync(path.join(appDir, '.flutter-plugins-dependencies'), '{}');
  fs.writeFileSync(path.join(appDir, '.gitignore'), '.dart_tool/\nbuild/\n');
  fs.writeFileSync(path.join(appDir, '.metadata'), 'version: 1\n');
  fs.writeFileSync(path.join(appDir, 'analysis_options.yaml'), 'include: package:flutter_lints/flutter.yaml\n');
  fs.writeFileSync(path.join(appDir, 'decklink_app.iml'), '<module />\n');
  fs.writeFileSync(path.join(appDir, 'pubspec.lock'), '# lockfile\n');
  fs.writeFileSync(path.join(appDir, 'pubspec.yaml'), 'name: decklink_app\ndescription: Flutter DeckLink client\n');
  fs.writeFileSync(path.join(appDir, 'README.md'), '# DeckLink Flutter Client\n');

  // 3. decklink-server (Node / Electron style)
  const serverDir = path.join(root, 'decklink-server');
  fs.mkdirSync(path.join(serverDir, '.config'), { recursive: true });
  fs.mkdirSync(path.join(serverDir, '.vite'), { recursive: true });
  fs.mkdirSync(path.join(serverDir, 'assets'), { recursive: true });
  fs.mkdirSync(path.join(serverDir, 'node_modules'), { recursive: true });
  fs.mkdirSync(path.join(serverDir, 'out'), { recursive: true });
  fs.mkdirSync(path.join(serverDir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(serverDir, 'src', 'index.ts'), '// Server entry\n');
  fs.writeFileSync(path.join(serverDir, '.gitignore'), 'node_modules/\nout/\n');
  fs.writeFileSync(path.join(serverDir, 'package.json'), JSON.stringify({
    name: 'decklink-server',
    version: '1.0.0',
    scripts: { start: 'node out/index.js' }
  }, null, 2));

  // 4. Initialize git repo on branch master
  try {
    execSync('git init -b master', { cwd: root, stdio: 'ignore' });
  } catch {
    // Older git versions
    execSync('git init', { cwd: root, stdio: 'ignore' });
    try { execSync('git checkout -b master', { cwd: root, stdio: 'ignore' }); } catch {}
  }
  execSync('git config user.name "Test User"', { cwd: root, stdio: 'ignore' });
  execSync('git config user.email "test@example.com"', { cwd: root, stdio: 'ignore' });
  execSync('git add .', { cwd: root, stdio: 'ignore' });
  try {
    execSync('git commit -m "initial commit" --allow-empty', { cwd: root, stdio: 'ignore' });
  } catch {}

  return root;
}

if (process.argv[1]?.endsWith('setup-fixture.mjs')) {
  const p = setupGroundTruthFixture();
  console.log('Ground truth fixture created at:', p);
}
