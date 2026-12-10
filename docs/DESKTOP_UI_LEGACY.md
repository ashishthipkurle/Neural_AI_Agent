# Neural UI — Architecture, State Machine & Audio Integration

This document outlines the architecture, visual tokens, state machine transitions, and audio analyser integration for the rebuilt light-theme Neural desktop assistant renderer.

---

## 1. Design Tokens & Theme

The UI follows a calm, light-only aesthetic with the 2D particle globe as the visual hero.

- **Background**: `#f5f6fb` with `radial-gradient(120% 90% at 55% 30%, #fff, #eceef6 62%)`
- **Text & Foreground**: Primary `#16151f`, Muted `#6d6b80`, Hairline `rgba(22, 21, 40, 0.10)`
- **Glass Surfaces**: `rgba(255, 255, 255, 0.62` to `0.88)`, `backdrop-blur: 16px` to `24px`, hairline border, soft shadow `0 12px 40px -14px rgba(40, 36, 90, 0.2)`
- **Typography**:
  - *Wordmark & Hero Greeting*: Instrument Serif
  - *UI Text & Labels*: Geist
  - *Telemetry & Code*: Geist Mono
- **Agent Accents**:
  - **General (Default / Home)**: `rgb(45, 212, 191)`
  - **Trading**: `rgb(56, 189, 248)`
  - **Hacking**: `rgb(251, 113, 133)`
  - **Coding**: `rgb(167, 139, 250)`
  - **Computer Control**: `rgb(251, 146, 60)`
  - **Workflow**: `rgb(250, 204, 21)`
  - **Content Creator**: `rgb(244, 114, 182)`
- **Dark Accent Variant**: Calculated as `channel * 0.62` for readable high-contrast text, icons, and solid button fills on white surfaces.

---

## 2. State Machine

```mermaid
stateDiagram-v2
    [*] --> idle : Application mounted

    idle --> listening : Mic active / STT event / wake word
    idle --> thinking : User submits text / image command
    idle --> working : Tool call / web browsing / background mission

    listening --> thinking : Speech segment ended / processing audio
    thinking --> working : Agent triggers tools or subagents
    thinking --> speaking : Assistant starts streaming tokens / TTS playback
    working --> speaking : Mission complete / synthesis begins

    speaking --> idle : Token stream complete / audio ends
    speaking --> listening : Barge-in / user interrupts with voice
    listening --> idle : Mic muted / timeout
    working --> idle : Execution terminal event ("Done", completed)
```

### State Mappings
| State | Globe Behavior | Status Dot | Trigger Events |
|---|---|---|---|
| `idle` | Fibonacci sphere, slow spin (0.16 rad/s) | Emerald steady | Initial load, `"Done"` event, mic muted |
| `listening` | Morphs to 37 mirrored audio graph bars | Sky pulsating | Mic active, `"stt"` partials, wake word |
| `thinking` | Spins up to 2.6 rad/s, brighter glow | Amber blinking | User sends command, `"Processing…"` |
| `working` | Accelerated spin (2.6 rad/s), glow | Amber blinking | Tool execution, browsing, code gen |
| `speaking` | Particle audio graph active | Accent pulsating | Assistant tokens streaming, TTS playing |

---

## 3. Feeding an `AnalyserNode`

The particle globe connects directly to standard Web Audio API `AnalyserNode` instances (configured with `fftSize = 256` and `smoothingTimeConstant = 0.75`).

### 3.1 Capturing Microphone Audio (Listening)
Handled automatically by `useMicAnalyser`:
```typescript
import { useMicAnalyser } from "./hooks/useMicAnalyser";

function MyComponent() {
  const { analyser, isMuted, toggleMute, micDenied } = useMicAnalyser();

  return (
    <AIGlobe
      aiState="listening"
      accentRgb={[45, 212, 191]}
      audioAnalyser={analyser}
    />
  );
}
```

### 3.2 Feeding a TTS Audio Element (Speaking)
When the Python backend or browser plays synthesized speech (TTS) via an `HTMLAudioElement`, connect it to an `AnalyserNode` and pass it to the hook:

```typescript
// 1. Create an AudioContext and AnalyserNode
const audioCtx = new (window.AudioContext || (window as any).webkitAudioContext)();
const ttsAnalyser = audioCtx.createAnalyser();
ttsAnalyser.fftSize = 256;
ttsAnalyser.smoothingTimeConstant = 0.75;

// 2. Connect the HTMLAudioElement
const audioElement = document.getElementById("tts-audio") as HTMLAudioElement;
const trackSource = audioCtx.createMediaElementSource(audioElement);

// 3. Connect: Source -> Analyser -> Speakers (destination)
trackSource.connect(ttsAnalyser);
ttsAnalyser.connect(audioCtx.destination);

// 4. Pass to useMicAnalyser
setExternalAnalyser(ttsAnalyser);

// 5. On audio ended:
audioElement.onended = () => {
  setExternalAnalyser(null); // Reverts back to microphone analyser
};
```

### 3.3 Fallback Simulation
If microphone access is denied or no TTS stream is active, `AIGlobe` automatically synthesizes an organic audio wave following conversational cadence and typing rhythms.

---

## 4. Component Structure

- **`TopBar`**: 52px frameless draggable header with rotating conic brand mark, CPU arc meter, state indicator, latency/clock telemetry chips, and window management controls.
- **`Sidebar`**: 268px floating glass panel with New Chat, Ctrl+K chat search, 7 color-coded agents, 4 feature shortcuts, and collapsible session groups. Automatically transforms into a mobile drawer below 820px viewport width.
- **`AIGlobe`**: 60fps Canvas 2D engine rendering 2,400 square-dot particles. Transitions between Fibonacci sphere (1,500 dots) and 37-bar mirrored spectrum (2,400 dots).
- **`HeroGreeting`**: Calm Instrument Serif greeting with typographic quotes (`Say “Hey Neural” or type a command below.`).
- **`SuggestionChips`**: Dynamic dual suggestion pills per agent with accent hover states.
- **`ReplyCard`**: Frosted glass card displaying markdown formatted messages with internal scroll, preventing globe occlusion.
- **`Composer`**: Pill input bar featuring an animated conic-gradient border on focus/listening, image attachment preview, and dark-accent submit button.

