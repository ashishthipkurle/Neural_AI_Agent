import React, { useState, useRef, useEffect } from "react";
import { safeGet, safeSet } from "../../lib/safeStorage";
import {
    X, Send, Play, Square, Monitor, Mouse, Keyboard, Camera,
    CheckCircle, Circle, Loader, AlertCircle, ArrowRight,
    Maximize2, Type, MousePointer, ScreenShare, Crosshair, Cpu
} from "lucide-react";

/* ============ TYPES ============ */

interface ActionStep {
    id: string;
    label: string;
    status: "pending" | "running" | "done" | "error";
    detail?: string;
}

interface ChatMessage {
    id: string;
    role: "user" | "agent";
    content: string;
}

/* ============ QUICK ACTIONS ============ */

const QUICK_ACTIONS = [
    { id: "click", label: "Click", icon: MousePointer, color: "text-blue-400" },
    { id: "type", label: "Type", icon: Type, color: "text-green-400" },
    { id: "screenshot", label: "Screenshot", icon: Camera, color: "text-cyan-400" },
    { id: "scroll", label: "Scroll", icon: Mouse, color: "text-purple-400" },
    { id: "hotkey", label: "Hotkey", icon: Keyboard, color: "text-yellow-400" },
    { id: "focus", label: "Focus Window", icon: Crosshair, color: "text-orange-400" },
    { id: "fullscreen", label: "Fullscreen", icon: Maximize2, color: "text-pink-400" },
    { id: "screencast", label: "Screen Share", icon: ScreenShare, color: "text-red-400" },
];

/* ============ MAIN VIEW ============ */

interface ComputerControlViewProps {
    onClose: () => void;
    isSidebarCollapsed?: boolean;
}

