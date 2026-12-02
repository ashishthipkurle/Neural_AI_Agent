import type { TimelineEntry } from './codeAgentTypes'

export interface FileNode {
    name: string
    path: string
    type: 'file' | 'folder'
    children?: FileNode[]
    expanded?: boolean
    handle?: FileSystemHandle
    isWorkspaceRoot?: boolean
    isIgnored?: boolean
    isHidden?: boolean
    isLoaded?: boolean
    error?: string
}

export function isSamePath(a?: string | null, b?: string | null): boolean {
    if (!a || !b) return a === b
    if (a === b) return true
    return a.replace(/\\/g, '/').toLowerCase() === b.replace(/\\/g, '/').toLowerCase()
}

export function isFileInProject(
    filePath?: string | null,
    projectPath?: string | string[] | null,
    extraRoots?: string[]
): boolean {
    if (!filePath) return false
    if (filePath.startsWith('untitled') || filePath.startsWith('scratch:') || filePath.startsWith('unsaved/')) return true
    const roots = [
        ...(Array.isArray(projectPath) ? projectPath : (projectPath ? [projectPath] : [])),
        ...(extraRoots || []),
    ].filter((r): r is string => Boolean(r && r.trim()))

    if (roots.length === 0) {
        const norm = filePath.replace(/\\/g, '/')
        if (/^[a-zA-Z]:\//.test(norm) || norm.startsWith('/')) {
            return false
        }
        return true
    }

    const rawTarget = filePath.startsWith('diff://')
        ? filePath.slice('diff://'.length).split('?')[0]
        : filePath
    const normFile = rawTarget.replace(/\\/g, '/').toLowerCase()

    return roots.some((rp) => {
        const normProj = rp.replace(/\\/g, '/').toLowerCase().replace(/\/+$/, '')
        return normFile === normProj || normFile.startsWith(normProj + '/')
    })
}

export function resolveRootForFile(
    filePath?: string | null,
    roots?: string[],
    fallbackRoot?: string | null
): string | null {
    const validRoots = (roots || []).filter((r): r is string => Boolean(r && r.trim()))
    if (filePath) {
        const normFile = filePath.replace(/\\/g, '/').toLowerCase()
        let bestRoot: string | null = null
        let bestLen = -1
        for (const r of validRoots) {
            const normR = r.replace(/\\/g, '/').toLowerCase().replace(/\/+$/, '')
            if ((normFile === normR || normFile.startsWith(normR + '/')) && normR.length > bestLen) {
                bestRoot = r
                bestLen = normR.length
            }
        }
        if (bestRoot) return bestRoot
    }
    return fallbackRoot || validRoots[0] || null
}

export function haltTurnProgress(
    turn: TimelineEntry,
    opts?: { outcome?: 'failed' | 'stopped'; summary?: string }
): TimelineEntry {
    const outcome = opts?.outcome || 'failed'
    const now = Date.now()
    const steps = turn.steps || []
    const alreadyFailed = steps.some((st) => st.status === 'failed')
    let markedStep = false
    let nextSteps = steps.map((st) => {
        if (st.status === 'in_progress') {
            markedStep = true
            return { ...st, status: outcome === 'failed' ? ('failed' as const) : ('pending' as const) }
        }
        return st
    })
    if (outcome === 'failed' && !markedStep && !alreadyFailed && nextSteps.some((st) => st.status === 'pending')) {
        let applied = false
        nextSteps = nextSteps.map((st) => {
            if (!applied && st.status === 'pending') {
                applied = true
                return { ...st, status: 'failed' as const }
            }
            return st
        })
    }
    const nextTools = (turn.tools || []).map((tl) =>
        tl.status === 'running'
            ? {
                  ...tl,
                  status: 'error' as const,
                  durationMs: tl.startedAt ? Math.max(1, now - tl.startedAt) : tl.durationMs,
              }
            : tl
    )
    return {
        ...turn,
        isWorking: false,
        workPhase: outcome === 'failed' ? 'error' : 'done',
        currentActivity: undefined,
        steps: nextSteps,
        tools: nextTools,
        thinkingMs:
            typeof turn.thinkingMs === 'number'
                ? turn.thinkingMs
                : turn.startedAt
                ? Math.max(1, now - turn.startedAt)
                : 1,
        ...(opts?.summary !== undefined ? { summary: opts.summary } : {}),
    }
}

export function buildVirtualFileTree(files: Array<{ name: string; path: string }>): FileNode[] {
    let tree: FileNode[] = []
    const insert = (nodes: FileNode[], segs: string[], fullPath: string, prefix: string): FileNode[] => {
        if (segs.length === 0) return nodes
        const [cur, ...rest] = segs
        const curPath = prefix ? `${prefix}/${cur}` : cur
        if (rest.length === 0) {
            if (nodes.some((n) => isSamePath(n.path, fullPath))) return nodes
            return [...nodes, { name: cur, path: fullPath, type: 'file' }]
        }
        const existing = nodes.find((n) => n.type === 'folder' && n.name.toLowerCase() === cur.toLowerCase())
        if (existing) {
            return nodes.map((n) =>
                n === existing ? { ...n, children: insert(n.children || [], rest, fullPath, curPath), expanded: true } : n
            )
        }
        return [
            ...nodes,
            { name: cur, path: curPath, type: 'folder', expanded: true, isLoaded: true, children: insert([], rest, fullPath, curPath) },
        ]
    }
    const sortTree = (nodes: FileNode[]): FileNode[] =>
        [...nodes]
            .sort((a, b) => (a.type !== b.type ? (a.type === 'folder' ? -1 : 1) : a.name.localeCompare(b.name)))
            .map((n) => (n.children ? { ...n, children: sortTree(n.children) } : n))
    for (const f of files) {
        const norm = (f.path || '').replace(/\\/g, '/')
        const hasUnsaved = norm.startsWith('unsaved/')
        const stripped = hasUnsaved ? norm.slice('unsaved/'.length) : norm
        const segs = stripped.split('/').filter(Boolean)
        if (segs.length === 0) continue
        tree = insert(tree, segs, f.path, hasUnsaved ? 'unsaved' : '')
    }
    return sortTree(tree)
}

