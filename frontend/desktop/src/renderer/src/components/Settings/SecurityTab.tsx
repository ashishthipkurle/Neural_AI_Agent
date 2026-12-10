import React, { useCallback, useEffect, useState } from 'react';
import {
    Shield,
    ShieldCheck,
    ShieldAlert,
    KeyRound,
    Lock,
    CheckCircle2,
    AlertCircle,
    RefreshCw,
    Trash2,
    Plus,
    FileSearch,
    Building2,
    Download,
    Clock,
} from 'lucide-react';
import type { AuditLogEntry, ManagedPolicyStatus, SecurityPolicyConfig } from '../../types/electron';

interface SecurityTabProps {
    workspaceRoot?: string | null;
    inputCls: string;
}

const TogglePill: React.FC<{ checked: boolean; onClick: () => void }> = ({ checked, onClick }) => (
    <button
        type="button"
        onClick={onClick}
        className={`w-9 h-5 rounded-full transition-colors relative shrink-0 ${
            checked ? 'bg-[#7c5cff]' : 'bg-[rgba(22,21,40,0.2)] dark:bg-[rgba(255,255,255,0.2)]'
        }`}
    >
        <div
            className={`w-3.5 h-3.5 rounded-full bg-white transition-transform absolute top-[3px] ${
                checked ? 'left-5' : 'left-1'
            }`}
        />
    </button>
);

