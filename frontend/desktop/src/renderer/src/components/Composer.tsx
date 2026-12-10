import React, { useState, useRef, useEffect } from "react";
import { Paperclip, Mic, MicOff, Send, X, Square } from "lucide-react";
import { getDarkAccent } from "../types/neural";

interface ComposerProps {
  onSend: (text: string, image?: string | null) => void;
  isProcessing: boolean;
  onStop: () => void;
  isMuted: boolean;
  onToggleMute: () => void;
  accentRgb: [number, number, number];
  isListening: boolean;
  onToggleListening?: () => void;
}

export default function Composer({
  onSend,
  isProcessing,
  onStop,
  isMuted,
  onToggleMute,
  accentRgb,
  isListening,
  onToggleListening,
}: ComposerProps) {
  const [input, setInput] = useState("");
  const [isFocused, setIsFocused] = useState(false);
  const [attachedImage, setAttachedImage] = useState<string | null>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const darkRgb = getDarkAccent(accentRgb);

  useEffect(() => {
    const handleComposerInsert = (ev: Event) => {
      const detail = (ev as CustomEvent<{ text?: string }>).detail;
      const inserted = detail?.text ?? "";
      if (!inserted) return;

      const active = document.activeElement as
        | HTMLInputElement
        | HTMLTextAreaElement
        | null;
      if (
        active &&
        active !== inputRef.current &&
        (active.tagName === "INPUT" || active.tagName === "TEXTAREA") &&
        !active.readOnly &&
        !active.disabled
      ) {
        const start = active.selectionStart ?? active.value.length;
        const end = active.selectionEnd ?? active.value.length;
        const nextVal =
          active.value.slice(0, start) + inserted + active.value.slice(end);
        const proto =
          active.tagName === "TEXTAREA"
            ? HTMLTextAreaElement.prototype
            : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
        if (setter) {
          setter.call(active, nextVal);
          active.dispatchEvent(new Event("input", { bubbles: true }));
        } else {
          active.value = nextVal;
        }
        return;
      }

      inputRef.current?.focus();
      setInput((prev) => {
        if (!prev) return inserted;
        const needsSpace = !/\s$/.test(prev) && !/^\s/.test(inserted);
        return needsSpace ? `${prev} ${inserted}` : `${prev}${inserted}`;
      });
    };

    window.addEventListener("sutra:composer-insert", handleComposerInsert);
    return () =>
      window.removeEventListener("sutra:composer-insert", handleComposerInsert);
  }, []);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (isProcessing) {
      return;
    }

    if (!input.trim() && !attachedImage) return;

    onSend(input, attachedImage);
    setInput("");
    setAttachedImage(null);
    setImagePreview(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onload = (event) => {
        const result = event.target?.result as string;
        const base64 = result.split(",")[1];
        setAttachedImage(base64);
        setImagePreview(result);
      };
      reader.readAsDataURL(file);
    }
  };

  const clearAttachment = () => {
    setAttachedImage(null);
    setImagePreview(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  return (
    <div className="w-full max-w-[680px] relative">
      {/* Attached image preview floating above */}
      {imagePreview && (
        <div className="mb-2 relative inline-flex items-center gap-2 p-1.5 pr-3 rounded-xl bg-white/90 border border-[rgba(22,21,40,0.1)] shadow-md">
          <img
            src={imagePreview}
            alt="Attachment Preview"
            className="w-10 h-10 object-cover rounded-lg border border-[rgba(22,21,40,0.08)]"
          />
          <span className="text-xs text-[#16151f] font-medium truncate max-w-[150px]">
            Image attached
          </span>
          <button
            type="button"
            onClick={clearAttachment}
            className="p-1 rounded-full hover:bg-black/[0.08] text-[#6d6b80] hover:text-[#16151f] transition-colors"
          >
            <X size={13} />
          </button>
        </div>
      )}

      {/* Outer Pill Container with animated conic gradient on focus or listening */}
      <div
        className={`conic-border-glow ${
          isListening ? "listening" : isFocused ? "active" : ""
        }`}
      >
        <form
          onSubmit={handleSubmit}
          className="relative flex items-center w-full px-2 py-1.5 rounded-full bg-white/80 backdrop-blur-xl border border-white/60 shadow-glass transition-all"
        >
          {/* Hidden File Input */}
          <input
            type="file"
            ref={fileInputRef}
            accept="image/*"
            className="hidden"
            onChange={handleFileChange}
          />

          {/* Attach Button */}
          <button
            type="button"
            disabled={isProcessing}
            onClick={() => fileInputRef.current?.click()}
            className="w-9 h-9 rounded-full flex items-center justify-center text-[#6d6b80] hover:text-[#16151f] hover:bg-black/[0.04] transition-colors active:scale-95 disabled:opacity-40"
            title="Attach Image"
          >
            <Paperclip size={16} />
          </button>

          {/* Text Input */}
          <input
            ref={inputRef}
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onFocus={() => setIsFocused(true)}
            onBlur={() => setIsFocused(false)}
            placeholder={
              isProcessing
                ? "Neural is processing…"
                : isListening
                ? "Listening… (say something)"
                : "Type a command or message…"
            }
            className="flex-1 px-3 py-2 text-sm bg-transparent text-[#16151f] placeholder:text-[#6d6b80]/70 focus:outline-none disabled:cursor-not-allowed font-normal"
          />

          {/* Mic Toggle Button */}
          <button
            type="button"
            onClick={onToggleMute}
            className={`w-9 h-9 rounded-full flex items-center justify-center transition-all active:scale-95 mr-1 ${
              isMuted
                ? "bg-rose-100 text-rose-600 border border-rose-300 hover:bg-rose-200 shadow-sm ring-2 ring-rose-200/50"
                : isListening
                ? "bg-sky-100 text-sky-600 border border-sky-300 ring-2 ring-sky-400/40 animate-pulse shadow-sm"
                : "bg-teal-100 text-teal-700 border border-teal-300 hover:bg-teal-200 ring-2 ring-teal-300/40 shadow-sm"
            }`}
            title={
              isMuted
                ? "Microphone is OFF (Click to turn ON wake-word & voice)"
                : isListening
                ? "Listening for command/question... (Click to mute)"
                : "Mic ON — Say 'Hey Indra', 'Hey Bro', or press Alt+Space (Click to mute)"
            }
          >
            {isMuted ? <MicOff size={16} /> : <Mic size={16} />}
          </button>

          {/* Send or Stop Button */}
          {isProcessing ? (
            <button
              type="button"
              onClick={onStop}
              className="w-9 h-9 rounded-full flex items-center justify-center bg-rose-500 hover:bg-rose-600 text-white shadow-sm transition-all active:scale-95"
              title="Stop response"
            >
              <Square size={14} fill="currentColor" />
            </button>
          ) : (
            <button
              type="submit"
              disabled={!input.trim() && !attachedImage}
              className="w-9 h-9 rounded-full flex items-center justify-center text-white shadow-sm transition-all active:scale-95 disabled:opacity-35 disabled:cursor-not-allowed"
              style={{
                backgroundColor: `rgb(${darkRgb.join(",")})`,
              }}
              title="Send command"
            >
              <Send size={15} className="translate-x-[1px]" />
            </button>
          )}
        </form>
      </div>
    </div>
  );
}

