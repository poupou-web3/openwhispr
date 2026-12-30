// App Tracking Transparency SDK is removed in this offline fork (zero ad tracking).
export type TrackingAuthorizationStatus =
  | 'authorized'
  | 'denied'
  | 'restricted'
  | 'notDetermined'
  | 'notSupported';

export async function getTrackingAuthorizationStatus(): Promise<TrackingAuthorizationStatus> {
  return 'denied';
}

export async function requestTrackingAuthorization(): Promise<TrackingAuthorizationStatus> {
  return 'denied';
}
