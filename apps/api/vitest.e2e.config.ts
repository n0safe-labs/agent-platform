import { defineConfig } from 'vitest/config';

/** Opt-in end-to-end config. Never part of `bun run test` / CI. */
export default defineConfig({
    test: {
        include: ['e2e/**/*.e2e.spec.ts'],
        environment: 'node',
        testTimeout: 20 * 60 * 1000,
        hookTimeout: 60 * 1000,
    },
});
