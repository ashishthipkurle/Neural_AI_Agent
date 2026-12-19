const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TEMP_USER_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'shilpi-ui-smoke-'));
const TEMP_WS = fs.mkdtempSync(path.join(os.tmpdir(), 'shilpi-ui-ws-'));
fs.writeFileSync(path.join(TEMP_WS, 'smoke.ts'), 'export const greet = (n: string) => `hi ${n}`;\n', 'utf8');
fs.writeFileSync(path.join(TEMP_WS, 'helper.ts'), 'export const two = 2;\n', 'utf8');
const BIG_TREE_DIR = path.join(TEMP_WS, 'big-tree');
fs.mkdirSync(BIG_TREE_DIR, { recursive: true });
for (let i = 0; i < 160; i++) {
    const padded = String(i).padStart(3, '0');
    fs.writeFileSync(path.join(BIG_TREE_DIR, `file-${padded}.ts`), `export const item_${padded} = ${i};\n`, 'utf8');
}
app.setPath('userData', TEMP_USER_DATA);

const DESKTOP_DIR = path.resolve(__dirname, '..');
const ROOT_DIR = path.resolve(DESKTOP_DIR, '../..');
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
                if (channel === 'fs:readFileWithMeta') {
                    const fp = typeof arg === 'string' ? arg : '';
                    const txt = fp && fs.existsSync(fp) ? fs.readFileSync(fp, 'utf8') : '// smoke sample\nconst x = 1;\n';
                    const sizeBytes = Buffer.byteLength(txt, 'utf8');
                    return {
                        content: txt,
                        sizeBytes,
                        truncated: false,
                        previewBytes: sizeBytes,
                        isLargeFile: false,
                    };
                }
                if (channel === 'fs:readFileChunk') {
                    const fp = typeof arg?.filePath === 'string' ? arg.filePath : '';
                    const txt = fp && fs.existsSync(fp) ? fs.readFileSync(fp, 'utf8') : '';
                    const sizeBytes = Buffer.byteLength(txt, 'utf8');
                    return {
                        content: txt,
                        offsetBytes: 0,
                        lengthBytes: 512 * 1024,
                        bytesRead: sizeBytes,
                        sizeBytes,
                        hasPrev: false,
                        hasNext: false,
                    };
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
                if (channel === 'opencode:cacheMetrics') {
                    return {
                        ok: true,
                        markdown: '### Desktop Cache Telemetry\n\n- Hit rate: **62.5%**\n- Estimated savings: **$0.0412**',
                    };
                }
                if (channel === 'extensions:hostState') {
                    return {
                        status: 'running',
                        extensions: [],
                        activeExtensions: [],
                        registeredCommands: [],
                        statusBarItems: [],
                        outputChannels: [],
                        webviews: [],
                        activationErrors: {},
                    };
                }
                if (channel === 'terminal:getWsPort') return 8765;
                if (channel === 'artifacts:list') return [];
                if (channel === 'acp:listAgents') return [];
                if (channel === 'context:listSkills') return [];
                if (channel === 'context:listRules') return [];
                if (channel === 'mcp:listServers') return [];
                if (channel === 'tasks:detect') return [];
                if (channel === 'debug:detectConfigs') return [];
                if (channel === 'testing:discover') return [];
                if (channel === 'agent:managedList') return [];
                if (channel === 'window:getDetachedPayload') {
                    return {
                        windowId: String(arg || 'smoke-win-1'),
                        filePath: path.join(TEMP_WS, 'smoke.ts'),
                        title: 'smoke.ts',
                        content: 'export const detachedSmoke = 42;\n',
                        language: 'typescript',
                        themeMode: 'dark',
                        tabs: [
                            {
                                filePath: path.join(TEMP_WS, 'smoke.ts'),
                                title: 'smoke.ts',
                                content: 'export const detachedSmoke = 42;\n',
                                language: 'typescript',
                            },
                            {
                                filePath: path.join(TEMP_WS, 'helper.ts'),
                                title: 'helper.ts',
                                content: 'export const two = 2;\n',
                                language: 'typescript',
                            },
                        ],
                    };
                }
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

async function captureFailureScreenshot(win, label = 'ui-smoke-failure') {
    try {
        if (!win || win.isDestroyed()) return null;
        const _fs = require('fs');
        const _path = require('path');
        const dir = _path.resolve(__dirname, '..', '..', 'artifacts', 'ui-failures');
        _fs.mkdirSync(dir, { recursive: true });
        const img = await win.webContents.capturePage();
        const filePath = _path.join(dir, `${label}-${Date.now()}.png`);
        _fs.writeFileSync(filePath, img.toPNG());
        console.error(`[ui-smoke] Captured failure screenshot: ${filePath}`);
        return filePath;
    } catch {
        return null;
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

    try {

    const pageErrors = [];
    win.webContents.on('render-process-gone', (_e, details) => {
        pageErrors.push(`render-process-gone: ${details?.reason || 'unknown'}`);
    });
    win.webContents.on('did-finish-load', () => {
        void win.webContents.executeJavaScript(`
            window.addEventListener('unhandledrejection', (ev) => {
                const r = ev.reason;
                const detail = r && typeof r === 'object'
                    ? (r.stack || r.message || ('Event(' + (r.type || 'unknown') + ', target=' + (r.target?.src || r.target?.href || r.target?.tagName || r.target?.url || r.currentTarget?.url || 'none') + ')'))
                    : String(r);
                console.error('[ui-smoke:unhandledrejection]', detail);
            });
        `).catch(() => {});
    });
    win.webContents.on('console-message', (_e, level, message) => {
        if (level >= 3 && /uncaught|cannot read|referenceerror|typeerror|\[ui-smoke:unhandledrejection\]/i.test(message)) {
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

    // 2. Check AgentPanel header & timeline overflow across [1440, 1280, 960, 780] in BOTH Light & Dark modes
    for (const darkMode of [false, true]) {
        await win.webContents.executeJavaScript(`
            document.documentElement.classList.toggle('dark', ${darkMode ? 'true' : 'false'});
        `);
        for (const width of [1440, 1280, 960, 780]) {
            win.setSize(width, 800);
            await new Promise((r) => setTimeout(r, 250));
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
            assert(headerAudit.overlaps.length === 0, `Header overlap (${darkMode ? 'dark' : 'light'}) at width=${width}: ${headerAudit.overlaps.join(', ')}`);
            assert(headerAudit.overflowX <= 2, `Timeline overflow (${darkMode ? 'dark' : 'light'}) at width=${width}: ${headerAudit.overflowX}px`);
        }
    }
    await win.webContents.executeJavaScript(`document.documentElement.classList.remove('dark');`);

    win.setSize(1280, 840);
    await new Promise((r) => setTimeout(r, 300));

    // 2b. Verify Extension Host StatusBar pill + notification toast rendering
    win.webContents.send('extensions:event', {
        type: 'ext:statusBarUpdate',
        payload: {
            id: 'sb-sample',
            extensionId: 'testpub.sample',
            alignment: 1,
            priority: 100,
            text: 'ExtReady',
            tooltip: 'Sample Extension Ready',
            command: 'sample.hello',
            color: '',
            visible: true,
        },
    });
    win.webContents.send('extensions:event', {
        type: 'ext:uiRequest',
        payload: {
            requestId: 'smoke-toast-1',
            kind: 'message',
            level: 'info',
            message: 'Extension Host Smoke Toast',
            actions: ['OK'],
            extensionId: 'testpub.sample',
        },
    });
    await new Promise((r) => setTimeout(r, 250));
    const extUiAudit = await win.webContents.executeJavaScript(`
        (() => {
            const footerText = document.querySelector('footer[aria-label="Status bar"]')?.textContent || '';
            const bodyText = document.body.innerText || '';
            const sendBtn = document.querySelector('button[title="Send"]');
            const toastCard = Array.from(document.querySelectorAll('div')).find(
                (el) => typeof el.className === 'string' && el.className.includes('fixed') && (el.textContent || '').includes('Extension Host Smoke Toast')
            );
            const tRect = toastCard?.getBoundingClientRect();
            const sRect = sendBtn?.getBoundingClientRect();
            const overlapsSend = Boolean(
                tRect && sRect &&
                !(tRect.right <= sRect.left || tRect.left >= sRect.right || tRect.bottom <= sRect.top || tRect.top >= sRect.bottom)
            );
            return {
                hasStatusBarExt: footerText.includes('ExtReady'),
                hasToast: bodyText.includes('Extension Host Smoke Toast'),
                toastOnLeft: Boolean(tRect && tRect.left < window.innerWidth * 0.45),
                overlapsSend,
            };
        })()
    `);
    assert(extUiAudit.hasStatusBarExt, 'Extension Host StatusBar pill did not render');
    assert(extUiAudit.hasToast, 'Extension Host notification toast did not render');
    assert(extUiAudit.toastOnLeft && !extUiAudit.overlapsSend, `Extension Host toast overlaps composer Send or is misplaced: ${JSON.stringify(extUiAudit)}`);

    // Dismiss the Extension Host toast via its OK action button cleanly
    await win.webContents.executeJavaScript(`
        (() => {
            const btn = Array.from(document.querySelectorAll('button')).find((b) => (b.textContent || '').trim() === 'OK');
            if (btn) btn.click();
        })()
    `);
    await new Promise((r) => setTimeout(r, 100));

    // 2c. Verify /cost-report slash command renders Desktop Cache Telemetry card cleanly
    await win.webContents.executeJavaScript(`
        (() => {
            const panel = document.querySelector('aside[aria-label="Code Agent panel"]');
            const ta = panel?.querySelector('textarea');
            const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
            setter.call(ta, '/cost-report');
            ta.dispatchEvent(new Event('input', { bubbles: true }));
        })()
    `);
    await new Promise((r) => setTimeout(r, 80));
    await win.webContents.executeJavaScript(`
        (() => {
            const panel = document.querySelector('aside[aria-label="Code Agent panel"]');
            const sendBtn = panel?.querySelector('button[title="Send"]');
            if (sendBtn) sendBtn.click();
        })()
    `);
    let costReportOk = false;
    for (let i = 0; i < 20; i++) {
        await new Promise((r) => setTimeout(r, 150));
        costReportOk = await win.webContents.executeJavaScript(`
            (() => {
                const panel = document.querySelector('aside[aria-label="Code Agent panel"]');
                const txt = panel?.textContent || '';
                return txt.includes('Desktop Cache Telemetry') && txt.includes('62.5%');
            })()
        `);
        if (costReportOk) break;
    }
    assert(costReportOk, '/cost-report card did not render cache telemetry');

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

    // Critical regression check: verify Monaco editor ACTUALLY renders visible code with real non-zero dimensions
    let monacoAudit = null;
    for (let attempt = 0; attempt < 25; attempt++) {
        monacoAudit = await win.webContents.executeJavaScript(`
            (() => {
                const grp = document.querySelector('[data-editor-group="group-primary"]');
                const monacoEl = grp?.querySelector('.monaco-editor');
                const viewLines = monacoEl?.querySelector('.view-lines');
                const rect = monacoEl?.getBoundingClientRect();
                const linesText = viewLines?.textContent || '';
                return {
                    hasGroup: Boolean(grp),
                    hasMonaco: Boolean(monacoEl),
                    width: rect ? Math.round(rect.width) : 0,
                    height: rect ? Math.round(rect.height) : 0,
                    hasCodeText: /greet/.test(linesText),
                    sampleLine: linesText.slice(0, 60),
                };
            })()
        `);
        if (monacoAudit.hasMonaco && monacoAudit.width >= 200 && monacoAudit.height >= 150 && monacoAudit.hasCodeText) {
            break;
        }
        await new Promise((r) => setTimeout(r, 200));
    }
    assert(
        monacoAudit && monacoAudit.hasMonaco && monacoAudit.width >= 200 && monacoAudit.height >= 150 && monacoAudit.hasCodeText,
        `Monaco primary editor did not render visible code with non-zero box: ${JSON.stringify(monacoAudit)}`
    );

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
                    const splitPaneEl = splitSelect?.closest('[data-editor-group]');
                    const splitRect = splitPaneEl?.getBoundingClientRect();
                    const hasSash = Boolean(document.querySelector('[data-split-sash]'));
                    const tabCount = document.querySelectorAll('[data-group-tab]').length;
                    const afterFmt = fmtBtn?.textContent?.trim() || '';
                    resolve({
                        hadFmtBtn: Boolean(fmtBtn),
                        beforeFmt,
                        afterFmt,
                        hadSplitBtn: Boolean(splitBtn),
                        splitOpened: Boolean(splitSelect),
                        splitWidth: splitRect?.width || 0,
                        splitHeight: splitRect?.height || 0,
                        hasSash,
                        tabCount,
                    });
                }, 350);
            });
        })()
    `);
    assert(splitAndFmtAudit.hadFmtBtn, 'Format-on-Save StatusBar button missing when file is open');
    assert(splitAndFmtAudit.beforeFmt !== splitAndFmtAudit.afterFmt, `Format-on-save StatusBar button did not toggle: ${JSON.stringify(splitAndFmtAudit)}`);
    assert(
        splitAndFmtAudit.hadSplitBtn && splitAndFmtAudit.splitOpened && splitAndFmtAudit.splitWidth > 120 && splitAndFmtAudit.splitHeight >= 150 && splitAndFmtAudit.hasSash && splitAndFmtAudit.tabCount >= 2,
        `Split Editor Right failed: ${JSON.stringify(splitAndFmtAudit)}`
    );

    // 8. Test nested 3-pane SplitEditorGrid (Split Right + Split Down) and Command Palette modal
    const splitGridAudit = await win.webContents.executeJavaScript(`
        (() => {
            const downBtn = document.querySelector('button[title="Split Pane Down"]');
            if (downBtn) downBtn.click();
            return true;
        })()
    `);
    await new Promise((r) => setTimeout(r, 250));
    const gridStats = await win.webContents.executeJavaScript(`
        (() => {
            const groups = document.querySelectorAll('[data-editor-group]').length;
            const hasH = Boolean(document.querySelector('[data-split-direction="horizontal"]'));
            const hasV = Boolean(document.querySelector('[data-split-direction="vertical"]'));
            // Cleanly close secondary panes back to 1
            for (let i = 0; i < 3; i++) {
                const closeBtn = Array.from(document.querySelectorAll('button[title="Close Split Pane"]')).pop();
                if (!closeBtn) break;
                closeBtn.click();
            }
            return { groups, hasH, hasV };
        })()
    `);
    assert(splitGridAudit && gridStats.groups >= 3 && gridStats.hasH && gridStats.hasV, `Expected 3-pane horizontal+vertical SplitEditorGrid, got ${JSON.stringify(gridStats)}`);

    // Verify Command Palette opens & closes via keyboard shortcut
    await win.webContents.executeJavaScript(`
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'P', code: 'KeyP', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
    `);
    await new Promise((r) => setTimeout(r, 250));
    const paletteOk = await win.webContents.executeJavaScript(`
        (() => {
            const input = document.querySelector('input[placeholder*="command" i], input[placeholder*="file" i]');
            if (input) input.focus();
            return Boolean(input);
        })()
    `);
    assert(paletteOk, 'Command Palette did not open on Ctrl+Shift+P');
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    await new Promise((r) => setTimeout(r, 200));

    // 9. Collapse Terminal drawer (if open) and verify collapsed bar + "Expand" stay single-line without wrapping
    await win.webContents.executeJavaScript(`
        (() => {
            const closeBtn = document.querySelector('button[title="Close Panel"]');
            if (closeBtn) closeBtn.click();
        })()
    `);
    await new Promise((r) => setTimeout(r, 200));
    const collapsedTermAudit = await win.webContents.executeJavaScript(`
        (() => {
            const expandSpan = Array.from(document.querySelectorAll('span')).find(
                (s) => (s.textContent || '').trim() === 'Expand'
            );
            if (!expandSpan) return { ok: false, reason: 'missing Expand span in collapsed terminal bar' };
            const spanRect = expandSpan.getBoundingClientRect();
            const barEl = expandSpan.parentElement?.parentElement;
            const barRect = barEl?.getBoundingClientRect();
            return {
                ok: true,
                btnHeight: Math.round(spanRect.height),
                barHeight: barRect ? Math.round(barRect.height) : 0,
            };
        })()
    `);
    assert(collapsedTermAudit.ok, collapsedTermAudit.reason || 'collapsed terminal check failed');
    assert(
        collapsedTermAudit.btnHeight <= 24 && collapsedTermAudit.barHeight <= 42,
        `Collapsed Terminal bar wrapped or exceeded single-line height: ${JSON.stringify(collapsedTermAudit)}`
    );

    // 10. Verify Virtualized FileExplorer (>100 visible rows, 24px row height, windowed DOM count & scroll windowing)
    await win.webContents.executeJavaScript(`
        (() => {
            const expPanel = document.querySelector('[aria-label="Explorer panel"]');
            if (!expPanel) {
                const expToggle = Array.from(document.querySelectorAll('button')).find(
                    (b) => /explorer/i.test(b.getAttribute('title') || b.getAttribute('aria-label') || b.textContent || '')
                );
                expToggle?.click();
            }
            const bigTreeRow = Array.from(document.querySelectorAll('[aria-label="Explorer panel"] .file-tree-row')).find(
                (el) => (el.textContent || '').includes('big-tree')
            );
            bigTreeRow?.click();
        })()
    `);
    await new Promise((r) => setTimeout(r, 350));
    const virtualBeforeScroll = await win.webContents.executeJavaScript(`
        (() => {
            const exp = document.querySelector('[aria-label="Explorer panel"]');
            const scroller = exp?.querySelector('.overflow-y-auto');
            const rows = Array.from(document.querySelectorAll('[aria-label="Explorer panel"] .file-tree-row'));
            const bigFileNames = rows
                .map((r) => (r.textContent || '').match(/file-[0-9]+[.]ts/)?.[0] || '')
                .filter(Boolean);
            const rowHeightsOk = rows.every((r) => Math.abs(r.getBoundingClientRect().height - 24) <= 1);
            return {
                renderedRows: rows.length,
                bigFilesRendered: bigFileNames.length,
                rowHeightsOk,
                scrollHeight: scroller ? Math.round(scroller.scrollHeight) : 0,
                hasFirstFile: bigFileNames.includes('file-000.ts'),
                hasTailFile: bigFileNames.includes('file-159.ts'),
            };
        })()
    `);
    assert(
        virtualBeforeScroll.bigFilesRendered > 0 && virtualBeforeScroll.renderedRows < 120 && virtualBeforeScroll.scrollHeight > 3200 && virtualBeforeScroll.rowHeightsOk,
        `Virtualized Explorer did not window 160-file tree cleanly: ${JSON.stringify(virtualBeforeScroll)}`
    );

    await win.webContents.executeJavaScript(`
        (() => {
            const scroller = document.querySelector('[aria-label="Explorer panel"] .overflow-y-auto');
            if (scroller) {
                scroller.scrollTop = 2600;
                scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
            }
        })()
    `);
    await new Promise((r) => setTimeout(r, 200));
    const virtualAfterScroll = await win.webContents.executeJavaScript(`
        (() => {
            const rows = Array.from(document.querySelectorAll('[aria-label="Explorer panel"] .file-tree-row'));
            const bigFileNames = rows
                .map((r) => (r.textContent || '').match(/file-[0-9]+[.]ts/)?.[0] || '')
                .filter(Boolean);
            return {
                renderedRows: rows.length,
                hasFirstFile: bigFileNames.includes('file-000.ts'),
                sampleMid: bigFileNames.slice(0, 5),
            };
        })()
    `);
    assert(
        !virtualAfterScroll.hasFirstFile && virtualAfterScroll.sampleMid.length > 0 && virtualAfterScroll.renderedRows < 120,
        `Virtualized Explorer did not recycle rows after scroll: ${JSON.stringify(virtualAfterScroll)}`
    );

    // 11. Verify standalone #detached=smoke-win-1 OS window route loads DetachedEditorWindow without full workbench
    const detachedErrors = [];
    const detachedWin = new BrowserWindow({
        width: 960,
        height: 640,
        show: false,
        webPreferences: {
            preload: PRELOAD_PATH,
            contextIsolation: true,
            nodeIntegration: false,
            backgroundThrottling: false,
            offscreen: true,
        },
    });
    detachedWin.webContents.on('render-process-gone', (_e, d) => detachedErrors.push(`render-gone: ${d?.reason}`));
    detachedWin.webContents.on('console-message', (_e, level, msg) => {
        if (level >= 3) detachedErrors.push(`console-error: ${msg}`);
    });
    let detachedAudit = null;
    try {
        await detachedWin.loadFile(RENDERER_HTML, { hash: 'detached=smoke-win-1' });
        for (let attempt = 0; attempt < 25; attempt++) {
            detachedAudit = await detachedWin.webContents.executeJavaScript(`
                (() => {
                    const text = document.body.innerText || '';
                    const hasTitle = text.includes('smoke.ts');
                    const hasSecondTab = text.includes('helper.ts');
                    const hasSplitBtn = Boolean(document.querySelector('button[title="Toggle Side-by-Side Split"]'));
                    if (hasSplitBtn && document.querySelectorAll('.monaco-editor').length < 2) {
                        document.querySelector('button[title="Toggle Side-by-Side Split"]').click();
                    }
                    const hasFormat = Boolean(document.querySelector('button[title="Format Document"]'));
                    const hasSave = Boolean(document.querySelector('button[title="Save (Ctrl+S)"]'));
                    const monacoCount = document.querySelectorAll('.monaco-editor').length;
                    const hasMonaco = monacoCount >= 1;
                    const hasFullWorkbenchAgent = Boolean(document.querySelector('aside[aria-label="Code Agent panel"]'));
                    return { hasTitle, hasSecondTab, hasSplitBtn, monacoCount, hasFormat, hasSave, hasMonaco, hasFullWorkbenchAgent };
                })()
            `);
            if (detachedAudit.hasTitle && detachedAudit.hasSecondTab && detachedAudit.hasFormat && detachedAudit.hasSave && detachedAudit.monacoCount >= 2) {
                break;
            }
            await new Promise((r) => setTimeout(r, 200));
        }
    } finally {
        detachedWin.destroy();
    }
    assert(
        detachedAudit && detachedAudit.hasTitle && detachedAudit.hasFormat && detachedAudit.hasSave && detachedAudit.hasMonaco && !detachedAudit.hasFullWorkbenchAgent,
        `Standalone #detached= window failed verification: ${JSON.stringify(detachedAudit)}`
    );
    assert(detachedErrors.length === 0, `Detached window runtime errors:\n${detachedErrors.join('\n')}`);

    assert(pageErrors.length === 0, `Uncaught Chromium runtime errors:\n${pageErrors.join('\n')}`);
    console.log('UI SMOKE PASSED:', JSON.stringify({
        widthsAudited: [1440, 1280, 960, 780],
        themesAudited: ['light', 'dark'],
        promptHistoryOk: true,
        costReportOk: true,
        extHostUiOk: true,
        extToastNoOverlap: extUiAudit.toastOnLeft && !extUiAudit.overlapsSend,
        collapsedTermAudit,
        virtualExplorerAudit: { beforeScroll: virtualBeforeScroll, afterScroll: virtualAfterScroll },
        detachedWindowAudit: detachedAudit,
        paletteOk,
        splitGridAudit: gridStats,
        monacoAudit,
        errorCardAudit,
        termAudit,
        splitAndFmtAudit,
    }));
    } catch (err) {
        await captureFailureScreenshot(win, 'ui-smoke-failure');
        throw err;
    } finally {
        try {
            if (win && !win.isDestroyed()) win.destroy();
        } catch {}
    }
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
