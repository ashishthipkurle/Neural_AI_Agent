import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  Cloud,
  Cpu,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import {
  AVAILABLE_MODELS,
  formatModelRowBracketSpecs,
  groupModelsByProvider,
  type ModelFolderGroup,
  type ModelOption,
  resolveModelProviderFolder,
} from '../../CodeEditor/codeAgentTypes';
import { ModelCompanyIcon, resolveLlmCompany } from '../../CodeEditor/ModelCompanyIcon';
import { LLM_SETTINGS_UPDATED_EVENT } from '../../../lib/llmSettings';
import { useTradingStore } from '../../../store/tradingStore';

interface TradingModelPickerProps {
  value: string;
  onChange: (modelId: string) => void;
  placement?: 'up' | 'down';
  align?: 'left' | 'right';
  variant?: 'pill' | 'chip' | 'bar';
  disabled?: boolean;
  requireTools?: boolean;
}

export default function TradingModelPicker({
  value,
  onChange,
  placement = 'up',
  align = 'left',
  variant = 'pill',
  disabled = false,
  requireTools = false,
}: TradingModelPickerProps) {
  const { availableModels, modelsLoading, fetchAvailableModels } = useTradingStore();

  const [open, setOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [filterTab, setFilterTab] = useState<'all' | 'cloud' | 'local'>('all');
  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({});
  const [customMode, setCustomMode] = useState(false);
  const [customInput, setCustomInput] = useState('');

  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (availableModels.length <= 1) {
      void fetchAvailableModels();
    }
    const onSettingsUpdated = () => {
      void fetchAvailableModels();
    };
    window.addEventListener(LLM_SETTINGS_UPDATED_EVENT, onSettingsUpdated);
    return () => window.removeEventListener(LLM_SETTINGS_UPDATED_EVENT, onSettingsUpdated);
  }, [availableModels.length, fetchAvailableModels]);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
        setSearchQuery('');
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [open]);

  const autoOption: ModelOption = useMemo(
    () =>
      availableModels.find((m) => m.id === 'auto') ||
      AVAILABLE_MODELS.find((m) => m.id === 'auto') || {
        id: 'auto',
        name: 'Auto (Trading Role)',
        tag: 'local',
        provider: 'auto',
        capacity: 'Uses Trading role',
      },
    [availableModels]
  );

  const usableModels = useMemo(
    () =>
      availableModels.filter(
        (m) => m.id !== 'auto' && m.available !== false && !m.retired && !m.visionOnly
      ),
    [availableModels]
  );

  const cloudModels = useMemo(
    () => usableModels.filter((m) => m.tag === 'cloud' || m.tag === 'cloud free'),
    [usableModels]
  );
  const localModels = useMemo(
    () =>
      usableModels
        .filter((m) => m.tag !== 'cloud' && m.tag !== 'cloud free')
        .sort((a, b) => Number(Boolean(a.heavy)) - Number(Boolean(b.heavy))),
    [usableModels]
  );

  const activeModel: ModelOption = useMemo(() => {
    if (!value || value === 'auto') return autoOption;
    return (
      availableModels.find((m) => m.id === value) || {
        id: value,
        name: value,
        tag: /(:cloud|-cloud)$/i.test(value) ? 'cloud' : 'local',
        capacity: 'Custom',
      }
    );
  }, [value, availableModels, autoOption]);

  const formatMeta = (m: ModelOption) => {
    const folder = resolveModelProviderFolder(m);
    if (m.id === 'auto') {
      return {
        displayName: 'Auto',
        bracketSpecs: 'Trading Role · Default',
        rowBracketSpecs: 'Trading Role · Default',
        isCloud: false,
        isAuto: true,
        thinking: false,
        vision: false,
        tools: false,
        folder,
      };
    }
    const isCloud = m.tag === 'cloud' || m.tag === 'cloud free';
    const rawId = m.id || '';
    const idParamMatch = rawId.match(/(\d+(?:\.\d+)?[bm])(?=$|[^a-z0-9])/i);
    const capParamMatch = (m.capacity || '').match(/(\d+(?:\.\d+)?[bm])/i);
    const param =
      m.params ||
      (idParamMatch ? idParamMatch[1].toUpperCase() : undefined) ||
      (capParamMatch ? capParamMatch[1].toUpperCase() : undefined);

    let cleanName = (m.name || m.id || '')
      .replace(/\s*\(Ollama\)\s*/i, '')
      .replace(/\s*\([^)]+\)\s*$/, '')
      .replace(/\s+Cloud$/i, '')
      .trim();
    if (param) {
      const escaped = param.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      cleanName = cleanName.replace(new RegExp(`\\s+${escaped}$`, 'i'), '').trim() || cleanName;
    }

    const thinking =
      typeof m.thinking === 'boolean'
        ? m.thinking
        : /(r1|reasoner|o1|o3|o4|sonnet-4|opus-4|gemini-2\.5|gemini-3|qwen3|gpt-oss|kimi-k2|glm-5|minimax-m2)/i.test(rawId);
    const vision =
      typeof m.vision === 'boolean'
        ? m.vision
        : /(gpt-4o|gpt-4\.1|claude|gemini|-vl|llava|kimi-k2)/i.test(rawId);
    const tools = Boolean(m.tools);

    const specsList: string[] = [];
    if (param) specsList.push(param);
    if (thinking) specsList.push('Thinking');
    if (tools) specsList.push('Tools');
    if (!isCloud && typeof m.sizeGb === 'number' && m.sizeGb > 0) {
      specsList.push(`${m.sizeGb.toFixed(1)}GB`);
    }

    const rowBracketSpecs = formatModelRowBracketSpecs({
      param,
      isCloud,
      sizeGb: m.sizeGb,
      rawId,
      capacity: m.capacity,
      hasCapabilityPills: Boolean(thinking || vision || tools || m.heavy),
    });

    return {
      displayName: cleanName || rawId,
      bracketSpecs: specsList.slice(0, 2).join(' · '),
      rowBracketSpecs,
      isCloud,
      isAuto: false,
      thinking,
      vision,
      tools,
      folder,
    };
  };

  const activeMeta = formatMeta(activeModel);
  const activeTagLabel = activeMeta.isAuto
    ? 'Trading Role'
    : [activeMeta.isCloud ? 'Cloud' : 'Local', activeMeta.bracketSpecs].filter(Boolean).join(' · ');

  const q = searchQuery.trim().toLowerCase();
  const matchesSearch = (m: ModelOption, meta: ReturnType<typeof formatMeta>) => {
    if (!q) return true;
    const company = resolveLlmCompany(m).name;
    const hay = `${m.name} ${m.id} ${company} ${meta.displayName} ${meta.rowBracketSpecs} ${meta.folder.label} ${m.capacity || ''} ${meta.isCloud ? 'cloud' : 'local'}`.toLowerCase();
    return hay.includes(q);
  };

  const matchAuto = filterTab === 'all' && (!q || 'auto smart route trading role'.includes(q));
  const filteredCloud =
    filterTab === 'local' ? [] : cloudModels.filter((m) => matchesSearch(m, formatMeta(m)));
  const filteredLocal =
    filterTab === 'cloud' ? [] : localModels.filter((m) => matchesSearch(m, formatMeta(m)));
  const cloudFolders = useMemo(() => groupModelsByProvider(filteredCloud), [filteredCloud]);
  const localFolders = useMemo(() => groupModelsByProvider(filteredLocal), [filteredLocal]);
  const recommendedFastModels = useMemo(() => {
    if (filterTab === 'local' || q.length > 0) return [];
    const preferredOrder = [
      (m: ModelOption) => m.id === 'gemini-2.5-flash',
      (m: ModelOption) => m.id === 'groq:llama-3.3-70b-versatile',
      (m: ModelOption) => m.id === 'gemini-3-flash-preview' || m.id === 'gemini-2.5-pro',
    ];
    const picks: ModelOption[] = [];
    for (const matcher of preferredOrder) {
      const found = cloudModels.find((m) => matcher(m) && (!requireTools || m.tools !== false));
      if (found && !picks.some((p) => p.id === found.id)) {
        picks.push(found);
      }
    }
    return picks;
  }, [cloudModels, filterTab, q, requireTools]);

  const selectAndClose = (modelId: string) => {
    onChange(modelId);
    setOpen(false);
    setSearchQuery('');
  };

  const renderModelRow = (m: ModelOption) => {
    const meta = formatMeta(m);
    const isSelected = value === m.id;
    const providerLabels: Record<string, string> = {
      anthropic: 'Anthropic API',
      openai: 'OpenAI API',
      gemini: 'Google AI',
      google: 'Google AI',
      huggingface_api: 'Hugging Face API',
      huggingface_local: 'HF Local',
      openrouter: 'OpenRouter',
      deepseek: 'DeepSeek API',
      groq: 'Groq API',
      lm_studio: 'Local Server',
      local_custom: 'Local Server',
      llamacpp_local: 'Local GGUF',
    };
    const providerShort =
      (m.provider === 'ollama' ? (meta.isCloud ? 'Ollama Cloud' : 'Ollama') : undefined) ||
      (m.provider && providerLabels[m.provider]) ||
      m.provider ||
      (meta.isCloud ? 'Cloud' : 'Local');

    return (
      <button
        key={m.id}
        type="button"
        onClick={() => selectAndClose(m.id)}
        className={`w-full flex items-center gap-2 px-2 py-1.5 rounded-xl text-left transition-all ${
          isSelected
            ? 'bg-[#5b46e8]/10 ring-1 ring-[#5b46e8]/25'
            : 'hover:bg-black/[0.04]'
        }`}
      >
        <ModelCompanyIcon
          model={m}
          size={13}
          withBadge
          statusDot={meta.isCloud ? 'cloud' : m.heavy ? 'heavy' : 'local'}
        />
        <div className="flex-1 min-w-0">
          <div className="flex items-baseline gap-1 min-w-0">
            <span className="text-[11px] font-semibold text-[#16151f] truncate shrink-0">
              {meta.displayName}
            </span>
            {meta.rowBracketSpecs && (
              <span className="text-[9.5px] font-mono text-[#6d6b80] truncate">
                ({meta.rowBracketSpecs})
              </span>
            )}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-1">
            <span
              className={`inline-flex items-center gap-0.5 px-1.5 py-[1px] rounded text-[9px] font-medium ${
                meta.isCloud
                  ? 'bg-sky-500/12 text-sky-700'
                  : m.heavy
                  ? 'bg-amber-500/14 text-amber-700'
                  : 'bg-emerald-500/12 text-emerald-700'
              }`}
            >
              {meta.isCloud ? <Cloud size={8} /> : <Cpu size={8} />}
              <span>{m.heavy ? 'Heavy · Low RAM' : providerShort}</span>
            </span>
            {meta.thinking && (
              <span className="inline-flex items-center gap-0.5 px-1.5 py-[1px] rounded bg-violet-500/12 text-violet-700 text-[9px] font-medium">
                <Brain size={8} />
                <span>Thinking</span>
              </span>
            )}
            {meta.vision && (
              <span className="px-1.5 py-[1px] rounded bg-fuchsia-500/12 text-fuchsia-700 text-[9px] font-medium">
                Vision
              </span>
            )}
            {meta.tools ? (
              <span className="px-1.5 py-[1px] rounded bg-indigo-500/10 text-indigo-700 text-[9px] font-medium">
                Tools
              </span>
            ) : requireTools && !meta.isCloud ? (
              <span className="px-1.5 py-[1px] rounded bg-rose-500/10 text-rose-700 text-[9px] font-medium">
                No Tools
              </span>
            ) : null}
          </div>
        </div>
        {isSelected && <Check size={12} className="text-[#5b46e8] shrink-0" />}
      </button>
    );
  };

  const renderFolderGroup = (folder: ModelFolderGroup) => {
    const hasSelected = folder.models.some((m) => m.id === value);
    const isExpanded =
      q.length > 0
        ? true
        : Object.prototype.hasOwnProperty.call(expandedFolders, folder.key)
        ? Boolean(expandedFolders[folder.key])
        : hasSelected || (!folder.isCloud && localFolders.length === 1 && folder.models.length <= 5);

    return (
      <div key={folder.key} className="flex flex-col gap-0.5">
        <button
          type="button"
          onClick={() =>
            setExpandedFolders((prev) => ({ ...prev, [folder.key]: !isExpanded }))
          }
          className={`w-full flex items-center gap-1.5 px-2 py-1.5 rounded-xl text-left transition-colors ${
            hasSelected && !isExpanded ? 'bg-[#5b46e8]/[0.07]' : 'hover:bg-black/[0.04]'
          }`}
        >
          {isExpanded ? (
            <ChevronDown size={11} className="text-[#6d6b80] shrink-0" />
          ) : (
            <ChevronRight size={11} className="text-[#6d6b80] shrink-0" />
          )}
          <ModelCompanyIcon providerKey={folder.key} label={folder.label} size={13} withBadge />
          <span className="text-[11px] font-semibold text-[#16151f] truncate flex-1">
            {folder.label}
          </span>
          {hasSelected && (
            <span className="w-1.5 h-1.5 rounded-full bg-[#5b46e8] shrink-0" title="Active model" />
          )}
          <span className="px-1.5 py-[1px] rounded bg-black/[0.05] text-[9.5px] font-mono text-[#6d6b80] shrink-0">
            {folder.models.length}
          </span>
        </button>
        {isExpanded && (
          <div className="pl-2 ml-2 border-l border-black/[0.07] flex flex-col gap-0.5 mb-0.5">
            {folder.models.map(renderModelRow)}
          </div>
        )}
      </div>
    );
  };

  if (customMode) {
    return (
      <div className="flex items-center gap-1 flex-1 min-w-0">
        <input
          value={customInput}
          onChange={(e) => setCustomInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && customInput.trim()) {
              onChange(customInput.trim());
              setCustomMode(false);
            } else if (e.key === 'Escape') {
              setCustomMode(false);
            }
          }}
          placeholder="groq:llama-3.3-70b-versatile"
          autoFocus
          className="flex-1 min-w-0 text-[10.5px] font-mono px-2 py-0.5 rounded-lg bg-white border border-[#5b46e8]/40 text-[#16151f] focus:outline-none"
        />
        <button
          type="button"
          onClick={() => {
            if (customInput.trim()) onChange(customInput.trim());
            setCustomMode(false);
          }}
          className="px-1.5 py-0.5 rounded-md bg-[#5b46e8] text-white text-[10px] font-medium shrink-0"
        >
          Use
        </button>
        <button
          type="button"
          onClick={() => setCustomMode(false)}
          className="p-0.5 text-[#6d6b80] hover:text-[#16151f] shrink-0"
        >
          <X size={11} />
        </button>
      </div>
    );
  }

  const isBar = variant === 'bar';

  const pillTagLabel = activeMeta.isAuto
    ? 'Trading Role'
    : activeMeta.isCloud
    ? 'Cloud'
    : 'Local';

  return (
    <div ref={rootRef} className={`relative ${isBar ? 'w-full min-w-0' : 'max-w-full min-w-0'}`}>
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          setOpen((p) => !p);
          setSearchQuery('');
          setTimeout(() => searchRef.current?.focus(), 50);
        }}
        title={`${activeMeta.displayName} (${activeTagLabel})`}
        className={
          isBar
            ? 'w-full min-w-0 flex items-center justify-between gap-1.5 py-1 pl-2 pr-6 rounded-lg bg-slate-100/80 hover:bg-slate-100 border border-slate-200/80 text-[10.5px] text-[#262535] transition-colors disabled:opacity-50 relative'
            : variant === 'chip'
            ? 'flex items-center gap-1 max-w-[130px] py-0.5 pl-1.5 pr-4 rounded-full bg-slate-100/80 hover:bg-slate-200/70 border border-slate-200/80 text-[10px] text-[#262535] transition-colors truncate disabled:opacity-50 relative'
            : 'flex items-center gap-1.5 max-w-full py-1 pl-2 pr-5 rounded-lg bg-black/[0.035] hover:bg-black/[0.06] border border-transparent hover:border-black/[0.08] text-[10.5px] text-[#262535] transition-colors disabled:opacity-50 relative'
        }
      >
        <span className="flex items-center gap-1.5 min-w-0">
          <ModelCompanyIcon model={activeModel} size={variant === 'chip' ? 11 : 12} />
          <span className="font-semibold text-[#16151f] truncate max-w-[145px]">{activeMeta.displayName}</span>
        </span>
        {(variant === 'pill' || isBar) && (
          <span className="text-[9.5px] font-mono text-[#6d6b80] truncate shrink-0">
            {isBar ? activeTagLabel : `(${pillTagLabel})`}
          </span>
        )}
        <ChevronDown
          size={10}
          className="text-[#6d6b80] pointer-events-none shrink-0 absolute right-1.5 top-1/2 -translate-y-1/2"
        />
      </button>

      {open && (
        <div
          className={`absolute ${
            placement === 'up' ? 'bottom-[calc(100%+8px)]' : 'top-[calc(100%+6px)]'
          } ${
            isBar
              ? 'left-0 right-0 w-full'
              : `${align === 'right' ? 'right-0' : 'left-0'} w-[272px] max-w-[calc(100vw-32px)]`
          } max-h-[290px] flex flex-col rounded-2xl border border-slate-200 bg-white shadow-[0_14px_38px_-8px_rgba(22,21,40,0.22)] z-50 overflow-hidden`}
        >
          {/* Search + Cloud/Local Tabs */}
          <div className="p-2 pb-1.5 border-b border-black/[0.06] flex flex-col gap-1.5">
            <div className="flex items-center gap-1.5 px-2 py-1 rounded-xl bg-black/[0.04] border border-transparent focus-within:border-[#5b46e8]/45">
              <Search size={11} className="text-[#6d6b80] shrink-0" />
              <input
                ref={searchRef}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    setOpen(false);
                    setSearchQuery('');
                  }
                }}
                placeholder="Search cloud, local, Groq, Gemini..."
                className="flex-1 min-w-0 text-[11px] bg-transparent text-[#16151f] placeholder:text-[#8a879c] focus:outline-none"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="text-[#6d6b80] hover:text-[#16151f]"
                >
                  <X size={10} />
                </button>
              )}
            </div>

            <div className="grid grid-cols-3 gap-1 p-0.5 rounded-xl bg-black/[0.04]">
              <button
                type="button"
                onClick={() => setFilterTab('all')}
                className={`py-1 px-1.5 rounded-lg text-[10px] font-medium transition-all ${
                  filterTab === 'all' ? 'bg-white text-[#16151f] shadow-xs' : 'text-[#6d6b80] hover:text-[#16151f]'
                }`}
              >
                All ({usableModels.length})
              </button>
              <button
                type="button"
                onClick={() => setFilterTab('cloud')}
                className={`py-1 px-1.5 rounded-lg text-[10px] font-medium flex items-center justify-center gap-1 transition-all ${
                  filterTab === 'cloud' ? 'bg-white text-sky-600 shadow-xs' : 'text-[#6d6b80] hover:text-sky-600'
                }`}
              >
                <Cloud size={10} />
                <span>Cloud ({cloudModels.length})</span>
              </button>
              <button
                type="button"
                onClick={() => setFilterTab('local')}
                className={`py-1 px-1.5 rounded-lg text-[10px] font-medium flex items-center justify-center gap-1 transition-all ${
                  filterTab === 'local' ? 'bg-white text-emerald-600 shadow-xs' : 'text-[#6d6b80] hover:text-emerald-600'
                }`}
              >
                <Cpu size={10} />
                <span>Local ({localModels.length})</span>
              </button>
            </div>
          </div>

          {/* Model Folders List */}
          <div className="flex-1 overflow-y-auto overscroll-contain custom-scrollbar p-1.5 flex flex-col gap-0.5">
            {matchAuto && (
              <button
                type="button"
                onClick={() => selectAndClose('auto')}
                className={`w-full flex items-center gap-2 px-2 py-1.5 rounded-xl text-left transition-all ${
                  value === 'auto'
                    ? 'bg-[#5b46e8]/10 ring-1 ring-[#5b46e8]/25'
                    : 'hover:bg-black/[0.04]'
                }`}
              >
                <span className="w-5 h-5 rounded-lg bg-[#5b46e8]/15 text-[#5b46e8] flex items-center justify-center shrink-0">
                  <Sparkles size={11} />
                </span>
                <div className="flex-1 min-w-0">
                  <div className="flex items-baseline gap-1">
                    <span className="text-[11px] font-semibold text-[#16151f]">Auto</span>
                    <span className="text-[9.5px] font-mono text-[#6d6b80]">(Trading Role)</span>
                  </div>
                  <div className="text-[9.5px] text-[#6d6b80] truncate">
                    Uses Trading role from LLM &amp; API Settings
                  </div>
                </div>
                {value === 'auto' && <Check size={12} className="text-[#5b46e8] shrink-0" />}
              </button>
            )}

            {recommendedFastModels.length > 0 && (
              <div className="mt-1 flex flex-col gap-0.5">
                <div className="px-2 pt-1 pb-0.5 flex items-center gap-1 text-[9px] font-semibold uppercase tracking-wider text-violet-600">
                  <Sparkles size={9.5} />
                  <span>Fast Recommended (15–45s)</span>
                </div>
                <div className="flex flex-col gap-0.5">
                  {recommendedFastModels.map(renderModelRow)}
                </div>
              </div>
            )}

            {cloudFolders.length > 0 && (
              <div className="mt-1 flex flex-col gap-0.5">
                <div className="px-2 pt-1 pb-0.5 flex items-center gap-1 text-[9px] font-semibold uppercase tracking-wider text-sky-600">
                  <Cloud size={9.5} />
                  <span>Cloud Models ({filteredCloud.length})</span>
                </div>
                {cloudFolders.map(renderFolderGroup)}
              </div>
            )}

            {localFolders.length > 0 && (
              <div className="mt-1 flex flex-col gap-0.5">
                <div className="px-2 pt-1 pb-0.5 flex items-center gap-1 text-[9px] font-semibold uppercase tracking-wider text-emerald-600">
                  <Cpu size={9.5} />
                  <span>Local Models ({filteredLocal.length})</span>
                </div>
                {localFolders.map(renderFolderGroup)}
              </div>
            )}

            {!matchAuto && cloudFolders.length === 0 && localFolders.length === 0 && (
              <div className="px-3 py-5 text-center text-[11px] text-[#8a879c]">
                No matching models found
              </div>
            )}
          </div>

          {/* Footer: Custom Model ID + Refresh */}
          <div className="px-2.5 py-1.5 border-t border-black/[0.06] bg-black/[0.015] flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                setCustomInput(value === 'auto' ? '' : value);
                setCustomMode(true);
              }}
              className="flex items-center gap-1 text-[10px] font-medium text-[#6d6b80] hover:text-[#5b46e8] transition-colors"
            >
              <Plus size={11} />
              <span>Custom model ID</span>
            </button>
            <button
              type="button"
              onClick={() => void fetchAvailableModels()}
              disabled={modelsLoading}
              className="flex items-center gap-1 text-[10px] font-medium text-[#6d6b80] hover:text-[#16151f] disabled:opacity-50"
            >
              <RefreshCw size={10} className={modelsLoading ? 'animate-spin' : ''} />
              <span>Refresh</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
