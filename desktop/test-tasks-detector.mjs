/**
 * Unit tests for Task Detector and Parser
 * Phase 4 - Terminal, Tasks, Debug
 */

function parsePackageJsonScripts(content) {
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

function parseVsCodeTasks(content) {
    try {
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

let passed = 0
let failed = 0

function assert(condition, message) {
    if (condition) {
        console.log(`  ✓ ${message}`)
        passed++
    } else {
        console.error(`  ✗ FAIL: ${message}`)
        failed++
    }
}

console.log('--- Testing Tasks Detector & Parser ---')

// Test 1: package.json parsing
{
    const pkgSample = JSON.stringify({
        name: 'test-app',
        scripts: {
            dev: 'vite dev',
            build: 'vite build',
            test: 'vitest run'
        }
    })
    const tasks = parsePackageJsonScripts(pkgSample)
    assert(tasks.length === 3, 'Found 3 scripts in package.json')
    assert(tasks[0].id === 'npm:dev', 'First task is npm:dev')
    assert(tasks[0].command === 'vite dev', 'First command matches')
    assert(tasks[1].name === 'npm run build', 'Second task named npm run build')
}

// Test 2: package.json without scripts
{
    const pkgEmpty = JSON.stringify({ name: 'empty-app' })
    const tasks = parsePackageJsonScripts(pkgEmpty)
    assert(tasks.length === 0, 'Handled package.json with no scripts')
}

// Test 3: .vscode/tasks.json with comments
{
    const tasksJson = `{
        // Task configuration file
        "version": "2.0.0",
        "tasks": [
            {
                "label": "Build Client",
                "type": "shell",
                "command": "npm run build",
                "detail": "Production build"
            },
            {
                /* Start local test server */
                "label": "Start Dev Server",
                "type": "shell",
                "command": "python",
                "args": ["-m", "http.server", "8080"]
            }
        ]
    }`
    const tasks = parseVsCodeTasks(tasksJson)
    assert(tasks.length === 2, 'Found 2 tasks in tasks.json with comments')
    assert(tasks[0].name === 'Build Client', 'First task label parsed')
    assert(tasks[0].command === 'npm run build', 'First task command parsed')
    assert(tasks[1].name === 'Start Dev Server', 'Second task label parsed')
    assert(tasks[1].command === 'python -m http.server 8080', 'Args concatenated to command')
}

// Test 4: Invalid JSON error handling
{
    const corrupted = '{ invalid json'
    const pkgRes = parsePackageJsonScripts(corrupted)
    const vsRes = parseVsCodeTasks(corrupted)
    assert(pkgRes.length === 0, 'Gracefully returns empty on corrupted package.json')
    assert(vsRes.length === 0, 'Gracefully returns empty on corrupted tasks.json')
}

console.log(`\nResults: ${passed} passed, ${failed} failed.`)
if (failed > 0) process.exit(1)
