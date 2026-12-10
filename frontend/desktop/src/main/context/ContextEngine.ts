import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// ─── Types ───────────────────────────────────────────────────────────────────

export type ContextScope = 'workspace' | 'global'
export type RuleActivationMode = 'always' | 'glob' | 'manual'

export interface RuleEntry {
    id: string
    name: string
    description?: string
    scope: ContextScope
    mode: RuleActivationMode
    globs: string[]
    filePath: string
    content: string
    rawContent: string
    enabled: boolean
    readonly?: boolean
}

export interface SkillEntry {
    id: string
    name: string
    description: string
    scope: ContextScope
    filePath: string
    dirPath: string
    instructions: string
    rawContent: string
    scripts: string[]
    enabled: boolean
}

export interface KnowledgeEntry {
    id: string
    topic: string
    category: string
    content: string
    source: 'user' | 'agent'
    enabled: boolean
    createdAt: number
    updatedAt: number
}

export interface KnowledgeState {
    autoLearnEnabled: boolean
    entries: KnowledgeEntry[]
}

export interface ActiveContextBundle {
    promptBlock: string
    activeRuleNames: string[]
    skillNames: string[]
    knowledgeCount: number
}

export interface SplitContextBundle extends ActiveContextBundle {
    stableBlock: string
    volatileBlock: string
    alwaysRuleNames: string[]
    globRuleNames: string[]
}

// ─── Frontmatter & Glob Utilities (pure, testable) ───────────────────────────

export function parseFrontmatter(raw: string): { data: Record<string, any>; body: string } {
    const normalized = (raw || '').replace(/\r\n/g, '\n')
    const match = normalized.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/)
    if (!match) {
        return { data: {}, body: normalized.trim() }
    }

    const yamlBlock = match[1]
    const body = match[2].trim()
    const data: Record<string, any> = {}
    const lines = yamlBlock.split('\n')
    let currentListKey: string | null = null

    for (const rawLine of lines) {
        const line = rawLine.trimEnd()
        if (!line.trim() || line.trim().startsWith('#')) continue

        const listMatch = line.match(/^\s+-\s+(.*)$/)
        if (listMatch && currentListKey) {
            if (!Array.isArray(data[currentListKey])) data[currentListKey] = []
            data[currentListKey].push(stripQuotes(listMatch[1].trim()))
            continue
        }

        const kvMatch = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/)
        if (!kvMatch) {
            currentListKey = null
            continue
        }

        const key = kvMatch[1].trim()
        const rawVal = kvMatch[2].trim()

        if (!rawVal) {
            data[key] = []
            currentListKey = key
            continue
        }

        currentListKey = null
        if (rawVal.startsWith('[') && rawVal.endsWith(']')) {
            const inner = rawVal.slice(1, -1).trim()
            data[key] = inner
                ? inner.split(',').map((s) => stripQuotes(s.trim())).filter(Boolean)
                : []
        } else if (rawVal === 'true') {
            data[key] = true
        } else if (rawVal === 'false') {
            data[key] = false
        } else {
            data[key] = stripQuotes(rawVal)
        }
    }

    return { data, body }
}

function stripQuotes(s: string): string {
    if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
        return s.slice(1, -1)
    }
    return s
}

export function serializeFrontmatter(meta: Record<string, any>, body: string): string {
    const entries = Object.entries(meta).filter(([, v]) => v !== undefined && v !== null)
    if (entries.length === 0) return body
    const lines: string[] = ['---']
    for (const [k, v] of entries) {
        if (Array.isArray(v)) {
            if (v.length === 0) continue
            lines.push(`${k}: [${v.map((item) => JSON.stringify(String(item))).join(', ')}]`)
        } else if (typeof v === 'boolean') {
            lines.push(`${k}: ${v ? 'true' : 'false'}`)
        } else {
            lines.push(`${k}: ${JSON.stringify(String(v))}`)
        }
    }
    lines.push('---', '', body.trim(), '')
    return lines.join('\n')
}

