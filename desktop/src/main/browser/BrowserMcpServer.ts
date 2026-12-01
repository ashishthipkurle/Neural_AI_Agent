import crypto from 'node:crypto';
import http from 'node:http';
import type { BrowserController } from './BrowserController';

export interface BrowserMcpToolDef {
    name: string;
    description: string;
    inputSchema: Record<string, any>;
}

export const BROWSER_MCP_TOOLS: BrowserMcpToolDef[] = [
    {
        name: 'browser_navigate',
        description:
            'Navigate the visible Shilpi Browser pane (or CDP Chromium window) to a URL allowed by SecurityPolicy. External un-allowlisted hosts pause for user confirmation.',
        inputSchema: {
            type: 'object',
            properties: {
                url: { type: 'string', description: 'HTTP(S) URL to open (e.g. http://localhost:3000)' },
                sessionId: { type: 'string' },
            },
            required: ['url'],
        },
    },
    {
        name: 'browser_click',
        description: 'Click an interactive DOM element by CSS selector, visible button/link text, or x/y coordinates.',
        inputSchema: {
            type: 'object',
            properties: {
                selector: { type: 'string', description: 'CSS selector of the element to click' },
                text: { type: 'string', description: 'Visible text or aria-label substring to match' },
                x: { type: 'number' },
                y: { type: 'number' },
                sessionId: { type: 'string' },
            },
        },
    },
    {
        name: 'browser_type',
        description: 'Focus an input/textarea/contenteditable element and type text, optionally pressing Enter or submitting its form.',
        inputSchema: {
            type: 'object',
            properties: {
                selector: { type: 'string', description: 'CSS selector of input/textarea' },
                text: { type: 'string', description: 'Text to type into the field' },
                clear: { type: 'boolean', description: 'Clear existing value before typing (default true)' },
                submit: { type: 'boolean', description: 'Press Enter / submit form after typing' },
                sessionId: { type: 'string' },
            },
            required: ['text'],
        },
    },
    {
        name: 'browser_scroll',
        description: 'Scroll the page vertically by pixels or scroll a target selector into view.',
        inputSchema: {
            type: 'object',
            properties: {
                deltaY: { type: 'number', description: 'Pixels to scroll vertically (positive=down, negative=up)' },
                selector: { type: 'string', description: 'Optional element CSS selector to scroll into view' },
                sessionId: { type: 'string' },
            },
        },
    },
    {
        name: 'browser_read_dom',
        description:
            'Read visible text, interactive inputs, buttons, and links from the current web page. Output is fenced inside <untrusted_web_content>.',
        inputSchema: {
            type: 'object',
            properties: {
                selector: { type: 'string', description: 'Optional root CSS selector' },
                maxLength: { type: 'number', description: 'Max character length of extracted text (default 12000)' },
                includeLinks: { type: 'boolean', description: 'Include top page links (default true)' },
                sessionId: { type: 'string' },
            },
        },
    },
    {
        name: 'browser_screenshot',
        description: 'Capture a PNG screenshot of the browser surface and store it as a permanent Screenshot artifact.',
        inputSchema: {
            type: 'object',
            properties: {
                title: { type: 'string', description: 'Descriptive artifact title' },
                sessionId: { type: 'string' },
                workspaceRoot: { type: 'string' },
            },
        },
    },
    {
        name: 'browser_recording_start',
        description: 'Start capturing periodic frames of agent browser actions into a session recording.',
        inputSchema: {
            type: 'object',
            properties: {
                sessionId: { type: 'string' },
                workspaceRoot: { type: 'string' },
            },
        },
    },
    {
        name: 'browser_recording_stop',
        description: 'Stop active browser recording and save the replayable recording artifact into ArtifactManager.',
        inputSchema: {
            type: 'object',
            properties: {
                title: { type: 'string' },
                sessionId: { type: 'string' },
            },
        },
    },
    {
        name: 'browser_wait_for',
        description: 'Wait up to timeoutMs for a CSS selector or visible text substring to appear in the page DOM.',
        inputSchema: {
            type: 'object',
            properties: {
                selector: { type: 'string' },
                text: { type: 'string' },
                timeoutMs: { type: 'number' },
                sessionId: { type: 'string' },
            },
        },
    },
    {
        name: 'browser_console_logs',
        description: 'Read recent browser console logs/errors captured from the active page (fenced as untrusted content).',
        inputSchema: {
            type: 'object',
            properties: {
                limit: { type: 'number' },
                sessionId: { type: 'string' },
            },
        },
    },
];

export class BrowserMcpServer {
    private server: http.Server | null = null;
    private port = 0;
    private readonly token: string;

    constructor(
        private readonly controller: BrowserController,
        token?: string
    ) {
        this.token = token || crypto.randomBytes(24).toString('hex');
    }

    getUrl(): string {
        return `http://127.0.0.1:${this.port}/mcp`;
    }

    getAuthHeaders(): Record<string, string> {
        return {
            Authorization: `Bearer ${this.token}`,
        };
    }

    isRunning(): boolean {
        return Boolean(this.server && this.port > 0);
    }

