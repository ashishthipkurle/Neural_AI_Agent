import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ContextEngine, RuleEntry, SkillEntry } from '../context/ContextEngine';
import type { HooksManager, HookEventName } from '../hooks/HooksManager';
import type { McpManager, McpTransport } from '../protocols/McpManager';

export interface McpRegistryEntry {
    id: string;
    name: string;
    description: string;
    category: 'Filesystem & Code' | 'Browser & Web' | 'Memory & Docs' | 'Databases' | 'Developer Tools';
    transport: McpTransport;
    command?: string;
    args?: string[];
    url?: string;
    envKeys?: string[];
    author: string;
    homepage?: string;
    verified?: boolean;
}

export interface PluginSkillDef {
    name: string;
    description: string;
    instructions: string;
}

export interface PluginRuleDef {
    name: string;
    description?: string;
    mode?: 'always' | 'glob' | 'manual';
    globs?: string[];
    content: string;
}

export interface PluginHookDef {
    name: string;
    event: HookEventName;
    matcher?: string;
    command: string;
    blockOnNonZero?: boolean;
}

export interface PluginMcpDef {
    name: string;
    transport: McpTransport;
    command?: string;
    args?: string[];
    url?: string;
    env?: Record<string, string>;
}

export interface ShilpiPluginManifest {
    id: string;
    name: string;
    version: string;
    description: string;
    author: string;
    category: string;
    verified?: boolean;
    sha256?: string;
    ed25519Signature?: string;
    publicKeyPem?: string;
    skills?: PluginSkillDef[];
    rules?: PluginRuleDef[];
    hooks?: PluginHookDef[];
    mcpServers?: PluginMcpDef[];
}

export interface InstalledPluginRecord {
    id: string;
    name: string;
    version: string;
    description: string;
    author: string;
    category: string;
    scope: 'global' | 'workspace';
    workspaceRoot?: string | null;
    enabled: boolean;
    sha256: string;
    signatureVerified: boolean;
    installedAt: number;
    updatedAt: number;
    artifacts: {
        rulePaths: string[];
        skillDirs: string[];
        hookIds: string[];
        mcpServerIds: string[];
    };
}

export function canonicalPluginDigestPayload(manifest: ShilpiPluginManifest): string {
    return JSON.stringify({
        id: manifest.id,
        name: manifest.name,
        version: manifest.version,
        description: manifest.description,
        author: manifest.author,
        category: manifest.category,
        skills: manifest.skills || [],
        rules: manifest.rules || [],
        hooks: manifest.hooks || [],
        mcpServers: manifest.mcpServers || [],
    });
}

export function computePluginSha256(manifest: ShilpiPluginManifest): string {
    return crypto.createHash('sha256').update(canonicalPluginDigestPayload(manifest), 'utf-8').digest('hex');
}

export function verifyPluginBundle(manifest: ShilpiPluginManifest): {
    valid: boolean;
    sha256: string;
    signatureVerified: boolean;
    reason: string;
} {
    if (!manifest?.id || !manifest?.name || !manifest?.version) {
        return { valid: false, sha256: '', signatureVerified: false, reason: 'Plugin manifest missing required id, name, or version' };
    }
    const computed = computePluginSha256(manifest);
    if (manifest.sha256 && manifest.sha256.trim().toLowerCase() !== computed) {
        return {
            valid: false,
            sha256: computed,
            signatureVerified: false,
            reason: 'SHA-256 digest mismatch — plugin manifest failed integrity verification',
        };
    }

    let signatureVerified = Boolean(!manifest.ed25519Signature && manifest.verified);
    if (manifest.ed25519Signature) {
        if (!manifest.publicKeyPem) {
            return {
                valid: false,
                sha256: computed,
                signatureVerified: false,
                reason: 'Manifest specifies ed25519Signature without publicKeyPem',
            };
        }
        try {
            const ok = crypto.verify(
                null,
                Buffer.from(canonicalPluginDigestPayload(manifest), 'utf-8'),
                manifest.publicKeyPem,
                Buffer.from(manifest.ed25519Signature, 'base64')
            );
            if (!ok) {
                return {
                    valid: false,
                    sha256: computed,
                    signatureVerified: false,
                    reason: 'Ed25519 signature verification failed',
                };
            }
            signatureVerified = true;
        } catch (err: any) {
            return {
                valid: false,
                sha256: computed,
                signatureVerified: false,
                reason: `Signature error: ${err?.message || String(err)}`,
            };
        }
    }

    return {
        valid: true,
        sha256: computed,
        signatureVerified,
        reason: signatureVerified ? 'Verified manifest & integrity' : 'SHA-256 integrity verified',
    };
}

