export type ArtifactKind =
    | 'plan'
    | 'task_list'
    | 'diff'
    | 'walkthrough'
    | 'test_result'
    | 'screenshot'
    | 'browser_recording';

export type ArtifactReviewStatus = 'draft' | 'pending_review' | 'approved' | 'changes_requested';

export interface ArtifactComment {
    id: string;
    targetLabel: string;
    filePath?: string;
    lineStart?: number;
    lineEnd?: number;
    quote?: string;
    text: string;
    author: 'user' | 'agent';
    status: 'open' | 'resolved';
    createdAt: number;
}

export interface ArtifactDiffFile {
    filePath: string;
    relPath?: string;
    isNew?: boolean;
    added: number;
    removed: number;
    diff: string;
}

export interface ArtifactRecord {
    id: string;
    sessionId: string;
    workspaceRoot?: string | null;
    kind: ArtifactKind;
    title: string;
    summary?: string;
    content: string;
    status?: ArtifactReviewStatus;
    diffFiles?: ArtifactDiffFile[];
    mediaUrl?: string;
    metadata?: Record<string, any>;
    comments: ArtifactComment[];
    turnId?: string;
    createdAt: number;
    updatedAt: number;
}

export interface ParsedPlanSections {
    objective: string;
    filesToModify: string[];
    newFiles: string[];
    steps: string[];
    testPlan: string;
    risks: string;
}

/** Extract an explicit `<implementation_plan>...</implementation_plan>` block if present. */
export function extractPlanBlock(rawText: string): { planText: string; hasExplicitBlock: boolean } {
    const raw = (rawText || '').trim();
    const m = raw.match(/<implementation_plan>([\s\S]*?)<\/implementation_plan>/i);
    if (m && m[1].trim()) {
        return { planText: m[1].trim(), hasExplicitBlock: true };
    }
    return { planText: raw, hasExplicitBlock: false };
}

/** Parse structured fields out of either JSON or Markdown implementation plan text. */
export function parsePlanSections(rawPlan: string): ParsedPlanSections {
    const cleaned = extractPlanBlock(rawPlan).planText;
    try {
        const parsed = JSON.parse(cleaned);
        if (parsed && typeof parsed === 'object') {
            return {
                objective: String(parsed.objective || parsed.summary || '').trim(),
                filesToModify: Array.isArray(parsed.files_to_modify) ? parsed.files_to_modify.map(String) : [],
                newFiles: Array.isArray(parsed.new_files) ? parsed.new_files.map(String) : [],
                steps: Array.isArray(parsed.steps) ? parsed.steps.map(String) : [],
                testPlan: String(parsed.test_plan || '').trim(),
                risks: String(parsed.risks || parsed.risk_level || '').trim(),
            };
        }
    } catch {
        // Parse as Markdown headings below
    }

    const sections: Record<string, string[]> = {};
    let currentKey = 'objective';
    sections[currentKey] = [];

    for (const line of cleaned.split(/\r?\n/)) {
        const heading = line.match(/^#{1,4}\s+(.+)$/);
        if (heading) {
            const title = heading[1].toLowerCase().trim();
            if (title.includes('modify') || title.includes('existing file')) currentKey = 'modify';
            else if (title.includes('new file') || title.includes('create')) currentKey = 'new';
            else if (title.includes('step') || title.includes('approach') || title.includes('architecture')) currentKey = 'steps';
            else if (title.includes('test') || title.includes('verif')) currentKey = 'test';
            else if (title.includes('risk') || title.includes('rollback')) currentKey = 'risk';
            else currentKey = 'objective';
            if (!sections[currentKey]) sections[currentKey] = [];
            continue;
        }
        sections[currentKey].push(line);
    }

    const extractList = (lines: string[] = []): string[] =>
        lines
            .map((l) => l.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '').trim())
            .filter(Boolean);

    return {
        objective: (sections.objective || []).join('\n').trim(),
        filesToModify: extractList(sections.modify),
        newFiles: extractList(sections.new),
        steps: extractList(sections.steps),
        testPlan: (sections.test || []).join('\n').trim(),
        risks: (sections.risk || []).join('\n').trim(),
    };
}

/** Format inline review comments on an artifact into structured revision feedback for an agent. */
export function formatReviewCommentsPrompt(
    artifact: Pick<ArtifactRecord, 'title' | 'kind' | 'comments'>,
    selectedComments?: ArtifactComment[],
    extraNote?: string
): string {
    const comments = (selectedComments ?? artifact.comments).filter((c) => c.status === 'open' && c.text.trim());
    const lines: string[] = [
        `Review feedback on ${artifact.kind.replace('_', ' ')} artifact "${artifact.title}":`,
        '',
    ];

    comments.forEach((c, idx) => {
        const locParts: string[] = [];
        if (c.filePath) locParts.push(c.filePath);
        if (typeof c.lineStart === 'number') {
            locParts.push(
                typeof c.lineEnd === 'number' && c.lineEnd !== c.lineStart
                    ? `L${c.lineStart}-${c.lineEnd}`
                    : `L${c.lineStart}`
            );
        }
        if (c.targetLabel) locParts.push(c.targetLabel);
        const locStr = locParts.length > 0 ? locParts.join(' · ') : 'General';
        lines.push(`${idx + 1}. [${locStr}] ${c.text.trim()}`);
        if (c.quote && c.quote.trim()) {
            const snippet = c.quote.trim().slice(0, 220).replace(/\r?\n/g, ' ');
            lines.push(`   Quoted: "${snippet}"`);
        }
    });

    if (extraNote && extraNote.trim()) {
        lines.push('', `Additional reviewer note: ${extraNote.trim()}`);
    }

    if (artifact.kind === 'plan') {
        lines.push('', 'Update or revise the plan to address each review comment before applying edits.');
    } else {
        lines.push('', 'Address each inline review comment cleanly and verify your changes.');
    }

    return lines.join('\n').trim();
}

/** Format an approved implementation plan + any open inline comments into an execution prompt. */
export function buildApprovedPlanPrompt(
    originalPrompt: string,
    planArtifact: Pick<ArtifactRecord, 'title' | 'content' | 'comments'>,
    extraGuidance?: string
): string {
    const openComments = (planArtifact.comments || []).filter((c) => c.status === 'open' && c.text.trim());
    const parts: string[] = [
        'The user has APPROVED your implementation plan. Execute the changes completely now.',
    ];
    if (originalPrompt.trim()) {
        parts.push('', `Original request:\n${originalPrompt.trim()}`);
    }
    parts.push('', `Approved Plan (${planArtifact.title}):\n${planArtifact.content.trim().slice(0, 12000)}`);
    if (openComments.length > 0) {
        parts.push('', formatReviewCommentsPrompt({ title: planArtifact.title, kind: 'plan', comments: openComments }, openComments, extraGuidance));
    } else if (extraGuidance && extraGuidance.trim()) {
        parts.push('', `Additional user instructions: ${extraGuidance.trim()}`);
    }
    return parts.join('\n');
}