export function matchGlobPattern(targetPath: string, pattern: string): boolean {
    const normTarget = (targetPath || '').replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase()
    const rawPattern = (pattern || '').trim()
    if (!normTarget || !rawPattern) return false

    const subPatterns = splitCommaBraceGlobs(rawPattern)
    return subPatterns.some((pat) => {
        let p = pat.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase()
        if (!p) return false
        // If pattern has no slash (e.g. "*.ts"), match either full relative path or basename
        const candidate = !p.includes('/') ? normTarget.split('/').pop() || normTarget : normTarget
        const regexStr = globToRegexString(p)
        try {
            return new RegExp(`^${regexStr}$`, 'i').test(candidate) || new RegExp(`^${regexStr}$`, 'i').test(normTarget)
        } catch {
            return false
        }
    })
}

function splitCommaBraceGlobs(pattern: string): string[] {
    // Expand simple {a,b} groups first, then split comma-separated globs outside braces
    const out: string[] = []
    let buf = ''
    let depth = 0
    for (const ch of pattern) {
        if (ch === '{') depth++
        else if (ch === '}') depth = Math.max(0, depth - 1)
        if (ch === ',' && depth === 0) {
            if (buf.trim()) out.push(buf.trim())
            buf = ''
        } else {
            buf += ch
        }
    }
    if (buf.trim()) out.push(buf.trim())

    const expanded: string[] = []
    for (const item of out) {
        const brace = item.match(/\{([^{}]+)\}/)
        if (!brace) {
            expanded.push(item)
            continue
        }
        const prefix = item.slice(0, brace.index)
        const suffix = item.slice((brace.index || 0) + brace[0].length)
        for (const alt of brace[1].split(',')) {
            expanded.push(`${prefix}${alt.trim()}${suffix}`)
        }
    }
    return expanded
}

function globToRegexString(glob: string): string {
    let re = ''
    let i = 0
    while (i < glob.length) {
        const ch = glob[i]
        if (ch === '*') {
            if (glob[i + 1] === '*') {
                if (glob[i + 2] === '/') {
                    re += '(?:.*/)?'
                    i += 3
                    continue
                }
                re += '.*'
                i += 2
                continue
            }
            re += '[^/]*'
            i++
        } else if (ch === '?') {
            re += '[^/]'
            i++
        } else if ('.+^${}()|[]\\'.includes(ch)) {
            re += `\\${ch}`
            i++
        } else {
            re += ch
            i++
        }
    }
    return re
}

export function slugifyName(name: string): string {
    return (name || '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'custom-item'
}

export function getWorkspaceKey(workspaceRoot?: string | null): string {
    if (!workspaceRoot || !workspaceRoot.trim()) return 'global'
    const normalized = path.resolve(workspaceRoot).replace(/\\/g, '/').toLowerCase()
    return crypto.createHash('sha256').update(normalized).digest('hex').slice(0, 12)
}

function stableId(prefix: string, filePath: string): string {
    const key = path.resolve(filePath).replace(/\\/g, '/').toLowerCase()
    return `${prefix}-${crypto.createHash('sha1').update(key).digest('hex').slice(0, 10)}`
}

// ─── Filtering / Prompt Builders (pure) ──────────────────────────────────────

export function getMatchingRules(
    rules: RuleEntry[],
    activeFilePath?: string | null,
    workspaceRoot?: string | null
): RuleEntry[] {
    let relPath = (activeFilePath || '').trim()
    if (relPath && workspaceRoot) {
        try {
            const rel = path.relative(workspaceRoot, relPath)
            if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
                relPath = rel
            }
        } catch {
            // keep original path
        }
    }

    return rules.filter((rule) => {
        if (!rule.enabled || !rule.content.trim()) return false
        if (rule.mode === 'always') return true
        if (rule.mode === 'glob') {
            if (!relPath || rule.globs.length === 0) return false
            return rule.globs.some((g) => matchGlobPattern(relPath, g))
        }
        return false
    })
}