    async start(): Promise<{ url: string; port: number; token: string }> {
        if (this.server && this.port > 0) {
            return { url: this.getUrl(), port: this.port, token: this.token };
        }

        this.server = http.createServer((req, res) => {
            void this.handleHttpRequest(req, res);
        });

        await new Promise<void>((resolve, reject) => {
            const onErr = (err: Error) => {
                this.server?.off('error', onErr);
                reject(err);
            };
            this.server!.once('error', onErr);
            this.server!.listen(0, '127.0.0.1', () => {
                this.server?.off('error', onErr);
                const addr = this.server?.address();
                this.port = typeof addr === 'object' && addr ? addr.port : 0;
                resolve();
            });
        });

        return { url: this.getUrl(), port: this.port, token: this.token };
    }

    async processRawHttpRequest(input: {
        method?: string;
        url?: string;
        headers?: Record<string, string | string[] | undefined>;
        rawBody?: string;
    }): Promise<{ status: number; body?: any }> {
        const pathname = (input.url || '/').split('?')[0];
        if (pathname === '/health') {
            return { status: 200, body: { ok: true, state: this.controller.getState() } };
        }
        if (pathname !== '/mcp') {
            return { status: 404, body: { error: 'Not found' } };
        }
        const hdrAuth = input.headers?.authorization;
        const auth = Array.isArray(hdrAuth) ? hdrAuth[0] || '' : String(hdrAuth || '');
        if (auth !== `Bearer ${this.token}`) {
            return { status: 401, body: { error: 'Unauthorized MCP request' } };
        }
        if ((input.method || 'GET').toUpperCase() !== 'POST') {
            return { status: 405, body: { error: 'Method Not Allowed' } };
        }

        let rpc: any;
        try {
            rpc = JSON.parse(input.rawBody || '{}');
        } catch {
            return {
                status: 400,
                body: { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } },
            };
        }

        const id = rpc?.id;
        const method = String(rpc?.method || '');
        const params = rpc?.params || {};
        if (id === undefined || id === null) {
            return { status: 202 };
        }

        try {
            const result = await this.handleJsonRpc(method, params);
            return { status: 200, body: { jsonrpc: '2.0', id, result } };
        } catch (err: any) {
            return {
                status: 200,
                body: {
                    jsonrpc: '2.0',
                    id,
                    error: {
                        code: -32000,
                        message: err?.message || String(err),
                    },
                },
            };
        }
    }

    private async handleHttpRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
        let rawBody = '';
        for await (const chunk of req) {
            rawBody += Buffer.isBuffer(chunk) ? chunk.toString('utf-8') : String(chunk);
            if (rawBody.length > 4 * 1024 * 1024) {
                res.writeHead(413, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'Payload too large' }));
                return;
            }
        }
        const reply = await this.processRawHttpRequest({
            method: req.method,
            url: req.url,
            headers: req.headers,
            rawBody,
        });
        if (reply.body === undefined) {
            res.writeHead(reply.status);
            res.end();
            return;
        }
        res.writeHead(reply.status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(reply.body));
    }

    async handleJsonRpc(method: string, params: Record<string, any> = {}): Promise<any> {
        switch (method) {
            case 'initialize':
                return {
                    protocolVersion: '2024-11-05',
                    capabilities: {
                        tools: { listChanged: false },
                        resources: { listChanged: false },
                    },
                    serverInfo: {
                        name: 'shilpi-browser-mcp',
                        version: '1.0.0',
                    },
                };
            case 'ping':
                return {};
            case 'tools/list':
                return {
                    tools: BROWSER_MCP_TOOLS,
                };
            case 'tools/call': {
                const toolName = String(params.name || '');
                const args = (params.arguments && typeof params.arguments === 'object') ? params.arguments : {};
                try {
                    const out = await this.controller.executeAgentTool(toolName, args);
                    return {
                        content: [
                            {
                                type: 'text',
                                text: typeof out === 'string' ? out : JSON.stringify(out, null, 2),
                            },
                        ],
                    };
                } catch (err: any) {
                    return {
                        isError: true,
                        content: [
                            {
                                type: 'text',
                                text: err?.message || String(err),
                            },
                        ],
                    };
                }
            }
            case 'resources/list':
                return {
                    resources: [
                        {
                            uri: 'shilpi://browser/state',
                            name: 'Shilpi Browser State',
                            description: 'Live URL, control mode, console log summary, and recording state',
                            mimeType: 'application/json',
                        },
                    ],
                };
            case 'resources/read': {
                if (params.uri !== 'shilpi://browser/state') {
                    throw new Error(`Unknown resource URI "${params.uri}"`);
                }
                return {
                    contents: [
                        {
                            uri: 'shilpi://browser/state',
                            mimeType: 'application/json',
                            text: JSON.stringify(this.controller.getState(), null, 2),
                        },
                    ],
                };
            }
            default:
                throw new Error(`Method not supported: ${method}`);
        }
    }

    async stop(): Promise<void> {
        if (!this.server) return;
        const srv = this.server;
        this.server = null;
        this.port = 0;
        await new Promise<void>((resolve) => {
            srv.close(() => resolve());
        });
    }
}
