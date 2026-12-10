import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ContextEngine, ContextScope, RuleActivationMode } from '../context/ContextEngine';
import type { HookEventName, HooksManager } from '../hooks/HooksManager';
import type { McpManager } from '../protocols/McpManager';
import { parseJsonc } from '../utils/jsonc';

export type MigrationSourceId = 'vscode' | 'cursor' | 'claude' | 'antigravity';
export type MigrationItemKind = 'rule' | 'skill' | 'mcp' | 'hook' | 'editor_settings' | 'keybindings' | 'extensions';

export interface MigrationKeybindingEntry {
    key: string;
    command: string;
    when?: string;
}

export interface MigrationCandidate {
    id: string;
    source: MigrationSourceId;
    kind: MigrationItemKind;
    name: string;
    description: string;
    sourcePath: string;
    scope: ContextScope;
    preview: string;
    alreadyImported: boolean;
    payload: Record<string, any>;
}

export interface MigrationSourceSummary {
    source: MigrationSourceId;
    label: string;
    detected: boolean;
    itemCount: number;
    paths: string[];
}

export interface MigrationScanResult {
    scannedAt: number;
    sourcesDetected: MigrationSourceSummary[];
    items: MigrationCandidate[];
}

export interface MigrationEditorPreferences {
    fontSize?: number;
    tabSize?: number;
    minimap?: boolean;
    formatOnSave?: boolean;
    recommendedExtensions?: string[];
    keybindings?: MigrationKeybindingEntry[];
    installedExtensions?: string[];
}

export interface MigrationApplyResult {
    appliedCount: number;
    skippedCount: number;
    errors: Array<{ id: string; name: string; error: string }>;
    appliedItems: Array<{ id: string; kind: MigrationItemKind; name: string }>;
    editorPreferences: MigrationEditorPreferences;
}

export interface MigrationImporterDeps {
    contextEngine: ContextEngine;
    mcpManager: McpManager;
    hooksManager: HooksManager;
    homeDir?: string;
    vscodeUserDir?: string;
    antigravityUserDir?: string;
    vscodeExtensionsDir?: string;
    antigravityExtensionsDir?: string;
}

function stableCandidateId(source: MigrationSourceId, kind: MigrationItemKind, key: string): string {
    return `${source}:${kind}:${crypto.createHash('sha1').update(key).digest('hex').slice(0, 10)}`;
}

function readJsoncSafe(filePath: string): Record<string, any> | null {
    try {
        if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) return null;
        const raw = fs.readFileSync(filePath, 'utf-8');
        const parsed = parseJsonc<any>(raw);
        return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
        return null;
    }
}

