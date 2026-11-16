import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    include: ['packages/*/tests/**/*.spec.ts'],
    setupFiles: ['packages/test-isolation/src/vitest-setup.ts'],
    pool: 'forks',
    fileParallelism: false,
  },
})
