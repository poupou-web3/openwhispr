// First-party funnel telemetry (ProductEvents) is completely disabled in this offline fork.
export const PRODUCT_EVENT_CAPABILITIES = [] as const;

export interface ProductEventsIdentity {
  userId: string;
  isAnonymous: boolean;
  cookie?: string;
}

export interface ProductEventsCaptureContext {
  userId: string;
  isAnonymous: boolean;
  cookie?: string;
}

export interface ProductEventsStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

export interface ProductEventsResponse {
  ok?: boolean;
  status: number;
  body?: unknown;
}

export type ProductEventsRequest = (
  path: string,
  body: unknown,
  options?: { signal?: AbortSignal } | string,
) => Promise<ProductEventsResponse>;

export interface DictationCompletedEvent {
  captureId?: string;
  words?: number | null;
  wordCount?: number;
  provider?: string;
  mode?: string;
  source?: string;
  isPractice?: boolean;
  isRetranscribe?: boolean;
  retranscribe?: boolean;
  occurredAt?: string | number;
  context?: ProductEventsCaptureContext | null;
}

export function createProductEvents(_deps?: unknown) {
  return {
    init: async () => {},
    observeIdentity: async () => {},
    flush: async () => {},
    reset: async () => {},
    recordAppSession: async () => {},
    recordOnboardingCompleted: async (_completion?: unknown) => {},
    recordDictationCompleted: async (_dictation?: DictationCompletedEvent) => {},
    captureDictationContext: (
      _explicit?: ProductEventsIdentity | null,
    ): ProductEventsCaptureContext | null => null,
    prepareOptIn: async () => {},
    dispose: () => {},
  };
}

export type ProductEvents = ReturnType<typeof createProductEvents>;

export function initProductEvents(): void {}

export function captureDictationContext(
  _explicit?: ProductEventsIdentity | null,
): ProductEventsCaptureContext | null {
  return null;
}

export function recordDictationCompleted(_dictation: DictationCompletedEvent): void {}

export async function prepareProductEventsOptIn(): Promise<void> {}

export function recordOnboardingCompleted(_completion: {
  mode?: string | null;
  setupMode?: string | null;
  replay?: boolean;
  flowVersion?: string;
}): void {}
