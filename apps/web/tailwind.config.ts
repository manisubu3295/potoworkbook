import type { Config } from 'tailwindcss';

export default {
  content: ['./app/**/*.{ts,tsx}', './components/**/*.{ts,tsx}', './lib/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        navy: { 50: '#f2f5fa', 100: '#e1e8f3', 200: '#c3d1e6', 300: '#93abcf', 400: '#5d7fb3', 500: '#3a5f98', 600: '#2a4a7e', 700: '#203a66', 800: '#1a3157', 900: '#14264a', 950: '#0c1830' },
        ink: { DEFAULT: '#18212f', soft: '#3d4a5c', muted: '#6b7789', faint: '#9aa4b2' },
        line: '#e4e8ee',
        attention: { DEFAULT: '#b26a00', bg: '#fff7e8', ring: '#f0b44c' },
        ok: { DEFAULT: '#1f7a4d', bg: '#eaf6ef' },
        danger: { DEFAULT: '#b42318', bg: '#fdecea' },
      },
      fontFamily: {
        sans: ['var(--font-sans)', 'var(--font-tamil)', 'system-ui', 'sans-serif'],
      },
      boxShadow: { card: '0 1px 2px rgba(16,24,40,.04), 0 1px 3px rgba(16,24,40,.06)', lift: '0 8px 24px rgba(16,24,40,.10)' },
      keyframes: {
        fadeUp: { '0%': { opacity: '0', transform: 'translateY(6px)' }, '100%': { opacity: '1', transform: 'none' } },
        shimmer: { '0%': { backgroundPosition: '-400px 0' }, '100%': { backgroundPosition: '400px 0' } },
      },
      animation: { fadeUp: 'fadeUp .22s ease-out both', shimmer: 'shimmer 1.4s linear infinite' },
    },
  },
  plugins: [],
} satisfies Config;
