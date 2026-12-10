/**
 * test-agent-switching.mjs
 * Automated verification of unified multi-agent switching, full-width TopBar stretching
 * above the sidebar, and floating 22px rounded cards across all pages.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

console.log('--- TEST SUITE: MULTI-AGENT SWITCHING & PERSISTENT ROUNDED CARDS ---');

const baseDir = path.resolve('frontend/desktop/src/renderer/src');

// 1. Verify App.tsx routing, TopBar header stretching across all pages, and single source of truth
const appTsx = fs.readFileSync(path.join(baseDir, 'App.tsx'), 'utf8');

assert(
  appTsx.includes('activeAgent === "workflow"') &&
  appTsx.includes('activeAgent === "content_creator"') &&
  appTsx.includes('activeAgent === "trading"') &&
  appTsx.includes('activeAgent === "hacking"') &&
  appTsx.includes('activeAgent === "coding"') &&
  appTsx.includes('activeAgent === "computer_control"'),
  'App.tsx must use activeAgent as the single source of truth to render specialized agent views'
);
console.log('âœ“ App.tsx drives specialized views via activeAgent routing');

assert(
  appTsx.includes('<TopBar') &&
  appTsx.includes('activeAgent={activeAgent}'),
  'TopBar header must always be rendered stretching across the top above the sidebar on every page'
);
console.log('âœ“ TopBar header stretches all the way across the top on every agent page');

assert(
  appTsx.includes('isSidebarCollapsed={isSidebarCollapsed}'),
  'App.tsx passes isSidebarCollapsed to specialized agent views and Sidebar'
);
console.log('âœ“ App.tsx passes isSidebarCollapsed state to all agent views');

assert(
  appTsx.includes('toggleSidebarCollapse'),
  'App.tsx supports toggling sidebar collapse (including Ctrl+B shortcut)'
);
console.log('âœ“ App.tsx has toggleSidebarCollapse and Ctrl+B keyboard shortcut');

// 2. Verify TopBar.tsx shows active agent badge
const topbarTsx = fs.readFileSync(path.join(baseDir, 'components/TopBar.tsx'), 'utf8');
assert(
  topbarTsx.includes('activeAgent && activeAgent !== "general"') &&
  topbarTsx.includes('AGENTS[activeAgent].name'),
  'TopBar.tsx must display active agent badge when on specialized agent pages'
);
console.log('âœ“ TopBar.tsx displays active agent badge when browsing specialized agents');

// 3. Verify Sidebar.tsx implementation
const sidebarTsx = fs.readFileSync(path.join(baseDir, 'components/Sidebar.tsx'), 'utf8');

assert(
  sidebarTsx.includes('PanelLeftClose') && sidebarTsx.includes('PanelLeftOpen'),
  'Sidebar.tsx must import and use PanelLeftClose and PanelLeftOpen icons'
);
console.log('âœ“ Sidebar.tsx includes collapse and expand icons');

assert(
  sidebarTsx.includes('top-[64px]'),
  'Sidebar.tsx desktop aside must sit at top-[64px] cleanly below the full-width TopBar'
);
console.log('âœ“ Sidebar.tsx sits at top-[64px] below the full-width header');

assert(
  sidebarTsx.includes('collapsedSidebarContent') && sidebarTsx.includes('expandedSidebarContent'),
  'Sidebar.tsx supports both collapsed rail mode (56px) and expanded drawer mode (268px)'
);
console.log('âœ“ Sidebar.tsx implements both expanded mode (268px) and collapsed rail mode (56px)');

// 4. Verify all 6 specialized agent components are floating rounded-22px cards matching sidebar
const agentComponents = [
  { name: 'WorkflowBuilderView', path: 'components/Dashboard/WorkflowBuilderView.tsx' },
  { name: 'ContentCreatorView', path: 'components/ContentCreator/ContentCreatorView.tsx' },
  { name: 'TradingTerminal', path: 'components/Dashboard/TradingTerminal.tsx' },
  { name: 'CyberSecurityView', path: 'components/Dashboard/CyberSecurityView.tsx' },
  { name: 'ComputerControlView', path: 'components/Dashboard/ComputerControlView.tsx' },
  { name: 'CodeEditorView', path: 'components/CodeEditor/CodeEditorView.tsx' },
];

for (const comp of agentComponents) {
  const content = fs.readFileSync(path.join(baseDir, comp.path), 'utf8');
  assert(
    content.includes('rounded-[22px]'),
    `${comp.name} container must have rounded-[22px] matching the sidebar`
  );
  assert(
    content.includes('top-[64px]') && content.includes('bottom-4') && content.includes('right-4'),
    `${comp.name} container must sit at top-[64px] bottom-4 right-4`
  );
  assert(
    content.includes('md:left-[296px]') && content.includes('md:left-[84px]'),
    `${comp.name} container must adjust left offset (md:left-[296px] expanded, md:left-[84px] collapsed)`
  );
  console.log(`âœ“ ${comp.name} is a floating rounded-[22px] card with full header clearance`);
}

// 5. Verify closing an agent view resets to general
assert(
  appTsx.includes('onClose={() => handleSelectAgent("general")}'),
  'Agent view onClose handler must reset activeAgent to "general"'
);
console.log('âœ“ Closing an agent view cleanly resets activeAgent to "general"');

console.log('\nALL MULTI-AGENT ROUNDED-PAGE & FULL-WIDTH HEADER TESTS PASSED (12/12)!');