export function formatSkillIndexPrompt(skills: SkillEntry[]): string {
    const enabled = skills.filter((s) => s.enabled)
    if (enabled.length === 0) return ''
    const lines = [
        'Available Skills (progressive disclosure — request full instructions with `/<skill-name>` or read the `SKILL.md` file when relevant):',
        ...enabled.map((s) => `- \`/${s.name}\` (${s.scope}): ${s.description || 'No description'} — file: \`${s.filePath}\``),
    ]
    return lines.join('\n')
}

export function splitRulesAndContext(params: {
    rules: RuleEntry[]
    skills: SkillEntry[]
    knowledge: KnowledgeState
    activeFilePath?: string | null
    workspaceRoot?: string | null
}): SplitContextBundle {
    const compareNamed = <T extends { scope: ContextScope; name: string; id: string }>(a: T, b: T): number =>
        a.scope.localeCompare(b.scope) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id)

    const matchingRules = getMatchingRules(params.rules, params.activeFilePath, params.workspaceRoot)
    const alwaysRules = params.rules
        .filter((r) => r.enabled && r.mode === 'always' && r.content.trim())
        .slice()
        .sort(compareNamed)
    const globRules = matchingRules
        .filter((r) => r.mode !== 'always' && r.content.trim())
        .slice()
        .sort(compareNamed)
    const enabledSkills = params.skills.filter((s) => s.enabled).slice().sort(compareNamed)
    const enabledKnowledge = params.knowledge.entries.filter((k) => k.enabled && k.content.trim())

    const stableSections: string[] = []
    if (alwaysRules.length > 0) {
        const rulesText = alwaysRules
            .map((r) => `#### Rule: ${r.name} (${r.scope})\n${r.content}`)
            .join('\n\n')
        stableSections.push(`### Active Project & Global Rules\n${rulesText}`)
    }

    const skillIndex = formatSkillIndexPrompt(enabledSkills)
    if (skillIndex) {
        stableSections.push(`### Workspace & Global Skills\n${skillIndex}`)
    }

    const volatileSections: string[] = []
    if (globRules.length > 0) {
        const globText = globRules
            .map((r) => `#### File-Scoped Rule: ${r.name} (${r.scope})\n${r.content}`)
            .join('\n\n')
        volatileSections.push(`### File-Scoped Active Rules\n${globText}`)
    }

    if (enabledKnowledge.length > 0) {
        const knowledgeLines = enabledKnowledge
            .slice(-30)
            .map((k) => `- **${k.topic}** [${k.category}, ${k.source}]: ${k.content}`)
            .join('\n')
        volatileSections.push(`### Project Knowledge Store\n${knowledgeLines}`)
    }

    const stableBlock = stableSections.join('\n\n')
    const volatileBlock = volatileSections.join('\n\n')
    return {
        stableBlock,
        volatileBlock,
        promptBlock: [stableBlock, volatileBlock].filter(Boolean).join('\n\n'),
        activeRuleNames: matchingRules.map((r) => r.name),
        alwaysRuleNames: alwaysRules.map((r) => r.name),
        globRuleNames: globRules.map((r) => r.name),
        skillNames: enabledSkills.map((s) => s.name),
        knowledgeCount: enabledKnowledge.length,
    }
}

export function buildActiveContextBundle(params: {
    rules: RuleEntry[]
    skills: SkillEntry[]
    knowledge: KnowledgeState
    activeFilePath?: string | null
    workspaceRoot?: string | null
}): ActiveContextBundle {
    const matchingRules = getMatchingRules(params.rules, params.activeFilePath, params.workspaceRoot)
    const enabledSkills = params.skills.filter((s) => s.enabled)
    const enabledKnowledge = params.knowledge.entries.filter((k) => k.enabled && k.content.trim())

    const sections: string[] = []
    if (matchingRules.length > 0) {
        const rulesText = matchingRules
            .map((r) => `#### Rule: ${r.name} (${r.scope})\n${r.content}`)
            .join('\n\n')
        sections.push(`### Active Project & Global Rules\n${rulesText}`)
    }

    const skillIndex = formatSkillIndexPrompt(enabledSkills)
    if (skillIndex) {
        sections.push(`### Workspace & Global Skills\n${skillIndex}`)
    }

    if (enabledKnowledge.length > 0) {
        const knowledgeLines = enabledKnowledge
            .slice(-30)
            .map((k) => `- **${k.topic}** [${k.category}, ${k.source}]: ${k.content}`)
            .join('\n')
        sections.push(`### Project Knowledge Store\n${knowledgeLines}`)
    }

    return {
        promptBlock: sections.join('\n\n'),
        activeRuleNames: matchingRules.map((r) => r.name),
        skillNames: enabledSkills.map((s) => s.name),
        knowledgeCount: enabledKnowledge.length,
    }
}

