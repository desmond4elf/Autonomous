/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        bg: '#0a0a0f',
        text: {
          primary: '#e8e8ed',
          muted: '#d4d4e6',
        },
        accent: {
          purple: '#6c5ce7',
          blue: '#3b82f6',
        },
      },
      fontFamily: {
        sans: ['Inter', 'Vazirmatn', '-apple-system', 'BlinkMacSystemFont', 'Segoe UI', 'Tahoma', 'sans-serif'],
        mono: ['JetBrains Mono', 'ui-monospace', 'monospace'],
      },
    },
  },
  plugins: [],
};
