import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { tanstackStart } from '@tanstack/react-start/plugin/vite';
import viteReact from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// The shared UI (an org package, vendored into this product under `vendor/`) is consumed from SOURCE so
// it type-checks against this product's own `@types/react` (a second copy breaks every component type).
const uiSrc = fileURLToPath(new URL('../../vendor/packages/ui/src', import.meta.url));
const ui = existsSync(uiSrc) ? uiSrc : undefined;

export default defineConfig({
    plugins: [
        // Must come before react().
        tanstackStart(),
        tailwindcss(),
        viteReact(),
    ],
    resolve: {
        alias: {
            '@': fileURLToPath(new URL('./src', import.meta.url)),
            ...(ui ? { '@n0safe-labs/ui': ui } : {}),
            // The contracts package ships TypeScript sources.
            '@agent-platform/api-contracts': fileURLToPath(
                new URL('../../packages/api-contracts/index.ts', import.meta.url),
            ),
        },
    },
    optimizeDeps: {
        exclude: ['@agent-platform/api-contracts'],
    },
});
