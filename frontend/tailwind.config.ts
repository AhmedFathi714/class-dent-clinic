import type { Config } from 'tailwindcss'

export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        ink: { 950: '#171717', 900: '#292929', 700: '#4A4946', 500: '#74716A' },
        cream: { 50: '#FCFAF5', 100: '#F5F1E8', 200: '#E9E2D3' },
        gold: { 400: '#C9A45C', 500: '#A9823F' },
        success: '#3F7D5A',
        warning: '#B78635',
        danger: '#B44A4A',
        info: '#55758A',
      },
      fontFamily: {
        arabic: ['"IBM Plex Sans Arabic"', 'sans-serif'],
        latin: ['"DM Sans"', 'sans-serif'],
      },
      boxShadow: {
        soft: '0 10px 34px rgba(23, 23, 23, 0.055)',
        float: '0 18px 50px rgba(23, 23, 23, 0.14)',
      },
      borderRadius: { card: '14px' },
    },
  },
  plugins: [],
} satisfies Config
