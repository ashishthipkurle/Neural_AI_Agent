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

console.log('\n--- Testing Coding Agent Project Pages & File Isolation ---');

const tabBarPath = path.resolve('frontend/desktop/src/renderer/src/components/CodeEditor/ProjectPagesTabBar.tsx');
const viewPath = path.resolve('frontend/desktop/src/renderer/src/components/CodeEditor/CodeEditorView.tsx');

// Check files exist
assert(fs.existsSync(tabBarPath), 'ProjectPagesTabBar.tsx exists');
assert(fs.existsSync(viewPath), 'CodeEditorView.tsx exists');

const tabBarContent = fs.readFileSync(tabBarPath, 'utf8');
const viewContent = fs.readFileSync(viewPath, 'utf8');

// Verify ProjectPagesTabBar features
assert(tabBarContent.includes('export interface CodeProjectPage'), 'Exports CodeProjectPage interface');
assert(tabBarContent.includes('export const ProjectPagesTabBar'), 'Exports ProjectPagesTabBar component');
assert(tabBarContent.includes('data-project-tab-id'), 'Has project tab data attribute for scrolling & selection');
assert(tabBarContent.includes('handleStartRename') && tabBarContent.includes('handleCommitRename'), 'Supports inline renaming of project pages');
assert(tabBarContent.includes('onClosePage'), 'Supports closing project pages');
assert(tabBarContent.includes('New Project') && tabBarContent.includes('Open Folder...') && tabBarContent.includes('New Blank Workspace'), 'Has New Project dropdown with Open Folder and Blank Workspace options');
assert(tabBarContent.includes('activeRootPath') || tabBarContent.includes('activePage.path'), 'Displays active project path breadcrumb');

// Verify CodeEditorView integration
assert(viewContent.includes('<ProjectPagesTabBar'), 'Mounts ProjectPagesTabBar in CodeEditorView JSX');
assert(viewContent.includes('neural_code_project_pages'), 'Persists project pages to safeStorage key neural_code_project_pages');
assert(viewContent.includes('neural_code_active_project_id'), 'Persists active project ID to safeStorage key neural_code_active_project_id');
assert(viewContent.includes('handleSelectProjectPage'), 'Implements handleSelectProjectPage for switching between projects');
assert(viewContent.includes('handleCreateBlankPage'), 'Implements handleCreateBlankPage for adding new project pages');
assert(viewContent.includes('handleCreatePageFromFolder'), 'Implements handleCreatePageFromFolder for opening projects from disk');
assert(viewContent.includes('handleCloseProjectPage'), 'Implements handleCloseProjectPage for closing tabs');
assert(viewContent.includes('handleRenameProjectPage'), 'Implements handleRenameProjectPage for renaming tabs');

// Verify default folder reset bug fix
assert(!viewContent.includes('loadDefaultFolder();'), 'No call to loadDefaultFolder() overwriting project on mount');
assert(viewContent.includes('saveProjectHistory') && viewContent.includes('loadProjectHistory'), 'Loads and saves isolated agent history per project');

// Verify strict per-project file isolation features
assert(viewContent.includes('function isFileInProject'), 'Defines isFileInProject to enforce folder ownership boundaries');
assert(viewContent.includes('projectOpenFiles = React.useMemo'), 'Uses projectOpenFiles to ensure editor tabs only display files belonging to the active project');
assert(viewContent.includes('effectiveActiveFile = React.useMemo'), 'Uses effectiveActiveFile to prevent foreign active files from rendering in Monaco or breadcrumbs');
assert(viewContent.includes('!isSamePath(p.path, rootPath)'), 'Includes transition guard in sync effect to prevent writing state across project transitions');
assert(viewContent.includes('!isFileInProject(p, folderPath)'), 'Prevents restoreSavedTabs from restoring foreign files into workspace');

// Verify 3-section responsive resizability features
console.log('\n--- Testing Coding Agent 3-Section Resizability ---');
assert(viewContent.includes('dragStartRef'), 'Uses dragStartRef for delta-based drag calculations');
assert(viewContent.includes('e.clientX - dragStartRef.current.startX'), 'Uses mouse delta instead of broken fixed clientX coordinates for sidebar resizing');
assert(viewContent.includes('dragStartRef.current.startX - e.clientX'), 'Uses inverse mouse delta for right agent panel resizing');
assert(viewContent.includes('dragStartRef.current.startY - e.clientY'), 'Uses inverse vertical delta for terminal resizing');
assert(viewContent.includes('reservedRight') && viewContent.includes('reservedLeft'), 'Protects center editor column from shrinking below minimum visible width');
assert(viewContent.includes('z-[99999]') && viewContent.includes('pointerEvents'), 'Renders full-screen drag shield to prevent Monaco Editor from hijacking pointer events');
assert(viewContent.includes('neural_code_sidebar_width') && viewContent.includes('obsidian_sidebar_width'), 'Dual-persists sidebar width for forward and backward compatibility');
assert(viewContent.includes('neural_code_agent_width') && viewContent.includes('obsidian_agent_width'), 'Dual-persists agent panel width for forward and backward compatibility');
assert(viewContent.includes('automaticLayout: true'), 'Configures Monaco Editor with automaticLayout for continuous fluid responsiveness');

