import assert from 'node:assert/strict'

// Pure validation logic mirroring validateExtensionManifest from extensions.ipc.ts
function validateExtensionManifest(data) {
    if (!data || typeof data !== 'object') return null
    if (!data.name || typeof data.name !== 'string') return null
    if (!data.publisher || typeof data.publisher !== 'string') return null
    if (!data.version || typeof data.version !== 'string') return null

    return {
        name: data.name,
        displayName: data.displayName || data.name,
        publisher: data.publisher,
        version: data.version,
        description: data.description || '',
        icon: data.icon,
        engines: data.engines,
        main: data.main,
        activationEvents: Array.isArray(data.activationEvents) ? data.activationEvents : [],
        contributes: data.contributes || {}
    }
}

function filterExtensions(items, query, category, installedOnly) {
    const q = (query || '').toLowerCase().trim()
    return items.filter(ext => {
        if (installedOnly && !ext.installed) return false
        if (category && category !== 'All' && ext.category !== category) return false
        if (!q) return true
        return (
            ext.name.toLowerCase().includes(q) ||
            ext.displayName.toLowerCase().includes(q) ||
            ext.publisher.toLowerCase().includes(q) ||
            ext.description.toLowerCase().includes(q)
        )
    })
}

function extractContributedCommands(items) {
    const commands = []
    for (const item of items) {
        if (item.enabled && item.contributes?.commands) {
            for (const cmd of item.contributes.commands) {
                commands.push({
                    id: cmd.command,
                    title: cmd.title,
                    category: cmd.category || item.displayName,
                    sourceExtension: item.id
                })
            }
        }
    }
    return commands
}

console.log('=== Running Extensions Manifest & Registry Tests ===')

// Test 1: Valid manifest
const valid = validateExtensionManifest({
    name: 'test-ext',
    displayName: 'Test Extension',
    publisher: 'neural-team',
    version: '1.0.0',
    description: 'A test extension',
    contributes: {
        commands: [{ command: 'test.doSomething', title: 'Do Something' }]
    }
})
assert.ok(valid !== null, 'Valid manifest should pass')
assert.equal(valid.name, 'test-ext')
assert.equal(valid.displayName, 'Test Extension')
assert.equal(valid.contributes.commands.length, 1)
console.log('✔ Test 1: Valid manifest accepted')

// Test 2: Missing required name
const missingName = validateExtensionManifest({
    publisher: 'neural-team',
    version: '1.0.0'
})
assert.equal(missingName, null, 'Manifest without name must be rejected')
console.log('✔ Test 2: Missing name rejected')

// Test 3: Missing publisher
const missingPub = validateExtensionManifest({
    name: 'my-ext',
    version: '1.0.0'
})
assert.equal(missingPub, null, 'Manifest without publisher must be rejected')
console.log('✔ Test 3: Missing publisher rejected')

// Test 4: Missing version
const missingVer = validateExtensionManifest({
    name: 'my-ext',
    publisher: 'neural'
})
assert.equal(missingVer, null, 'Manifest without version must be rejected')
console.log('✔ Test 4: Missing version rejected')

// Test 5: Fallback displayName to name
const fallbackName = validateExtensionManifest({
    name: 'raw-name',
    publisher: 'author',
    version: '0.1.0'
})
assert.equal(fallbackName.displayName, 'raw-name')
assert.deepEqual(fallbackName.activationEvents, [])
console.log('✔ Test 5: Default fallbacks for optional fields')

// Mock registry for filtering tests
const sampleExtensions = [
    {
        id: 'pub1.prettier',
        name: 'prettier',
        displayName: 'Prettier Code Formatter',
        publisher: 'pub1',
        description: 'Formats code automatically',
        category: 'Formatters',
        installed: true,
        enabled: true,
        contributes: {
            commands: [{ command: 'prettier.format', title: 'Format Document' }]
        }
    },
    {
        id: 'pub2.eslint',
        name: 'eslint',
        displayName: 'ESLint',
        publisher: 'pub2',
        description: 'JavaScript linter',
        category: 'Linters',
        installed: true,
        enabled: false,
        contributes: {
            commands: [{ command: 'eslint.autofix', title: 'Fix All' }]
        }
    },
    {
        id: 'pub3.gitlens',
        name: 'gitlens',
        displayName: 'GitLens Supercharged',
        publisher: 'pub3',
        description: 'Supercharge Git',
        category: 'Source Control',
        installed: false,
        enabled: false
    }
]

// Test 6: Search query
const searchResults = filterExtensions(sampleExtensions, 'format', 'All', false)
assert.equal(searchResults.length, 1)
assert.equal(searchResults[0].id, 'pub1.prettier')
console.log('✔ Test 6: Search query filtering')

// Test 7: Category filter
const linters = filterExtensions(sampleExtensions, '', 'Linters', false)
assert.equal(linters.length, 1)
assert.equal(linters[0].id, 'pub2.eslint')
console.log('✔ Test 7: Category filtering')

// Test 8: Installed-only filter
const installed = filterExtensions(sampleExtensions, '', 'All', true)
assert.equal(installed.length, 2)
assert.ok(installed.every(e => e.installed))
console.log('✔ Test 8: Installed-only filtering')

// Test 9: Contributed commands extraction (only enabled extensions)
const cmds = extractContributedCommands(sampleExtensions)
assert.equal(cmds.length, 1)
assert.equal(cmds[0].id, 'prettier.format')
console.log('✔ Test 9: Only enabled extensions contribute commands')

console.log('\nAll 9 extension manifest tests passed successfully! ✨')