// ─── ContextEngine (filesystem persistence + discovery) ───────────────────────

export class ContextEngine {
    private readonly baseDir: string

    constructor(baseDir: string) {
        this.baseDir = baseDir
        fs.mkdirSync(this.baseDir, { recursive: true })
    }

    private get stateFile(): string {
        return path.join(this.baseDir, 'context-state.json')
    }

    private get globalRulesDir(): string {
        const dir = path.join(this.baseDir, 'rules')
        fs.mkdirSync(dir, { recursive: true })
        return dir
    }

    private get globalSkillsDir(): string {
        const dir = path.join(this.baseDir, 'skills')
        fs.mkdirSync(dir, { recursive: true })
        return dir
    }

    private get knowledgeDir(): string {
        const dir = path.join(this.baseDir, 'knowledge')
        fs.mkdirSync(dir, { recursive: true })
        return dir
    }

    private readState(): {
        disabledRuleIds: string[]
        disabledSkillIds: string[]
        autoLearnEnabled: boolean
    } {
        try {
            if (!fs.existsSync(this.stateFile)) {
                return { disabledRuleIds: [], disabledSkillIds: [], autoLearnEnabled: false }
            }
            const parsed = JSON.parse(fs.readFileSync(this.stateFile, 'utf-8'))
            return {
                disabledRuleIds: Array.isArray(parsed?.disabledRuleIds) ? parsed.disabledRuleIds : [],
                disabledSkillIds: Array.isArray(parsed?.disabledSkillIds) ? parsed.disabledSkillIds : [],
                autoLearnEnabled: Boolean(parsed?.autoLearnEnabled),
            }
        } catch {
            return { disabledRuleIds: [], disabledSkillIds: [], autoLearnEnabled: false }
        }
    }

    private writeState(next: {
        disabledRuleIds: string[]
        disabledSkillIds: string[]
        autoLearnEnabled: boolean
    }): void {
        fs.mkdirSync(this.baseDir, { recursive: true })
        fs.writeFileSync(this.stateFile, JSON.stringify(next, null, 2), 'utf-8')
    }

    // ─── Rules ────────────────────────────────────────────────────────

