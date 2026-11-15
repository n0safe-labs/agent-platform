/** Minimal fetch surface, so tests can inject a fake without a network and without a DOM. */
export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export type CredentialsMode = 'include' | 'same-origin' | 'omit';
