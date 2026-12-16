/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx}'],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        emeraldDeep: '#043927',
        emeraldRoyal: '#065f46',
        goldAntique: '#c59b27',
        parchment: '#f8f5ee',
        ivoryCard: '#fffdf9',
        nightBg: '#071712',
        nightCard: '#0d261e'
      }
    }
  },
  plugins: []
};
