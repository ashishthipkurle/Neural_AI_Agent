import type {
  PlatformId,
  ToneOption,
  LengthOption,
  StyleOption
} from './types.ts';
import { PLATFORMS_CONFIG } from './platformConfig.ts';
import { backendUrl } from '../../lib/backendUrl';

export interface GenerationParams {
  platform: PlatformId;
  tone: ToneOption;
  length: LengthOption;
  style: StyleOption;
  topic: string;
  signal?: AbortSignal;
}

export interface GenerationResult {
  text: string;
  hashtags: string[];
  imagePrompt: string;
  source: 'api' | 'local';
}

/**
 * Local offline generation engine providing instant, rich, platform-tailored copy.
 * Employs tone mapping, length scaling, and platform-specific structure.
 */
export function generateLocalContent(params: GenerationParams): GenerationResult {
  const { platform, tone, length, style, topic } = params;
  const topicClean = topic.trim() || 'Modern AI Architecture';
  const topicCap = topicClean.charAt(0).toUpperCase() + topicClean.slice(1);
  const platConfig = PLATFORMS_CONFIG[platform];

  const toneOpeners: Record<ToneOption, string> = {
    Professional: "In today's rapidly accelerating technological landscape",
    Casual: "Hey everyone! So I've been reflecting a lot on",
    Humorous: "Okay, hear me out before the algorithm cancels me 😂",
    Inspirational: "Imagine a future where boundary-pushing innovation meets effortless craft:",
    Educational: "Here is an architectural breakdown most engineers overlook regarding",
    Provocative: "Unpopular opinion that needs to be said aloud:"
  };

  const opener = toneOpeners[tone] || toneOpeners.Professional;

  let text = '';
  let hashtags: string[] = [];
  let imagePrompt = '';

  switch (platform) {
    case 'instagram': {
      text = `✨ ${opener} ${topicCap}.\n\nWhen building high-speed autonomous systems, the hardest problem isn't model capacity—it's zero-latency state synchronization.\n\n💡 3 core insights we learned:\n1️⃣ Local-first memory eliminates network roundtrips.\n2️⃣ Bounded storage quotas prevent silent desktop crashes.\n3️⃣ Visual elegance must pair with sub-millisecond responsiveness.\n\n${
        tone === 'Casual' ? 'What has been your experience? Drop your thoughts below! 👇' : 'Share your perspective in the comments below.'
      }\n\n📌 Save this breakdown for your next architectural review!`;
      hashtags = [
        `#${topicCap.replace(/[^a-zA-Z0-9]/g, '') || 'Tech'}`,
        '#SoftwareEngineering',
        '#SystemDesign',
        '#LocalFirst',
        '#DesignSystems',
        '#Neural'
      ];
      imagePrompt = `Minimalist glass prism dispersing neon cyan and ultraviolet aurora ribbons across a dark brushed graphite surface, 8k resolution, cinematic lighting`;
      break;
    }

    case 'linkedin': {
      text = `${opener} ${topicCap}.\n\nAs engineering leaders and software architects, we need to examine this paradigm shift carefully.\n\n📊 The telemetry is unambiguous: autonomous multi-agent systems are fundamentally altering software development cycles.\n\nKey Takeaways:\n• Teams embracing local-first agents report 3x faster debug velocities\n• Rigid cloud dependencies introduce latency spikes and privacy risk\n• UI design systems must maintain 60fps glassmorphism without CPU thrash\n\nI have spent the past several weeks benchmarking this architecture in production.\n\nHow is your organization navigating the transition to agentic workflows?\n\n#ThoughtLeadership #EngineeringLeadership #FutureOfWork`;
      hashtags = [
        '#EngineeringLeadership',
        '#SoftwareArchitecture',
        '#AgenticAI',
        '#Innovation',
        '#FutureOfWork'
      ];
      imagePrompt = `Modern architectural concept of glowing networked nodes inside a translucent obsidian glass cube, soft violet and cyan reflections`;
      break;
    }

    case 'twitter': {
      if (length === 'Thread') {
        text = `1/ The silent killer of desktop AI applications is unbudgeted client storage consumption.\n\nHere is how we eliminated QuotaExceeded crashes in Neural in 3 rules 🧵👇\n\n2/ Rule 1: Never persist raw unindexed project trees into localStorage. Cap session items to strict memory budgets and purge bloated legacy caches on boot.\n\n3/ Rule 2: Bound chat timelines to fixed windows (last 15 messages) and enforce max string lengths before serialization.\n\n4/ Rule 3: Wrap storage access in bulletproof fallback wrappers with automatic LRU eviction. Local-first means unbreakable resilience.`;
      } else {
        text = `${opener} ${topicCap}.\n\nZero-latency local models paired with robust storage guards change everything. If your desktop agent can't survive offline, it isn't truly native.\n\nWhat are you building? 🚀`;
      }
      hashtags = ['#buildinpublic', '#softwareengineering', '#typescript', '#ai'];
      imagePrompt = `Sleek dark-mode technological badge with neon cyan highlights and violet geometric grid`;
      break;
    }

    case 'youtube': {
      text = `Building an AI-Native Desktop System in 2026: ${topicCap}\n\n[00:00] Hook: The Problem with Cloud-Locked AI\nWhy existing assistants lag and lose context on large repos.\n\n[00:45] Intro: Welcome & Today's Goal\nBreaking down the architectural blueprint step-by-step.\n\n[02:15] Core Deep Dive: Local-First Orchestration\nHow shared memory and event broadcasting compress debug cycles.\n\n[05:30] Live Benchmark: Latency, Storage & 60fps UI\nInspecting glassmorphism performance and memory efficiency.\n\n[08:10] Actionable Takeaways & Next Steps\nSubscribe for more deep dives into desktop systems engineering!`;
      hashtags = ['#SoftwareEngineering', '#Programming', '#AIDevelopment', '#TechTutorial'];
      imagePrompt = `YouTube thumbnail: High-contrast split screen showing glowing futuristic code terminal with neon cyan UI and bold yellow typography`;
      break;
    }

    case 'blog': {
      text = `# The Architectural Guide to ${topicCap}\n\n${opener} ${topicCap}. Whether you are an experienced systems architect or an ambitious builder, understanding these principles is paramount.\n\n## Why Traditional Pipelines Fall Short\nLinear pipelines crumble when faced with complex, non-deterministic tasks. Autonomous agent swarms operating over persistent state solve this by fanning out across independent review angles.\n\n## The Three Pillars of Local-First Desktop AI\n1. **Zero-Latency Persistence**: Eliminate network latency and protect user data.\n2. **Durable Quota Enforcement**: Bulletproof storage wrappers prevent fatal browser quota crashes.\n3. **Aurora Glass Ergonomics**: Visual beauty and WCAG AA contrast must coexist at 60fps.\n\n## Looking Ahead\nThe future belongs to local-first software. The sooner teams adopt resilient client-side architecture, the more velocity they unlock.`;
      hashtags = ['#SoftwareArchitecture', '#SystemDesign', '#LocalFirst', '#Engineering'];
      imagePrompt = `Editorial cover art: Abstract crystalline structure refracting soft gradient light into prismatic bands, minimalist editorial layout`;
      break;
    }

    case 'email': {
      text = `Subject: ${topicCap} — The Next Step in Autonomous Velocity\n\nHi there,\n\n${opener} ${topicCap}, and I wanted to share a critical architectural update with you.\n\nOver the past sprint, we have completely reimagined how desktop workflows operate:\n\n• Zero-latency local execution eliminates API cold starts\n• Autonomous agents share state without cloud lock-in\n• Aurora glass design delivers a tactile, modern workspace\n\nWe would love to get your feedback on this latest release.\n\nBest regards,\nThe Neural Engineering Team`;
      hashtags = ['#ProductLaunch', '#Neural', '#EngineeringUpdate'];
      imagePrompt = `Clean email header illustration of glowing envelope opening into radiant holographic spectrum`;
      break;
    }
  }

  // Adjust content based on length setting
  if (length === 'Short' && platform !== 'twitter') {
    const paragraphs = text.split('\n\n');
    text = paragraphs.slice(0, 2).join('\n\n');
  } else if (length === 'Long' && platform !== 'twitter') {
    text += `\n\n---\n\n💡 Pro Tip: To dive deeper into ${topicCap}, inspect the system logs and explore the automated execution graph.`;
  }

  return {
    text,
    hashtags,
    imagePrompt,
    source: 'local'
  };
}

