import { defineConfig } from 'vitest/config';

// Testovi su odvojeni od vite.config.ts (PWA dodatak im ne treba).
export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    setupFiles: ['test/setup.ts']
  }
});