    listRules(workspaceRoot?: string | null): RuleEntry[] {
        const state = this.readState()
        const disabled = new Set(state.disabledRuleIds)
        const rules: RuleEntry[] = []
        const seen = new Set<string>()

        const addRuleFile = (filePath: string, scope: ContextScope, isRootDoc = false) => {
            try {
                const abs = path.resolve(filePath)
                const key = abs.toLowerCase()
                if (seen.has(key) || !fs.existsSync(abs) || fs.statSync(abs).isDirectory()) return
                seen.add(key)

                const raw = fs.readFileSync(abs, 'utf-8')
                const { data, body } = parseFrontmatter(raw)
                const globsRaw = data.globs ?? data.paths
                const globs: string[] = Array.isArray(globsRaw)
                    ? globsRaw.map(String).filter(Boolean)
                    : typeof globsRaw === 'string' && globsRaw.trim()
                        ? [globsRaw.trim()]
                        : []

                let mode: RuleActivationMode = 'always'
                if (!isRootDoc) {
                    if (data.activation === 'manual' || (data.alwaysApply === false && globs.length === 0)) {
                        mode = 'manual'
                    } else if (globs.length > 0 || data.activation === 'glob') {
                        mode = 'glob'
                    }
                }

                const id = stableId('rule', abs)
                const fileName = path.basename(abs)
                rules.push({
                    id,
                    name: typeof data.name === 'string' && data.name.trim()
                        ? data.name.trim()
                        : isRootDoc
                            ? fileName
                            : fileName.replace(/\.md$/i, ''),
                    description: typeof data.description === 'string' ? data.description : undefined,
                    scope,
                    mode,
                    globs,
                    filePath: abs,
                    content: body || raw.trim(),
                    rawContent: raw,
                    enabled: !disabled.has(id) && data.enabled !== false,
                })
            } catch {
                // Skip unreadable files
            }
        }

        // Workspace root rule docs + .agents/rules/*.md + .shilpi/rules/*.md
        if (workspaceRoot && fs.existsSync(workspaceRoot)) {
            for (const doc of ['AGENTS.md', 'SHILPI.md', 'SUTRA.md', 'CLAUDE.md']) {
                addRuleFile(path.join(workspaceRoot, doc), 'workspace', true)
            }
            for (const relDir of [path.join('.agents', 'rules'), path.join('.shilpi', 'rules')]) {
                const dir = path.join(workspaceRoot, relDir)
                if (fs.existsSync(dir)) {
                    for (const entry of fs.readdirSync(dir)) {
                        if (entry.toLowerCase().endsWith('.md')) {
                            addRuleFile(path.join(dir, entry), 'workspace', false)
                        }
                    }
                }
            }
        }

        // Global rules
        const globalDirs = [
            this.globalRulesDir,
            path.join(os.homedir(), '.agents', 'rules'),
            path.join(os.homedir(), '.shilpi', 'rules'),
        ]
        for (const dir of globalDirs) {
            if (!fs.existsSync(dir)) continue
            for (const entry of fs.readdirSync(dir)) {
                if (entry.toLowerCase().endsWith('.md')) {
                    addRuleFile(path.join(dir, entry), 'global', false)
                }
            }
        }

        return rules
    }

    saveRule(params: {
        filePath?: string
        scope: ContextScope
        workspaceRoot?: string | null
        name: string
        description?: string
        mode?: RuleActivationMode
        globs?: string[]
        content: string
    }): RuleEntry {
        let targetPath = params.filePath ? path.resolve(params.filePath) : ''
        if (!targetPath) {
            const slug = slugifyName(params.name)
            const targetDir =
                params.scope === 'workspace' && params.workspaceRoot
                    ? path.join(params.workspaceRoot, '.agents', 'rules')
                    : this.globalRulesDir
            fs.mkdirSync(targetDir, { recursive: true })
            targetPath = path.join(targetDir, `${slug}.md`)
        } else {
            fs.mkdirSync(path.dirname(targetPath), { recursive: true })
        }

        const isRootDoc = ['AGENTS.md', 'SHILPI.md', 'SUTRA.md', 'CLAUDE.md'].includes(path.basename(targetPath))
        const rawToWrite = isRootDoc
            ? params.content
            : serializeFrontmatter(
                  {
                      name: params.name.trim() || undefined,
                      description: params.description || undefined,
                      activation: params.mode || (params.globs && params.globs.length > 0 ? 'glob' : 'always'),
                      alwaysApply: (params.mode || 'always') === 'always',
                      globs: params.globs && params.globs.length > 0 ? params.globs : undefined,
                  },
                  params.content
              )

        fs.writeFileSync(targetPath, rawToWrite, 'utf-8')
        const updated = this.listRules(params.workspaceRoot).find(
            (r) => path.resolve(r.filePath).toLowerCase() === targetPath.toLowerCase()
        )
        if (!updated) throw new Error(`Failed to reload saved rule at ${targetPath}`)
        return updated
    }

    toggleRule(id: string, enabled: boolean): void {
        const st = this.readState()
        const set = new Set(st.disabledRuleIds)
        if (enabled) set.delete(id)
        else set.add(id)
        this.writeState({ ...st, disabledRuleIds: Array.from(set) })
    }

    deleteRule(filePath: string): void {
        if (filePath && fs.existsSync(filePath)) {
            fs.unlinkSync(filePath)
        }
    }

    // ─── Skills ───────────────────────────────────────────────────────

