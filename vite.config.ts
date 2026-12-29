import { defineConfig } from 'vite-plus'

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    globalSetup: ['test/global-setup.ts'],
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
  lint: {
    ignorePatterns: ['dist/**', 'playground/dist/**', 'test/.tmp/**', 'babylon/**', 'basis/**'],
  },
  fmt: {
    ignorePatterns: ['dist/**', 'playground/dist/**', 'test/.tmp/**', 'babylon/**', 'basis/**'],
    semi: false,
    singleQuote: true,
    printWidth: 110,
  },
})