export const SecurityTab: React.FC<SecurityTabProps> = ({ workspaceRoot, inputCls }) => {
    const [policy, setPolicy] = useState<SecurityPolicyConfig | null>(null);
    const [workspaceTrusted, setWorkspaceTrusted] = useState<boolean>(true);
    const [allowText, setAllowText] = useState('');
    const [denyText, setDenyText] = useState('');
    const [browserAllowText, setBrowserAllowText] = useState('');
    const [keyringAvailable, setKeyringAvailable] = useState(false);
    const [secrets, setSecrets] = useState<Array<{ key: string; masked: string; encrypted: boolean; updatedAt: number }>>([]);
    const [newSecretKey, setNewSecretKey] = useState('');
    const [newSecretVal, setNewSecretVal] = useState('');
    const [auditEntries, setAuditEntries] = useState<AuditLogEntry[]>([]);
    const [auditVerify, setAuditVerify] = useState<{ valid: boolean; count: number; brokenIndex?: number } | null>(null);
    const [managedStatus, setManagedStatus] = useState<ManagedPolicyStatus | null>(null);
    const [ssoEnabled, setSsoEnabled] = useState(false);
    const [ssoProvider, setSsoProvider] = useState('Okta / OIDC');
    const [ssoIssuer, setSsoIssuer] = useState('');
    const [ssoClientId, setSsoClientId] = useState('');
    const [ssoDomainsText, setSsoDomainsText] = useState('');
    const [requireSso, setRequireSso] = useState(false);
    const [auditDays, setAuditDays] = useState('90');
    const [artifactDays, setArtifactDays] = useState('30');
    const [sessionDays, setSessionDays] = useState('90');
    const [autoPrune, setAutoPrune] = useState(false);
    const [enterpriseMsg, setEnterpriseMsg] = useState<string | null>(null);
    const [savingMsg, setSavingMsg] = useState<string | null>(null);

    const refresh = useCallback(async () => {
        const sec = window.electronAPI?.security;
        if (!sec) return;
        const [pol, trusted, vault, audit, managed] = await Promise.all([
            sec.getPolicy(),
            sec.isWorkspaceTrusted(workspaceRoot),
            sec.vaultStatus(),
            sec.listAudit(80),
            sec.getManagedPolicy ? sec.getManagedPolicy() : Promise.resolve({ active: false, lockedKeys: [] }),
        ]);
        setPolicy(pol);
        setManagedStatus(managed || { active: false, lockedKeys: [] });
        setAllowText((pol.terminalAllowList || []).join('\n'));
        setDenyText((pol.terminalDenyList || []).join('\n'));
        setBrowserAllowText((pol.browserAllowList || ['localhost', '127.0.0.1']).join('\n'));
        setSsoEnabled(Boolean(pol.enterpriseSso?.enabled));
        setSsoProvider(pol.enterpriseSso?.providerName || 'Okta / OIDC');
        setSsoIssuer(pol.enterpriseSso?.issuerUrl || '');
        setSsoClientId(pol.enterpriseSso?.clientId || '');
        setSsoDomainsText((pol.enterpriseSso?.allowedDomains || []).join(', '));
        setRequireSso(Boolean(pol.enterpriseSso?.requireSsoLogin));
        setAuditDays(String(pol.dataRetention?.auditLogDays ?? 90));
        setArtifactDays(String(pol.dataRetention?.artifactDays ?? 30));
        setSessionDays(String(pol.dataRetention?.sessionHistoryDays ?? 90));
        setAutoPrune(Boolean(pol.dataRetention?.autoPruneOnStartup));
        setWorkspaceTrusted(trusted);
        setKeyringAvailable(Boolean(vault?.keyringAvailable));
        setSecrets(vault?.secrets || []);
        setAuditEntries(audit || []);
    }, [workspaceRoot]);

    useEffect(() => {
        void refresh();
    }, [refresh]);

    const updatePolicy = async (patch: Partial<SecurityPolicyConfig>) => {
        const sec = window.electronAPI?.security;
        if (!sec) return;
        const next = await sec.savePolicy(patch);
        setPolicy(next);
        setSavingMsg('Security policy saved.');
        setTimeout(() => setSavingMsg(null), 2000);
        const audit = await sec.listAudit(80);
        setAuditEntries(audit || []);
    };

    const handleSaveLists = async () => {
        await updatePolicy({
            terminalAllowList: allowText
                .split(/\r?\n/)
                .map((s) => s.trim())
                .filter(Boolean),
            terminalDenyList: denyText
                .split(/\r?\n/)
                .map((s) => s.trim())
                .filter(Boolean),
            browserAllowList: browserAllowText
                .split(/\r?\n/)
                .map((s) => s.trim())
                .filter(Boolean),
        });
    };

    const handleAddSecret = async () => {
        const sec = window.electronAPI?.security;
        if (!sec || !newSecretKey.trim() || !newSecretVal.trim()) return;
        await sec.setSecret({ key: newSecretKey.trim(), value: newSecretVal.trim() });
        setNewSecretKey('');
        setNewSecretVal('');
        await refresh();
    };

    if (!policy) {
        return (
            <div className="text-xs text-[#6d6b80] flex items-center gap-2 py-4">
                <RefreshCw size={13} className="animate-spin text-[#7c5cff]" />
                <span>Loading security policy &amp; OS keyring vault...</span>
            </div>
        );
    }

    return (
        <div className="space-y-5">
            {savingMsg && (
                <div className="px-3 py-1.5 rounded-xl bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 text-xs flex items-center gap-1.5">
                    <CheckCircle2 size={13} />
                    <span>{savingMsg}</span>
                </div>
            )}

            {managedStatus?.active && (
                <div className="px-3.5 py-2.5 rounded-xl border border-[#7c5cff]/30 bg-[#7c5cff]/[0.07] text-xs flex items-start gap-2.5">
                    <Building2 size={15} className="text-[#7c5cff] shrink-0 mt-0.5" />
                    <div className="min-w-0">
                        <div className="font-semibold text-[#16151f] dark:text-[#f3f2f8]">
                            Managed Enterprise Policy Active ({managedStatus.organizationName || 'Admin Enforced'})
                        </div>
                        <div className="text-[11px] text-[#6d6b80] dark:text-[#9a97b0] mt-0.5">
                            Locked settings enforced by admin policy: {managedStatus.lockedKeys.join(', ') || 'none'}
                        </div>
                    </div>
                </div>
            )}

            {/* Presets */}
            <div className="space-y-2">
                <h3 className="text-xs font-semibold text-[#16151f] dark:text-[#f3f2f8] flex items-center gap-1.5">
                    <Shield size={14} className="text-[#7c5cff]" />
                    <span>Execution Permission Preset</span>
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                    {(
                        [
                            { id: 'review', title: 'Request Review', desc: 'Default · Confirms shell commands & untrusted actions' },
                            { id: 'auto', title: 'Auto Workspace', desc: 'Allowlisted commands auto-run in trusted repos' },
                            { id: 'turbo', title: 'Turbo', desc: 'Fast auto-run except explicit denylist & net-off blocks' },
                        ] as const
                    ).map((opt) => (
                        <button
                            key={opt.id}
                            type="button"
                            onClick={() => void updatePolicy({ preset: opt.id })}
                            className={`p-3 rounded-xl border text-left transition-all ${
                                policy.preset === opt.id
                                    ? 'border-[#7c5cff] bg-[#7c5cff]/[0.08] text-[#16151f] dark:text-white'
                                    : 'border-[rgba(22,21,40,0.09)] dark:border-white/[0.08] bg-white dark:bg-[#191826] text-[#6d6b80]'
                            }`}
                        >
                            <div className="font-semibold text-xs text-[#16151f] dark:text-[#f3f2f8]">{opt.title}</div>
                            <div className="text-[10.5px] mt-0.5 leading-snug">{opt.desc}</div>
                        </button>
                    ))}
                </div>
            </div>

            {/* Sandbox & Defenses */}
            <div className="rounded-2xl border border-[rgba(22,21,40,0.09)] dark:border-white/[0.08] bg-white dark:bg-[#191826] p-4 space-y-3 text-xs">
                <div className="flex items-center justify-between gap-3">
                    <div>
                        <div className="font-medium text-[#16151f] dark:text-[#f3f2f8]">Sandbox Network-Off</div>
                        <div className="text-[11px] text-[#6d6b80] dark:text-[#9a97b0]">
                            Sets offline environment flags (`SHILPI_SANDBOX_NO_NET=1`, `PIP_NO_INDEX=1`) and blocks curl/wget/network CLIs.
                        </div>
                    </div>
                    <TogglePill
                        checked={policy.sandboxNetworkOff}
                        onClick={() => void updatePolicy({ sandboxNetworkOff: !policy.sandboxNetworkOff })}
                    />
                </div>

                <div className="flex items-center justify-between gap-3">
                    <div>
                        <div className="font-medium text-[#16151f] dark:text-[#f3f2f8]">Workspace-Only Filesystem Scope</div>
                        <div className="text-[11px] text-[#6d6b80] dark:text-[#9a97b0]">
                            Blocks agent file reads/writes outside the active workspace directory.
                        </div>
                    </div>
                    <TogglePill
                        checked={policy.workspaceOnlyFs}
                        onClick={() => void updatePolicy({ workspaceOnlyFs: !policy.workspaceOnlyFs })}
                    />
                </div>

                <div className="flex items-center justify-between gap-3">
                    <div>
                        <div className="font-medium text-[#16151f] dark:text-[#f3f2f8]">Prompt-Injection Defense Guard</div>
                        <div className="text-[11px] text-[#6d6b80] dark:text-[#9a97b0]">
                            Scans untrusted files, terminal output, and MCP payloads and fences suspicious directives before returning to the model.
                        </div>
                    </div>
                    <TogglePill
                        checked={policy.promptInjectionGuard}
                        onClick={() => void updatePolicy({ promptInjectionGuard: !policy.promptInjectionGuard })}
                    />
                </div>

                {workspaceRoot && (
                    <div className="pt-2 border-t border-[rgba(22,21,40,0.06)] dark:border-white/[0.06] flex items-center justify-between gap-3">
                        <div className="min-w-0">
                            <div className="font-medium text-[#16151f] dark:text-[#f3f2f8] flex items-center gap-1.5">
                                {workspaceTrusted ? (
                                    <ShieldCheck size={13} className="text-emerald-600" />
                                ) : (
                                    <ShieldAlert size={13} className="text-amber-500" />
                                )}
                                <span>Workspace Trust ({workspaceTrusted ? 'Trusted' : 'Untrusted'})</span>
                            </div>
                            <div className="text-[10.5px] font-mono text-[#6d6b80] truncate">{workspaceRoot}</div>
                        </div>
                        <button
                            type="button"
                            onClick={async () => {
                                await window.electronAPI?.security?.setWorkspaceTrusted({
                                    workspaceRoot,
                                    trusted: !workspaceTrusted,
                                });
                                await refresh();
                            }}
                            className="px-3 py-1 rounded-lg border border-[rgba(22,21,40,0.12)] dark:border-white/10 text-[11px] font-medium hover:border-[#7c5cff]"
                        >
                            {workspaceTrusted ? 'Revoke Trust' : 'Trust Workspace'}
                        </button>
                    </div>
                )}
            </div>

            {/* Terminal Allow & Deny Lists */}
            <div className="rounded-2xl border border-[rgba(22,21,40,0.09)] dark:border-white/[0.08] bg-white dark:bg-[#191826] p-4 space-y-3 text-xs">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label className="block">
                        <span className="text-[11px] font-semibold text-[#16151f] dark:text-[#f3f2f8] block mb-1">
                            Terminal Allowlist Prefixes (1 per line)
                        </span>
                        <textarea
                            rows={4}
                            value={allowText}
                            onChange={(e) => setAllowText(e.target.value)}
                            className={inputCls}
                        />
                    </label>
                    <label className="block">
                        <span className="text-[11px] font-semibold text-[#16151f] dark:text-[#f3f2f8] block mb-1">
                            Terminal Denylist Substrings (always blocked)
                        </span>
                        <textarea
                            rows={4}
                            value={denyText}
                            onChange={(e) => setDenyText(e.target.value)}
                            className={inputCls}
                        />
                    </label>
                </div>
                <label className="block">
                    <span className="text-[11px] font-semibold text-[#16151f] dark:text-[#f3f2f8] block mb-1">
                        Browser Subagent Domain Allowlist (1 host/pattern per line, e.g. localhost, *.github.com, or *)
                    </span>
                    <textarea
                        rows={3}
                        value={browserAllowText}
                        onChange={(e) => setBrowserAllowText(e.target.value)}
                        placeholder="localhost&#10;127.0.0.1&#10;*.example.com"
                        className={inputCls}
                    />
                </label>
                <div className="flex justify-end">
                    <button
                        type="button"
                        onClick={() => void handleSaveLists()}
                        className="px-3.5 py-1.5 rounded-lg bg-[#5838d6] hover:bg-[#492bb8] text-white text-[11px] font-medium"
                    >
                        Save Command &amp; Browser Rules
                    </button>
                </div>
            </div>

            {/* OS Keyring Vault */}
            <div className="rounded-2xl border border-[rgba(22,21,40,0.09)] dark:border-white/[0.08] bg-white dark:bg-[#191826] p-4 space-y-3 text-xs">
                <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                        <KeyRound size={14} className="text-[#7c5cff]" />
                        <span className="font-semibold text-[#16151f] dark:text-[#f3f2f8]">OS Keyring Secret Vault</span>
                    </div>
                    <span
                        className={`text-[10px] font-mono px-2 py-0.5 rounded flex items-center gap-1 ${
                            keyringAvailable
                                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                        }`}
                    >
                        <Lock size={10} />
                        <span>{keyringAvailable ? 'OS Keyring Encrypted' : 'Local Fallback Vault'}</span>
                    </span>
                </div>

                <div className="flex items-center gap-2">
                    <input
                        type="text"
                        value={newSecretKey}
                        onChange={(e) => setNewSecretKey(e.target.value)}
                        placeholder="Secret key (e.g. GITHUB_TOKEN)"
                        className={inputCls}
                    />
                    <input
                        type="password"
                        value={newSecretVal}
                        onChange={(e) => setNewSecretVal(e.target.value)}
                        placeholder="Secret value"
                        className={inputCls}
                    />
                    <button
                        type="button"
                        onClick={() => void handleAddSecret()}
                        disabled={!newSecretKey.trim() || !newSecretVal.trim()}
                        className="px-3 py-1.5 rounded-lg bg-[#5838d6] text-white text-[11px] font-medium flex items-center gap-1 shrink-0 disabled:opacity-40"
                    >
                        <Plus size={12} />
                        <span>Store</span>
                    </button>
                </div>

                <div className="space-y-1 max-h-36 overflow-y-auto custom-scrollbar">
                    {secrets.map((sec) => (
                        <div
                            key={sec.key}
                            className="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-black/[0.025] dark:bg-white/[0.03] text-[11px] font-mono"
                        >
                            <span className="text-[#16151f] dark:text-[#f3f2f8] font-semibold">{sec.key}</span>
                            <div className="flex items-center gap-2">
                                <span className="text-[#6d6b80]">{sec.masked}</span>
                                <button
                                    type="button"
                                    onClick={async () => {
                                        await window.electronAPI?.security?.deleteSecret(sec.key);
                                        await refresh();
                                    }}
                                    className="text-[#6d6b80] hover:text-rose-600"
                                >
                                    <Trash2 size={12} />
                                </button>
                            </div>
                        </div>
                    ))}
                    {secrets.length === 0 && (
                        <div className="text-[11px] text-[#6d6b80]">
                            No keys stored yet. Saving Cloud API keys automatically encrypts them in the vault.
                        </div>
                    )}
                </div>
            </div>

            {/* Enterprise SSO & Data Retention */}
            <div className="rounded-2xl border border-[rgba(22,21,40,0.09)] dark:border-white/[0.08] bg-white dark:bg-[#191826] p-4 space-y-3 text-xs">
                <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                        <Building2 size={14} className="text-[#7c5cff]" />
                        <span className="font-semibold text-[#16151f] dark:text-[#f3f2f8]">
                            Enterprise Governance (SSO &amp; Data Retention)
                        </span>
                    </div>
                    <TogglePill checked={ssoEnabled} onClick={() => setSsoEnabled((v) => !v)} />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <label className="block">
                        <span className="text-[11px] text-[#6d6b80] block mb-1">SSO Provider</span>
                        <input
                            type="text"
                            value={ssoProvider}
                            onChange={(e) => setSsoProvider(e.target.value)}
                            className={inputCls}
                        />
                    </label>
                    <label className="block">
                        <span className="text-[11px] text-[#6d6b80] block mb-1">OIDC Issuer URL</span>
                        <input
                            type="text"
                            value={ssoIssuer}
                            onChange={(e) => setSsoIssuer(e.target.value)}
                            placeholder="https://sso.company.com/oauth2/default"
                            className={inputCls}
                        />
                    </label>
                    <label className="block">
                        <span className="text-[11px] text-[#6d6b80] block mb-1">OIDC Client ID</span>
                        <input
                            type="text"
                            value={ssoClientId}
                            onChange={(e) => setSsoClientId(e.target.value)}
                            placeholder="shilpi-desktop-sso"
                            className={inputCls}
                        />
                    </label>
                    <label className="block">
                        <span className="text-[11px] text-[#6d6b80] block mb-1">Allowed Corporate Domains (comma-separated)</span>
                        <input
                            type="text"
                            value={ssoDomainsText}
                            onChange={(e) => setSsoDomainsText(e.target.value)}
                            placeholder="company.com, eng.company.com"
                            className={inputCls}
                        />
                    </label>
                </div>

                <div className="flex items-center justify-between gap-3 pt-1">
                    <span className="text-[11px] text-[#16151f] dark:text-[#f3f2f8]">
                        Require SSO Verification Before Enterprise Sessions
                    </span>
                    <TogglePill checked={requireSso} onClick={() => setRequireSso((v) => !v)} />
                </div>

                <div className="pt-2 border-t border-[rgba(22,21,40,0.06)] dark:border-white/[0.06] space-y-2.5">
                    <div className="flex items-center gap-1.5 font-medium text-[#16151f] dark:text-[#f3f2f8]">
                        <Clock size={13} className="text-[#7c5cff]" />
                        <span>Retention Windows (days, 0 = retain indefinitely)</span>
                    </div>
                    <div className="grid grid-cols-3 gap-2.5">
                        <label className="block">
                            <span className="text-[10.5px] text-[#6d6b80] block mb-1">Audit Log Days</span>
                            <input
                                type="number"
                                min={0}
                                value={auditDays}
                                onChange={(e) => setAuditDays(e.target.value)}
                                className={inputCls}
                            />
                        </label>
                        <label className="block">
                            <span className="text-[10.5px] text-[#6d6b80] block mb-1">Artifact Days</span>
                            <input
                                type="number"
                                min={0}
                                value={artifactDays}
                                onChange={(e) => setArtifactDays(e.target.value)}
                                className={inputCls}
                            />
                        </label>
                        <label className="block">
                            <span className="text-[10.5px] text-[#6d6b80] block mb-1">Session History Days</span>
                            <input
                                type="number"
                                min={0}
                                value={sessionDays}
                                onChange={(e) => setSessionDays(e.target.value)}
                                className={inputCls}
                            />
                        </label>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                        <span className="text-[11px] text-[#6d6b80] dark:text-[#9a97b0]">
                            Auto-prune expired records on desktop startup
                        </span>
                        <TogglePill checked={autoPrune} onClick={() => setAutoPrune((v) => !v)} />
                    </div>
                </div>

                {enterpriseMsg && (
                    <div className="text-[11px] text-emerald-700 dark:text-emerald-300 font-mono">
                        {enterpriseMsg}
                    </div>
                )}

                <div className="flex items-center justify-end gap-2">
                    <button
                        type="button"
                        onClick={async () => {
                            const sec = window.electronAPI?.security;
                            if (!sec?.applyRetention) return;
                            const res = await sec.applyRetention({ dryRun: false });
                            setEnterpriseMsg(
                                `Retention sweep removed ${res.removedAuditEntries} audit entries, ${res.removedArtifactFiles} artifact files.`
                            );
                            await refresh();
                        }}
                        className="px-3 py-1.5 rounded-lg border border-[rgba(22,21,40,0.12)] dark:border-white/10 text-[11px] font-medium hover:border-[#7c5cff]"
                    >
                        Run Retention Sweep
                    </button>
                    <button
                        type="button"
                        onClick={async () => {
                            await updatePolicy({
                                enterpriseSso: {
                                    enabled: ssoEnabled,
                                    providerName: ssoProvider.trim() || 'Okta / OIDC',
                                    issuerUrl: ssoIssuer.trim(),
                                    clientId: ssoClientId.trim(),
                                    allowedDomains: ssoDomainsText
                                        .split(',')
                                        .map((d) => d.trim().toLowerCase())
                                        .filter(Boolean),
                                    requireSsoLogin: requireSso,
                                    sessionTimeoutMinutes: policy.enterpriseSso?.sessionTimeoutMinutes ?? 480,
                                },
                                dataRetention: {
                                    auditLogDays: Math.max(0, Number(auditDays) || 0),
                                    artifactDays: Math.max(0, Number(artifactDays) || 0),
                                    sessionHistoryDays: Math.max(0, Number(sessionDays) || 0),
                                    autoPruneOnStartup: autoPrune,
                                },
                            });
                            setEnterpriseMsg('Enterprise governance settings saved.');
                        }}
                        className="px-3.5 py-1.5 rounded-lg bg-[#5838d6] hover:bg-[#492bb8] text-white text-[11px] font-medium"
                    >
                        Save Enterprise Policy
                    </button>
                </div>
            </div>

            {/* Immutable Audit Log */}
            <div className="rounded-2xl border border-[rgba(22,21,40,0.09)] dark:border-white/[0.08] bg-white dark:bg-[#191826] p-4 space-y-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                        <FileSearch size={14} className="text-[#7c5cff]" />
                        <span className="font-semibold text-[#16151f] dark:text-[#f3f2f8]">
                            Immutable Audit Trail ({auditEntries.length})
                        </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                        <button
                            type="button"
                            onClick={async () => {
                                const res = await window.electronAPI?.security?.exportAudit?.({
                                    format: 'json',
                                    saveViaDialog: true,
                                });
                                if (res && !res.canceled && res.filePath) {
                                    setEnterpriseMsg(`Exported ${res.count} audit entries to ${res.filePath}`);
                                }
                            }}
                            className="px-2 py-1 rounded-lg border border-[rgba(22,21,40,0.12)] dark:border-white/10 text-[11px] font-medium hover:border-[#7c5cff] flex items-center gap-1"
                        >
                            <Download size={11} />
                            <span>JSON</span>
                        </button>
                        <button
                            type="button"
                            onClick={async () => {
                                const res = await window.electronAPI?.security?.exportAudit?.({
                                    format: 'csv',
                                    saveViaDialog: true,
                                });
                                if (res && !res.canceled && res.filePath) {
                                    setEnterpriseMsg(`Exported ${res.count} audit entries to ${res.filePath}`);
                                }
                            }}
                            className="px-2 py-1 rounded-lg border border-[rgba(22,21,40,0.12)] dark:border-white/10 text-[11px] font-medium hover:border-[#7c5cff] flex items-center gap-1"
                        >
                            <Download size={11} />
                            <span>CSV</span>
                        </button>
                        <button
                            type="button"
                            onClick={async () => {
                                const res = await window.electronAPI?.security?.verifyAudit();
                                if (res) setAuditVerify(res);
                            }}
                            className="px-2.5 py-1 rounded-lg border border-[rgba(22,21,40,0.12)] dark:border-white/10 text-[11px] font-medium hover:border-[#7c5cff]"
                        >
                            Verify SHA-256 Chain
                        </button>
                    </div>
                </div>

                {auditVerify && (
                    <div
                        className={`text-[11px] flex items-center gap-1.5 ${
                            auditVerify.valid ? 'text-emerald-600 dark:text-emerald-300' : 'text-rose-600 dark:text-rose-400'
                        }`}
                    >
                        {auditVerify.valid ? <CheckCircle2 size={12} /> : <AlertCircle size={12} />}
                        <span>
                            {auditVerify.valid
                                ? `Audit log chain verified (${auditVerify.count} entries, tamper-free)`
                                : `Hash chain mismatch at entry index ${auditVerify.brokenIndex}`}
                        </span>
                    </div>
                )}

                <div className="max-h-44 overflow-y-auto space-y-1 custom-scrollbar font-mono text-[10.5px]">
                    {auditEntries.map((entry) => (
                        <div
                            key={entry.id}
                            className="px-2.5 py-1.5 rounded-lg bg-black/[0.025] dark:bg-white/[0.03] flex items-center justify-between gap-2"
                        >
                            <div className="min-w-0 truncate">
                                <span className="text-[#5838d6] dark:text-[#a78bfa]">[{entry.actor}]</span>{' '}
                                <span className="font-semibold text-[#16151f] dark:text-[#f3f2f8]">{entry.action}</span>{' '}
                                <span className="text-[#6d6b80]">{entry.target}</span>
                            </div>
                            <span
                                className={`px-1.5 py-0.5 rounded uppercase shrink-0 text-[9.5px] ${
                                    entry.decision === 'deny'
                                        ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                                        : entry.decision === 'sanitized'
                                        ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                                        : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                }`}
                            >
                                {entry.decision}
                            </span>
                        </div>
                    ))}
                    {auditEntries.length === 0 && (
                        <div className="text-[11px] font-sans text-[#6d6b80]">
                            No security or tool audit events recorded yet.
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
};
