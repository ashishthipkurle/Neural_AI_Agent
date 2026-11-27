/**
 * Reliable clipboard copy helper for Electron/Chromium that never throws
 * unhandled `NotAllowedError` promise rejections when focus/permissions block navigator.clipboard.
 */
export async function safeCopyToClipboard(text: string): Promise<boolean> {
    const payload = typeof text === 'string' ? text : String(text ?? '')

    try {
        if (window.electronAPI?.clipboard?.writeText) {
            window.electronAPI.clipboard.writeText(payload)
            return true
        }
    } catch {
        // Fall through to browser APIs
    }

    try {
        if (navigator?.clipboard?.writeText) {
            await navigator.clipboard.writeText(payload)
            return true
        }
    } catch {
        // Fall through to execCommand fallback
    }

    try {
        const ta = document.createElement('textarea')
        ta.value = payload
        ta.setAttribute('readonly', '')
        ta.style.position = 'fixed'
        ta.style.top = '-9999px'
        ta.style.left = '-9999px'
        ta.style.opacity = '0'
        document.body.appendChild(ta)
        ta.focus()
        ta.select()
        const copied = document.execCommand('copy')
        document.body.removeChild(ta)
        return copied
    } catch {
        return false
    }
}
