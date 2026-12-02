const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TEMP_USER_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'shilpi-ui-smoke-'));
const TEMP_WS = fs.mkdtempSync(path.join(os.tmpdir(), 'shilpi-ui-ws-'));
fs.writeFileSync(path.join(TEMP_WS, 'smoke.ts'), 'export const greet = (n: string) => `hi ${n}`;\n', 'utf8');
fs.writeFileSync(path.join(TEMP_WS, 'helper.ts'), 'export const two = 2;\n', 'utf8');
app.setPath('userData', TEMP_USER_DATA);

const DESKTOP_DIR = path.resolve(__dirname, '..');
const ROOT_DIR = path.resolve(DESKTOP_DIR, '..');
const PRELOAD_PATH = path.join(DESKTOP_DIR, 'out', 'preload', 'index.js');
const RENDERER_HTML = path.join(DESKTOP_DIR, 'out', 'renderer', 'index.html');
const IPC_CSV = path.join(ROOT_DIR, 'docs', 'IPC_INVENTORY.csv');

function registerMockIpcHandlers() {
    const handledChannels = new Set();
    if (fs.existsSync(IPC_CSV)) {
        const lines = fs.readFileSync(IPC_CSV, 'utf8').split(/\r?\n/).slice(1);
        for (const line of lines) {
            if (!line.trim()) continue;
            const firstComma = line.indexOf(',');
            const secondComma = line.indexOf(',', firstComma + 1);
            if (firstComma <= 0 || secondComma <= firstComma) continue;
            const channel = line.slice(0, firstComma).trim();
            const kind = line.slice(firstComma + 1, secondComma).trim();
            if (!channel || handledChannels.has(channel)) continue;
            handledChannels.add(channel);

            if (kind === 'on') {
                ipcMain.on(channel, () => {});
                continue;
            }

            ipcMain.handle(channel, async (_, arg) => {
                if (channel === 'extensions:list') return [];
                if (channel === 'git:status') {
                    return { isRepo: false, staged: [], unstaged: [], untracked: [] };
                }
                if (channel === 'workspace:detectProject') {
                    return { type: 'typescript', summary: 'TypeScript project', fileCount: 3 };
                }
                if (channel === 'workspace:getBuildStamp') {
                    return { commit: 'ui-smoke', builtAt: new Date().toISOString() };
                }
                if (channel === 'workspace:getDiagnostics') {
                    return { activeRoot: null, workspaceId: null, watcherStatus: { active: false, watchedPath: null } };
                }
                if (channel === 'fs:openFolder') return TEMP_WS;
                if (channel === 'fs:listDir') {
                    const targetDir = typeof arg === 'string' && arg ? arg : TEMP_WS;
                    if (!fs.existsSync(targetDir)) return [];
                    return fs.readdirSync(targetDir, { withFileTypes: true }).map((d) => ({
                        name: d.name,
                        path: path.join(targetDir, d.name),
                        type: d.isDirectory() ? 'directory' : 'file',
                        isIgnored: false,
                        isHidden: false,
                    }));
                }
                if (channel === 'fs:listFilesRecursive') {
                    const targetDir = typeof arg === 'string' && arg ? arg : TEMP_WS;
                    if (!fs.existsSync(targetDir)) return [];
                    return fs.readdirSync(targetDir, { withFileTypes: true }).map((d) => ({
                        name: d.name,
                        relativePath: d.name,
                        absolutePath: path.join(targetDir, d.name),
                        isDirectory: d.isDirectory(),
                    }));
                }
                if (channel === 'fs:readFile') {
                    const fp = typeof arg === 'string' ? arg : '';
                    return fp && fs.existsSync(fp) ? fs.readFileSync(fp, 'utf8') : '// smoke sample\nconst x = 1;\n';
                }
                if (channel === 'fs:exists') {
                    const fp = typeof arg === 'string' ? arg : '';
                    return Boolean(fp && fs.existsSync(fp));
                }
                if (channel === 'terminal:availableShells') {
                    return [{ id: 'powershell', name: 'PowerShell', path: 'powershell.exe' }];
                }
                if (channel === 'terminal:create') {
                    return { success: true, id: arg?.id || 'smoke-term' };
                }
                if (channel === 'settings:getUnifiedLlm') {
                    return {
                        activeEngine: 'shilpi2',
                        defaultModel: 'groq:openai/gpt-oss-120b',
                        providers: {
                            groq: { enabled: true, apiKey: 'test-key' },
                        },
                    };
                }
                if (channel === 'opencode:models') {
                    return {
                        ok: true,
                        models: [
                            { id: 'groq:openai/gpt-oss-120b', name: 'openai/gpt-oss-120b', provider: 'Groq' },
                            { id: 'google:gemini-3.8-flash', name: 'gemini-3.8-flash', provider: 'Google' },
                        ],
                    };
                }
                if (channel === 'opencode:run') {
                    const errMsg =
                        'Request too large for metric https://generativelanguage.googleapis.com/generate_content_free_tier_input_token_count_exceeded_very_long_unbroken_token on model openai/gpt-oss-120b (TPM Limit 8000, Requested 8211).';
                    setTimeout(() => {
                        for (const bw of BrowserWindow.getAllWindows()) {
                            bw.webContents.send('opencode:event', {
                                runId: arg?.runId,
                                type: 'error',
                                code: 429,
                                title: 'Provider Rate / Size Limit',
                                message: errMsg,
                            });
                        }
                    }, 40);
                    return {
                        ok: false,
                        error: errMsg,
                    };
                }
                if (channel === 'browser:getState') {
                    return { isOpen: false, isRunning: false, url: 'about:blank' };
                }
                if (channel === 'artifacts:list') return [];
                if (channel === 'acp:listAgents') return [];
                if (channel === 'context:listSkills') return [];
                if (channel === 'context:listRules') return [];
                if (channel === 'mcp:listServers') return [];
                if (channel === 'tasks:detect') return [];
                if (channel === 'debug:detectConfigs') return [];
                if (channel === 'testing:discover') return [];
                if (channel === 'agent:managedList') return [];
                return { ok: true, success: true };
            });
        }
    }
}