    listSkills(workspaceRoot?: string | null): SkillEntry[] {
        const state = this.readState()
        const disabled = new Set(state.disabledSkillIds)
        const skills: SkillEntry[] = []
        const seenNames = new Set<string>()

        const scanSkillsRoot = (rootDir: string, scope: ContextScope) => {
            if (!fs.existsSync(rootDir)) return
            let entries: fs.Dirent[] = []
            try {
                entries = fs.readdirSync(rootDir, { withFileTypes: true })
            } catch {
                return
            }
            for (const ent of entries) {
                if (!ent.isDirectory() || ent.name.startsWith('.')) continue
                const skillDir = path.join(rootDir, ent.name)
                const skillMd = path.join(skillDir, 'SKILL.md')
                if (!fs.existsSync(skillMd)) continue
                try {
                    const raw = fs.readFileSync(skillMd, 'utf-8')
                    const { data, body } = parseFrontmatter(raw)
                    const name = slugifyName(String(data.name || ent.name))
                    if (seenNames.has(`${scope}:${name}`)) continue
                    seenNames.add(`${scope}:${name}`)

                    const scriptsDir = path.join(skillDir, 'scripts')
                    const scripts = fs.existsSync(scriptsDir)
                        ? fs.readdirSync(scriptsDir).map((s) => path.join(scriptsDir, s))
                        : []

                    const id = stableId('skill', skillMd)
                    skills.push({
                        id,
                        name,
                        description: String(data.description || '').trim() || `Skill ${name}`,
                        scope,
                        filePath: path.resolve(skillMd),
                        dirPath: path.resolve(skillDir),
                        instructions: body,
                        rawContent: raw,
                        scripts,
                        enabled: !disabled.has(id),
                    })
                } catch {
                    // Skip invalid skill
                }
            }
        }

        if (workspaceRoot && fs.existsSync(workspaceRoot)) {
            scanSkillsRoot(path.join(workspaceRoot, '.agents', 'skills'), 'workspace')
            scanSkillsRoot(path.join(workspaceRoot, '.claude', 'skills'), 'workspace')
            scanSkillsRoot(path.join(workspaceRoot, '.shilpi', 'skills'), 'workspace')
        }
        scanSkillsRoot(this.globalSkillsDir, 'global')
        scanSkillsRoot(path.join(os.homedir(), '.agents', 'skills'), 'global')

        return skills
    }

    saveSkill(params: {
        scope: ContextScope
        workspaceRoot?: string | null
        name: string
        description: string
        instructions: string
        dirPath?: string
    }): SkillEntry {
        const slug = slugifyName(params.name)
        const targetDir = params.dirPath
            ? path.resolve(params.dirPath)
            : params.scope === 'workspace' && params.workspaceRoot
                ? path.join(params.workspaceRoot, '.agents', 'skills', slug)
                : path.join(this.globalSkillsDir, slug)

        fs.mkdirSync(targetDir, { recursive: true })
        const skillMd = path.join(targetDir, 'SKILL.md')
        const raw = serializeFrontmatter(
            {
                name: slug,
                description: params.description.trim() || `Instructions for ${slug}`,
            },
            params.instructions
        )
        fs.writeFileSync(skillMd, raw, 'utf-8')
        const loaded = this.listSkills(params.workspaceRoot).find(
            (s) => path.resolve(s.filePath).toLowerCase() === path.resolve(skillMd).toLowerCase()
        )
        if (!loaded) throw new Error(`Failed to reload saved skill at ${skillMd}`)
        return loaded
    }

    toggleSkill(id: string, enabled: boolean): void {
        const st = this.readState()
        const set = new Set(st.disabledSkillIds)
        if (enabled) set.delete(id)
        else set.add(id)
        this.writeState({ ...st, disabledSkillIds: Array.from(set) })
    }

    deleteSkill(dirPath: string): void {
        if (dirPath && fs.existsSync(dirPath)) {
            fs.rmSync(dirPath, { recursive: true, force: true })
        }
    }

    // ─── Knowledge Store ──────────────────────────────────────────────

