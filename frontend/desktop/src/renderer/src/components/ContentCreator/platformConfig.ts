import type { PlatformConfig, PlatformId, ToneOption, LengthOption, StyleOption } from './types.ts';

export const PLATFORMS_CONFIG: Record<PlatformId, PlatformConfig> = {
  instagram: {
    id: 'instagram',
    label: 'Instagram',
    maxChars: 2200,
    maxHashtags: 30,
    tabs: ['Caption', 'Hashtags', 'Image prompt'],
    placeholder: 'Create Instagram content about…',
    suggestions: [
      'Behind-the-scenes engineering breakthrough in AI agent design',
      '5 habits of ultra-focused developers in 2026',
      'Visual breakdown: local-first architecture vs cloud lock-in',
      'Weekly developer win: shipping our high-speed engine'
    ]
  },
  linkedin: {
    id: 'linkedin',
    label: 'LinkedIn',
    maxChars: 3000,
    tabs: ['Post', 'Hashtags', 'Image prompt'],
    placeholder: 'Create LinkedIn content about…',
    suggestions: [
      'Why autonomous agent swarms will replace linear pipelines',
      'Lessons learned migrating a desktop IDE to local-first AI',
      'The silent ROI of zero-latency local LLM evaluation',
      'How we solved persistent browser storage quota limits'
    ]
  },
  twitter: {
    id: 'twitter',
    label: 'Twitter/X',
    maxChars: 280,
    tabs: ['Thread', 'Hashtags', 'Image prompt'],
    placeholder: 'Create Twitter/X content about…',
    suggestions: [
      'Unpopular opinion on AI coding agents in 2026',
      'Mini-thread: 4 lessons building a native Electron IDE',
      'How to structure zero-leakage prompt pipelines',
      'Local models are now faster than cloud APIs. Here is why.'
    ]
  },
  youtube: {
    id: 'youtube',
    label: 'YouTube',
    maxChars: 5000,
    tabs: ['Script', 'Title & description', 'Thumbnail prompt'],
    placeholder: 'Create YouTube content about…',
    suggestions: [
      'Complete walkthrough: building a workflow automation agent',
      'From scratch to production: desktop AI assistant system',
      'How we engineered an aurora-glass UI at 60fps',
      'Local LLMs benchmarked: latency, quality, and memory'
    ]
  },
  blog: {
    id: 'blog',
    label: 'Blog Post',
    tabs: ['Article', 'SEO', 'Cover image prompt'],
    placeholder: 'Create Blog Post content about…',
    suggestions: [
      'The Definitive Guide to Local-First Autonomous AI Systems',
      'Architecting Desktop Glassmorphism Without Performance Thrash',
      'Durable Workflow Execution: A Topological Engine Deep Dive',
      'Beyond Prompt Engineering: Multi-Agent Consensus Architecture'
    ]
  },
  email: {
    id: 'email',
    label: 'Email',
    tabs: ['Subject & body', 'Variants', 'Header image prompt'],
    placeholder: 'Create Email content about…',
    suggestions: [
      'Product Launch: Neural Content Creator 2.0 with Aurora Glass',
      'Weekly Briefing: 3 breakthrough AI updates you cannot miss',
      'Exclusive invite: early preview of our desktop agent engine',
      'Re-engagement: see how much faster your workflow can be'
    ]
  }
};

export const TONE_OPTIONS: ToneOption[] = [
  'Professional',
  'Casual',
  'Humorous',
  'Inspirational',
  'Educational',
  'Provocative'
];

export const LENGTH_OPTIONS: LengthOption[] = [
  'Short',
  'Medium',
  'Long',
  'Thread'
];

export const STYLE_OPTIONS: StyleOption[] = [
  'Engaging',
  'Storytelling',
  'Listicle',
  'How-to',
  'Opinion',
  'News'
];
