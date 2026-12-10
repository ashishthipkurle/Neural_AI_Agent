/**
 * Bulletproof localStorage wrapper to prevent QuotaExceededError from ever crashing the UI.
 * Handles automatic eviction of bloated legacy keys and graceful degradation.
 */

export function safeGet(key: string, fallback: string | null = null): string | null {
  try {
    const val = localStorage.getItem(key);
    return val !== null ? val : fallback;
  } catch (err) {
    console.warn(`[safeStorage] Failed to read key "${key}":`, err);
    return fallback;
  }
}

const ESSENTIAL_STORAGE_KEYS = new Set([
  'neural_code_project_pages',
  'neural_code_active_project_id',
]);

function isProtectedWorkspaceKey(key: string): boolean {
  return (
    ESSENTIAL_STORAGE_KEYS.has(key) ||
    key.startsWith('neural_code_chat_sessions_') ||
    key.startsWith('neural_code_chats_path_') ||
    key.startsWith('neural_code_chats_name_')
  );
}

/**
 * Safely stores a key-value pair in localStorage.
 * If quota is exceeded, automatically reclaims space by evicting oversized legacy caches,
 * truncates bloated agent histories, and retries. Never throws QuotaExceededError.
 */
export function safeSet(key: string, value: string): boolean {
  // Reject absurdly large payloads (> 500KB) from localStorage to protect quota
  if (value && value.length > 500000) {
    console.warn(`[safeStorage] Dropping oversized payload for key "${key}" (${Math.round(value.length / 1024)}KB) to preserve storage quota.`);
    return false;
  }

  try {
    localStorage.setItem(key, value);
    return true;
  } catch (e: any) {
    console.warn(`[safeStorage] Quota or write error on key "${key}":`, e?.message || e);
    // Emergency cleanup to reclaim quota
    try {
      // 1. Evict known bulky legacy session keys
      if (key !== 'codeEditorSession') {
        localStorage.removeItem('codeEditorSession');
      }

      // 2. Scan all keys, calculate sizes, and remove largest non-essential keys first
      const entries: { key: string; size: number; protected: boolean }[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k !== key) {
          const itemVal = localStorage.getItem(k);
          entries.push({
            key: k,
            size: itemVal ? itemVal.length : 0,
            protected: isProtectedWorkspaceKey(k),
          });
        }
      }

      // Sort non-protected largest first so active project tabs & sessions survive cleanup
      entries.sort((a, b) => {
        if (a.protected !== b.protected) return a.protected ? 1 : -1;
        return b.size - a.size;
      });

      // Evict items larger than 15KB or old agent histories until space freed
      let freed = 0;
      for (const entry of entries) {
        if (entry.protected) continue;
        if (entry.size > 15000 || entry.key.startsWith('agent_history_') || entry.key.startsWith('neural_trading_')) {
          console.warn(`[safeStorage] Emergency eviction of key "${entry.key}" (${Math.round(entry.size / 1024)}KB)`);
          localStorage.removeItem(entry.key);
          freed += entry.size;
          if (freed > 100000) break; // Freed ~100KB, attempt retry
        }
      }

      // Retry once after eviction
      localStorage.setItem(key, value);
      return true;
    } catch (retryErr) {
      console.warn(`[safeStorage] Write to "${key}" skipped after eviction retry:`, retryErr);
      return false;
    }
  }
}

export function safeRemove(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch (err) {
    console.warn(`[safeStorage] Failed to remove key "${key}":`, err);
  }
}

/**
 * Run at app startup to clean out any legacy bloated caches.
 * Enforces a strict quota budget (max ~1.5MB total usage) and prunes stale items.
 */
export function purgeOversizedStorage(): void {
  try {
    // 1. Always purge or sanitize legacy bloated codeEditorSession
    const rawSession = localStorage.getItem('codeEditorSession');
    if (rawSession && rawSession.length > 20000) {
      console.warn(`[safeStorage] Purging bloated legacy session (${Math.round(rawSession.length / 1024)}KB)`);
      localStorage.removeItem('codeEditorSession');
    }

    // 2. Prune bloated caches while keeping essential project tabs & session metadata up to 450KB
    const historyKeys: string[] = [];
    let totalLength = 0;

    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k) {
        const val = localStorage.getItem(k);
        const len = val ? val.length : 0;
        totalLength += len;

        if (k.startsWith('agent_history_')) {
          historyKeys.push(k);
        }

        const maxAllowed = isProtectedWorkspaceKey(k) ? 450000 : 40000;
        if (len > maxAllowed) {
          console.warn(`[safeStorage] Purging oversized cache key "${k}" (${Math.round(len / 1024)}KB) on startup`);
          localStorage.removeItem(k);
        }
      }
    }

    // 3. Keep only the 3 most recent agent histories
    if (historyKeys.length > 3) {
      for (let i = 3; i < historyKeys.length; i++) {
        localStorage.removeItem(historyKeys[i]);
      }
    }

    // 4. If total length still exceeds 1.5MB (approx 1,500,000 characters), aggressively purge oldest keys
    if (totalLength > 1500000) {
      console.warn(`[safeStorage] Total storage usage (${Math.round(totalLength / 1024)}KB) exceeds 1.5MB budget. Evicting caches...`);
      for (const k of historyKeys) {
        localStorage.removeItem(k);
      }
      localStorage.removeItem('codeEditorSession');
    }
  } catch (err) {
    console.warn('[safeStorage] Storage purge check failed:', err);
  }
}
