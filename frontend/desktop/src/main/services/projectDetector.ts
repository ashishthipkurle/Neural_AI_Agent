import fs from 'node:fs';
import path from 'node:path';
import { normalizeWorkspacePath } from './canonicalPath';

export interface DetectedProjectInfo {
    rootPath: string;
    projectName: string;
    projectTypes: string[];
    summary: string;
    greeting: string;
    fileCount: number;
    hasFlutter: boolean;
    hasNodeElectron: boolean;
    hasAndroid: boolean;
    hasBatchScripts: boolean;
}

export function detectProjectFeatures(rootPath: string): DetectedProjectInfo {
    const normRoot = normalizeWorkspacePath(rootPath);
    const projectName = path.basename(normRoot) || 'Workspace';

    const projectTypes: string[] = [];
    let fileCount = 0;
    let hasFlutter = false;
    let hasNodeElectron = false;
    let hasAndroid = false;
    let hasBatchScripts = false;

    if (!fs.existsSync(normRoot)) {
        return {
            rootPath: normRoot,
            projectName,
            projectTypes: [],
            summary: 'Empty workspace',
            greeting: `Opened ${projectName}: Empty workspace.`,
            fileCount: 0,
            hasFlutter: false,
            hasNodeElectron: false,
            hasAndroid: false,
            hasBatchScripts: false
        };
    }

    // Scan up to depth 3
    function scanDir(dir: string, currentDepth: number) {
        if (currentDepth > 3) return;
        let entries: fs.Dirent[] = [];
        try {
            entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
            return;
        }

        for (const entry of entries) {
            const fullPath = path.join(dir, entry.name);
            const relPath = path.relative(normRoot, fullPath);

            if (entry.isDirectory()) {
                // Avoid indexing inside node_modules or .git or build
                if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'build' || entry.name === '.dart_tool') {
                    continue;
                }
                scanDir(fullPath, currentDepth + 1);
            } else if (entry.isFile()) {
                fileCount++;

                // Check Flutter
                if (entry.name === 'pubspec.yaml') {
                    hasFlutter = true;
                    const parent = path.basename(path.dirname(fullPath));
                    const label = parent && parent !== projectName ? `Flutter app (${parent})` : 'Flutter app';
                    if (!projectTypes.includes(label)) projectTypes.push(label);
                }

                // Check Node / Electron
                if (entry.name === 'package.json') {
                    const parent = path.basename(path.dirname(fullPath));
                    let isElectronOrServer = false;
                    try {
                        const raw = fs.readFileSync(fullPath, 'utf8');
                        const pkg = JSON.parse(raw);
                        if (pkg.dependencies?.electron || pkg.devDependencies?.electron || pkg.name?.includes('server') || pkg.scripts?.start) {
                            isElectronOrServer = true;
                        }
                    } catch {}
                    const label = isElectronOrServer
                        ? (parent && parent !== projectName ? `Node/Electron server (${parent})` : 'Node/Electron server')
                        : (parent && parent !== projectName ? `Node project (${parent})` : 'Node project');
                    if (!projectTypes.includes(label)) projectTypes.push(label);
                    hasNodeElectron = true;
                }

                // Check Android
                if (entry.name === 'AndroidManifest.xml' || (entry.name === 'build.gradle' && !fullPath.includes('flutter'))) {
                    hasAndroid = true;
                }

                // Check Windows batch scripts
                if (entry.name.endsWith('.bat') || entry.name.endsWith('.cmd')) {
                    hasBatchScripts = true;
                }
            }
        }
    }

    scanDir(normRoot, 1);

    if (hasBatchScripts) {
        projectTypes.push('Windows batch scripts');
    }

    const summary = projectTypes.length > 0
        ? projectTypes.join(' + ')
        : 'General project';

    const greeting = `Opened ${projectName}: ${summary}, ${fileCount} files indexed.`;

    return {
        rootPath: normRoot,
        projectName,
        projectTypes,
        summary,
        greeting,
        fileCount,
        hasFlutter,
        hasNodeElectron,
        hasAndroid,
        hasBatchScripts
    };
}