export function mergePendingFilesIntoTree(
    baseNodes: FileNode[],
    extraPaths: string[],
    projectRoot?: string | string[] | null
): FileNode[] {
    const roots = (Array.isArray(projectRoot) ? projectRoot : (projectRoot ? [projectRoot] : []))
        .filter((r): r is string => Boolean(r && r.trim()))
    if (roots.length === 0 || extraPaths.length === 0) return baseNodes

    const sortLevel = (nodes: FileNode[]): FileNode[] =>
        [...nodes].sort((a, b) => {
            if (a.type !== b.type) return a.type === 'folder' ? -1 : 1
            return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
        })

    let mutated = false
    const insertSegs = (nodes: FileNode[], segs: string[], parentPath: string, sep: string): FileNode[] => {
        if (segs.length === 0) return nodes
        const [cur, ...rest] = segs
        const curPath = `${parentPath}${sep}${cur}`
        if (rest.length === 0) {
            if (nodes.some((n) => isSamePath(n.path, curPath) || (n.type === 'file' && n.name.toLowerCase() === cur.toLowerCase()))) {
                return nodes
            }
            mutated = true
            return sortLevel([...nodes, { name: cur, path: curPath, type: 'file' }])
        }
        const existingIdx = nodes.findIndex((n) => n.type === 'folder' && n.name.toLowerCase() === cur.toLowerCase())
        if (existingIdx >= 0) {
            const existing = nodes[existingIdx]
            const nextChildren = insertSegs(existing.children || [], rest, existing.path || curPath, sep)
            if (nextChildren === (existing.children || []) && existing.expanded) {
                return nodes
            }
            if (nextChildren !== (existing.children || [])) {
                mutated = true
            }
            return nodes.map((n, i) =>
                i === existingIdx ? { ...n, expanded: true, children: nextChildren } : n
            )
        }
        mutated = true
        const folderNode: FileNode = {
            name: cur,
            path: curPath,
            type: 'folder',
            expanded: true,
            isLoaded: true,
            children: insertSegs([], rest, curPath, sep),
        }
        return sortLevel([...nodes, folderNode])
    }

    const isMultiRootTree = roots.length > 1 || baseNodes.some((n) => n.isWorkspaceRoot)
    let result = baseNodes
    for (const raw of extraPaths) {
        if (!raw || raw.startsWith('diff://') || raw.startsWith('untitled') || raw.startsWith('scratch:') || raw.startsWith('unsaved/')) {
            continue
        }
        const slash = raw.replace(/\\/g, '/')
        let matchedRoot: string | null = null
        let rel = ''
        for (const candidateRoot of roots) {
            const normCand = candidateRoot.replace(/[\\/]+$/, '')
            const normCandSlash = normCand.replace(/\\/g, '/').toLowerCase()
            if (slash.toLowerCase().startsWith(normCandSlash + '/')) {
                matchedRoot = normCand
                rel = slash.slice(normCandSlash.length + 1)
                break
            }
        }
        if (!matchedRoot && !/^[a-zA-Z]:\//.test(slash) && !slash.startsWith('/')) {
            matchedRoot = roots[0].replace(/[\\/]+$/, '')
            rel = slash
        }
        if (!matchedRoot) continue
        const segs = rel.split('/').filter(Boolean)
        if (segs.length === 0) continue
        const sep = matchedRoot.includes('\\') || /^[a-zA-Z]:/.test(matchedRoot) ? '\\' : '/'
        if (!isMultiRootTree) {
            result = insertSegs(result, segs, matchedRoot, sep)
        } else {
            result = result.map((rootNode) => {
                if (!rootNode.isWorkspaceRoot || !isSamePath(rootNode.path, matchedRoot)) return rootNode
                const nextChildren = insertSegs(rootNode.children || [], segs, matchedRoot!, sep)
                return nextChildren === (rootNode.children || [])
                    ? rootNode
                    : { ...rootNode, expanded: true, children: nextChildren }
            })
        }
    }
    return mutated ? result : baseNodes
}

export function updateNodeChildrenHelper(nodes: FileNode[], targetPath: string, newChildren: FileNode[]): FileNode[] {
    return nodes.map((node) => {
        if (isSamePath(node.path, targetPath)) {
            return { ...node, children: newChildren, expanded: true, isLoaded: true, error: undefined }
        }
        if (node.children && node.children.length > 0) {
            return { ...node, children: updateNodeChildrenHelper(node.children, targetPath, newChildren) }
        }
        return node
    })
}

export function markNodeErrorHelper(nodes: FileNode[], targetPath: string, errorMsg: string): FileNode[] {
    return nodes.map((node) => {
        if (isSamePath(node.path, targetPath)) {
            return { ...node, error: errorMsg, isLoaded: true, children: [] }
        }
        if (node.children && node.children.length > 0) {
            return { ...node, children: markNodeErrorHelper(node.children, targetPath, errorMsg) }
        }
        return node
    })
}
