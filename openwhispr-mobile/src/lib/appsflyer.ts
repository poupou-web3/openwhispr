import type { SuperwallPlacement } from './superwall';
import type { TrackingAuthorizationStatus } from './trackingTransparency';

// Advertising attribution (AppsFlyer) is completely removed in this offline fork.
export type TranscriptionSource = 'keyboard' | 'recording' | 'file' | 'meeting';
export type AppsFlyerAttributionConsent = 'granted' | 'revoked' | 'undecided' | 'pending';

export function getAppsFlyerAttributionConsent(): AppsFlyerAttributionConsent {
  return 'revoked';
}

export function subscribeAppsFlyerAttribution(_listener: () => void): () => void {
  return () => {};
}

export async function getAppsFlyerRevenueId(): Promise<string | null> {
  return null;
}

export function setAppsFlyerTrackingAuthorizationStatus(_status: TrackingAuthorizationStatus): void {}

export async function refreshAppsFlyerTrackingAuthorization(): Promise<void> {}

export async function recheckAppsFlyerTrackingAuthorization(): Promise<void> {}

export function initAppsFlyer(): void {}

export function logAppsFlyerEvent(_eventName: string, _values?: Record<string, unknown>): void {}

export function logTutorialCompletion(_params: {
  selectedMode?: string | null;
  keyboardSkipped?: boolean;
  keyboardInstalled?: boolean;
  microphonePermissionGranted?: boolean;
}): void {}

export function logTranscriptionCompleted(_params: {
  provider: string;
  source: TranscriptionSource;
  wordCount?: number;
}): void {}

export function logPaywallViewed(_placement: SuperwallPlacement): void {}

export function logSubscription(_productId: string, _placement: SuperwallPlacement): void {}