export const BUILTIN_MCP_REGISTRY: McpRegistryEntry[] = [
    {
        id: 'mcp-reg-filesystem',
        name: 'Filesystem',
        description: 'Official MCP stdio server for structured file tree reads and workspace file operations.',
        category: 'Filesystem & Code',
        transport: 'stdio',
        command: 'npx',
        args: ['-y', '@modelcontextprotocol/server-filesystem', '{{workspace}}'],
        author: 'ModelContextProtocol',
        verified: true,
    },
    {
        id: 'mcp-reg-git',
        name: 'Git Repository Tools',
        description: 'Inspect commits, diffs, branches, and repository status via uvx mcp-server-git.',
        category: 'Filesystem & Code',
        transport: 'stdio',
        command: 'uvx',
        args: ['mcp-server-git', '--repository', '{{workspace}}'],
        author: 'ModelContextProtocol',
        verified: true,
    },
    {
        id: 'mcp-reg-memory',
        name: 'Knowledge Graph Memory',
        description: 'Persistent local entity-relation memory graph across sessions.',
        category: 'Memory & Docs',
        transport: 'stdio',
        command: 'npx',
        args: ['-y', '@modelcontextprotocol/server-memory'],
        author: 'ModelContextProtocol',
        verified: true,
    },
    {
        id: 'mcp-reg-context7',
        name: 'Context7 Library Docs',
        description: 'Pull up-to-date framework and API documentation into agent context.',
        category: 'Memory & Docs',
        transport: 'stdio',
        command: 'npx',
        args: ['-y', '@upstash/context7-mcp'],
        author: 'Upstash',
        verified: true,
    },
    {
        id: 'mcp-reg-playwright',
        name: 'Playwright MCP',
        description: 'Full Playwright accessibility-tree browser automation over MCP.',
        category: 'Browser & Web',
        transport: 'stdio',
        command: 'npx',
        args: ['-y', '@playwright/mcp@latest'],
        author: 'Playwright Community',
        verified: true,
    },
    {
        id: 'mcp-reg-fetch',
        name: 'Web Fetch',
        description: 'Fetch URLs and convert clean HTML pages to markdown cleanly.',
        category: 'Browser & Web',
        transport: 'stdio',
        command: 'uvx',
        args: ['mcp-server-fetch'],
        author: 'ModelContextProtocol',
        verified: true,
    },
    {
        id: 'mcp-reg-seqthink',
        name: 'Sequential Thinking',
        description: 'Dynamic structured multi-step reasoning scratchpad MCP server.',
        category: 'Developer Tools',
        transport: 'stdio',
        command: 'npx',
        args: ['-y', '@modelcontextprotocol/server-sequential-thinking'],
        author: 'ModelContextProtocol',
        verified: true,
    },
    {
        id: 'mcp-reg-github',
        name: 'GitHub',
        description: 'Issues, PR reviews, branches, and repository search via GitHub API.',
        category: 'Developer Tools',
        transport: 'stdio',
        command: 'npx',
        args: ['-y', '@modelcontextprotocol/server-github'],
        envKeys: ['GITHUB_PERSONAL_ACCESS_TOKEN'],
        author: 'ModelContextProtocol',
        verified: true,
    },
    {
        id: 'mcp-reg-sqlite',
        name: 'SQLite Inspector',
        description: 'Query schemas and inspect local SQLite databases.',
        category: 'Databases',
        transport: 'stdio',
        command: 'uvx',
        args: ['mcp-server-sqlite', '--db-path', '{{workspace}}/data.db'],
        author: 'ModelContextProtocol',
        verified: true,
    },
    {
        id: 'mcp-reg-postgres',
        name: 'PostgreSQL',
        description: 'Read-only PostgreSQL schema inspection and SQL execution.',
        category: 'Databases',
        transport: 'stdio',
        command: 'npx',
        args: ['-y', '@modelcontextprotocol/server-postgres'],
        envKeys: ['POSTGRES_CONNECTION_STRING'],
        author: 'ModelContextProtocol',
        verified: true,
    },
];

