export interface VisitorRequestOptions {
  discoveryUrl: string;
  fetcher?: typeof fetch;
  backendOverride?: string;
  // Production: pick a plain host from the load balancer's list when its single
  // pick is a PHP host, and unlock a PHP host the moment it is chosen.
  preferPlainBackend?: boolean;
  unlockOnSelect?: boolean;
  requestUnlock?: (context: { path: string; challenge: boolean; cors?: boolean }) => boolean;
  onTarget?: (target: { backend: string; php: boolean }) => void;
  onPhpSuccess?: () => void;
  onOutcome?: (outcome: { path: string; php: boolean; ok: boolean; challenge: boolean; blocked: boolean; status?: number }) => void;
}

export interface VisitorTarget {
  backend: string;
  php: boolean;
}

export interface VisitorRequest {
  selectBackend(): Promise<string>;
  selectTarget(): Promise<VisitorTarget>;
  resolveTarget(pinnedBackend?: string): Promise<VisitorTarget>;
  // `headers` carries at most one header: a bearer token for a public read the
  // backend answers differently when it knows who is asking.
  requestJson(path: string, init?: Pick<RequestInit, "method" | "signal" | "body" | "headers">, pinnedBackend?: string): Promise<{ body: any; backend: string; invalidate(): void }>;
  // Keeps a server out of this tab's selection for a short cooldown after it
  // answered 200 with an unusable catalogue shape.
  rejectBackend(backend: string): void;
  // True only for a backend this page load was actually given by the load
  // balancer (or that supplied a video it is showing).
  isKnownBackend(origin: string): boolean;
}

export function createVisitorRequest(options: VisitorRequestOptions): VisitorRequest;
