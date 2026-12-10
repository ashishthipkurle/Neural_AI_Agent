/**
 * Language and binary file detection for Neural Code IDE
 */

export const EXTENSION_TO_LANGUAGE: Record<string, string> = {
    // Web / JS / TS
    js: 'javascript',
    mjs: 'javascript',
    cjs: 'javascript',
    jsx: 'javascript',
    ts: 'typescript',
    mts: 'typescript',
    cts: 'typescript',
    tsx: 'typescript',
    html: 'html',
    htm: 'html',
    css: 'css',
    scss: 'scss',
    less: 'less',
    json: 'json',
    jsonc: 'json',

    // Flutter / Dart
    dart: 'dart',

    // Windows batch & shells
    bat: 'bat',
    cmd: 'bat',
    ps1: 'powershell',
    psm1: 'powershell',
    sh: 'shell',
    bash: 'shell',
    zsh: 'shell',

    // Config & markup
    yaml: 'yaml',
    yml: 'yaml',
    xml: 'xml',
    iml: 'xml',
    svg: 'xml',
    md: 'markdown',
    markdown: 'markdown',
    sql: 'sql',
    ini: 'ini',
    toml: 'toml',
    dockerfile: 'dockerfile',
    gitignore: 'ignore',

    // Backend & Native
    py: 'python',
    rs: 'rust',
    go: 'go',
    java: 'java',
    kt: 'kotlin',
    c: 'c',
    cpp: 'cpp',
    h: 'c',
    hpp: 'cpp',
    cs: 'csharp'
};

export const BINARY_EXTENSIONS = new Set([
    'apk', 'exe', 'dll', 'so', 'dylib', 'bin', 'iso',
    'png', 'jpg', 'jpeg', 'gif', 'bmp', 'ico', 'webp',
    'pdf', 'zip', 'tar', 'gz', '7z', 'rar',
    'mp3', 'wav', 'ogg', 'mp4', 'webm', 'mov', 'avi',
    'woff', 'woff2', 'ttf', 'eot', 'otf',
    'db', 'sqlite', 'sqlite3', 'db-wal', 'db-shm'
]);

export function isBinaryFile(filePath: string): boolean {
    if (!filePath) return false;
    const clean = filePath.split(/[?#]/)[0];
    const ext = clean.split('.').pop()?.toLowerCase() || '';
    return BINARY_EXTENSIONS.has(ext);
}

export function getLanguageForFile(filePath: string): string {
    if (!filePath) return 'plaintext';
    const filename = filePath.split(/[\\/]/).pop()?.split(/[?#]/)[0] || filePath;
    if (filename === '.gitignore') return 'ignore';
    if (filename.toLowerCase() === 'dockerfile') return 'dockerfile';
    const ext = filename.split('.').pop()?.toLowerCase() || '';
    return EXTENSION_TO_LANGUAGE[ext] || 'plaintext';
}
