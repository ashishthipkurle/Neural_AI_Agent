import React from 'react';

export type PlatformId = 'instagram' | 'linkedin' | 'twitter' | 'youtube' | 'blog' | 'email';

export type ToneOption = 'Professional' | 'Casual' | 'Humorous' | 'Inspirational' | 'Educational' | 'Provocative';

export type LengthOption = 'Short' | 'Medium' | 'Long' | 'Thread';

export type StyleOption = 'Engaging' | 'Storytelling' | 'Listicle' | 'How-to' | 'Opinion' | 'News';

export type GenerationStatus = 'idle' | 'generating' | 'done' | 'error';

export interface PlatformConfig {
  id: PlatformId;
  label: string;
  maxChars?: number;
  maxHashtags?: number;
  tabs: string[];
  placeholder: string;
  suggestions: string[];
}

export interface GenerationVersion {
  version: number;
  text: string;
  hashtags?: string[];
  imagePrompt?: string;
  timestamp: number;
  characterCount: number;
}

export interface RecentItem {
  id: string;
  platform: PlatformId;
  firstLine: string;
  fullText: string;
  hashtags?: string[];
  imagePrompt?: string;
  tone: ToneOption;
  length: LengthOption;
  style: StyleOption;
  timestamp: number;
  isPinned?: boolean;
}

export interface ContentCreatorState {
  platform: PlatformId;
  tone: ToneOption;
  length: LengthOption;
  style: StyleOption;
  prompt: string;
  status: GenerationStatus;
  versions: GenerationVersion[];
  activeVersionIndex: number;
  errorMessage?: string;
  errorDetails?: string;
}
