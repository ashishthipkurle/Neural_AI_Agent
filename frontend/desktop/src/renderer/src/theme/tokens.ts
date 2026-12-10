export type ThemeMode = 'light' | 'dark';

export interface ThemeTokens {
    name: 'Neural Light' | 'Neural Dark';
    appBg: string;
    appBgGradient: string;
    text: string;
    textMuted: string;
    textFaint: string;
    line: string;
    accent: string;
    accentDeep: string;
    ok: string;
    bad: string;
    warn: string;
    glassBg: string;
    glassBorder: string;
    glassShadow: string;
    glassBlur: string;
    codeSurface: string;
    activeTabBg: string;
    activeTabTopBar: string;
    activeRowBg: string;
    activeRowText: string;
    hoverBg: string;
}

export const NEURAL_LIGHT_TOKENS: ThemeTokens = {
    name: 'Neural Light',
    appBg: '#f5f6fb',
    appBgGradient: 'radial-gradient(110% 80% at 70% 0%, #ffffff, #eceef6 70%)',
    text: '#16151f',
    textMuted: '#6d6b80',
    textFaint: '#8a879c',
    line: 'rgba(22, 21, 40, 0.10)',
    accent: 'rgb(124, 92, 255)',
    accentDeep: 'rgb(88, 56, 214)',
    ok: '#0f9d74',
    bad: '#e5484d',
    warn: '#d97706',
    glassBg: 'rgba(255, 255, 255, 0.78)',
    glassBorder: 'rgba(22, 21, 40, 0.10)',
    glassShadow: '0 12px 36px -18px rgba(40, 36, 90, 0.22)',
    glassBlur: '18px',
    codeSurface: 'rgba(255, 255, 255, 0.55)',
    activeTabBg: 'rgba(255, 255, 255, 0.95)',
    activeTabTopBar: 'rgb(88, 56, 214)',
    activeRowBg: 'rgba(124, 92, 255, 0.14)',
    activeRowText: 'rgb(88, 56, 214)',
    hoverBg: 'rgba(22, 21, 40, 0.05)',
};

export const NEURAL_DARK_TOKENS: ThemeTokens = {
    name: 'Neural Dark',
    appBg: '#0c0b14',
    appBgGradient: 'radial-gradient(110% 80% at 70% 0%, #171526, #0c0b14 70%)',
    text: '#f3f2f8',
    textMuted: '#9a97b0',
    textFaint: '#6c6984',
    line: 'rgba(255, 255, 255, 0.10)',
    accent: 'rgb(142, 114, 255)',
    accentDeep: 'rgb(124, 92, 255)',
    ok: '#10b981',
    bad: '#f43f5e',
    warn: '#f59e0b',
    glassBg: 'rgba(20, 19, 32, 0.78)',
    glassBorder: 'rgba(255, 255, 255, 0.10)',
    glassShadow: '0 12px 36px -18px rgba(0, 0, 0, 0.55)',
    glassBlur: '18px',
    codeSurface: 'rgba(15, 14, 24, 0.55)',
    activeTabBg: 'rgba(28, 26, 44, 0.95)',
    activeTabTopBar: 'rgb(142, 114, 255)',
    activeRowBg: 'rgba(142, 114, 255, 0.18)',
    activeRowText: '#e0d8ff',
    hoverBg: 'rgba(255, 255, 255, 0.06)',
};

export function getThemeTokens(mode: ThemeMode): ThemeTokens {
    return mode === 'dark' ? NEURAL_DARK_TOKENS : NEURAL_LIGHT_TOKENS;
}
