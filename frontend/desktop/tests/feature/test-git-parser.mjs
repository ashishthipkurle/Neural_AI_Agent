/**
 * Unit tests for Git Status and Diff parser
 * Phase 3 - Terminal and Git
 */

function parseGitStatus(output) {
    const lines = output.split(/\r?\n/).filter(line => line.length > 0)
    let branch = 'HEAD'
    let upstream = undefined
    let ahead = 0
    let behind = 0
    const staged = []
    const unstaged = []
    const untracked = []

    for (const line of lines) {
        if (line.startsWith('## ')) {
            const branchLine = line.substring(3).trim()
            if (branchLine.startsWith('Initial commit on ') || branchLine.startsWith('No commits yet on ')) {
                branch = branchLine.split(' on ')[1] || 'main'
            } else if (branchLine.startsWith('HEAD (no branch)') || branchLine.startsWith('HEAD (detached')) {
                branch = 'HEAD (detached)'
            } else {
                const parts = branchLine.split(' ')
                const branchSpec = parts[0]
                if (branchSpec.includes('...')) {
                    const [local, remote] = branchSpec.split('...')
                    branch = local
                    upstream = remote
                } else {
                    branch = branchSpec
                }

                const aheadMatch = branchLine.match(/ahead\s+(\d+)/)
                if (aheadMatch) ahead = parseInt(aheadMatch[1], 10)

                const behindMatch = branchLine.match(/behind\s+(\d+)/)
                if (behindMatch) behind = parseInt(behindMatch[1], 10)
            }
            continue
        }

        if (line.length < 3) continue

        const x = line[0]
        const y = line[1]
        let filePath = line.substring(3).trim()
        let oldPath = undefined

        if (filePath.includes(' -> ')) {
            const arrowParts = filePath.split(' -> ')
            oldPath = arrowParts[0].trim().replace(/^"|"$/g, '')
            filePath = arrowParts[1].trim().replace(/^"|"$/g, '')
        } else {
            filePath = filePath.replace(/^"|"$/g, '')
        }

        if (x === '?' && y === '?') {
            untracked.push({ path: filePath })
            continue
        }

        if (x !== ' ' && x !== '?' && x !== '!') {
            staged.push({
                path: filePath,
                status: x,
                staged: true,
                oldPath
            })
        }

        if (y !== ' ' && y !== '?' && y !== '!') {
            unstaged.push({
                path: filePath,
                status: y,
                staged: false
            })
        }
    }

    return {
        branch,
        upstream,
        ahead,
        behind,
        staged,
        unstaged,
        untracked
    }
}

let passed = 0
let failed = 0

function assert(condition, message) {
    if (condition) {
        console.log(`  âœ“ ${message}`)
        passed++
    } else {
        console.error(`  âœ— FAIL: ${message}`)
        failed++
    }
}

console.log('--- Testing Git Status Parser ---')

// Test 1: Branch parsing with ahead and behind
{
    const sample = `## feature/phase-3...origin/feature/phase-3 [ahead 3, behind 1]
 M desktop/src/App.tsx
M  desktop/src/main/index.ts
?? desktop/new-file.txt
`
    const res = parseGitStatus(sample)
    assert(res.branch === 'feature/phase-3', 'Branch correctly parsed as feature/phase-3')
    assert(res.upstream === 'origin/feature/phase-3', 'Upstream correctly parsed')
    assert(res.ahead === 3, 'Ahead count is 3')
    assert(res.behind === 1, 'Behind count is 1')
    assert(res.staged.length === 1 && res.staged[0].path === 'desktop/src/main/index.ts', 'Staged file correctly captured')
    assert(res.staged[0].status === 'M', 'Staged status is M')
    assert(res.unstaged.length === 1 && res.unstaged[0].path === 'desktop/src/App.tsx', 'Unstaged file correctly captured')
    assert(res.unstaged[0].status === 'M', 'Unstaged status is M')
    assert(res.untracked.length === 1 && res.untracked[0].path === 'desktop/new-file.txt', 'Untracked file correctly captured')
}

// Test 2: Both staged and unstaged on the same file (MM)
{
    const sample = `## main
MM src/index.ts
A  src/new-feature.ts
 D src/old-code.ts
`
    const res = parseGitStatus(sample)
    assert(res.branch === 'main', 'Branch is main')
    assert(res.ahead === 0 && res.behind === 0, 'No ahead/behind')
    assert(res.staged.length === 2, 'Two staged files (MM and A)')
    assert(res.unstaged.length === 2, 'Two unstaged files (MM and D)')
    const stagedIndex = res.staged.find(f => f.path === 'src/index.ts')
    const unstagedIndex = res.unstaged.find(f => f.path === 'src/index.ts')
    assert(stagedIndex && stagedIndex.status === 'M', 'Staged part of MM is M')
    assert(unstagedIndex && unstagedIndex.status === 'M', 'Unstaged part of MM is M')
}

// Test 3: Renamed files (R  old -> new)
{
    const sample = `## main
R  old-name.ts -> new-name.ts
`
    const res = parseGitStatus(sample)
    assert(res.staged.length === 1, 'One staged file')
    assert(res.staged[0].path === 'new-name.ts', 'New path resolved')
    assert(res.staged[0].oldPath === 'old-name.ts', 'Old path resolved')
    assert(res.staged[0].status === 'R', 'Status is R')
}

// Test 4: Detached HEAD and Initial commit
{
    const sampleDetached = `## HEAD (no branch)
?? file.txt`
    const resDetached = parseGitStatus(sampleDetached)
    assert(resDetached.branch === 'HEAD (detached)', 'Detached HEAD detected')

    const sampleInitial = `## No commits yet on my-branch
?? file.txt`
    const resInitial = parseGitStatus(sampleInitial)
    assert(resInitial.branch === 'my-branch', 'Initial commit branch detected')
}

// Test 5: Quoted paths with spaces
{
    const sample = `## main
 M "path with spaces/my file.tsx"
`
    const res = parseGitStatus(sample)
    assert(res.unstaged[0].path === 'path with spaces/my file.tsx', 'Quotes stripped from path with spaces')
}

console.log(`\nResults: ${passed} passed, ${failed} failed.`)
if (failed > 0) process.exit(1)