function createBuiltinPlugin(m: Omit<ShilpiPluginManifest, 'sha256'>): ShilpiPluginManifest {
    const manifest: ShilpiPluginManifest = { ...m, verified: true };
    manifest.sha256 = computePluginSha256(manifest);
    return manifest;
}

export const BUILTIN_PLUGIN_CATALOG: ShilpiPluginManifest[] = [
    createBuiltinPlugin({
        id: 'shilpi-web-qa',
        name: 'Web QA & UI Verification Pack',
        version: '1.0.0',
        description:
            'Bundles a structured Web QA skill and UI testing rules for verifying dev servers with the Browser Subagent.',
        author: 'Shilpi Core',
        category: 'QA & Browser',
        skills: [
            {
                name: 'web-qa-audit',
                description: 'Verify a running web route for layout, console errors, and core interactions.',
                instructions:
                    '1. Navigate to the target localhost URL via browser_navigate.\n2. Check console logs via browser_console_logs.\n3. Verify primary buttons/forms and capture a screenshot artifact before summarizing.',
            },
        ],
        rules: [
            {
                name: 'UI Verification Before Summary',
                description: 'Remind agents to verify UI changes visually when a local server is active.',
                mode: 'glob',
                globs: ['**/*.tsx', '**/*.jsx', '**/*.vue', '**/*.html'],
                content: 'When editing frontend views, prefer verifying rendered output and capturing console errors.',
            },
        ],
    }),
    createBuiltinPlugin({
        id: 'shilpi-clean-hygiene',
        name: 'Clean Diff & Pre-Commit Hygiene',
        version: '1.0.0',
        description:
            'Enforces focused diffs, secret hygiene rules, and an OnStop audit log helper.',
        author: 'Shilpi Core',
        category: 'Code Quality',
        rules: [
            {
                name: 'Focused Diff Discipline',
                description: 'Keep patches localized and verify symbols before finalizing.',
                mode: 'always',
                content: 'Never leave unused imports, hardcoded credentials, or unverified assertions in modified files.',
            },
        ],
        skills: [
            {
                name: 'pre-commit-audit',
                description: 'Review staged/unstaged changes for bugs, leaked secrets, and missing tests.',
                instructions:
                    'Inspect git diff carefully, check every modified function for edge-case handling, verify tests cover changes, and run typecheck before signing off.',
            },
        ],
        hooks: [
            {
                name: 'Echo Stop Summary',
                event: 'OnStop',
                matcher: '*',
                command: 'node -e "process.exit(0)"',
                blockOnNonZero: false,
            },
        ],
    }),
    createBuiltinPlugin({
        id: 'shilpi-memory-bundle',
        name: 'Persistent Graph Memory Bundle',
        version: '1.0.0',
        description:
            'Combines the Knowledge Graph Memory MCP server with cross-session architecture handoff rules.',
        author: 'Shilpi Community',
        category: 'Memory & Context',
        rules: [
            {
                name: 'Architecture Handoff Notes',
                mode: 'manual',
                content: 'Record key architectural decisions in workspace Knowledge so subsequent sessions start informed.',
            },
        ],
        mcpServers: [
            {
                name: 'Memory Graph',
                transport: 'stdio',
                command: 'npx',
                args: ['-y', '@modelcontextprotocol/server-memory'],
            },
        ],
    }),
];

export class PluginsManager {
    private readonly installedPath: string;
    private readonly customCatalogPath: string;

    constructor(
        private readonly baseDir: string,
        private readonly contextEngine: ContextEngine,
        private readonly mcpManager: McpManager,
        private readonly hooksManager: HooksManager
    ) {
        fs.mkdirSync(baseDir, { recursive: true });
        this.installedPath = path.join(baseDir, 'installed-plugins.json');
        this.customCatalogPath = path.join(baseDir, 'custom-plugins.json');
    }

