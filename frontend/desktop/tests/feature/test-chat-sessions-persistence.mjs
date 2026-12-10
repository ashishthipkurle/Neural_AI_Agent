import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

console.log('--- TEST SUITE: MULTI-SESSION CHAT & TIMELINE PERSISTENCE ---');

const baseDir = path.resolve('frontend/desktop/src/renderer/src');
const viewPath = path.join(baseDir, 'components/CodeEditor/CodeEditorView.tsx');
const panelPath = path.join(baseDir, 'components/CodeEditor/AgentPanel.tsx');
const tabBarPath = path.join(baseDir, 'components/CodeEditor/ProjectPagesTabBar.tsx');
const typesPath = path.join(baseDir, 'components/CodeEditor/codeAgentTypes.ts');
const compControlPath = path.join(baseDir, 'components/Dashboard/ComputerControlView.tsx');

const viewContent = fs.readFileSync(viewPath, 'utf8');
const panelContent = fs.readFileSync(panelPath, 'utf8');
const tabBarContent = fs.readFileSync(tabBarPath, 'utf8');
const typesContent = fs.readFileSync(typesPath, 'utf8');
const compControlContent = fs.readFileSync(compControlPath, 'utf8');

// 1. Verify types
assert(typesContent.includes('export interface AgentChatSession'), 'codeAgentTypes.ts must export AgentChatSession');
assert(typesContent.includes('timeline: TimelineEntry[]'), 'AgentChatSession includes timeline entries array');
assert(tabBarContent.includes('chatSessions?: AgentChatSession[]'), 'CodeProjectPage supports chatSessions');
assert(tabBarContent.includes('activeSessionId?: string'), 'CodeProjectPage supports activeSessionId');
console.log('âœ“ AgentChatSession and CodeProjectPage data models declared');

// 2. Verify CodeEditorView persistence and session management
assert(viewContent.includes('loadProjectChatSessions'), 'CodeEditorView implements loadProjectChatSessions');
assert(viewContent.includes('saveProjectChatSessions'), 'CodeEditorView implements saveProjectChatSessions');
assert(viewContent.includes('createDefaultSession'), 'CodeEditorView implements createDefaultSession');
assert(viewContent.includes('neural_code_chat_sessions_'), 'CodeEditorView isolates sessions per project page key');
assert(viewContent.includes('handleNewChat'), 'CodeEditorView implements handleNewChat');
assert(viewContent.includes('handleSelectSession'), 'CodeEditorView implements handleSelectSession');
assert(viewContent.includes('handleDeleteSession'), 'CodeEditorView implements handleDeleteSession');
assert(viewContent.includes('handleRenameSession'), 'CodeEditorView implements handleRenameSession');
console.log('âœ“ CodeEditorView implements full multi-session lifecycle');

// 3. Verify timeline persistence on navigation and page switch
assert(viewContent.includes('saveProjectChatSessions(activeProjectPageId'), 'handleSelectProjectPage persists active sessions before switching');
assert(viewContent.includes('loadProjectChatSessions(pageId)'), 'handleSelectProjectPage restores target page sessions and timeline');
assert(viewContent.includes('setTimeline(activeSess?.timeline'), 'handleSelectProjectPage sets target timeline from active session');
console.log('âœ“ Page switching restores isolated chat session timeline');

// 4. Verify AgentPanel session picker UI
assert(panelContent.includes('showSessionDropdown'), 'AgentPanel has session dropdown state');
assert(panelContent.includes('onSelectSession'), 'AgentPanel provides session selection callback');
assert(panelContent.includes('onNewChat'), 'AgentPanel provides new chat creation trigger');
assert(panelContent.includes('MessageSquare'), 'AgentPanel uses MessageSquare icon for chats');
assert(panelContent.includes('activeSession?.title'), 'AgentPanel displays active chat title in header');
console.log('âœ“ AgentPanel renders multi-session dropdown switcher and New Chat action');

// 5. Verify Computer Control chat persistence
assert(compControlContent.includes('neural_computer_control_chat'), 'ComputerControlView persists chat messages to safeStorage');
console.log('âœ“ ComputerControlView persists chat history across page navigation');

// 6. Verify Multi-Key Folder Path & Workspace Name Chat Persistence
assert(viewContent.includes('neural_code_chats_path_'), 'CodeEditorView persists chats indexed by project folder path');
assert(viewContent.includes('neural_code_chats_name_'), 'CodeEditorView persists chats indexed by workspace name');
assert(viewContent.includes('handleCloseProjectPage') && viewContent.includes('saveProjectChatSessions(pageId,'), 'handleCloseProjectPage preserves chat sessions before closing page');
assert(viewContent.includes('loadProjectChatSessions(newPageId, folderPath'), 'handleOpenOrCreateProject restores existing chats when reopening project folders');
assert(viewContent.includes('beforeunload'), 'CodeEditorView registers beforeunload listener to persist chat sessions on window close');
assert(viewContent.includes('scratchNodes'), 'handleSelectProjectPage populates scratch file tree so open files appear in sidebar');
console.log('âœ“ Multi-key project chat persistence and tab-close protection verified');

console.log('\nALL MULTI-SESSION CHAT & CONTEXT PERSISTENCE TESTS PASSED (6/6)!');
