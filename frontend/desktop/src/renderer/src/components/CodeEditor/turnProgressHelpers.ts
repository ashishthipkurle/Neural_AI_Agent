import type { PlanStep, TimelineEntry, TimelinePhaseSegment, ToolCallItem } from './codeAgentTypes'

export function summarizeToolGroup(tools: ToolCallItem[]): string {
    if (!tools || tools.length === 0) return 'Process timeline'
    const parts: string[] = []
    if (
        tools.some(
            (t) =>
                ['inspect_workspace', 'read_file', 'list_dir', 'grep_files', 'read', 'glob', 'grep', 'list'].includes(
                    (t.tool || '').toLowerCase()
                ) && t.status !== 'error'
        )
    ) {
        parts.push('Explored files')
    }
    if (tools.some((t) => (t.tool || '').toLowerCase() === 'vision' && t.status !== 'error')) {
        parts.push('inspected images')
    }
    if (tools.some((t) => (t.tool || '').toLowerCase() === 'write_file' && t.label === 'Creating' && t.status === 'done')) {
        parts.push('created files')
    } else if (
        tools.some(
            (t) => ['write_file', 'edit_file', 'write', 'edit', 'apply_patch', 'patch', 'multiedit'].includes((t.tool || '').toLowerCase()) &&
                t.status === 'done'
        )
    ) {
        parts.push('updated code')
    }
    if (tools.some((t) => (t.tool || '').toLowerCase() === 'verify')) {
        parts.push('verified syntax')
    }
    if (tools.some((t) => ['run_command', 'bash', 'shell', 'exec', 'terminal'].includes((t.tool || '').toLowerCase()))) {
        parts.push('ran commands')
    }
    if (parts.length === 0) return `${tools.length} action${tools.length === 1 ? '' : 's'}`
    const joined = parts.join(', ')
    return joined.charAt(0).toUpperCase() + joined.slice(1)
}

export function applyTaskUpdateTransition(
    turn: TimelineEntry,
    nextSteps: PlanStep[],
    note?: string
): TimelineEntry {
    const prevSteps = turn.steps || []
    const prevCompleted = prevSteps.filter((s) => s.status === 'completed').length
    const nextCompleted = nextSteps.filter((s) => s.status === 'completed').length

    const allTools = turn.tools || []
    const archivedCount = turn.archivedToolCount || 0
    const activeTools = allTools.slice(archivedCount)

    let nextSegments = turn.phaseSegments ? [...turn.phaseSegments] : []
    let nextArchivedCount = archivedCount

    if (nextCompleted > prevCompleted && activeTools.length > 0 && nextSteps.some((s) => s.status === 'in_progress')) {
        const finishedStep = prevSteps.find(
            (ps) =>
                ps.status !== 'completed' &&
                nextSteps.some((ns) => String(ns.id) === String(ps.id) && ns.status === 'completed')
        )
        const finishedSlice = activeTools.map((tl) =>
            tl.status === 'running' ? { ...tl, status: 'done' as const } : tl
        )
        const now = Date.now()
        const segStarted = finishedSlice[0]?.startedAt || turn.startedAt || now
        const seg: TimelinePhaseSegment = {
            id: `phase-${segStarted}-${nextSegments.length + 1}`,
            summary: summarizeToolGroup(finishedSlice),
            note: note || (finishedStep ? `Completed: ${finishedStep.title}` : undefined),
            tools: finishedSlice,
            completed: true,
            startedAt: segStarted,
            endedAt: now,
        }
        nextSegments.push(seg)
        nextArchivedCount = allTools.length
    }

    const activeStep = nextSteps.find((s) => s.status === 'in_progress')
    const nextActivity = note || activeStep?.title || turn.currentActivity

    return {
        ...turn,
        workPhase: 'executing',
        steps: nextSteps,
        phaseSegments: nextSegments,
        archivedToolCount: nextArchivedCount,
        progressNote: note !== undefined ? note : turn.progressNote,
        currentActivity: nextActivity,
    }
}

export function deriveInitialPhaseLabel(turn: Pick<TimelineEntry, 'isWorking' | 'workPhase' | 'thoughtText' | 'currentActivity'>): string {
    if (!turn.isWorking) return 'Done'
    if (turn.workPhase === 'thinking' || (!!turn.thoughtText && turn.workPhase !== 'executing')) {
        return 'Thinking'
    }
    return turn.currentActivity || 'Working'
}

export function isCasualChatPrompt(instruction: string): boolean {
    const rawUserPart = String(instruction || '').split(/\[Active Editor \/ LSP Problems\]/i)[0] || ''
    const trimmed = rawUserPart.trim()
    if (!trimmed) return false
    return /^(?:hi+|hii+|hiii+|hey+|hello+|yo|sup|namaste|good\s+(?:morning|afternoon|evening)|thanks?|thank\s+you|ty|ok(?:ay)?|how\s+are\s+you|who\s+are\s+you|what\s+can\s+you\s+do|help)[!?. ,]*$/i.test(
        trimmed
    )
}

export interface AgentPanelHeaderLayout {
    compactHeaderLabels: boolean
    compactSessionTitle: boolean
    ultraNarrow: boolean
    compactStatusLabel: boolean
}

export function getAgentPanelHeaderLayout(panelWidth: number): AgentPanelHeaderLayout {
    if (!Number.isFinite(panelWidth) || panelWidth <= 0) {
        return {
            compactHeaderLabels: false,
            compactSessionTitle: false,
            ultraNarrow: false,
            compactStatusLabel: false,
        }
    }
    return {
        compactHeaderLabels: panelWidth < 480,
        compactSessionTitle: panelWidth < 370,
        ultraNarrow: panelWidth < 325,
        compactStatusLabel: panelWidth < 285,
    }
}
