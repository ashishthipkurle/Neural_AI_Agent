import { WorkflowItem, ExpressionContext } from '../types';
import { resolveValue } from '../expression';

export interface SetNodeFieldAssignment {
    name: string;
    value: any;
    type?: 'string' | 'number' | 'boolean' | 'object' | 'array' | 'auto';
}

export interface SetNodeParameters {
    mode?: 'append' | 'replace'; // 'append' keeps existing keys, 'replace' resets to assigned keys
    assignments: SetNodeFieldAssignment[];
    removeFields?: string[];
}

export async function executeSet(
    params: SetNodeParameters,
    items: WorkflowItem[],
    contextBuilder: (item: WorkflowItem, index: number) => ExpressionContext
): Promise<WorkflowItem[][]> {
    const mode = params.mode || 'append';
    const assignments = params.assignments || [];
    const removeFields = new Set(params.removeFields || []);

    const outputItems: WorkflowItem[] = items.map((item, idx) => {
        const ctx = contextBuilder(item, idx);
        const baseJson: Record<string, any> = mode === 'replace' ? {} : { ...item.json };

        // Delete unwanted fields
        removeFields.forEach(field => {
            delete baseJson[field];
        });

        // Apply assignments
        for (const assignment of assignments) {
            const fieldName = resolveValue(assignment.name, ctx);
            const rawVal = resolveValue(assignment.value, ctx);

            let castVal = rawVal;
            if (assignment.type === 'number') {
                castVal = Number(rawVal);
            } else if (assignment.type === 'boolean') {
                castVal = Boolean(rawVal === 'true' || rawVal === true);
            }

            baseJson[fieldName] = castVal;
        }

        return {
            json: baseJson,
            binary: item.binary,
            meta: item.meta
        };
    });

    return [outputItems]; // Output port 0 (main)
}
