/**
 * Dynamic Python Backend HTTP & WebSocket URL Resolver
 *
 * Replaces static `:8000` literals across the renderer with a runtime-resolved
 * base URL backed by Electron `system:getRuntimePorts`, URL overrides, and a
 * safe `127.0.0.1:8000` fallback for dev/web environments.
 */

export const BACKEND_PORT_CHANGED_EVENT = 'shilpi:backend-port-changed';
const DEFAULT_BACKEND_PORT = 8000;
const STORAGE_KEY = 'shilpi_backend_port';

function normalizeValidPort(raw: unknown): number | null {
    const n = typeof raw === 'number' ? raw : Number(String(raw ?? '').trim());
    if (!Number.isInteger(n) || n < 1 || n > 65535) return null;
    return n;
}

function readInitialPort(): number {
    try {
        if (typeof window !== 'undefined') {
            const params = new URLSearchParams(window.location.search || '');
            const queryPort = normalizeValidPort(params.get('backendPort'));
            if (queryPort !== null) return queryPort;

            const stored = normalizeValidPort(window.localStorage?.getItem(STORAGE_KEY));
            if (stored !== null) return stored;
        }
    } catch {
        // Ignore storage / location read failures in restricted environments
    }
    return DEFAULT_BACKEND_PORT;
}

let activeBackendPort = readInitialPort();
let initPromise: Promise<number> | null = null;

export function getBackendHttpPort(): number {
    return activeBackendPort;
}

export function getBackendBaseUrl(): string {
    return `http://127.0.0.1:${activeBackendPort}`;
}

export function getBackendWsBaseUrl(): string {
    return `ws://127.0.0.1:${activeBackendPort}`;
}

export function backendUrl(path: string): string {
    const normalizedPath = path.startsWith('/') ? path : `/${path}`;
    return `${getBackendBaseUrl()}${normalizedPath}`;
}

export function backendWsUrl(path = '/api/ws'): string {
    const normalizedPath = path.startsWith('/') ? path : `/${path}`;
    return `${getBackendWsBaseUrl()}${normalizedPath}`;
}

export function setBackendHttpPort(port: number): number {
    const valid = normalizeValidPort(port);
    if (valid === null) return activeBackendPort;
    const changed = valid !== activeBackendPort;
    activeBackendPort = valid;
    try {
        if (typeof window !== 'undefined') {
            window.localStorage?.setItem(STORAGE_KEY, String(valid));
            if (changed) {
                window.dispatchEvent(new CustomEvent(BACKEND_PORT_CHANGED_EVENT, { detail: { port: valid } }));
            }
        }
    } catch {
        // Best-effort persistence & notification
    }
    return activeBackendPort;
}

export async function initDynamicBackendPort(): Promise<number> {
    if (initPromise) return initPromise;
    initPromise = (async () => {
        try {
            const electronAPI = typeof window !== 'undefined' ? (window as any).electronAPI : undefined;
            electronAPI?.system?.onRuntimePortsChanged?.((ports: { backendHttpPort?: number }) => {
                const updated = normalizeValidPort(ports?.backendHttpPort);
                if (updated !== null) {
                    setBackendHttpPort(updated);
                }
                if (typeof window !== 'undefined') {
                    window.dispatchEvent(new CustomEvent('sutra:backend-connected'));
                }
            });
            const ports = await electronAPI?.system?.getRuntimePorts?.();
            const valid = normalizeValidPort(ports?.backendHttpPort);
            if (valid !== null) {
                setBackendHttpPort(valid);
            }
        } catch {
            // Keep default/cached port in standalone web or offline smoke mode
        }
        return activeBackendPort;
    })();
    return initPromise;
}

/** Test helper to reset cached resolution state cleanly in unit suites. */
export function _resetBackendPortForTest(port = DEFAULT_BACKEND_PORT): void {
    activeBackendPort = normalizeValidPort(port) ?? DEFAULT_BACKEND_PORT;
    initPromise = null;
}
