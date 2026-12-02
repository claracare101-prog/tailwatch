/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        ink: '#070a0d',
        panel: '#0d1218',
        panel2: '#111927',
        line: '#1c2733',
        line2: '#2b3a4a',
        txt: '#e8eef4',
        mut: '#93a1b3',
        dim: '#5f7082',
        up: '#22c55e',
        down: '#f43f5e',
        lime: '#a3e635',
        amber: '#fbbf24',
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', '-apple-system', 'Segoe UI', 'Roboto', 'sans-serif'],
        mono: ['JetBrains Mono', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
      },
    },
  },
  plugins: [],
}
