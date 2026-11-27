/** @type {import('tailwindcss').Config} */
export default {
  darkMode: ["class"],
  content: [
    "./src/renderer/index.html",
    "./src/renderer/src/**/*.{ts,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        page: "#f5f6fb",
        neural: {
          text: "#16151f",
          muted: "#6d6b80",
          hairline: "rgba(22, 21, 40, 0.10)",
          surface: "rgba(255, 255, 255, 0.72)",
          "surface-strong": "rgba(255, 255, 255, 0.88)",
          "surface-subtle": "rgba(255, 255, 255, 0.62)",
        },
        accent: {
          DEFAULT: "rgb(var(--accent-rgb) / <alpha-value>)",
          dark: "rgb(var(--accent-dark-rgb) / <alpha-value>)",
        },
      },
      fontFamily: {
        serif: ['"Instrument Serif"', 'Georgia', 'serif'],
        sans: ['Geist', '-apple-system', 'BlinkMacSystemFont', 'Segoe UI', 'Roboto', 'sans-serif'],
        mono: ['"Geist Mono"', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'Monaco', 'Consolas', 'monospace'],
      },
      borderRadius: {
        '22': '22px',
        'sidebar': '22px',
        'card': '22px',
      },
      boxShadow: {
        glass: "0 12px 40px -14px rgba(40, 36, 90, 0.2)",
        'glass-hover': "0 16px 44px -12px rgba(40, 36, 90, 0.28)",
        'glow-accent': "0 0 28px -4px rgb(var(--accent-rgb) / 0.35)",
      },
      keyframes: {
        'conic-spin': {
          '0%': { transform: 'rotate(0deg)' },
          '100%': { transform: 'rotate(360deg)' },
        },
        'dot-pulse': {
          '0%, 100%': { opacity: '0.2', transform: 'scale(0.8)' },
          '50%': { opacity: '1', transform: 'scale(1.15)' },
        },
        'status-blink': {
          '0%, 100%': { opacity: '1' },
          '50%': { opacity: '0.3' },
        },
      },
      animation: {
        'conic-spin': 'conic-spin 4s linear infinite',
        'dot-pulse': 'dot-pulse 1.4s ease-in-out infinite',
        'status-blink': 'status-blink 1s ease-in-out infinite',
      },
    },
  },
  plugins: [require("tailwindcss-animate")],
}
