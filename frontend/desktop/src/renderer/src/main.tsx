import { createRoot } from "react-dom/client";
import { purgeOversizedStorage } from "./lib/safeStorage";
import { initDynamicBackendPort } from "./lib/backendUrl";

// Purge any bloated legacy keys on boot to guarantee quota availability
purgeOversizedStorage();
void initDynamicBackendPort();

let reactRootMounted = false;

function formatUnknownError(err: unknown): string {
	if (err instanceof Error) return `${err.name}: ${err.message}\n${err.stack ?? ''}`.trim();
	if (typeof ErrorEvent !== 'undefined' && err instanceof ErrorEvent) {
		const loc = err.filename ? ` (${err.filename}:${err.lineno}:${err.colno})` : '';
		return `${err.message || 'Script/worker error'}${loc}`;
	}
	if (typeof Event !== 'undefined' && err instanceof Event) {
		const target = err.target as any;
		const src = target?.src || target?.href || target?.tagName || 'window';
		return `Resource/worker event "${err.type}" from ${src}`;
	}
	try {
		return typeof err === 'string' ? err : JSON.stringify(err, null, 2);
	} catch {
		return String(err);
	}
}

function showFatalOverlay(title: string, err: unknown) {
	const root = document.getElementById('root');
	const message = formatUnknownError(err);

	const existing = document.getElementById('shilpi-fatal-overlay');
	if (existing) existing.remove();

	const overlay = document.createElement('div');
	overlay.id = 'shilpi-fatal-overlay';
	overlay.style.position = 'fixed';
	overlay.style.inset = '0';
	overlay.style.zIndex = '2147483647';
	overlay.style.background = '#050505';
	overlay.style.color = '#e5e7eb';
	overlay.style.fontFamily = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace';
	overlay.style.padding = '16px';
	overlay.style.overflow = 'auto';

	overlay.innerHTML = `
		<div style="max-width: 960px; margin: 0 auto;">
			<div style="display:flex; align-items:center; justify-content:space-between; margin-bottom: 10px;">
				<div style="font-size: 14px; opacity: 0.9;">${title}</div>
				<div style="display:flex; gap: 8px;">
					<button id="shilpi-overlay-reload" style="padding:4px 10px; border-radius:6px; border:1px solid rgba(255,255,255,0.2); background:#5838d6; color:#fff; cursor:pointer; font-size:12px;">Reload IDE</button>
					<button id="shilpi-overlay-dismiss" style="padding:4px 10px; border-radius:6px; border:1px solid rgba(255,255,255,0.2); background:transparent; color:#e5e7eb; cursor:pointer; font-size:12px;">Dismiss</button>
				</div>
			</div>
			<pre style="white-space: pre-wrap; word-break: break-word; font-size: 12px; line-height: 1.4; background: rgba(255,255,255,0.03); border: 1px solid rgba(255,255,255,0.06); border-radius: 8px; padding: 12px;">${message.replace(/</g, '&lt;')}</pre>
			<div style="margin-top: 10px; font-size: 12px; opacity: 0.7;">Press F12 to open DevTools (if available) for full logs.</div>
		</div>
	`;

	document.body.appendChild(overlay);
	document.getElementById('shilpi-overlay-reload')?.addEventListener('click', () => window.location.reload());
	document.getElementById('shilpi-overlay-dismiss')?.addEventListener('click', () => overlay.remove());

	if (!root) {
		console.error('Renderer root element (#root) not found');
	}
}

function isNonFatalRendererNoise(raw: unknown, msg: string): boolean {
	if (raw instanceof Error && raw.name === 'AbortError') return true;
	if (typeof Event !== 'undefined' && raw instanceof Event && !(raw instanceof ErrorEvent)) return true;
	return (
		msg.includes('ResizeObserver loop') ||
		msg.includes('ERR_ABORTED') ||
		msg.includes('ts.worker') ||
		msg.includes('editor.worker')
	);
}

window.addEventListener('error', (event) => {
	const errEvt = event as ErrorEvent;
	const error = errEvt.error;
	const msg = String(error?.message || errEvt.message || '');
	if (error?.name === 'QuotaExceededError' || msg.includes('exceeded the quota') || msg.includes('QuotaExceededError')) {
		console.warn('[main] Suppressed QuotaExceededError in window.onerror; purging storage...');
		try {
			purgeOversizedStorage();
		} catch {}
		event.preventDefault?.();
		return;
	}
	if (!error && (!(event instanceof ErrorEvent) || event.target !== window)) {
		console.warn('[main] Non-fatal resource/worker error event:', formatUnknownError(event));
		return;
	}
	if (isNonFatalRendererNoise(error ?? event, msg) || reactRootMounted) {
		console.error('[main] Runtime renderer error (non-fatal to shell):', error ?? msg, event);
		return;
	}
	showFatalOverlay('Renderer error', error ?? event);
});

window.addEventListener('unhandledrejection', (event) => {
	const reason = (event as PromiseRejectionEvent).reason;
	const msg = String(reason?.message || reason || '');
	if (reason?.name === 'QuotaExceededError' || msg.includes('exceeded the quota') || msg.includes('QuotaExceededError')) {
		console.warn('[main] Suppressed unhandled QuotaExceededError rejection; purging storage...');
		try {
			purgeOversizedStorage();
		} catch {}
		event.preventDefault?.();
		return;
	}
	if (isNonFatalRendererNoise(reason, msg) || reactRootMounted) {
		console.error('[main] Unhandled rejection (kept UI alive):', reason);
		return;
	}
	showFatalOverlay('Unhandled promise rejection', reason);
});

try {
	const rootEl = document.getElementById('root');
	if (!rootEl) {
		showFatalOverlay('Fatal', 'Missing #root element in index.html');
	} else {
		const hashStr = window.location.hash || '';
		const isOverlay = hashStr.startsWith('#/overlay') || hashStr.startsWith('#overlay');
		const overlayQuery = hashStr.includes('?') ? new URLSearchParams(hashStr.split('?')[1]) : null;
		const overlayLayer =
			overlayQuery?.get('layer') === 'border'
				? 'border'
				: overlayQuery?.get('layer') === 'card'
					? 'card'
					: 'all';
		const detachedMatch = hashStr.match(/^#\/?detached=([^&]+)/);
		if (detachedMatch) {
			const detachedId = decodeURIComponent(detachedMatch[1]);
			Promise.all([import('./index.css'), import('./components/CodeEditor/DetachedEditorWindow')])
				.then(([, { DetachedEditorWindow }]) => {
					createRoot(rootEl).render(<DetachedEditorWindow windowId={detachedId} />);
					reactRootMounted = true;
				})
				.catch((err) => showFatalOverlay('Detached editor startup error', err));
		} else if (isOverlay) {
			document.documentElement.style.background = 'transparent';
			document.body.className = '';
			document.body.style.background = 'transparent';
			rootEl.style.background = 'transparent';
			rootEl.innerHTML = '';
			import('./components/VoiceOverlay')
				.then(({ default: VoiceOverlay }) => {
					createRoot(rootEl).render(<VoiceOverlay layer={overlayLayer} />);
					reactRootMounted = true;
				})
				.catch((err) => showFatalOverlay('Overlay startup error', err));
		} else {
			Promise.all([import('./index.css'), import('./App')])
				.then(([, { default: App }]) => {
					createRoot(rootEl).render(<App />);
					reactRootMounted = true;
				})
				.catch((err) => showFatalOverlay('App startup error', err));
		}
	}
} catch (err) {
	showFatalOverlay('Fatal during startup', err);
}