/**
 * Attempts generation via FastAPI backend (/api/chat).
 * Falls back transparently to generateLocalContent on network error or offline mode.
 */
export async function generateContent(params: GenerationParams): Promise<GenerationResult> {
  const { platform, tone, length, style, topic, signal } = params;
  const platConfig = PLATFORMS_CONFIG[platform];

  const promptMessage = `You are an expert social media and technical content creator. Generate ${platConfig.label} content with these specifications:
- Platform: ${platConfig.label}
- Tone: ${tone}
- Length: ${length}
- Style: ${style}
- Topic: ${topic}
${platConfig.maxChars ? `- Maximum characters: ${platConfig.maxChars}` : ''}

CRITICAL: Return the ACTUAL final text ready to post, not instructions about content.
Format your response as:
[CONTENT]
<your generated content here>
[HASHTAGS]
#tag1 #tag2 #tag3
[IMAGE_PROMPT]
<detailed visual brief for thumbnail or image generation>`;

  try {
    const res = await fetch(backendUrl('/api/chat'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ message: promptMessage }),
      signal: signal || AbortSignal.timeout(12000)
    });

    if (res.ok) {
      const data = await res.json();
      const rawText: string = (data.response || data.text || '').trim();

      if (rawText && rawText.length > 25) {
        // Parse structured output if available
        let text = rawText;
        let hashtags: string[] = [];
        let imagePrompt = '';

        if (rawText.includes('[CONTENT]')) {
          const contentMatch = rawText.match(/\[CONTENT\]\s*([\s\S]*?)(?=\[HASHTAGS\]|\[IMAGE_PROMPT\]|$)/i);
          if (contentMatch) text = contentMatch[1].trim();

          const hashtagsMatch = rawText.match(/\[HASHTAGS\]\s*([\s\S]*?)(?=\[IMAGE_PROMPT\]|$)/i);
          if (hashtagsMatch) {
            hashtags = hashtagsMatch[1].match(/#[\w\d]+/g) || [];
          }

          const imageMatch = rawText.match(/\[IMAGE_PROMPT\]\s*([\s\S]*?)$/i);
          if (imageMatch) imagePrompt = imageMatch[1].trim();
        } else {
          // Fallback extraction from raw text
          hashtags = rawText.match(/#[\w\d]+/g) || [];
          imagePrompt = `A stunning high-quality image representing ${topic}, 4K resolution, cinematic`;
        }

        if (!hashtags || hashtags.length === 0) {
          hashtags = [`#${topic.replace(/[^a-zA-Z0-9]/g, '')}`, '#AI', '#Tech2026'];
        }

        return {
          text,
          hashtags,
          imagePrompt: imagePrompt || `High-contrast modern 3D artwork representing ${topic}`,
          source: 'api'
        };
      }
    }
  } catch (err: any) {
    // If the request was explicitly aborted by the user, re-throw to cancel
    if (err?.name === 'AbortError' || signal?.aborted) {
      throw err;
    }
    // Otherwise fallback to local generator
  }

  // Fallback to local generation engine
  return generateLocalContent(params);
}
