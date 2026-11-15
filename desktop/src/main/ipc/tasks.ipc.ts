import { IpcMain } from 'electron'
import fs from 'fs'
import path from 'path'

export interface DetectedTask {
    id: string
    name: string
    command: string
    source: 'npm' | 'vscode' | 'python' | 'custom'
    description?: string
}

/**
 * Pure parser for package.json scripts
 */
export function parsePackageJsonScripts(content: string): DetectedTask[] {
    try {
        const pkg = JSON.parse(content)
        if (!pkg.scripts || typeof pkg.scripts !== 'object') return []

        return Object.entries(pkg.scripts).map(([name, command]) => ({
            id: `npm:${name}`,
            name: `npm run ${name}`,
            command: typeof command === 'string' ? command : String(command),
            source: 'npm',
            description: `Runs npm script "${name}"`
        }))
    } catch {
        return []
    }
}

/**
 * Pure parser for .vscode/tasks.json
 */
export function parseVsCodeTasks(content: string): DetectedTask[] {
    try {
        // Strip comments if present (simple regex for JSON with comments)
        const cleaned = content.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')
        const parsed = JSON.parse(cleaned)
        const tasks = parsed.tasks
        if (!Array.isArray(tasks)) return []

        return tasks.map((t, idx) => {
            const label = t.label || t.taskName || `Task ${idx + 1}`
            const cmd = t.command ? `${t.command} ${(t.args || []).join(' ')}`.trim() : label
            return {
                id: `vscode:${label}`,
                name: label,
                command: cmd,
                source: 'vscode',
                description: t.detail || `VS Code task "${label}"`
            }
        })
    } catch {
        return []
    }
}

/**
 * Detect all runnable tasks in a workspace
 */
export async function detectWorkspaceTasks(rootPath: string): Promise<DetectedTask[]> {
    if (!rootPath || !fs.existsSync(rootPath)) return []

    const tasks: DetectedTask[] = []

    // 1. package.json scripts
    const pkgPath = path.join(rootPath, 'package.json')
    if (fs.existsSync(pkgPath)) {
        try {
            const content = await fs.promises.readFile(pkgPath, 'utf-8')
            tasks.push(...parsePackageJsonScripts(content))
        } catch (err) {
            console.error('Error reading package.json for tasks:', err)
        }
    }

    // 2. .vscode/tasks.json
    const vscodeTasksPath = path.join(rootPath, '.vscode', 'tasks.json')
    if (fs.existsSync(vscodeTasksPath)) {
        try {
            const content = await fs.promises.readFile(vscodeTasksPath, 'utf-8')
            tasks.push(...parseVsCodeTasks(content))
        } catch (err) {
            console.error('Error reading .vscode/tasks.json:', err)
        }
    }

    // 3. Python scripts (main.py, app.py, start.py)
    const pythonCandidates = ['main.py', 'app.py', 'start.py', 'run.py', 'server.py']
    for (const pyFile of pythonCandidates) {
        if (fs.existsSync(path.join(rootPath, pyFile))) {
            tasks.push({
                id: `python:${pyFile}`,
                name: `python ${pyFile}`,
                command: `python ${pyFile}`,
                source: 'python',
                description: `Run Python entrypoint ${pyFile}`
            })
        }
    }

    return tasks
}

export function registerTasksHandlers(ipcMain: IpcMain): void {
    ipcMain.handle('tasks:detect', async (_, rootPath: string): Promise<DetectedTask[]> => {
        return detectWorkspaceTasks(rootPath)
    })
}
