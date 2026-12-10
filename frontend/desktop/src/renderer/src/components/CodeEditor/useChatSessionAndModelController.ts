import React, { useState, useRef, useEffect, useCallback } from 'react';
import type { AgentEngineMode, AgentChatSession, ModelOption, ProviderSettingsConfig, TimelineEntry } from './codeAgentTypes';
import { AVAILABLE_MODELS, DEFAULT_PROVIDER_SETTINGS, forkChatSession } from './codeAgentTypes';
import type { CodeProjectPage } from './ProjectPagesTabBar';
import { createDefaultSession, loadProjectChatSessions, saveProjectChatSessions } from './sessionPersistence';
import { backendUrl } from '../../lib/backendUrl';
import { safeSet } from '../../lib/safeStorage';
import {
    LLM_SETTINGS_UPDATED_EVENT,
    fetchUnifiedLlmSettings,
    toOpencodeProviderSettings,
    type UnifiedLlmSettings,
} from '../../lib/llmSettings';

export interface ChatSessionAndModelControllerDeps {
    projectPages: CodeProjectPage[];
    setProjectPages: React.Dispatch<React.SetStateAction<CodeProjectPage[]>>;
    activeProjectPageId: string;
    initialActivePage: CodeProjectPage | undefined;
    rootPath: string | null;
    agentEngine: AgentEngineMode;
    agentEngineRef: React.MutableRefObject<AgentEngineMode>;
    providerSettings: ProviderSettingsConfig;
    setProviderSettings: React.Dispatch<React.SetStateAction<ProviderSettingsConfig>>;
    providerSettingsRef: React.MutableRefObject<ProviderSettingsConfig>;
    isActiveRef: React.MutableRefObject<boolean>;
    terminalHeight: number;
    sidebarWidth: number;
    agentWidth: number;
}