    private knowledgeFilePath(workspaceRoot?: string | null): string {
        return path.join(this.knowledgeDir, `${getWorkspaceKey(workspaceRoot)}.json`)
    }

    getKnowledgeState(workspaceRoot?: string | null): KnowledgeState {
        const state = this.readState()
        const fp = this.knowledgeFilePath(workspaceRoot)
        let entries: KnowledgeEntry[] = []
        try {
            if (fs.existsSync(fp)) {
                const parsed = JSON.parse(fs.readFileSync(fp, 'utf-8'))
                if (Array.isArray(parsed?.entries)) {
                    entries = parsed.entries
                }
            }
        } catch {
            entries = []
        }
        return { autoLearnEnabled: state.autoLearnEnabled, entries }
    }

    setAutoLearnEnabled(enabled: boolean): boolean {
        const st = this.readState()
        this.writeState({ ...st, autoLearnEnabled: Boolean(enabled) })
        return Boolean(enabled)
    }

    upsertKnowledge(
        workspaceRoot: string | null | undefined,
        input: {
            id?: string
            topic: string
            category?: string
            content: string
            source?: 'user' | 'agent'
            enabled?: boolean
        }
    ): KnowledgeState {
        const current = this.getKnowledgeState(workspaceRoot)
        const now = Date.now()
        const entry: KnowledgeEntry = {
            id: input.id || `know-${now}-${Math.random().toString(36).slice(2, 6)}`,
            topic: input.topic.trim() || 'Project Note',
            category: (input.category || 'architecture').trim(),
            content: input.content.trim(),
            source: input.source || 'user',
            enabled: input.enabled ?? true,
            createdAt: now,
            updatedAt: now,
        }

        const idx = current.entries.findIndex(
            (e) => e.id === entry.id || e.topic.toLowerCase() === entry.topic.toLowerCase()
        )
        const nextEntries =
            idx >= 0
                ? current.entries.map((e, i) =>
                      i === idx ? { ...entry, id: e.id, createdAt: e.createdAt } : e
                  )
                : [...current.entries, entry]

        fs.writeFileSync(
            this.knowledgeFilePath(workspaceRoot),
            JSON.stringify({ entries: nextEntries }, null, 2),
            'utf-8'
        )
        return { autoLearnEnabled: current.autoLearnEnabled, entries: nextEntries }
    }

    deleteKnowledge(workspaceRoot: string | null | undefined, id: string): KnowledgeState {
        const current = this.getKnowledgeState(workspaceRoot)
        const nextEntries = current.entries.filter((e) => e.id !== id)
        fs.writeFileSync(
            this.knowledgeFilePath(workspaceRoot),
            JSON.stringify({ entries: nextEntries }, null, 2),
            'utf-8'
        )
        return { autoLearnEnabled: current.autoLearnEnabled, entries: nextEntries }
    }

    clearKnowledge(workspaceRoot?: string | null): KnowledgeState {
        const current = this.getKnowledgeState(workspaceRoot)
        fs.writeFileSync(
            this.knowledgeFilePath(workspaceRoot),
            JSON.stringify({ entries: [] }, null, 2),
            'utf-8'
        )
        return { autoLearnEnabled: current.autoLearnEnabled, entries: [] }
    }

    // ─── Combined Context Bundle ──────────────────────────────────────

    buildPromptContext(workspaceRoot?: string | null, activeFilePath?: string | null): ActiveContextBundle {
        return buildActiveContextBundle({
            rules: this.listRules(workspaceRoot),
            skills: this.listSkills(workspaceRoot),
            knowledge: this.getKnowledgeState(workspaceRoot),
            activeFilePath,
            workspaceRoot,
        })
    }

    buildSplitPromptContext(workspaceRoot?: string | null, activeFilePath?: string | null): SplitContextBundle {
        return splitRulesAndContext({
            rules: this.listRules(workspaceRoot),
            skills: this.listSkills(workspaceRoot),
            knowledge: this.getKnowledgeState(workspaceRoot),
            activeFilePath,
            workspaceRoot,
        })
    }
}
