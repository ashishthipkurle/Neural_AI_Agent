import React from 'react';
import type { ThemeMode } from '../../theme/tokens';
import type { AgentEngineMode, ProviderSettingsConfig } from './codeAgentTypes';
import { DEFAULT_PROVIDER_SETTINGS } from './codeAgentTypes';
import { UnifiedSettingsModal, type SettingsTabId } from '../Settings/UnifiedSettingsModal';
import { toOpencodeProviderSettings } from '../../lib/llmSettings';

interface SettingsModalProps {
    open: boolean;
    onClose: () => void;
    initialTab?: SettingsTabId;
    workspaceRoot?: string | null;
    themeMode: ThemeMode;
    onSelectTheme: (mode: ThemeMode) => void;
    fontSize: number;
    onChangeFontSize: (size: number) => void;
    tabSize: number;
    onChangeTabSize: (size: number) => void;
    minimap: boolean;
    onToggleMinimap: () => void;
    askBeforeEditing: boolean;
    onToggleAskBeforeEditing: () => void;
    agentEngine?: AgentEngineMode;
    onChangeAgentEngine?: (engine: AgentEngineMode) => void;
    providerSettings?: ProviderSettingsConfig;
    onChangeProviderSettings?: (next: ProviderSettingsConfig) => void;
    onProtocolsOrContextChanged?: () => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
    open,
    onClose,
    initialTab = 'routing',
    workspaceRoot,
    themeMode,
    onSelectTheme,
    fontSize,
    onChangeFontSize,
    tabSize,
    onChangeTabSize,
    minimap,
    onToggleMinimap,
    askBeforeEditing,
    onToggleAskBeforeEditing,
    agentEngine = 'auto',
    onChangeAgentEngine,
    onChangeProviderSettings,
    onProtocolsOrContextChanged,
}) => {
    return (
        <UnifiedSettingsModal
            open={open}
            onClose={onClose}
            initialTab={initialTab}
            workspaceRoot={workspaceRoot}
            darkMode={themeMode === 'dark'}
            workspaceProps={{
                themeMode,
                onSelectTheme,
                fontSize,
                onChangeFontSize,
                tabSize,
                onChangeTabSize,
                minimap,
                onToggleMinimap,
                askBeforeEditing,
                onToggleAskBeforeEditing,
                agentEngine,
                onChangeAgentEngine,
            }}
            onSaved={(unified) => {
                if (onChangeProviderSettings) {
                    onChangeProviderSettings({
                        ...DEFAULT_PROVIDER_SETTINGS,
                        ...toOpencodeProviderSettings(unified),
                    });
                }
            }}
            onProtocolsOrContextChanged={onProtocolsOrContextChanged}
        />
    );
};