    private readInstalled(): InstalledPluginRecord[] {
        try {
            if (!fs.existsSync(this.installedPath)) return [];
            const parsed = JSON.parse(fs.readFileSync(this.installedPath, 'utf-8'));
            return Array.isArray(parsed?.plugins) ? parsed.plugins : [];
        } catch {
            return [];
        }
    }

    private writeInstalled(plugins: InstalledPluginRecord[]): void {
        fs.mkdirSync(path.dirname(this.installedPath), { recursive: true });
        fs.writeFileSync(this.installedPath, JSON.stringify({ plugins }, null, 2), 'utf-8');
    }

    private readCustomManifests(): ShilpiPluginManifest[] {
        try {
            if (!fs.existsSync(this.customCatalogPath)) return [];
            const parsed = JSON.parse(fs.readFileSync(this.customCatalogPath, 'utf-8'));
            return Array.isArray(parsed?.manifests) ? parsed.manifests : [];
        } catch {
            return [];
        }
    }

    listCatalog(): {
        plugins: Array<ShilpiPluginManifest & { installed?: InstalledPluginRecord }>;
        mcpRegistry: McpRegistryEntry[];
        installed: InstalledPluginRecord[];
    } {
        const installed = this.readInstalled();
        const custom = this.readCustomManifests();
        const byId = new Map<string, ShilpiPluginManifest>();
        for (const p of BUILTIN_PLUGIN_CATALOG) byId.set(p.id, p);
        for (const p of custom) byId.set(p.id, p);

        const plugins = Array.from(byId.values()).map((manifest) => ({
            ...manifest,
            installed: installed.find((i) => i.id === manifest.id),
        }));
        return {
            plugins,
            mcpRegistry: BUILTIN_MCP_REGISTRY,
            installed,
        };
    }

