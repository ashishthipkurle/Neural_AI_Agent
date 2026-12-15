import fs from 'node:fs';
import path from 'node:path';

export interface SafeStorageBackend {
    isEncryptionAvailable: () => boolean;
    encryptString: (plainText: string) => Buffer;
    decryptString: (cipherText: Buffer) => string;
}

export interface SecretMetaEntry {
    key: string;
    masked: string;
    encrypted: boolean;
    updatedAt: number;
}

interface StoredSecretRecord {
    cipherBase64: string;
    encrypted: boolean;
    updatedAt: number;
}

export function redactSecret(value: string): string {
    const raw = (value || '').trim();
    if (!raw) return '';
    if (raw.length <= 6) return '***';
    return `${raw.slice(0, 3)}...${raw.slice(-4)}`;
}

export class SecretVault {
    private readonly vaultPath: string;
    private readonly backend?: SafeStorageBackend;

    constructor(baseDir: string, backend?: SafeStorageBackend) {
        fs.mkdirSync(baseDir, { recursive: true });
        this.vaultPath = path.join(baseDir, 'vault.json');
        this.backend = backend;
    }

    isOsKeyringAvailable(): boolean {
        try {
            return Boolean(this.backend?.isEncryptionAvailable());
        } catch {
            return false;
        }
    }

    private readStore(): Record<string, StoredSecretRecord> {
        try {
            if (!fs.existsSync(this.vaultPath)) return {};
            const parsed = JSON.parse(fs.readFileSync(this.vaultPath, 'utf-8'));
            return parsed && typeof parsed.secrets === 'object' && parsed.secrets ? parsed.secrets : {};
        } catch {
            return {};
        }
    }

    private writeStore(secrets: Record<string, StoredSecretRecord>): void {
        fs.mkdirSync(path.dirname(this.vaultPath), { recursive: true });
        fs.writeFileSync(this.vaultPath, JSON.stringify({ version: 1, secrets }, null, 2), 'utf-8');
    }

    setSecret(key: string, plainValue: string): SecretMetaEntry {
        const cleanKey = (key || '').trim();
        if (!cleanKey) throw new Error('Secret key cannot be empty');
        const store = this.readStore();
        const trimmed = (plainValue || '').trim();
        if (!trimmed) {
            if (cleanKey in store) {
                delete store[cleanKey];
                this.writeStore(store);
            }
            return { key: cleanKey, masked: '', encrypted: this.isOsKeyringAvailable(), updatedAt: Date.now() };
        }

        const canEncrypt = this.isOsKeyringAvailable();
        let cipherBase64: string;
        let encrypted = false;
        if (canEncrypt && this.backend) {
            cipherBase64 = this.backend.encryptString(trimmed).toString('base64');
            encrypted = true;
        } else {
            // Explicit fallback base64 encoding only when OS keyring API is unavailable
            cipherBase64 = Buffer.from(trimmed, 'utf-8').toString('base64');
            encrypted = false;
        }

        const updatedAt = Date.now();
        store[cleanKey] = { cipherBase64, encrypted, updatedAt };
        this.writeStore(store);
        return {
            key: cleanKey,
            masked: redactSecret(trimmed),
            encrypted,
            updatedAt,
        };
    }

    getSecret(key: string): string {
        const cleanKey = (key || '').trim();
        if (!cleanKey) return '';
        const rec = this.readStore()[cleanKey];
        if (!rec || !rec.cipherBase64) return '';
        try {
            const buf = Buffer.from(rec.cipherBase64, 'base64');
            if (rec.encrypted) {
                if (!this.backend?.isEncryptionAvailable()) return '';
                return this.backend.decryptString(buf);
            }
            return buf.toString('utf-8');
        } catch {
            return '';
        }
    }

    getAllSecrets(): Record<string, string> {
        const store = this.readStore();
        const out: Record<string, string> = {};
        for (const k of Object.keys(store)) {
            const v = this.getSecret(k);
            if (v) out[k] = v;
        }
        return out;
    }

    listSecretMeta(): SecretMetaEntry[] {
        const store = this.readStore();
        return Object.entries(store).map(([key, rec]) => ({
            key,
            masked: redactSecret(this.getSecret(key)),
            encrypted: rec.encrypted,
            updatedAt: rec.updatedAt,
        }));
    }

    deleteSecret(key: string): boolean {
        const cleanKey = (key || '').trim();
        const store = this.readStore();
        if (!(cleanKey in store)) return false;
        delete store[cleanKey];
        this.writeStore(store);
        return true;
    }

    hydrateProviderSettings<T extends Record<string, any>>(settings: T): T {
        const all = this.getAllSecrets();
        const next: Record<string, any> = { ...settings };
        const fieldMap: Array<[string, string]> = [
            ['anthropicKey', 'provider:anthropic'],
            ['openaiKey', 'provider:openai'],
            ['geminiKey', 'provider:gemini'],
            ['openrouterKey', 'provider:openrouter'],
            ['deepseekKey', 'provider:deepseek'],
            ['groqKey', 'provider:groq'],
            ['huggingfaceKey', 'provider:huggingface_api'],
            ['customServerKey', 'provider:customServer'],
        ];
        for (const [prop, secretKey] of fieldMap) {
            if (!next[prop] && all[secretKey]) {
                next[prop] = all[secretKey];
            }
        }
        if (Array.isArray(next.customProviders)) {
            next.customProviders = next.customProviders.map((cp: any) => {
                if (!cp?.id) return cp;
                const stored = all[`provider:${cp.id}`];
                return !cp.apiKey && stored ? { ...cp, apiKey: stored } : cp;
            });
        }
        return next as T;
    }
}