function stripFrontmatterAndParse(raw: string): { meta: Record<string, any>; body: string } {
    const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(raw);
    if (!m) return { meta: {}, body: raw.trim() };
    const meta: Record<string, any> = {};
    for (const line of m[1].split(/\r?\n/)) {
        const kv = /^([a-zA-Z0-9_-]+)\s*:\s*(.+)$/.exec(line.trim());
        if (!kv) continue;
        const k = kv[1];
        let v: any = kv[2].trim().replace(/^["']|["']$/g, '');
        if (v === 'true') v = true;
        else if (v === 'false') v = false;
        meta[k] = v;
    }
    return { meta, body: m[2].trim() };
}

function defaultVscodeUserDir(homeDir: string): string {
    if (process.platform === 'win32') {
        return path.join(process.env.APPDATA || path.join(homeDir, 'AppData', 'Roaming'), 'Code', 'User');
    }
    if (process.platform === 'darwin') {
        return path.join(homeDir, 'Library', 'Application Support', 'Code', 'User');
    }
    return path.join(homeDir, '.config', 'Code', 'User');
}

function mapHookEventName(rawEvent: string): HookEventName | null {
    const low = rawEvent.trim().toLowerCase();
    if (low === 'pretooluse' || low === 'pre_tool_use') return 'PreToolUse';
    if (low === 'posttooluse' || low === 'post_tool_use') return 'PostToolUse';
    if (low === 'stop' || low === 'onstop') return 'OnStop';
    if (low === 'error' || low === 'onerror') return 'OnError';
    return null;
}

export class MigrationImporter {
    private readonly contextEngine: ContextEngine;
    private readonly mcpManager: McpManager;
    private readonly hooksManager: HooksManager;
    private readonly homeDir: string;
    private readonly vscodeUserDir: string;
    private readonly antigravityUserDir: string;
    private readonly vscodeExtensionsDir: string;
    private readonly antigravityExtensionsDir: string;

    constructor(deps: MigrationImporterDeps) {
        this.contextEngine = deps.contextEngine;
        this.mcpManager = deps.mcpManager;
        this.hooksManager = deps.hooksManager;
        this.homeDir = deps.homeDir || os.homedir();
        this.vscodeUserDir = deps.vscodeUserDir || defaultVscodeUserDir(this.homeDir);
        this.antigravityUserDir =
            deps.antigravityUserDir ||
            path.join(
                process.platform === 'win32'
                    ? process.env.APPDATA || path.join(this.homeDir, 'AppData', 'Roaming')
                    : process.platform === 'darwin'
                        ? path.join(this.homeDir, 'Library', 'Application Support')
                        : path.join(this.homeDir, '.config'),
                'Antigravity',
                'User'
            );
        this.vscodeExtensionsDir = deps.vscodeExtensionsDir || path.join(this.homeDir, '.vscode', 'extensions');
        this.antigravityExtensionsDir =
            deps.antigravityExtensionsDir || path.join(this.homeDir, '.antigravity', 'extensions');
    }

    scan(workspaceRoot?: string | null): MigrationScanResult {
        const items: MigrationCandidate[] = [];
        const existingRules = new Set(this.contextEngine.listRules(workspaceRoot).map((r) => r.name.toLowerCase()));
        const existingSkills = new Set(this.contextEngine.listSkills(workspaceRoot).map((s) => s.name.toLowerCase()));
        const existingMcps = new Set(this.mcpManager.listServers(workspaceRoot).map((s) => s.name.toLowerCase()));
        const existingHooks = new Set(this.hooksManager.listHooks(workspaceRoot).map((h) => h.name.toLowerCase()));

        const pushMcpObject = (
            source: MigrationSourceId,
            filePath: string,
            scope: ContextScope,
            serversObj: Record<string, any>
        ) => {
            for (const [serverName, def] of Object.entries(serversObj)) {
                if (!def || typeof def !== 'object') continue;
                const transport = def.url ? 'http' : 'stdio';
                const command = typeof def.command === 'string' ? def.command : undefined;
                const args = Array.isArray(def.args) ? def.args.map(String) : undefined;
                const env = def.env && typeof def.env === 'object' ? def.env : undefined;
                const url = typeof def.url === 'string' ? def.url : undefined;
                const headers = def.headers && typeof def.headers === 'object' ? def.headers : undefined;
                if (transport === 'stdio' && !command) continue;
                if (transport === 'http' && !url) continue;

                const name = `${serverName}`;
                items.push({
                    id: stableCandidateId(source, 'mcp', `${filePath}:${serverName}`),
                    source,
                    kind: 'mcp',
                    name,
                    description: transport === 'http' ? `HTTP MCP: ${url}` : `Stdio MCP: ${command} ${(args || []).join(' ')}`.trim(),
                    sourcePath: filePath,
                    scope,
                    preview: JSON.stringify(def, null, 2).slice(0, 300),
                    alreadyImported: existingMcps.has(name.toLowerCase()),
                    payload: { name, scope, transport, command, args, env, url, headers },
                });
            }
        };

        const pushRuleFile = (
            source: MigrationSourceId,
            filePath: string,
            scope: ContextScope,
            defaultName: string,
            defaultMode: RuleActivationMode = 'always'
        ) => {
            if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) return;
            const raw = fs.readFileSync(filePath, 'utf-8').trim();
            if (!raw) return;
            const { meta, body } = stripFrontmatterAndParse(raw);
            if (!body) return;
            const globs = typeof meta.globs === 'string'
                ? meta.globs
                      .replace(/^\[|\]$/g, '')
                      .split(',')
                      .map((g: string) => g.trim().replace(/^["']|["']$/g, ''))
                      .filter(Boolean)
                : undefined;
            const mode: RuleActivationMode = globs && globs.length > 0 ? 'glob' : meta.alwaysApply === false ? 'manual' : defaultMode;
            const ruleName = String(meta.name || defaultName);
            items.push({
                id: stableCandidateId(source, 'rule', filePath),
                source,
                kind: 'rule',
                name: ruleName,
                description: String(meta.description || `${source} rule from ${path.basename(filePath)}`),
                sourcePath: filePath,
                scope,
                preview: body.slice(0, 240),
                alreadyImported: existingRules.has(ruleName.toLowerCase()),
                payload: {
                    name: ruleName,
                    description: meta.description ? String(meta.description) : `Imported from ${source}`,
                    mode,
                    globs,
                    content: body,
                    scope,
                },
            });
        };

        const pushSkillDir = (source: MigrationSourceId, skillDir: string, scope: ContextScope) => {
            const skillMd = path.join(skillDir, 'SKILL.md');
            if (!fs.existsSync(skillMd)) return;
            const raw = fs.readFileSync(skillMd, 'utf-8').trim();
            if (!raw) return;
            const { meta, body } = stripFrontmatterAndParse(raw);
            const skillName = String(meta.name || path.basename(skillDir));
            items.push({
                id: stableCandidateId(source, 'skill', skillMd),
                source,
                kind: 'skill',
                name: skillName,
                description: String(meta.description || `Imported skill (${source})`),
                sourcePath: skillMd,
                scope,
                preview: body.slice(0, 240),
                alreadyImported: existingSkills.has(skillName.toLowerCase()),
                payload: {
                    name: skillName,
                    description: String(meta.description || `Imported skill from ${source}`),
                    instructions: body,
                    scope,
                },
            });
        };

        const pushKeybindingsFile = (source: 'vscode' | 'antigravity', filePath: string, labelPrefix: string) => {
            try {
                if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) return;
                const parsed = parseJsonc<any>(fs.readFileSync(filePath, 'utf-8'));
                if (!Array.isArray(parsed) || parsed.length === 0) return;
                const entries: MigrationKeybindingEntry[] = parsed
                    .filter((e) => e && typeof e.key === 'string' && typeof e.command === 'string')
                    .map((e) => ({
                        key: String(e.key).trim(),
                        command: String(e.command).trim(),
                        ...(typeof e.when === 'string' && e.when.trim() ? { when: e.when.trim() } : {}),
                    }));
                if (entries.length === 0) return;
                items.push({
                    id: stableCandidateId(source, 'keybindings', filePath),
                    source,
                    kind: 'keybindings',
                    name: `${labelPrefix} Keybindings`,
                    description: `${entries.length} custom keybinding rule(s)`,
                    sourcePath: filePath,
                    scope: 'global',
                    preview: entries
                        .slice(0, 6)
                        .map((e) => `${e.key} -> ${e.command}`)
                        .join('\n'),
                    alreadyImported: false,
                    payload: { keybindings: entries },
                });
            } catch {
                // ignore malformed keybindings
            }
        };

        const pushExtensionsDir = (source: 'vscode' | 'antigravity', extDir: string, labelPrefix: string) => {
            try {
                if (!fs.existsSync(extDir) || !fs.statSync(extDir).isDirectory()) return;
                const ids = new Set<string>();
                for (const ent of fs.readdirSync(extDir)) {
                    const full = path.join(extDir, ent);
                    try {
                        if (!fs.statSync(full).isDirectory()) continue;
                        const pkg = readJsoncSafe(path.join(full, 'package.json'));
                        if (pkg?.publisher && pkg?.name) {
                            ids.add(`${String(pkg.publisher)}.${String(pkg.name)}`);
                        } else {
                            const m = /^([a-zA-Z0-9_-]+\.[a-zA-Z0-9_.-]+?)(?:-\d+\.\d+.*)?$/.exec(ent);
                            if (m) ids.add(m[1]);
                        }
                    } catch {
                        // ignore unreadable extension subdir
                    }
                }
                const list = Array.from(ids).sort();
                if (list.length === 0) return;
                items.push({
                    id: stableCandidateId(source, 'extensions', extDir),
                    source,
                    kind: 'extensions',
                    name: `${labelPrefix} Installed Extensions`,
                    description: `${list.length} extension ID(s) detected for Open VSX sync`,
                    sourcePath: extDir,
                    scope: 'global',
                    preview: list.slice(0, 12).join('\n'),
                    alreadyImported: false,
                    payload: { installedExtensions: list },
                });
            } catch {
                // ignore unreadable extensions dir
            }
        };

        // 1. VS Code sources
        const vscodeCandidates: Array<{ file: string; scope: ContextScope }> = [
            { file: path.join(this.vscodeUserDir, 'settings.json'), scope: 'global' },
        ];
        if (workspaceRoot) {
            vscodeCandidates.unshift({ file: path.join(workspaceRoot, '.vscode', 'settings.json'), scope: 'workspace' });
        }
        for (const cand of vscodeCandidates) {
            const parsed = readJsoncSafe(cand.file);
            if (!parsed) continue;
            const mapped: MigrationEditorPreferences = {};
            if (typeof parsed['editor.fontSize'] === 'number') mapped.fontSize = parsed['editor.fontSize'];
            if (typeof parsed['editor.tabSize'] === 'number') mapped.tabSize = parsed['editor.tabSize'];
            if (parsed['editor.minimap'] && typeof parsed['editor.minimap'].enabled === 'boolean') {
                mapped.minimap = parsed['editor.minimap'].enabled;
            } else if (typeof parsed['editor.minimap.enabled'] === 'boolean') {
                mapped.minimap = parsed['editor.minimap.enabled'];
            }
            if (typeof parsed['editor.formatOnSave'] === 'boolean') mapped.formatOnSave = parsed['editor.formatOnSave'];

            if (Object.keys(mapped).length > 0) {
                items.push({
                    id: stableCandidateId('vscode', 'editor_settings', cand.file),
                    source: 'vscode',
                    kind: 'editor_settings',
                    name: cand.scope === 'workspace' ? 'VS Code Workspace Settings' : 'VS Code User Settings',
                    description: `Editor fontSize/tabSize/minimap (${Object.keys(mapped).join(', ')})`,
                    sourcePath: cand.file,
                    scope: cand.scope,
                    preview: JSON.stringify(mapped, null, 2),
                    alreadyImported: false,
                    payload: mapped,
                });
            }
            if (parsed.mcp?.servers && typeof parsed.mcp.servers === 'object') {
                pushMcpObject('vscode', cand.file, cand.scope, parsed.mcp.servers);
            }
        }

        const vscodeMcpFiles: Array<{ file: string; scope: ContextScope }> = [
            { file: path.join(this.vscodeUserDir, 'mcp.json'), scope: 'global' },
        ];
        if (workspaceRoot) {
            vscodeMcpFiles.unshift({ file: path.join(workspaceRoot, '.vscode', 'mcp.json'), scope: 'workspace' });
            const extJson = readJsoncSafe(path.join(workspaceRoot, '.vscode', 'extensions.json'));
            if (Array.isArray(extJson?.recommendations) && extJson.recommendations.length > 0) {
                items.push({
                    id: stableCandidateId('vscode', 'editor_settings', path.join(workspaceRoot, '.vscode', 'extensions.json')),
                    source: 'vscode',
                    kind: 'editor_settings',
                    name: 'VS Code Extension Recommendations',
                    description: `${extJson.recommendations.length} recommended extension ID(s)`,
                    sourcePath: path.join(workspaceRoot, '.vscode', 'extensions.json'),
                    scope: 'workspace',
                    preview: extJson.recommendations.join('\n'),
                    alreadyImported: false,
                    payload: { recommendedExtensions: extJson.recommendations.map(String) },
                });
            }
        }
        for (const mf of vscodeMcpFiles) {
            const parsed = readJsoncSafe(mf.file);
            if (!parsed) continue;
            const serversObj = parsed.servers || parsed.mcpServers;
            if (serversObj && typeof serversObj === 'object') {
                pushMcpObject('vscode', mf.file, mf.scope, serversObj);
            }
        }
        pushKeybindingsFile('vscode', path.join(this.vscodeUserDir, 'keybindings.json'), 'VS Code');
        pushExtensionsDir('vscode', this.vscodeExtensionsDir, 'VS Code');

        // 2. Cursor sources
        if (workspaceRoot) {
            pushRuleFile('cursor', path.join(workspaceRoot, '.cursorrules'), 'workspace', 'cursorrules-workspace');
            const cursorRulesDir = path.join(workspaceRoot, '.cursor', 'rules');
            if (fs.existsSync(cursorRulesDir)) {
                for (const ent of fs.readdirSync(cursorRulesDir)) {
                    if (ent.endsWith('.md') || ent.endsWith('.mdc')) {
                        pushRuleFile(
                            'cursor',
                            path.join(cursorRulesDir, ent),
                            'workspace',
                            `cursor-${ent.replace(/\.(md|mdc)$/i, '')}`
                        );
                    }
                }
            }
            const wsCursorMcp = readJsoncSafe(path.join(workspaceRoot, '.cursor', 'mcp.json'));
            if (wsCursorMcp?.mcpServers && typeof wsCursorMcp.mcpServers === 'object') {
                pushMcpObject('cursor', path.join(workspaceRoot, '.cursor', 'mcp.json'), 'workspace', wsCursorMcp.mcpServers);
            }
        }
        const globalCursorMcp = readJsoncSafe(path.join(this.homeDir, '.cursor', 'mcp.json'));
        if (globalCursorMcp?.mcpServers && typeof globalCursorMcp.mcpServers === 'object') {
            pushMcpObject('cursor', path.join(this.homeDir, '.cursor', 'mcp.json'), 'global', globalCursorMcp.mcpServers);
        }

        // 3. Claude Code sources
        const claudeDirs: Array<{ root: string; scope: ContextScope }> = [
            { root: path.join(this.homeDir, '.claude'), scope: 'global' },
        ];
        if (workspaceRoot) {
            pushRuleFile('claude', path.join(workspaceRoot, 'CLAUDE.md'), 'workspace', 'claude-project-md');
            const wsDotMcp = readJsoncSafe(path.join(workspaceRoot, '.mcp.json'));
            if (wsDotMcp?.mcpServers && typeof wsDotMcp.mcpServers === 'object') {
                pushMcpObject('claude', path.join(workspaceRoot, '.mcp.json'), 'workspace', wsDotMcp.mcpServers);
            }
            claudeDirs.unshift({ root: path.join(workspaceRoot, '.claude'), scope: 'workspace' });
        } else {
            pushRuleFile('claude', path.join(this.homeDir, '.claude', 'CLAUDE.md'), 'global', 'claude-global-md');
        }
        if (workspaceRoot) {
            pushRuleFile('claude', path.join(this.homeDir, '.claude', 'CLAUDE.md'), 'global', 'claude-global-md');
        }
        const claudeGlobalJson = readJsoncSafe(path.join(this.homeDir, '.claude.json'));
        if (claudeGlobalJson?.mcpServers && typeof claudeGlobalJson.mcpServers === 'object') {
            pushMcpObject('claude', path.join(this.homeDir, '.claude.json'), 'global', claudeGlobalJson.mcpServers);
        }
        for (const cd of claudeDirs) {
            const settingsPath = path.join(cd.root, 'settings.json');
            const parsed = readJsoncSafe(settingsPath);
            if (parsed?.hooks && typeof parsed.hooks === 'object') {
                for (const [evKey, handlers] of Object.entries(parsed.hooks)) {
                    const mappedEvent = mapHookEventName(evKey);
                    if (!mappedEvent || !Array.isArray(handlers)) continue;
                    handlers.forEach((h: any, idx: number) => {
                        const hookList = Array.isArray(h?.hooks) ? h.hooks : [h];
                        for (const item of hookList) {
                            const cmd = typeof item?.command === 'string' ? item.command.trim() : '';
                            if (!cmd) continue;
                            const hookName = `claude-${mappedEvent.toLowerCase()}-${idx + 1}`;
                            items.push({
                                id: stableCandidateId('claude', 'hook', `${settingsPath}:${evKey}:${idx}:${cmd}`),
                                source: 'claude',
                                kind: 'hook',
                                name: hookName,
                                description: `${mappedEvent} (${h?.matcher || '*'}): ${cmd}`,
                                sourcePath: settingsPath,
                                scope: cd.scope,
                                preview: cmd,
                                alreadyImported: existingHooks.has(hookName.toLowerCase()),
                                payload: {
                                    name: hookName,
                                    event: mappedEvent,
                                    matcher: typeof h?.matcher === 'string' ? h.matcher : '*',
                                    command: cmd,
                                    scope: cd.scope,
                                },
                            });
                        }
                    });
                }
            }
            const skillsDir = path.join(cd.root, 'skills');
            if (fs.existsSync(skillsDir) && fs.statSync(skillsDir).isDirectory()) {
                for (const ent of fs.readdirSync(skillsDir)) {
                    pushSkillDir('claude', path.join(skillsDir, ent), cd.scope);
                }
            }
        }

        // 4. Antigravity / Gemini sources
        pushRuleFile('antigravity', path.join(this.homeDir, '.gemini', 'GEMINI.md'), 'global', 'antigravity-gemini-md');
        pushKeybindingsFile('antigravity', path.join(this.antigravityUserDir, 'keybindings.json'), 'Antigravity');
        pushKeybindingsFile(
            'antigravity',
            path.join(this.homeDir, '.gemini', 'antigravity', 'keybindings.json'),
            'Antigravity'
        );
        pushExtensionsDir('antigravity', this.antigravityExtensionsDir, 'Antigravity');
        const agyMcp = readJsoncSafe(path.join(this.homeDir, '.gemini', 'antigravity', 'mcp_config.json'));
        if (agyMcp?.mcpServers && typeof agyMcp.mcpServers === 'object') {
            pushMcpObject(
                'antigravity',
                path.join(this.homeDir, '.gemini', 'antigravity', 'mcp_config.json'),
                'global',
                agyMcp.mcpServers
            );
        }
        const agySkillsDir = path.join(this.homeDir, '.gemini', 'antigravity', 'skills');
        if (fs.existsSync(agySkillsDir) && fs.statSync(agySkillsDir).isDirectory()) {
            for (const ent of fs.readdirSync(agySkillsDir)) {
                pushSkillDir('antigravity', path.join(agySkillsDir, ent), 'global');
            }
        }
        if (workspaceRoot) {
            for (const wsSub of ['.agent', '.agents']) {
                const wsRules = path.join(workspaceRoot, wsSub, 'rules');
                if (fs.existsSync(wsRules) && fs.statSync(wsRules).isDirectory()) {
                    for (const ent of fs.readdirSync(wsRules)) {
                        if (ent.endsWith('.md')) {
                            pushRuleFile(
                                'antigravity',
                                path.join(wsRules, ent),
                                'workspace',
                                `agy-${ent.replace(/\.md$/i, '')}`
                            );
                        }
                    }
                }
            }
        }

        const sourceLabels: Record<MigrationSourceId, string> = {
            vscode: 'VS Code',
            cursor: 'Cursor',
            claude: 'Claude Code',
            antigravity: 'Antigravity',
        };
        const sourcesDetected: MigrationSourceSummary[] = (['vscode', 'cursor', 'claude', 'antigravity'] as const).map(
            (src) => {
                const matching = items.filter((i) => i.source === src);
                return {
                    source: src,
                    label: sourceLabels[src],
                    detected: matching.length > 0,
                    itemCount: matching.length,
                    paths: Array.from(new Set(matching.map((m) => m.sourcePath))),
                };
            }
        );

        return {
            scannedAt: Date.now(),
            sourcesDetected,
            items,
        };
    }

    applyMigration(params: {
        workspaceRoot?: string | null;
        itemIds: string[];
        scopeOverride?: ContextScope;
    }): MigrationApplyResult {
        const scanned = this.scan(params.workspaceRoot);
        const wantIds = new Set(params.itemIds || []);
        const appliedItems: MigrationApplyResult['appliedItems'] = [];
        const errors: MigrationApplyResult['errors'] = [];
        const editorPreferences: MigrationEditorPreferences = {};
        let skippedCount = 0;

        for (const item of scanned.items) {
            if (!wantIds.has(item.id)) {
                skippedCount++;
                continue;
            }
            const targetScope: ContextScope =
                params.scopeOverride === 'workspace' && params.workspaceRoot
                    ? 'workspace'
                    : params.scopeOverride === 'global'
                        ? 'global'
                        : item.scope === 'workspace' && params.workspaceRoot
                            ? 'workspace'
                            : 'global';

            try {
                if (item.kind === 'rule') {
                    this.contextEngine.saveRule({
                        scope: targetScope,
                        workspaceRoot: params.workspaceRoot,
                        name: item.payload.name,
                        description: item.payload.description,
                        mode: item.payload.mode,
                        globs: item.payload.globs,
                        content: item.payload.content,
                    });
                } else if (item.kind === 'skill') {
                    this.contextEngine.saveSkill({
                        scope: targetScope,
                        workspaceRoot: params.workspaceRoot,
                        name: item.payload.name,
                        description: item.payload.description,
                        instructions: item.payload.instructions,
                    });
                } else if (item.kind === 'mcp') {
                    this.mcpManager.saveServer({
                        name: item.payload.name,
                        scope: targetScope,
                        workspaceRoot: params.workspaceRoot,
                        transport: item.payload.transport,
                        command: item.payload.command,
                        args: item.payload.args,
                        env: item.payload.env,
                        url: item.payload.url,
                        headers: item.payload.headers,
                        enabled: true,
                    });
                } else if (item.kind === 'hook') {
                    this.hooksManager.saveHook({
                        name: item.payload.name,
                        event: item.payload.event,
                        matcher: item.payload.matcher,
                        command: item.payload.command,
                        scope: targetScope,
                        workspaceRoot: params.workspaceRoot,
                        enabled: true,
                    });
                } else if (item.kind === 'editor_settings') {
                    Object.assign(editorPreferences, item.payload);
                } else if (item.kind === 'keybindings') {
                    const prev = Array.isArray(editorPreferences.keybindings) ? editorPreferences.keybindings : [];
                    const added = Array.isArray(item.payload.keybindings) ? item.payload.keybindings : [];
                    editorPreferences.keybindings = [...prev, ...added];
                } else if (item.kind === 'extensions') {
                    const prev = new Set(editorPreferences.installedExtensions || []);
                    for (const ext of item.payload.installedExtensions || []) prev.add(String(ext));
                    editorPreferences.installedExtensions = Array.from(prev);
                }
                appliedItems.push({ id: item.id, kind: item.kind, name: item.name });
            } catch (err: any) {
                errors.push({ id: item.id, name: item.name, error: err?.message || String(err) });
            }
        }

        return {
            appliedCount: appliedItems.length,
            skippedCount,
            errors,
            appliedItems,
            editorPreferences,
        };
    }
}