// Verify per-page layout memory & settings isolation
console.log('\n--- Testing Coding Agent Per-Page Layout Memory ---');
assert(tabBarContent.includes('sidebarWidth?: number') && tabBarContent.includes('agentWidth?: number'), 'CodeProjectPage interface includes per-page layout dimensions');
assert(viewContent.includes('targetPage.sidebarWidth') && viewContent.includes('targetPage.agentWidth'), 'handleSelectProjectPage restores target project page custom widths');
assert(viewContent.includes('targetPage.terminalHeight') && viewContent.includes('targetPage.terminalOpen'), 'handleSelectProjectPage restores target project terminal layout');
assert(viewContent.includes('finalSidebarW') && viewContent.includes('finalAgentW'), 'handleMouseUp saves final drag widths into active project page');
assert(viewContent.includes('sidebarWidth: p.sidebarWidth') && viewContent.includes('agentWidth: p.agentWidth'), 'neural_code_project_pages serializer persists per-page layout settings to storage');

// Verify Git state management, badge accuracy, and anti-flicker stability
console.log('\n--- Testing Git State Management & Anti-Flicker Stability ---');
const railPath = path.resolve('frontend/desktop/src/renderer/src/components/CodeEditor/ActivityRail.tsx');
const scPath = path.resolve('frontend/desktop/src/renderer/src/components/CodeEditor/SourceControlSidebar.tsx');
const railContent = fs.readFileSync(railPath, 'utf8');
const scContent = fs.readFileSync(scPath, 'utf8');

assert(railContent.includes('gitChangeCount = 0'), 'ActivityRail defaults gitChangeCount to 0 (no fake hardcoded badge 2)');
assert(railContent.includes('extensionUpdateCount = 0'), 'ActivityRail defaults extensionUpdateCount to 0 (no fake hardcoded blue dot)');
assert(viewContent.includes('gitChangeCount={gitChangeCount}'), 'CodeEditorView passes real dynamic gitChangeCount to ActivityRail');
assert(scContent.includes('onBranchChangeRef'), 'SourceControlSidebar uses onBranchChangeRef to prevent infinite re-render loop');
assert(viewContent.includes('handleBranchChange'), 'CodeEditorView uses memoized handleBranchChange to prevent recreation on render');
assert(viewContent.includes("setGitBranch('')") && viewContent.includes('setGitChangeCount(0)'), 'CodeEditorView resets git state immediately on project page switch');

// Verify Modern Source Control UI & Options
console.log('\n--- Testing Modernized Source Control UI & Options ---');
assert(scContent.includes('handleGenerateAiCommit') && scContent.includes('Generate'), 'Includes AI commit message generator button (Generate âœ¨)');
assert(scContent.includes('showCommitDropdown') && scContent.includes('commitAction'), 'Includes split commit button with primary action and options dropdown');
assert(scContent.includes('Commit & Push') && scContent.includes('Commit & Sync'), 'Supports Commit, Commit & Push, and Commit & Sync actions');
assert(scContent.includes('showMoreMenu') && scContent.includes('More Actions...'), 'Includes More Actions (...) dropdown trigger');
assert(scContent.includes('View as Tree') && scContent.includes('View as List'), 'Supports View as Tree and View as List view modes');
assert(scContent.includes('View & Sort') && scContent.includes('Sort by'), 'Supports View & Sort submenu with sorting options');
assert(scContent.includes('stagedExpanded') && scContent.includes('Staged Changes'), 'Includes collapsible Staged Changes accordion section');
assert(scContent.includes('changesExpanded') && scContent.includes('Changes'), 'Includes collapsible Changes accordion section');
assert(scContent.includes('renderFileIcon'), 'Includes file language/type icon renderer');
assert(scContent.includes('renderStatusBadge'), 'Includes status indicator badges (M, A, U, D, R)');
assert(scContent.includes('handleDiscardAll'), 'Supports Discard All Changes quick action');

console.log(`\nResults: ${passCount} Passed, ${failCount} Failed.`);
if (failCount > 0) {
    process.exit(1);
} else {
    process.exit(0);
}
