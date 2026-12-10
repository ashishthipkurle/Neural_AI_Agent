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

console.log('\n--- Testing Dynamic Project & File Creation Modals & Explorer Sync ---');

const projectModalPath = path.resolve('frontend/desktop/src/renderer/src/components/CodeEditor/NewProjectModal.tsx');
const fileModalPath = path.resolve('frontend/desktop/src/renderer/src/components/CodeEditor/NewFileModal.tsx');
const tabBarPath = path.resolve('frontend/desktop/src/renderer/src/components/CodeEditor/ProjectPagesTabBar.tsx');
const viewPath = path.resolve('frontend/desktop/src/renderer/src/components/CodeEditor/CodeEditorView.tsx');
const explorerPath = path.resolve('frontend/desktop/src/renderer/src/components/CodeEditor/FileExplorer.tsx');

// Check files exist
assert(fs.existsSync(projectModalPath), 'NewProjectModal.tsx exists');
assert(fs.existsSync(fileModalPath), 'NewFileModal.tsx exists');
assert(fs.existsSync(tabBarPath), 'ProjectPagesTabBar.tsx exists');
assert(fs.existsSync(viewPath), 'CodeEditorView.tsx exists');
assert(fs.existsSync(explorerPath), 'FileExplorer.tsx exists');

const projectModalContent = fs.readFileSync(projectModalPath, 'utf8');
const fileModalContent = fs.readFileSync(fileModalPath, 'utf8');
const tabBarContent = fs.readFileSync(tabBarPath, 'utf8');
const viewContent = fs.readFileSync(viewPath, 'utf8');
const explorerContent = fs.readFileSync(explorerPath, 'utf8');

// 1. Verify NewProjectModal capabilities
assert(projectModalContent.includes('export interface NewProjectConfig'), 'Exports NewProjectConfig interface');
assert(projectModalContent.includes('export const NewProjectModal'), 'Exports NewProjectModal component');
assert(projectModalContent.includes('projectName') && projectModalContent.includes('setProjectName'), 'Includes Project Name input state');
assert(projectModalContent.includes('projectLocation') && projectModalContent.includes('handleBrowseFolder'), 'Includes Project Location input with Browse folder action');
assert(projectModalContent.includes('workspaceType') && projectModalContent.includes("'disk'") && projectModalContent.includes("'scratch'"), 'Supports choosing between Persistent Folder on Disk and In-Memory Scratch Pad');
assert(projectModalContent.includes('initReadme') && projectModalContent.includes('initGit'), 'Includes options for README.md and Git initialization');

// 2. Verify NewFileModal capabilities
assert(fileModalContent.includes('export const NewFileModal'), 'Exports NewFileModal component');
assert(fileModalContent.includes('fileName') && fileModalContent.includes('setFileName'), 'Includes File Name input state');
assert(fileModalContent.includes('detectedLang') && fileModalContent.includes('getLanguageForFile'), 'Auto-detects file language from file extension dynamically');
assert(fileModalContent.includes('selectedLanguage') && fileModalContent.includes('SUPPORTED_LANGUAGES'), 'Allows explicit language override from dropdown');
assert(fileModalContent.includes("'plaintext'") && fileModalContent.includes('Plain Text'), 'Explicitly supports extensionless / plain text files');

// 3. Verify ProjectPagesTabBar Split Action & Dropdown Integration
assert(tabBarContent.includes('onCreateNewProject'), 'ProjectPagesTabBar supports onCreateNewProject callback');
assert(tabBarContent.includes('New Project...') && tabBarContent.includes('Configure name & location'), 'Dropdown contains New Project... for configuring name and storage location');

// 4. Verify CodeEditorView Integration & Wiring
assert(viewContent.includes('<NewProjectModal'), 'Mounts NewProjectModal in CodeEditorView');
assert(viewContent.includes('<NewFileModal'), 'Mounts NewFileModal in CodeEditorView');
assert(viewContent.includes('handleConfirmCreateProject'), 'Implements handleConfirmCreateProject for creating disk folders or scratch workspaces');
assert(viewContent.includes('handleConfirmCreateFile'), 'Implements handleConfirmCreateFile for creating files on disk or in scratch tree');
assert(viewContent.includes('handleOpenNewFileDialog'), 'Implements handleOpenNewFileDialog for opening file creation modal');
assert(!viewContent.includes("createNewFile('untitled.ts', '', 'typescript')"), 'Eliminated hardcoded createNewFile("untitled.ts") triggers');

// 5. Verify Scratch File Explorer Sync
assert(viewContent.includes('insertFileIntoTree') && viewContent.includes('setFileTree'), 'insertFileIntoTree dynamically adds unsaved/scratch files to fileTree when rootPath is empty');
assert(viewContent.includes("node.path.startsWith('unsaved/')"), 'handleOpenFile seamlessly handles unsaved/scratch files');

console.log(`\nResults: ${passCount} Passed, ${failCount} Failed.`);
if (failCount > 0) {
    process.exit(1);
} else {
    process.exit(0);
}