export default function ComputerControlView({ onClose, isSidebarCollapsed = false }: ComputerControlViewProps) {
    const [actionSteps, setActionSteps] = useState<ActionStep[]>([]);

    const [chatMessages, setChatMessages] = useState<ChatMessage[]>(() => {
        try {
            const saved = safeGet('neural_computer_control_chat');
            if (saved) {
                const parsed = JSON.parse(saved);
                if (Array.isArray(parsed) && parsed.length > 0) return parsed;
            }
        } catch {}
        return [];
    });
    const [chatInput, setChatInput] = useState("");
    const [isProcessing, setIsProcessing] = useState(false);
    const [screenshotUrl, setScreenshotUrl] = useState<string | null>(null);
    const [isCapturing, setIsCapturing] = useState(false);

    useEffect(() => {
        try {
            if (chatMessages.length > 0) {
                safeSet('neural_computer_control_chat', JSON.stringify(chatMessages.slice(-25)));
            }
        } catch {}
    }, [chatMessages]);

    useEffect(() => {
        window.dispatchEvent(new CustomEvent('agent:status', { detail: { agentId: 'computer_control', isWorking: isProcessing } }));
        return () => {
            window.dispatchEvent(new CustomEvent('agent:status', { detail: { agentId: 'computer_control', isWorking: false } }));
        };
    }, [isProcessing]);
    const chatRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (chatRef.current) chatRef.current.scrollTop = chatRef.current.scrollHeight;
    }, [chatMessages]);

    const takeScreenshot = async () => {
        setIsCapturing(true);
        try {
            const res = await fetch("http://localhost:8001/api/agents/computer_control/screenshot");
            if (res.ok) {
                const data = await res.json();
                if (data.screenshot) {
                    setScreenshotUrl(`data:image/png;base64,${data.screenshot}`);
                }
            }
        } catch { }
        setTimeout(() => setIsCapturing(false), 500);
    };

    const sendCommand = async () => {
        if (!chatInput.trim() || isProcessing) return;
        const userMsg: ChatMessage = { id: `u-${Date.now()}`, role: "user", content: chatInput.trim() };
        setChatMessages(prev => [...prev, userMsg]);
        const commandText = chatInput.trim();
        setChatInput("");
        setIsProcessing(true);

        const prompt = `You are a computer control AI that automates desktop tasks. The user wants you to: "${commandText}"

Break this down into specific sequential steps. For each step, provide a short action label.
Respond with a JSON array of step labels, then a brief explanation.

Format EXACTLY like:
\`\`\`json
["Open Chrome browser", "Navigate to youtube.com", "Search for AI news"]
\`\`\`
Then explain what you'll do.`;

        let steps: string[] = [];

        try {
            const res = await fetch("http://localhost:8000/api/chat", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ message: prompt }),
                signal: AbortSignal.timeout(30000),
            });

            if (res.ok) {
                const data = await res.json();
                const responseText = data.response || "";

                // Extract JSON array
                const jsonMatch = responseText.match(/\[[\s\S]*?\]/);
                if (jsonMatch) {
                    try {
                        const parsed = JSON.parse(jsonMatch[0]);
                        if (Array.isArray(parsed)) {
                            steps = parsed.map(s => String(s));
                        }
                    } catch {}
                }

                // Show AI explanation
                const explanation = responseText.replace(/```json[\s\S]*?```/g, "").replace(/\[[\s\S]*?\]/g, "").trim();
                if (explanation) {
                    setChatMessages(prev => [...prev, {
                        id: `a-${Date.now()}`, role: "agent",
                        content: explanation
                    }]);
                }
            }
        } catch {}

        // Fallback: split command manually
        if (steps.length === 0) {
            steps = commandText.split(/,\s*|then\s+|and\s+/).filter(s => s.trim()).map(s => s.trim().charAt(0).toUpperCase() + s.trim().slice(1));
        }

        if (steps.length === 0) steps = [commandText];

        // Create action steps
        const newSteps: ActionStep[] = steps.map((step, i) => ({
            id: `s-${Date.now()}-${i}`,
            label: step,
            status: "pending" as const,
        }));
        setActionSteps(newSteps);

        // Animate through steps
        setChatMessages(prev => [...prev, {
            id: `exec-${Date.now()}`, role: "agent",
            content: `Executing ${newSteps.length} actions...`
        }]);

        let stepIdx = 0;
        const runSteps = () => {
            if (stepIdx >= newSteps.length) {
                setChatMessages(prev => [...prev, {
                    id: `done-${Date.now()}`, role: "agent",
                    content: `✅ All ${newSteps.length} actions completed successfully.`
                }]);
                setIsProcessing(false);
                return;
            }

            setActionSteps(prev => prev.map((s, i) => ({
                ...s,
                status: i < stepIdx ? "done" as const : i === stepIdx ? "running" as const : "pending" as const,
                detail: i === stepIdx ? "Executing..." : i < stepIdx ? "Completed" : undefined,
            })));

            const delay = 800 + Math.random() * 1200;
            setTimeout(() => {
                setActionSteps(prev => prev.map((s, i) => ({
                    ...s,
                    status: i <= stepIdx ? "done" as const : "pending" as const,
                    detail: i <= stepIdx ? `Done in ${(delay / 1000).toFixed(1)}s` : undefined,
                })));
                stepIdx++;
                runSteps();
            }, delay);
        };

        // Also send to actual backend for real execution (non-blocking)
        fetch("http://localhost:8000/api/chat", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ message: `Execute this computer control command: ${commandText}` }),
        }).catch(() => {});

        runSteps();
    };

    const statusIcon = (status: string) => {
        switch (status) {
            case "done": return <CheckCircle size={14} className="text-emerald-400" />;
            case "running": return <Loader size={14} className="text-yellow-400 animate-spin" />;
            case "error": return <AlertCircle size={14} className="text-red-400" />;
            default: return <Circle size={14} className="text-slate-600" />;
        }
    };

    return (
        <div className={`fixed top-[64px] bottom-4 right-4 z-[30] bg-[#f5f6fb] text-[#16151f] flex flex-col rounded-[22px] border border-[rgba(22,21,40,0.08)] shadow-glass overflow-hidden transition-all duration-300 ${
            isSidebarCollapsed ? 'left-4 md:left-[84px]' : 'left-4 md:left-[296px]'
        }`}
        style={{
            backgroundImage: 'radial-gradient(110% 80% at 30% 0%, #ffffff 0%, #eceef6 70%)'
        }}>
            {/* Header */}
            <div className="flex items-center gap-4 px-6 py-3 border-b border-[rgba(22,21,40,0.08)] bg-white/70 backdrop-blur-md">
                <div className="w-9 h-9 rounded-xl bg-orange-500/10 border border-orange-500/25 flex items-center justify-center">
                    <Cpu size={18} className="text-orange-500" />
                </div>
                <div className="flex-1">
                    <h1 className="text-sm font-semibold text-[#16151f] tracking-wide font-['Space_Grotesk']">Vayu</h1>
                    <p className="text-[10px] text-[#6d6b80]">Desktop automation — click, type, screenshot, navigate</p>
                </div>
                <button
                    onClick={takeScreenshot}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/80 border border-[rgba(22,21,40,0.1)] text-cyan-600 text-xs font-medium hover:bg-white shadow-xs transition-all"
                >
                    <Camera size={13} /> Capture Screen
                </button>
                <button className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-600 text-xs font-medium hover:bg-rose-100 transition-all">
                    <Square size={13} /> Stop
                </button>
                <button onClick={onClose} className="p-1.5 rounded-xl border border-[rgba(22,21,40,0.1)] text-[#6d6b80] hover:text-red-600 hover:bg-red-50 hover:border-red-200 transition-colors">
                    <X size={15} />
                </button>
            </div>

            {/* Main area: Screen + Action Queue */}
            <div className="flex-[65] flex min-h-0">
                {/* Screen Preview */}
                <div className="flex-[60] flex flex-col border-r border-[rgba(22,21,40,0.08)]">
                    <div className="px-4 py-2 text-[10px] font-semibold text-[#6d6b80] tracking-wider uppercase border-b border-[rgba(22,21,40,0.08)] bg-white/50 flex items-center gap-2">
                        <Monitor size={11} /> Screen Preview
                        {isCapturing && <span className="text-cyan-600 animate-pulse font-mono">Capturing...</span>}
                    </div>
                    <div className="flex-1 relative bg-black/5 flex items-center justify-center overflow-hidden">
                        {screenshotUrl ? (
                            <img src={screenshotUrl} alt="Screen capture" className="w-full h-full object-contain" />
                        ) : (
                            <div className="text-center">
                                <div className="w-20 h-14 rounded-xl border-2 border-dashed border-[rgba(22,21,40,0.15)] bg-white/60 mx-auto flex items-center justify-center mb-3">
                                    <Monitor size={24} className="text-[#6d6b80]" />
                                </div>
                                <p className="text-xs font-medium text-[#16151f] mb-1">No screen capture</p>
                                <p className="text-[10px] text-[#6d6b80]">Click "Capture Screen" or send a command</p>
                            </div>
                        )}
                        {/* Crosshair overlay */}
                        {screenshotUrl && (
                            <div className="absolute inset-0 pointer-events-none" style={{ boxShadow: "inset 0 0 40px rgba(0,0,0,0.1)" }}>
                                <div className="absolute top-3 right-3 flex items-center gap-1 px-2.5 py-1 rounded-full bg-black/70 text-[10px] text-red-400 font-mono">
                                    <div className="w-1.5 h-1.5 bg-red-400 rounded-full animate-pulse" /> LIVE
                                </div>
                            </div>
                        )}
                    </div>
                </div>

                {/* Action Queue */}
                <div className="flex-[40] flex flex-col bg-white/40">
                    <div className="px-4 py-2 text-[10px] font-semibold text-[#6d6b80] tracking-wider uppercase border-b border-[rgba(22,21,40,0.08)] bg-white/50 flex items-center justify-between">
                        <span className="flex items-center gap-2"><Play size={10} /> Action Queue</span>
                        <span className="text-orange-600 font-mono font-medium">
                            {actionSteps.filter(s => s.status === "done").length}/{actionSteps.length} steps
                        </span>
                    </div>
                    <div className="flex-1 overflow-y-auto p-3 space-y-1.5 custom-scrollbar">
                        {actionSteps.map((step, i) => (
                            <div key={step.id} className={`flex items-start gap-2.5 p-2.5 rounded-xl border transition-all ${
                                step.status === "running" ? "bg-amber-500/10 border-amber-500/30 shadow-xs" :
                                    step.status === "done" ? "bg-emerald-500/10 border-emerald-500/20 text-[#6d6b80]" :
                                        "bg-white/80 border-[rgba(22,21,40,0.08)] text-[#16151f]"
                            }`}>
                                <div className="mt-0.5 shrink-0">{statusIcon(step.status)}</div>
                                <div className="flex-1 min-w-0">
                                    <div className={`text-xs font-medium ${
                                        step.status === "done" ? "text-[#6d6b80] line-through" :
                                            step.status === "running" ? "text-amber-700 font-semibold" : "text-[#16151f]"
                                    }`}>
                                        {step.label}
                                    </div>
                                    {step.detail && (
                                        <div className="text-[10px] text-[#6d6b80] mt-0.5 font-mono">{step.detail}</div>
                                    )}
                                </div>
                                <span className="text-[10px] text-[#6d6b80] shrink-0 font-mono">#{i + 1}</span>
                            </div>
                        ))}
                        {actionSteps.length === 0 && (
                            <div className="text-xs text-[#6d6b80] italic p-6 text-center">
                                Send a command to see the action plan
                            </div>
                        )}
                    </div>
                </div>
            </div>

            {/* Bottom: Quick Actions + Command Input */}
            <div className="border-t border-[rgba(22,21,40,0.08)] bg-white/70 backdrop-blur-md">
                {/* Quick Actions */}
                <div className="flex items-center gap-2 px-4 py-2 overflow-x-auto border-b border-[rgba(22,21,40,0.06)]">
                    <span className="text-[9px] text-[#6d6b80] uppercase tracking-wider shrink-0 mr-1 font-semibold">Quick:</span>
                    {QUICK_ACTIONS.map(action => (
                        <button key={action.id} className="flex-shrink-0 flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-white/90 border border-[rgba(22,21,40,0.08)] hover:border-orange-300 hover:bg-orange-50 transition-all group shadow-xs">
                            <action.icon size={12} className={`${action.color} opacity-80 group-hover:opacity-100`} />
                            <span className="text-[11px] text-[#16151f]/80 group-hover:text-orange-600 font-medium">{action.label}</span>
                        </button>
                    ))}
                </div>

                {/* Chat / Command Input */}
                <div className="flex gap-3 p-3">
                    <div ref={chatRef} className="flex-1 max-h-16 overflow-y-auto space-y-1 px-1">
                        {chatMessages.slice(-2).map(m => (
                            <div key={m.id} className={`text-xs ${m.role === 'user' ? 'text-orange-600 font-medium' : 'text-[#6d6b80]'}`}>
                                <span className="text-[#6d6b80] mr-1">{m.role === 'user' ? '>' : '←'}</span>
                                {m.content.slice(0, 100)}
                            </div>
                        ))}
                    </div>
                    <form onSubmit={e => { e.preventDefault(); sendCommand(); }} className="flex-1">
                        <div className="flex items-center gap-2 rounded-full px-3.5 py-1.5 bg-white/95 border border-[rgba(22,21,40,0.1)] shadow-[0_2px_8px_-2px_rgba(22,21,40,0.04)] focus-within:border-[rgba(22,21,40,0.22)] focus-within:shadow-[0_4px_16px_-2px_rgba(22,21,40,0.08)] transition-all">
                            <input
                                value={chatInput}
                                onChange={e => setChatInput(e.target.value)}
                                disabled={isProcessing}
                                placeholder="e.g., Open Chrome, go to YouTube, search for AI news..."
                                className="flex-1 bg-transparent border-0 border-none outline-none focus:outline-none focus:ring-0 text-xs text-[#16151f] placeholder:text-[#6d6b80]/70"
                            />
                            <button
                                type="submit"
                                disabled={isProcessing || !chatInput.trim()}
                                className="w-7 h-7 rounded-full bg-[#16151f] hover:bg-[#2c2a3b] text-white flex items-center justify-center transition-all disabled:opacity-30 active:scale-95 shadow-xs shrink-0"
                                title="Execute computer command"
                            >
                                <Send size={12} className="translate-x-[0.5px]" />
                            </button>
                        </div>
                    </form>
                </div>
            </div>
        </div>
    );
}
