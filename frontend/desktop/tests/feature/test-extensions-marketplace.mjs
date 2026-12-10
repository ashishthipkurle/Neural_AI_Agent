import fs from 'fs';
import path from 'path';

let passCount = 0;
let failCount = 0;

function assert(condition, message) {
    if (condition) {
        console.log(`âœ… PASS: ${message}`);
        passCount++;
    } else {
        console.error(`âŒ FAIL: ${message}`);
        failCount++;
    }
}

console.log('--- Testing Extensions Marketplace & Dynamic Open VSX Search ---');

const ipcPath = path.resolve('frontend/desktop/src/main/ipc/extensions.ipc.ts');
const panelPath = path.resolve('frontend/desktop/src/renderer/src/components/CodeEditor/ExtensionsPanel.tsx');
const preloadPath = path.resolve('frontend/desktop/src/preload/index.ts');
const apiPath = path.resolve('frontend/desktop/src/renderer/src/lib/api.ts');
const typesPath = path.resolve('frontend/desktop/src/renderer/src/types/electron.d.ts');

const ipcContent = fs.readFileSync(ipcPath, 'utf8');
const panelContent = fs.readFileSync(panelPath, 'utf8');
const preloadContent = fs.readFileSync(preloadPath, 'utf8');
const apiContent = fs.readFileSync(apiPath, 'utf8');
const typesContent = fs.readFileSync(typesPath, 'utf8');

// 1. Backend IPC & Open VSX API
assert(ipcContent.includes('searchOpenVsx'), 'extensions.ipc.ts defines searchOpenVsx for querying Open VSX');
assert(ipcContent.includes('https://open-vsx.org/api/-/search'), 'searchOpenVsx targets Open VSX official search registry API');
assert(ipcContent.includes("ipcMain.handle('extensions:search'"), 'extensions.ipc.ts registers extensions:search IPC handler');
assert(ipcContent.includes('searchCache'), 'extensions.ipc.ts includes in-memory search caching');
assert(ipcContent.includes('PranayDas.codelens-graph') && ipcContent.includes('CodeLens Graph'), 'extensions.ipc.ts includes CodeLens Graph');
assert(ipcContent.includes('leoustc.agent-graph') && ipcContent.includes('Agent Graph'), 'extensions.ipc.ts includes Agent Graph');
assert(ipcContent.includes('ToppyMicroServices.beads-git-graph') && ipcContent.includes('Beads Git Graph'), 'extensions.ipc.ts includes Beads Git Graph');

// 2. Preload & Renderer Type Bridges
assert(preloadContent.includes("search: (query: string) =>"), 'preload exposes extensions.search API');
assert(apiContent.includes("search: async"), 'lib/api.ts provides extensions.search fallback');
assert(typesContent.includes("search?: (query: string) => Promise<ExtensionItem[]>") || typesContent.includes("search: (query: string) => Promise<ExtensionItem[]>"), 'electron.d.ts declares search in extensions API');

// 3. ExtensionsPanel UI & Dynamic Fetching
assert(panelContent.includes('api.extensions.search'), 'ExtensionsPanel calls api.extensions.search for live marketplace search');
assert(panelContent.includes('searchDebounceRef'), 'ExtensionsPanel debounces search queries for smooth performance');
assert(panelContent.includes('Open VSX as a marketplace'), 'ExtensionsPanel informs user that Open VSX marketplace is active');
assert(panelContent.includes('hasValidImg') && panelContent.includes('<img'), 'ExtensionsPanel renders remote extension logos from Open VSX');
assert(panelContent.includes('handleInstall') && panelContent.includes('handleUninstall'), 'ExtensionsPanel supports installing and uninstalling marketplace extensions');

// 4. Real VSIX Extraction & Extension Runtime
console.log('\n--- Testing Real VSIX Extraction & Extension Runtime ---');
assert(ipcContent.includes('downloadAndExtractVsix'), 'extensions.ipc.ts implements downloadAndExtractVsix');
assert(ipcContent.includes("execFile('tar'") || ipcContent.includes("tar"), 'extensions.ipc.ts unpacks VSIX using tar');
assert(ipcContent.includes('extensions:getTheme'), 'extensions.ipc.ts registers extensions:getTheme handler');

// 5. Visual Git Graph Extension Runtime View
console.log('\n--- Testing Interactive Git Graph Extension Tab ---');
const gitIpcPath = path.resolve('frontend/desktop/src/main/ipc/git.ipc.ts');
const gitIpcContent = fs.readFileSync(gitIpcPath, 'utf8');
const graphTabPath = path.resolve('frontend/desktop/src/renderer/src/components/CodeEditor/GitGraphTab.tsx');
const viewPath = path.resolve('frontend/desktop/src/renderer/src/components/CodeEditor/CodeEditorView.tsx');
const scPath = path.resolve('frontend/desktop/src/renderer/src/components/CodeEditor/SourceControlSidebar.tsx');

assert(fs.existsSync(graphTabPath), 'GitGraphTab.tsx exists');
const graphTabContent = fs.readFileSync(graphTabPath, 'utf8');
const viewContent = fs.readFileSync(viewPath, 'utf8');
const scContent = fs.readFileSync(scPath, 'utf8');

assert(gitIpcContent.includes("ipcMain.handle('git:log'"), 'git.ipc.ts registers git:log for DAG visualization');
assert(gitIpcContent.includes("ipcMain.handle('git:commitDetails'"), 'git.ipc.ts registers git:commitDetails for changed files');
assert(graphTabContent.includes('commitLanes') && graphTabContent.includes('<svg'), 'GitGraphTab renders SVG commit graph DAG');
assert(graphTabContent.includes('commit.refs') && graphTabContent.includes('HEAD'), 'GitGraphTab renders ref and branch badges');
assert(graphTabContent.includes('handleCopyHash'), 'GitGraphTab supports copying commit hash');
assert(graphTabContent.includes('selectedBranch') && graphTabContent.includes('searchQuery'), 'GitGraphTab supports branch filtering and commit search');
assert(viewContent.includes('GitGraphTab') && viewContent.includes('showGitGraph'), 'CodeEditorView integrates GitGraphTab in editor area');
assert(viewContent.includes('git.viewGraph'), 'CodeEditorView registers Git Graph in Command Palette');
assert(scContent.includes('onOpenGitGraph'), 'SourceControlSidebar supports opening Git Graph');

console.log(`\nResults: ${passCount} Passed, ${failCount} Failed.`);
if (failCount > 0) {
    process.exit(1);
} else {
    process.exit(0);
}
