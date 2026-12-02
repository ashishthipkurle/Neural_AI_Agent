export interface ShilpiTaskStep {
    id: number;
    title: string;
    status: 'pending' | 'in_progress' | 'completed' | 'failed';
}

const COMPACTION_TEXT_PATTERNS: RegExp[] = [
    /we need to produce a (?:new )?(?:combined )?summary based on conversation/i,
    /previous request exceeded (?:provider'?s )?size limit due to large media attachments/i,
    /conversation only contains\s*['"]?\[User\]:/i,
    /\bprior summary:\s*objective:/i,
    /\blet'?s (?:fill sections|produce final|craft summary accordingly)\b/i,
    /\bwork state:\s*completed:/i,
];

export function isOpencodeCompactionText(text: string): boolean {
    const trimmed = String(text || '').trim();
    if (!trimmed) return false;
    return COMPACTION_TEXT_PATTERNS.some((re) => re.test(trimmed));
}

export function detectReasoningLoop(
    accumulatedReasoning: string,
    hasProducedActionOrText: boolean
): { looped: boolean; reason?: string } {
    const text = String(accumulatedReasoning || '');
    if (!text) return { looped: false };

    if (isOpencodeCompactionText(text)) {
        return {
            looped: true,
            reason: 'Stopped internal summarization/compaction loop on Shilpi 2.',
        };
    }

    if (!hasProducedActionOrText && text.length > 10_000) {
        return {
            looped: true,
            reason: 'Stopped Shilpi 2 run after extended reasoning (>10k chars) without tool or code output.',
        };
    }

    // Detect repeated >=48-char lines or sentences occurring >=3 times
    const counts = new Map<string, number>();
    const chunks = text.split(/(?:\r?\n|[.!?]\s+)/);
    for (const raw of chunks) {
        const norm = raw.trim().toLowerCase().replace(/\s+/g, ' ');
        if (norm.length < 48) continue;
        const next = (counts.get(norm) || 0) + 1;
        if (next >= 3) {
            return {
                looped: true,
                reason: 'Stopped repetitive reasoning loop to avoid wasting tokens.',
            };
        }
        counts.set(norm, next);
    }

    return { looped: false };
}

export function resolveShilpi2SessionKey(
    workspaceKey: string,
    modelRef?: { providerID: string; modelID: string },
    chatSessionId?: string
): string {
    const modelPart = modelRef ? `${modelRef.providerID}/${modelRef.modelID}` : 'auto';
    const chatPart = (chatSessionId || 'default').trim() || 'default';
    return `${workspaceKey}::${modelPart}::${chatPart}`;
}

export function buildShilpi2DefaultTasks(instruction: string, activeFile?: string | null): ShilpiTaskStep[] {
    const targetName = activeFile ? activeFile.split(/[\\/]/).pop() || activeFile : 'workspace context';
    const low = (instruction || '').toLowerCase();
    const isFix = /\b(error|fix|bug|solve|debug|issue|broken|syntax|repair)\b/.test(low);

    return [
        {
            id: 1,
            title: isFix ? `Inspect ${targetName} & error diagnostics` : `Inspect ${targetName} & workspace context`,
            status: 'in_progress',
        },
        {
            id: 2,
            title: isFix ? `Fix issues in ${targetName}` : `Implement changes in ${targetName}`,
            status: 'pending',
        },
        {
            id: 3,
            title: 'Verify changes & summarize results',
            status: 'pending',
        },
    ];
}

export function advanceShilpi2Tasks(
    tasks: ShilpiTaskStep[],
    stage: 'inspecting' | 'editing' | 'verifying' | 'completed' | 'failed'
): ShilpiTaskStep[] {
    if (!tasks || tasks.length === 0) return tasks;
    return tasks.map((st, idx) => {
        if (stage === 'completed') {
            return { ...st, status: 'completed' };
        }
        if (stage === 'failed') {
            if (st.status === 'in_progress') return { ...st, status: 'failed' };
            return st;
        }
        if (stage === 'editing') {
            if (idx === 0) return { ...st, status: 'completed' };
            if (idx === 1) return { ...st, status: 'in_progress' };
            return st;
        }
        if (stage === 'verifying') {
            if (idx <= 1) return { ...st, status: 'completed' };
            if (idx === 2) return { ...st, status: 'in_progress' };
            return st;
        }
        return st;
    });
}

export interface Shilpi2ChangedFileSummary {
    name: string;
    is_new?: boolean;
    added: number;
    removed: number;
}

export function buildShilpi2GroundedSummary(
    modelProse: string,
    filesChanged: Shilpi2ChangedFileSummary[],
    stagedForReview = false
): string {
    const prose = String(modelProse || '').trim();
    if (!filesChanged || filesChanged.length === 0) {
        return prose || 'Done.';
    }

    const totalAdded = filesChanged.reduce((acc, f) => acc + (Number(f.added) || 0), 0);
    const totalRemoved = filesChanged.reduce((acc, f) => acc + (Number(f.removed) || 0), 0);
    const fileNoun = filesChanged.length === 1 ? 'file' : 'files';

    const lines: string[] = [];
    if (prose && !/^completed changes\.?$/i.test(prose)) {
        lines.push(prose);
    } else {
        const names = filesChanged.map((f) => `\`${f.name}\``).join(', ');
        lines.push(
            stagedForReview
                ? `Prepared ${names} for review (click **Accept all** below or **Accept** in the diff to apply).`
                : `Updated ${names} in your workspace.`
        );
    }

    if (!/\*\*what changed & how:\*\*/i.test(prose)) {
        lines.push('');
        lines.push('**What changed & how:**');
        for (const fc of filesChanged) {
            const verb = fc.is_new ? 'Created' : 'Updated';
            lines.push(`- ${verb} \`${fc.name}\` (\`+${fc.added} -${fc.removed}\`).`);
        }
        lines.push(`- **Total changes:** \`+${totalAdded} -${totalRemoved}\` lines across ${filesChanged.length} ${fileNoun}.`);
    }

    return lines.join('\n').trim();
}