export function useChatSessionAndModelController({
    projectPages,
    setProjectPages,
    activeProjectPageId,
    initialActivePage,
    rootPath,
    agentEngine,
    agentEngineRef,
    providerSettings,
    setProviderSettings,
    providerSettingsRef,
    isActiveRef,
    terminalHeight,
    sidebarWidth,
    agentWidth,
}: ChatSessionAndModelControllerDeps) {
    const autoOnlyModel: ModelOption = AVAILABLE_MODELS.find((m) => m.id === 'auto') || {
        id: 'auto',
        name: 'Auto (Smart Route)',
        tag: 'local',
        provider: 'auto',
        capacity: 'Best working model',
    };

    const [selectedLlmModel, setSelectedLlmModel] = useState<string>(() => {
        const saved = localStorage.getItem('codeAgent_llm_model');
        return saved && saved.trim() ? saved : 'auto';
    });
    const selectedLlmModelRef = useRef<string>(selectedLlmModel);
    const handleSelectModel = useCallback((m: string) => {
        selectedLlmModelRef.current = m;
        setSelectedLlmModel(m);
    }, []);

    const [discoveredModels, setDiscoveredModels] = useState<ModelOption[]>([autoOnlyModel]);
    const [modelsLoading, setModelsLoading] = useState<boolean>(false);

    const refreshCodingModels = useCallback(async (settingsOverride?: ProviderSettingsConfig): Promise<boolean> => {
        const cfg = settingsOverride || providerSettingsRef.current;
        setModelsLoading(true);
        try {
            const ocBridge = window.electronAPI?.opencode || window.api?.opencode;
            const [pyRes, ocRes] = await Promise.allSettled([
                fetch(backendUrl('/api/coding/models')).then(async (r) => (r.ok ? await r.json() : null)),
                ocBridge?.models ? ocBridge.models(cfg) : Promise.resolve(null),
            ]);

            const pyData = pyRes.status === 'fulfilled' ? pyRes.value : null;
            const ocData = ocRes.status === 'fulfilled' ? ocRes.value : null;
            const hasPyModels = Boolean(pyData && Array.isArray(pyData.models));
            const hasOcModels = Boolean(ocData && ocData.ok && Array.isArray(ocData.models));

            const byId = new Map<string, ModelOption>();
            byId.set('auto', autoOnlyModel);
            const knownMeta = new Map(AVAILABLE_MODELS.map((m) => [m.id, m]));

            const blockedPyIds = new Set<string>();
            if (hasPyModels) {
                for (const m of pyData.models) {
                    if (!m?.id) continue;
                    if (m.installed === false || m.available === false || m.retired || m.visionOnly) {
                        blockedPyIds.add(String(m.id));
                        continue;
                    }
                    const existing = knownMeta.get(m.id);
                    byId.set(m.id, {
                        id: m.id,
                        name: existing?.name || m.name || m.id,
                        tag: m.tag === 'cloud' ? 'cloud' : 'local',
                        provider: m.provider || existing?.provider,
                        vision: typeof m.vision === 'boolean' ? m.vision : existing?.vision,
                        tools: typeof m.tools === 'boolean' ? m.tools : existing?.tools,
                        thinking: typeof m.thinking === 'boolean' ? m.thinking : existing?.thinking,
                        params: m.params || existing?.params,
                        sizeGb: typeof m.sizeGb === 'number' ? m.sizeGb : existing?.sizeGb,
                        installed: true,
                        available: true,
                        heavy: Boolean(m.heavy),
                        visionOnly: Boolean(m.visionOnly),
                        capacity: m.capacity || existing?.capacity,
                    });
                }
            }

            if (hasOcModels) {
                for (const om of ocData!.models) {
                    if (!om?.id) continue;
                    const bareId = om.id.startsWith('ollama:') ? om.id.slice('ollama:'.length) : om.id;
                    if (om.provider === 'ollama' && (byId.has(bareId) || blockedPyIds.has(bareId))) {
                        continue;
                    }
                    if (om.provider === 'local_custom') {
                        const bareCustom = om.id.replace(/^(local_custom|lm_studio)[/:]/i, '');
                        if (byId.has(`lm_studio:${bareCustom}`)) {
                            continue;
                        }
                    }
                    const isCloudOllama = /(:cloud|-cloud)$/i.test(bareId);
                    if (!byId.has(om.id)) {
                        const effectiveTag = isCloudOllama || om.tag === 'cloud' ? 'cloud' : 'local';
                        const lowId = om.id.toLowerCase();
                        const paramMatch = lowId.match(/(\d+(?:\.\d+)?b)(?=$|[^a-z0-9])/i);
                        byId.set(om.id, {
                            id: om.id,
                            name: (om.name || om.id).replace(/\s*\([^)]+\)\s*$/, ''),
                            tag: effectiveTag,
                            provider: om.provider,
                            params: paramMatch ? paramMatch[1].toUpperCase() : undefined,
                            thinking: /(r1|reasoner|o1|o3|o4|sonnet-4|opus-4|gemini-2\.5|qwen3|gpt-oss|kimi-k2|glm-5|minimax-m2)/i.test(lowId),
                            vision: /(gpt-4o|gpt-4\.1|claude|gemini|vl|llava|kimi-k2)/i.test(lowId),
                            tools: true,
                            installed: true,
                            available: true,
                            capacity: om.provider === 'local_custom' ? 'Local Server' : effectiveTag === 'cloud' ? 'Cloud API' : 'Local',
                        });
                    }
                }
            }

            if (!hasPyModels && !hasOcModels) {
                return false;
            }

            setDiscoveredModels(Array.from(byId.values()));
            setSelectedLlmModel((prev) => {
                if (!prev || prev === 'auto') {
                    selectedLlmModelRef.current = 'auto';
                    return 'auto';
                }
                if (byId.has(prev)) {
                    selectedLlmModelRef.current = prev;
                    return prev;
                }
                const wasPreset = AVAILABLE_MODELS.some((m) => m.id === prev);
                const resolved = wasPreset ? 'auto' : prev;
                selectedLlmModelRef.current = resolved;
                return resolved;
            });
            return true;
        } catch {
            return false;
        } finally {
            setModelsLoading(false);
        }
    }, [providerSettingsRef]);

    useEffect(() => {
        let cancelled = false;
        let timer: ReturnType<typeof setTimeout> | null = null;
        let attempt = 0;

        const pollUntilReady = async () => {
            if (cancelled) return;
            const ok = await refreshCodingModels();
            if (!ok && !cancelled && attempt < 6) {
                const delayMs = Math.min(8000, 1500 * Math.pow(1.5, attempt));
                attempt += 1;
                timer = setTimeout(pollUntilReady, delayMs);
            }
        };
        void pollUntilReady();

        const handleFocus = () => {
            if (!isActiveRef.current) return;
            void refreshCodingModels();
        };
        window.addEventListener('focus', handleFocus);
        return () => {
            cancelled = true;
            if (timer) clearTimeout(timer);
            window.removeEventListener('focus', handleFocus);
        };
    }, [refreshCodingModels, isActiveRef]);

    useEffect(() => {
        safeSet('obsidian_terminal_height', String(terminalHeight));
        safeSet('neural_code_terminal_height', String(terminalHeight));
    }, [terminalHeight]);

    useEffect(() => {
        selectedLlmModelRef.current = selectedLlmModel;
        safeSet('codeAgent_llm_model', selectedLlmModel);
    }, [selectedLlmModel]);

    useEffect(() => {
        agentEngineRef.current = agentEngine;
        safeSet('codeAgent_engine', agentEngine);
    }, [agentEngine, agentEngineRef]);

    useEffect(() => {
        providerSettingsRef.current = providerSettings;
        const secBridge = (window.electronAPI || window.api)?.security;
        const toStore: ProviderSettingsConfig = secBridge?.setSecret
            ? {
                  ...providerSettings,
                  anthropicKey: '',
                  openaiKey: '',
                  geminiKey: '',
                  openrouterKey: '',
                  deepseekKey: '',
                  groqKey: '',
                  huggingfaceKey: '',
                  customServerKey: '',
                  customProviders: (providerSettings.customProviders || []).map((cp) => ({
                      ...cp,
                      apiKey: '',
                  })),
              }
            : providerSettings;
        safeSet('codeAgent_provider_settings', JSON.stringify(toStore));
        const ocBridge = window.electronAPI?.opencode || window.api?.opencode;
        if (ocBridge?.setConfig) {
            void ocBridge.setConfig(providerSettings);
        }
        const timer = setTimeout(() => {
            void refreshCodingModels(providerSettings);
        }, 300);
        return () => clearTimeout(timer);
    }, [providerSettings, providerSettingsRef, refreshCodingModels]);

    useEffect(() => {
        let cancelled = false;
        void fetchUnifiedLlmSettings().then((unified) => {
            if (cancelled) return;
            const converted = { ...DEFAULT_PROVIDER_SETTINGS, ...toOpencodeProviderSettings(unified) };
            setProviderSettings((prev) =>
                JSON.stringify(prev) === JSON.stringify(converted) ? prev : converted
            );
        });
        const onUpdated = (ev: Event) => {
            const detail = (ev as CustomEvent<{ unified?: UnifiedLlmSettings; opencode?: ProviderSettingsConfig }>)?.detail;
            const nextCfg = detail?.opencode || (detail?.unified ? toOpencodeProviderSettings(detail.unified) : null);
            if (!nextCfg) return;
            const merged = { ...DEFAULT_PROVIDER_SETTINGS, ...nextCfg };
            setProviderSettings((prev) =>
                JSON.stringify(prev) === JSON.stringify(merged) ? prev : merged
            );
            void refreshCodingModels(merged);
        };
        window.addEventListener(LLM_SETTINGS_UPDATED_EVENT, onUpdated);
        return () => {
            cancelled = true;
            window.removeEventListener(LLM_SETTINGS_UPDATED_EVENT, onUpdated);
        };
    }, [setProviderSettings, refreshCodingModels]);

    useEffect(() => {
        safeSet('obsidian_sidebar_width', String(sidebarWidth));
        safeSet('neural_code_sidebar_width', String(sidebarWidth));
    }, [sidebarWidth]);

    useEffect(() => {
        safeSet('obsidian_agent_width', String(agentWidth));
        safeSet('neural_code_agent_width', String(agentWidth));
    }, [agentWidth]);

    const [chatSessions, setChatSessions] = useState<AgentChatSession[]>(() => {
        const pageId = initialActivePage?.id || activeProjectPageId || 'proj-1';
        const sessionData = loadProjectChatSessions(pageId);
        return sessionData.sessions;
    });
    const chatSessionsRef = useRef<AgentChatSession[]>(chatSessions);
    chatSessionsRef.current = chatSessions;

    const [activeSessionId, setActiveSessionId] = useState<string>(() => {
        const pageId = initialActivePage?.id || activeProjectPageId || 'proj-1';
        const sessionData = loadProjectChatSessions(pageId);
        return sessionData.activeSessionId;
    });

    const [timeline, setTimeline] = useState<TimelineEntry[]>(() => {
        const pageId = initialActivePage?.id || activeProjectPageId || 'proj-1';
        const sessionData = loadProjectChatSessions(pageId);
        const curr = sessionData.sessions.find((s) => s.id === sessionData.activeSessionId) || sessionData.sessions[0];
        return curr?.timeline && curr.timeline.length > 0
            ? curr.timeline
            : [
                  {
                      id: 'init',
                      role: 'assistant',
                      timestamp: Date.now(),
                      content: 'Shilpi initialized. Ready to plan, refactor, and build in your workspace.',
                  },
              ];
    });

    useEffect(() => {
        if (!activeSessionId) return;
        const currentPage = projectPages.find((p) => p.id === activeProjectPageId) || initialActivePage;
        const currentPath = rootPath !== null ? rootPath : currentPage?.path;
        const currentName = currentPage?.name;
        const currentPageId = activeProjectPageId || initialActivePage?.id;

        setChatSessions((prev) => {
            const next = prev.map((s) => {
                if (s.id === activeSessionId) {
                    let title = s.title;
                    if (s.title.startsWith('Chat ') || s.title === 'New Chat') {
                        const firstUser = timeline.find((t) => t.role === 'user');
                        if (firstUser?.content) {
                            title = firstUser.content.slice(0, 24).trim();
                            if (firstUser.content.length > 24) title += '...';
                        }
                    }
                    return {
                        ...s,
                        title,
                        updatedAt: Date.now(),
                        timeline,
                    };
                }
                return s;
            });
            chatSessionsRef.current = next;
            return next;
        });

        if (currentPageId) {
            setProjectPages((prev) =>
                prev.map((p) => {
                    if (p.id === currentPageId) {
                        const updatedSessions = (p.chatSessions || [createDefaultSession('Chat 1')]).map((s) =>
                            s.id === activeSessionId ? { ...s, timeline, updatedAt: Date.now() } : s
                        );
                        return {
                            ...p,
                            chatSessions: updatedSessions,
                            activeSessionId,
                        };
                    }
                    return p;
                })
            );
        }

        const persistTimer = window.setTimeout(() => {
            if (currentPageId) {
                saveProjectChatSessions(currentPageId, chatSessionsRef.current, activeSessionId, currentPath, currentName);
            }
        }, 450);
        return () => window.clearTimeout(persistTimer);
    }, [timeline, activeSessionId, activeProjectPageId, rootPath, projectPages, initialActivePage, setProjectPages]);

    useEffect(() => {
        const handleBeforeUnload = () => {
            if (activeProjectPageId) {
                const currentSessions = chatSessions.map((s) =>
                    s.id === activeSessionId ? { ...s, timeline, updatedAt: Date.now() } : s
                );
                const activePageObj = projectPages.find((p) => p.id === activeProjectPageId);
                saveProjectChatSessions(
                    activeProjectPageId,
                    currentSessions,
                    activeSessionId,
                    rootPath !== null ? rootPath : activePageObj?.path,
                    activePageObj?.name
                );
            }
        };

        window.addEventListener('beforeunload', handleBeforeUnload);
        return () => {
            window.removeEventListener('beforeunload', handleBeforeUnload);
            handleBeforeUnload();
        };
    }, [activeProjectPageId, chatSessions, activeSessionId, timeline, rootPath, projectPages]);

    const handleNewChat = useCallback(() => {
        const newSession = createDefaultSession(`Chat ${chatSessions.length + 1}`, selectedLlmModel);
        setChatSessions((prev) => {
            const next = [...prev, newSession];
            const pageId = activeProjectPageId || initialActivePage?.id;
            if (pageId) {
                saveProjectChatSessions(pageId, next, newSession.id);
            }
            return next;
        });
        setActiveSessionId(newSession.id);
        setTimeline(newSession.timeline);
    }, [chatSessions.length, selectedLlmModel, activeProjectPageId, initialActivePage?.id]);

    const handleSelectSession = useCallback(
        (sessionId: string) => {
            if (sessionId === activeSessionId) return;
            const target = chatSessions.find((s) => s.id === sessionId);
            if (!target) return;
            setChatSessions((prev) => {
                const updated = prev.map((s) =>
                    s.id === activeSessionId ? { ...s, timeline, updatedAt: Date.now() } : s
                );
                const pageId = activeProjectPageId || initialActivePage?.id;
                if (pageId) {
                    saveProjectChatSessions(pageId, updated, sessionId);
                }
                return updated;
            });
            setActiveSessionId(sessionId);
            setTimeline(target.timeline || []);
        },
        [activeSessionId, chatSessions, timeline, activeProjectPageId, initialActivePage?.id]
    );

    const handleDeleteSession = useCallback(
        (sessionId: string) => {
            if (chatSessions.length <= 1) return;
            const remaining = chatSessions.filter((s) => s.id !== sessionId);
            let nextActiveId = activeSessionId;
            if (sessionId === activeSessionId) {
                nextActiveId = remaining[0].id;
                const nextActive = remaining[0];
                setTimeline(nextActive.timeline || []);
            }
            setChatSessions(remaining);
            setActiveSessionId(nextActiveId);
            const pageId = activeProjectPageId || initialActivePage?.id;
            if (pageId) {
                saveProjectChatSessions(pageId, remaining, nextActiveId);
            }
        },
        [chatSessions, activeSessionId, activeProjectPageId, initialActivePage?.id]
    );

    const handleRenameSession = useCallback(
        (sessionId: string, newTitle: string) => {
            if (!newTitle.trim()) return;
            setChatSessions((prev) => {
                const next = prev.map((s) => (s.id === sessionId ? { ...s, title: newTitle.trim() } : s));
                const pageId = activeProjectPageId || initialActivePage?.id;
                if (pageId) {
                    saveProjectChatSessions(pageId, next, activeSessionId);
                }
                return next;
            });
        },
        [activeProjectPageId, initialActivePage?.id, activeSessionId]
    );

    const handleForkSession = useCallback(
        (sessionId: string) => {
            const source = chatSessions.find((s) => s.id === sessionId);
            if (!source) return;
            const snapshotSource = sessionId === activeSessionId ? { ...source, timeline } : source;
            const forked = forkChatSession(snapshotSource, chatSessions.length);
            setChatSessions((prev) => {
                const updatedCurrent = prev.map((s) =>
                    s.id === activeSessionId ? { ...s, timeline, updatedAt: Date.now() } : s
                );
                const next = [...updatedCurrent, forked];
                const pageId = activeProjectPageId || initialActivePage?.id;
                if (pageId) {
                    saveProjectChatSessions(pageId, next, forked.id);
                }
                return next;
            });
            setActiveSessionId(forked.id);
            setTimeline(forked.timeline);
        },
        [chatSessions, activeSessionId, timeline, activeProjectPageId, initialActivePage?.id]
    );

    return {
        selectedLlmModel,
        selectedLlmModelRef,
        handleSelectModel,
        discoveredModels,
        modelsLoading,
        refreshCodingModels,
        chatSessions,
        setChatSessions,
        chatSessionsRef,
        activeSessionId,
        setActiveSessionId,
        timeline,
        setTimeline,
        handleNewChat,
        handleSelectSession,
        handleDeleteSession,
        handleRenameSession,
        handleForkSession,
    };
}
