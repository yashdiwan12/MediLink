import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    globals: true, // lets Testing Library clean up after every test
    include: ['tests/**/*.test.{js,jsx,ts,tsx}'],
    setupFiles: ['./tests/setup.js'],
    css: false,
  },
})
