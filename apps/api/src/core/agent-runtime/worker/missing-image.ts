/** Docker's "No such image" for a container we were about to create. */
export function isMissingImage(error: unknown): boolean {
    const e = error as { statusCode?: number; message?: string } | null;
    return Boolean(e && e.statusCode === 404 && /no such image/i.test(String(e.message ?? '')));
}

/**
 * What to do about a worker image that is not built on this machine. The two images have different build commands, so the
 * message names the right one (the generic Docker error only says the image is missing).
 */
export function missingImageMessage(image: string): string {
    const how = image.endsWith(':native')
        ? 'docker compose build worker-image-native (docker compose up builds both worker images when they are missing)'
        : image.endsWith(':local')
          ? 'docker compose build worker-image (about 640 MB to download the first time)'
          : `build or pull an image named ${image}`;
    return `The worker image “${image}” is not built on this machine. Build it with: ${how}. The 9router and OpenAI-compatible providers use the native image; Copilot, Claude and Codex use the VS Code one.`;
}