function assert(cond, msg) {
    if (!cond) {
        throw new Error(`UI SMOKE ASSERTION FAILED: ${msg}`);
    }
}

async function runSmoke() {
    registerMockIpcHandlers();

    const win = new BrowserWindow({
        width: 1280,
        height: 840,
        show: false,
        webPreferences: {
            preload: PRELOAD_PATH,
            contextIsolation: true,
            nodeIntegration: false,
            backgroundThrottling: false,
            offscreen: true,
        },
    });

    const pageErrors = [];
    win.webContents.on('render-process-gone', (_e, details) => {
        pageErrors.push(`render-process-gone: ${details?.reason || 'unknown'}`);
    });
    win.webContents.on('console-message', (_e, level, message) => {
        if (level >= 3 && /uncaught|cannot read|referenceerror|typeerror/i.test(message)) {
            pageErrors.push(`console.error: ${message}`);
        }
    });

    await win.loadFile(RENDERER_HTML);
    await new Promise((r) => setTimeout(r, 900));

    // 1. Switch into Shilpi Code Editor view
    const switched = await win.webContents.executeJavaScript(`
        (() => {
            const nav = document.querySelector('nav[aria-label="Agents"]');
            if (!nav) return { ok: false, reason: 'missing Agents nav' };
            const btns = Array.from(nav.querySelectorAll('button'));
            const shilpiBtn = btns.find((b) => /shilpi/i.test(b.textContent || ''));
            if (!shilpiBtn) return { ok: false, reason: 'missing Shilpi nav button' };
            shilpiBtn.click();
            return { ok: true };
        })()
    `);
    assert(switched.ok, switched.reason || 'failed switching to Shilpi view');

    // Wait for lazy CodeEditorView chunk to mount
    let mounted = false;
    for (let i = 0; i < 40; i++) {
        mounted = await win.webContents.executeJavaScript(`
            Boolean(document.querySelector('aside[aria-label="Code Agent panel"]') && document.querySelector('footer[aria-label="Status bar"]'))
        `);
        if (mounted) break;
        await new Promise((r) => setTimeout(r, 150));
    }
    assert(mounted, 'CodeEditorView lazy chunk did not mount AgentPanel & StatusBar');
    await new Promise((r) => setTimeout(r, 500));

    // 2. Check AgentPanel header & timeline overflow at standard & narrow window widths
    for (const width of [1280, 900]) {
        win.setSize(width, 800);
        await new Promise((r) => setTimeout(r, 350));
        const headerAudit = await win.webContents.executeJavaScript(`
            (() => {
                const panel = document.querySelector('aside[aria-label="Code Agent panel"]');
                if (!panel) return { ok: false, reason: 'missing Code Agent panel' };
                const hdr = panel.firstElementChild;
                const btns = Array.from(hdr.querySelectorAll('button')).filter((b) => {
                    const r = b.getBoundingClientRect();
                    return r.width > 0 && r.height > 0;
                });
                const overlaps = [];
                for (let i = 0; i < btns.length; i++) {
                    for (let j = i + 1; j < btns.length; j++) {
                        const a = btns[i].getBoundingClientRect();
                        const b = btns[j].getBoundingClientRect();
                        if (Math.abs(a.top - b.top) < 12) {
                            const xOverlap = Math.min(a.right, b.right) - Math.max(a.left, b.left);
                            const yOverlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
                            if (xOverlap > 2 && yOverlap > 2) {
                                overlaps.push(btns[i].textContent + ' <-> ' + btns[j].textContent);
                            }
                        }
                    }
                }
                const scrollArea = panel.querySelector('.shilpi-chat-selectable');
                const overflowX = scrollArea ? (scrollArea.scrollWidth - scrollArea.clientWidth) : 0;
                return { ok: true, overlaps, overflowX, panelWidth: panel.getBoundingClientRect().width };
            })()
        `);
        assert(headerAudit.ok, headerAudit.reason || 'header audit failed');
        assert(headerAudit.overlaps.length === 0, `Header overlap at width=${width}: ${headerAudit.overlaps.join(', ')}`);
        assert(headerAudit.overflowX <= 2, `Timeline horizontal overflow at width=${width}: ${headerAudit.overflowX}px`);
    }

    win.setSize(1280, 840);
    await new Promise((r) => setTimeout(r, 300));

    // 3. Test composer Up/Down prompt history & live error-card vertical + wrap rendering
    const sentPrompt = await win.webContents.executeJavaScript(`
        (() => {
            const panel = document.querySelector('aside[aria-label="Code Agent panel"]');
            const ta = panel?.querySelector('textarea');
            if (!ta) return { ok: false, reason: 'missing composer textarea' };
            const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
            setter.call(ta, 'check ui layout prompt');
            ta.dispatchEvent(new Event('input', { bubbles: true }));
            ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
            return { ok: true };
        })()
    `);
    assert(sentPrompt.ok, sentPrompt.reason || 'failed sending prompt');
    await new Promise((r) => setTimeout(r, 900));

    // Press ArrowUp in empty composer -> recalls 'check ui layout prompt'; ArrowDown -> restores ''
    const historyCheck = await win.webContents.executeJavaScript(`
        (() => {
            const panel = document.querySelector('aside[aria-label="Code Agent panel"]');
            const ta = panel?.querySelector('textarea');
            if (!ta) return { ok: false };
            ta.focus();
            ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
            return new Promise((resolve) => {
                requestAnimationFrame(() => {
                    const afterUp = ta.value;
                    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
                    requestAnimationFrame(() => {
                        resolve({ ok: true, afterUp, afterDown: ta.value });
                    });
                });
            });
        })()
    `);
    assert(historyCheck.ok && historyCheck.afterUp === 'check ui layout prompt', `Expected ArrowUp recall, got ${JSON.stringify(historyCheck)}`);
    assert(historyCheck.afterDown === '', `Expected ArrowDown to restore empty draft, got ${JSON.stringify(historyCheck)}`);

    // Assert error card renders with full height (not squashed) and wraps long unbroken tokens cleanly
    const errorCardAudit = await win.webContents.executeJavaScript(`
        (() => {
            const panel = document.querySelector('aside[aria-label="Code Agent panel"]');
            const scrollArea = panel?.querySelector('.shilpi-chat-selectable');
            if (!scrollArea) return { found: false, overflowX: 0 };
            const errCard = Array.from(scrollArea.children).find((el) => /error|rate|limit|unable|failed/i.test(el.textContent || ''));
            return {
                found: Boolean(errCard),
                height: errCard ? errCard.getBoundingClientRect().height : 0,
                overflowX: scrollArea.scrollWidth - scrollArea.clientWidth,
            };
        })()
    `);
    assert(errorCardAudit.found, 'Expected rendered error card in AgentPanel timeline');
    assert(errorCardAudit.overflowX <= 2, `Error card caused timeline horizontal overflow: ${errorCardAudit.overflowX}px`);
    assert(errorCardAudit.height >= 90, `Error card vertically collapsed (${errorCardAudit.height}px)`);

    // 4. Open Terminal drawer and verify Right-Edge Vertical Terminal Tabs Sidebar + Multi-Tab dispatch
    const termOpened = await win.webContents.executeJavaScript(`
        (() => {
            const footer = document.querySelector('footer[aria-label="Status bar"]');
            const termBtn = Array.from(footer?.querySelectorAll('button') || []).find((b) => /terminal/i.test(b.textContent || ''));
            if (!termBtn) return { ok: false, reason: 'missing Terminal StatusBar button' };
            const collapsed = !document.querySelector('button[title="Close Panel"]');
            if (collapsed) termBtn.click();
            window.dispatchEvent(new CustomEvent('shilpi:terminal-run', {
                detail: { command: 'npm test', output: '16 passing', exit_code: 0, tab_name: 'tests', create_new_tab: true }
            }));
            return { ok: true, wasCollapsed: collapsed };
        })()
    `);
    assert(termOpened.ok, termOpened.reason || 'failed opening terminal');
    await new Promise((r) => setTimeout(r, 700));

    const termAudit = await win.webContents.executeJavaScript(`
        (() => {
            const aside = document.querySelector('aside[aria-label="Open terminals"]');
            const closeBtn = document.querySelector('button[title="Close Panel"]');
            if (!aside) {
                return {
                    ok: false,
                    reason: 'missing right-edge Open terminals sidebar (hasClosePanel=' + Boolean(closeBtn) + ')',
                };
            }
            const r = aside.getBoundingClientRect();
            const parentR = aside.parentElement?.getBoundingClientRect();
            const tpR = aside.parentElement?.parentElement?.getBoundingClientRect();
            const wrapEl = aside.parentElement?.parentElement?.parentElement;
            const wrapR = wrapEl?.getBoundingClientRect();
            const rowR = aside.firstElementChild?.getBoundingClientRect();
            const text = aside.textContent || '';
            return {
                ok: true,
                width: r.width,
                height: r.height,
                parentH: parentR?.height,
                tpH: tpR?.height,
                wrapH: wrapR?.height,
                wrapStyleH: wrapEl?.style?.height,
                wrapCompH: wrapEl ? getComputedStyle(wrapEl).height : null,
                colH: wrapEl?.parentElement?.getBoundingClientRect().height,
                rowH: rowR?.height,
                atRightEdge: parentR ? Math.abs(r.right - parentR.right) < 4 : false,
                hasTestsTab: /tests/i.test(text),
            };
        })()
    `);
    assert(termAudit.ok, termAudit.reason || 'terminal right-edge sidebar missing');
    assert(termAudit.atRightEdge && termAudit.width >= 100 && termAudit.height >= 60, `Bad terminal right-edge rect: ${JSON.stringify(termAudit)}`);
    assert(termAudit.hasTestsTab, 'Multi-tab dispatch did not create "tests" tab in right-edge sidebar');

    // 5. Open temp workspace folder -> verify live fs update, open file, Split Editor Right, & StatusBar Fmt toggle
    const openedFolder = await win.webContents.executeJavaScript(`
        (() => {
            const btn = Array.from(document.querySelectorAll('button')).find((b) => /^open folder$/i.test((b.textContent || '').trim()));
            btn?.click();
            return Boolean(btn);
        })()
    `);
    assert(openedFolder, 'Missing Open folder button in CodeEditorView');
    await new Promise((r) => setTimeout(r, 700));

    // Write a new file on disk and emit workspace:filesChanged -> verify live Explorer picks it up automatically
    fs.writeFileSync(path.join(TEMP_WS, 'live-created.ts'), 'export const live = true;\n', 'utf8');
    win.webContents.send('workspace:filesChanged', { roots: [TEMP_WS], filename: 'live-created.ts' });
    await new Promise((r) => setTimeout(r, 550));

    const liveExplorerOk = await win.webContents.executeJavaScript(`
        (() => {
            const text = document.body.innerText || '';
            const row = Array.from(document.querySelectorAll('*')).find((el) =>
                el.children.length === 0 && (el.textContent || '').trim() === 'smoke.ts'
            );
            row?.click();
            return {
                hasLiveCreated: text.includes('live-created.ts'),
                clickedSmokeFile: Boolean(row),
            };
        })()
    `);
    assert(liveExplorerOk.hasLiveCreated, 'Live workspace:filesChanged push did not render live-created.ts in Explorer');
    assert(liveExplorerOk.clickedSmokeFile, 'Could not find/click smoke.ts in Explorer');
    await new Promise((r) => setTimeout(r, 700));

    const splitAndFmtAudit = await win.webContents.executeJavaScript(`
        (() => {
            const fmtBtn = Array.from(document.querySelector('footer[aria-label="Status bar"]')?.querySelectorAll('button') || [])
                .find((b) => /fmt:/i.test(b.textContent || ''));
            const beforeFmt = fmtBtn?.textContent?.trim() || '';
            fmtBtn?.click();
            const splitBtn = document.querySelector('button[title*="Split Editor"]');
            splitBtn?.click();
            return new Promise((resolve) => {
                setTimeout(() => {
                    const splitSelect = document.querySelector('select[aria-label="Split pane file"]');
                    const splitPaneEl = splitSelect?.closest('div.border-l');
                    const splitRect = splitPaneEl?.getBoundingClientRect();
                    const afterFmt = fmtBtn?.textContent?.trim() || '';
                    resolve({
                        hadFmtBtn: Boolean(fmtBtn),
                        beforeFmt,
                        afterFmt,
                        hadSplitBtn: Boolean(splitBtn),
                        splitOpened: Boolean(splitSelect),
                        splitWidth: splitRect?.width || 0,
                    });
                }, 350);
            });
        })()
    `);
    assert(splitAndFmtAudit.hadFmtBtn, 'Format-on-Save StatusBar button missing when file is open');
    assert(splitAndFmtAudit.beforeFmt !== splitAndFmtAudit.afterFmt, `Format-on-save StatusBar button did not toggle: ${JSON.stringify(splitAndFmtAudit)}`);
    assert(splitAndFmtAudit.hadSplitBtn && splitAndFmtAudit.splitOpened && splitAndFmtAudit.splitWidth > 120, `Split Editor Right failed: ${JSON.stringify(splitAndFmtAudit)}`);

    assert(pageErrors.length === 0, `Uncaught Chromium runtime errors:\n${pageErrors.join('\n')}`);
    console.log('UI SMOKE PASSED:', JSON.stringify({
        widthsAudited: [1280, 900],
        promptHistoryOk: true,
        errorCardAudit,
        termAudit,
        splitAndFmtAudit,
    }));
}

app.whenReady()
    .then(async () => {
        let code = 0;
        try {
            await runSmoke();
        } catch (err) {
            console.error(err);
            code = 1;
        } finally {
            try {
                fs.rmSync(TEMP_USER_DATA, { recursive: true, force: true });
                fs.rmSync(TEMP_WS, { recursive: true, force: true });
            } catch {}
            app.exit(code);
        }
    })
    .catch((err) => {
        console.error(err);
        app.exit(1);
    });
