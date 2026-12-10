import type React from 'react';

export interface WorkspaceDragItem {
    path: string;
    name: string;
    type: 'file' | 'directory';
}

export interface WorkspaceDragUIState {
    active: boolean;
    overDropzone: boolean;
    item: WorkspaceDragItem | null;
    x: number;
    y: number;
}

const DRAG_STATE_EVENT = 'shilpi:workspace-drag-state';
const DRAG_DROP_EVENT = 'shilpi:workspace-file-drop';

let activeHtml5Item: WorkspaceDragItem | null = null;
let suppressExplorerClickUntil = 0;

export function setActiveHtml5DragItem(item: WorkspaceDragItem | null): void {
    activeHtml5Item = item;
}

export function getActiveHtml5DragItem(): WorkspaceDragItem | null {
    return activeHtml5Item;
}

export function shouldSuppressExplorerClick(): boolean {
    return Date.now() < suppressExplorerClickUntil;
}

function isPointInsideChatDropzone(x: number, y: number): boolean {
    const dropzones = document.querySelectorAll('[data-shilpi-dropzone="true"]');
    for (let i = 0; i < dropzones.length; i++) {
        const rect = dropzones[i].getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0 && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
            return true;
        }
    }
    return false;
}

function emitDragState(state: WorkspaceDragUIState): void {
    window.dispatchEvent(new CustomEvent<WorkspaceDragUIState>(DRAG_STATE_EVENT, { detail: state }));
}

export function subscribeWorkspaceDragState(cb: (state: WorkspaceDragUIState) => void): () => void {
    const handler = (ev: Event) => {
        cb((ev as CustomEvent<WorkspaceDragUIState>).detail);
    };
    window.addEventListener(DRAG_STATE_EVENT, handler);
    return () => window.removeEventListener(DRAG_STATE_EVENT, handler);
}

export function subscribeWorkspaceFileDrop(cb: (item: WorkspaceDragItem) => void): () => void {
    const handler = (ev: Event) => {
        const detail = (ev as CustomEvent<WorkspaceDragItem>).detail;
        if (detail?.path) cb(detail);
    };
    window.addEventListener(DRAG_DROP_EVENT, handler);
    return () => window.removeEventListener(DRAG_DROP_EVENT, handler);
}

/**
 * Initiates a reliable in-app pointer drag from FileExplorer rows across Monaco/Terminal
 * into the Shilpi chat dropzone without depending on Windows Electron OLE drag quirks.
 */
export function startPointerWorkspaceDrag(
    downEvent: React.MouseEvent,
    item: WorkspaceDragItem
): void {
    if (downEvent.button !== 0 || downEvent.ctrlKey || downEvent.metaKey || downEvent.shiftKey) {
        return;
    }

    const startX = downEvent.clientX;
    const startY = downEvent.clientY;
    let isDragging = false;
    let ghostEl: HTMLDivElement | null = null;
    let prevCursor = '';

    const updateGhost = (x: number, y: number, overDropzone: boolean) => {
        if (!ghostEl) {
            ghostEl = document.createElement('div');
            ghostEl.style.position = 'fixed';
            ghostEl.style.zIndex = '2147483647';
            ghostEl.style.pointerEvents = 'none';
            ghostEl.style.display = 'inline-flex';
            ghostEl.style.alignItems = 'center';
            ghostEl.style.gap = '6px';
            ghostEl.style.padding = '5px 10px';
            ghostEl.style.borderRadius = '10px';
            ghostEl.style.fontSize = '11.5px';
            ghostEl.style.fontFamily = "'Geist Mono', monospace";
            ghostEl.style.fontWeight = '500';
            ghostEl.style.boxShadow = '0 10px 28px -8px rgba(22, 21, 40, 0.35)';
            ghostEl.style.transition = 'background-color 120ms, border-color 120ms, color 120ms';
            ghostEl.style.userSelect = 'none';
            document.body.appendChild(ghostEl);
        }
        ghostEl.style.left = `${x + 14}px`;
        ghostEl.style.top = `${y + 12}px`;
        if (overDropzone) {
            ghostEl.style.background = '#5b46e8';
            ghostEl.style.color = '#ffffff';
            ghostEl.style.border = '1px solid #4c38d4';
            ghostEl.textContent = `+ Add ${item.name} to message`;
        } else {
            ghostEl.style.background = 'rgba(255, 255, 255, 0.96)';
            ghostEl.style.color = '#16151f';
            ghostEl.style.border = '1px solid rgba(91, 70, 232, 0.45)';
            ghostEl.textContent = item.name;
        }
    };

    const cleanup = () => {
        window.removeEventListener('mousemove', handleMouseMove, true);
        window.removeEventListener('mouseup', handleMouseUp, true);
        window.removeEventListener('keydown', handleKeyDown, true);
        window.removeEventListener('blur', handleWindowBlur, false);
        if (ghostEl) {
            ghostEl.remove();
            ghostEl = null;
        }
        if (isDragging) {
            document.body.style.cursor = prevCursor;
            emitDragState({ active: false, overDropzone: false, item: null, x: 0, y: 0 });
        }
    };

    const handleMouseMove = (ev: MouseEvent) => {
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        if (!isDragging) {
            if (Math.hypot(dx, dy) < 6) return;
            isDragging = true;
            prevCursor = document.body.style.cursor;
            document.body.style.cursor = 'grabbing';
        }
        ev.preventDefault();
        const overDropzone = isPointInsideChatDropzone(ev.clientX, ev.clientY);
        updateGhost(ev.clientX, ev.clientY, overDropzone);
        emitDragState({ active: true, overDropzone, item, x: ev.clientX, y: ev.clientY });
    };

    const handleMouseUp = (ev: MouseEvent) => {
        const wasDragging = isDragging;
        const overDropzone = wasDragging && isPointInsideChatDropzone(ev.clientX, ev.clientY);
        cleanup();
        if (wasDragging) {
            suppressExplorerClickUntil = Date.now() + 200;
            if (overDropzone) {
                window.dispatchEvent(new CustomEvent<WorkspaceDragItem>(DRAG_DROP_EVENT, { detail: item }));
            }
        }
    };

    const handleKeyDown = (ev: KeyboardEvent) => {
        if (ev.key === 'Escape') {
            handleCancel();
        }
    };

    const handleWindowBlur = (ev: FocusEvent) => {
        if (ev.target === window) {
            handleCancel();
        }
    };

    const handleCancel = () => {
        if (isDragging) {
            suppressExplorerClickUntil = Date.now() + 150;
        }
        cleanup();
    };

    window.addEventListener('mousemove', handleMouseMove, true);
    window.addEventListener('mouseup', handleMouseUp, true);
    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('blur', handleWindowBlur, false);
}
