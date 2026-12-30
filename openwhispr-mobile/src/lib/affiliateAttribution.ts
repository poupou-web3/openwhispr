// Dub.co affiliate attribution is completely removed in this offline fork.
export type AffiliateClaimStatus = 'provisional' | 'pending' | 'registered' | 'review';

export class AffiliateConsentError extends Error {}

export async function requestTrackingForCreatorCode(): Promise<void> {}

export async function checkAndClaimAffiliate(
  _rawInput: string,
  _clickId?: string | null,
  _sessionCookie?: string | null,
  _isCurrent?: () => boolean,
  _onClickId?: (clickId: string) => Promise<void>,
): Promise<AffiliateClaimStatus | null> {
  return null;
}