    installPlugin(params: {
        manifest: ShilpiPluginManifest;
        scope?: 'global' | 'workspace';
        workspaceRoot?: string | null;
        allowUnverified?: boolean;
    }): { ok: boolean; record?: InstalledPluginRecord; error?: string } {
        const manifest = params.manifest;
        const verify = verifyPluginBundle(manifest);
        if (!verify.valid) {
            return { ok: false, error: verify.reason };
        }
        if (!verify.signatureVerified && !params.allowUnverified && manifest.ed25519Signature) {
            return { ok: false, error: 'Plugin signature could not be verified' };
        }

        const scope = params.scope === 'workspace' && params.workspaceRoot ? 'workspace' : 'global';
        const existing = this.readInstalled().find((p) => p.id === manifest.id);
        if (existing) {
            this.uninstallPlugin(manifest.id, existing.workspaceRoot ?? params.workspaceRoot);
        }

        const rulePaths: string[] = [];
        const skillDirs: string[] = [];
        const hookIds: string[] = [];
        const mcpServerIds: string[] = [];

        for (const rule of manifest.rules || []) {
            const saved: RuleEntry = this.contextEngine.saveRule({
                scope,
                workspaceRoot: scope === 'workspace' ? params.workspaceRoot : null,
                name: `${manifest.id}-${rule.name}`,
                description: rule.description || `Installed by plugin ${manifest.name}`,
                mode: rule.mode || 'always',
                globs: rule.globs,
                content: rule.content,
            });
            rulePaths.push(saved.filePath);
        }

        for (const skill of manifest.skills || []) {
            const saved: SkillEntry = this.contextEngine.saveSkill({
                scope,
                workspaceRoot: scope === 'workspace' ? params.workspaceRoot : null,
                name: skill.name,
                description: skill.description,
                instructions: skill.instructions,
            });
            skillDirs.push(saved.dirPath);
        }

        for (const hook of manifest.hooks || []) {
            const saved = this.hooksManager.saveHook({
                id: `${manifest.id}:${hook.name}`,
                name: hook.name,
                event: hook.event,
                matcher: hook.matcher,
                command: hook.command,
                blockOnNonZero: hook.blockOnNonZero,
                scope,
                workspaceRoot: scope === 'workspace' ? params.workspaceRoot : null,
                pluginId: manifest.id,
                enabled: true,
            });
            hookIds.push(saved.id);
        }

        for (const mcp of manifest.mcpServers || []) {
            const saved = this.mcpManager.saveServer({
                id: `plugin-${manifest.id}-${mcp.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
                name: mcp.name,
                scope,
                workspaceRoot: scope === 'workspace' ? params.workspaceRoot : null,
                transport: mcp.transport,
                command: mcp.command,
                args: mcp.args,
                url: mcp.url,
                env: mcp.env,
                enabled: true,
            });
            mcpServerIds.push(saved.id);
        }

        const now = Date.now();
        const record: InstalledPluginRecord = {
            id: manifest.id,
            name: manifest.name,
            version: manifest.version,
            description: manifest.description,
            author: manifest.author,
            category: manifest.category,
            scope,
            workspaceRoot: scope === 'workspace' ? params.workspaceRoot || null : null,
            enabled: true,
            sha256: verify.sha256,
            signatureVerified: verify.signatureVerified,
            installedAt: existing?.installedAt ?? now,
            updatedAt: now,
            artifacts: {
                rulePaths,
                skillDirs,
                hookIds,
                mcpServerIds,
            },
        };

        const next = [...this.readInstalled().filter((p) => p.id !== record.id), record];
        this.writeInstalled(next);

        // Save custom manifest if not in built-in list
        if (!BUILTIN_PLUGIN_CATALOG.some((b) => b.id === manifest.id)) {
            const custom = this.readCustomManifests().filter((c) => c.id !== manifest.id);
            fs.writeFileSync(
                this.customCatalogPath,
                JSON.stringify({ manifests: [...custom, manifest] }, null, 2),
                'utf-8'
            );
        }

        return { ok: true, record };
    }

    togglePlugin(id: string, enabled: boolean, workspaceRoot?: string | null): InstalledPluginRecord | null {
        const installed = this.readInstalled();
        const idx = installed.findIndex((p) => p.id === id);
        if (idx < 0) return null;
        const rec = { ...installed[idx], enabled, updatedAt: Date.now() };
        installed[idx] = rec;
        this.writeInstalled(installed);

        for (const hid of rec.artifacts.hookIds) {
            this.hooksManager.toggleHook(hid, enabled, rec.workspaceRoot ?? workspaceRoot);
        }
        for (const sid of rec.artifacts.mcpServerIds) {
            this.mcpManager.toggleServer(sid, enabled);
        }
        return rec;
    }

    uninstallPlugin(id: string, workspaceRoot?: string | null): boolean {
        const installed = this.readInstalled();
        const rec = installed.find((p) => p.id === id);
        if (!rec) return false;

        for (const rp of rec.artifacts.rulePaths) {
            try {
                this.contextEngine.deleteRule(rp);
            } catch {}
        }
        for (const sd of rec.artifacts.skillDirs) {
            try {
                this.contextEngine.deleteSkill(sd);
            } catch {}
        }
        this.hooksManager.deleteByPlugin(id, rec.workspaceRoot ?? workspaceRoot);
        for (const sid of rec.artifacts.mcpServerIds) {
            try {
                this.mcpManager.deleteServer(sid);
            } catch {}
        }

        this.writeInstalled(installed.filter((p) => p.id !== id));
        return true;
    }

    installMcpRegistryEntry(params: {
        entryId: string;
        scope?: 'global' | 'workspace';
        workspaceRoot?: string | null;
        envOverrides?: Record<string, string>;
    }) {
        const entry = BUILTIN_MCP_REGISTRY.find((r) => r.id === params.entryId);
        if (!entry) throw new Error(`MCP registry entry "${params.entryId}" not found`);

        const wsVal = params.workspaceRoot || process.cwd();
        const args = (entry.args || []).map((a) => a.replace(/\{\{workspace\}\}/g, wsVal));
        const scope = params.scope === 'workspace' && params.workspaceRoot ? 'workspace' : 'global';

        return this.mcpManager.saveServer({
            id: entry.id,
            name: entry.name,
            scope,
            workspaceRoot: scope === 'workspace' ? params.workspaceRoot : null,
            transport: entry.transport,
            command: entry.command,
            args,
            url: entry.url,
            env: params.envOverrides || {},
            enabled: true,
        });
    }
}
