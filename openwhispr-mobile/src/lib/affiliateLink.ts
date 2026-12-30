// Dub.co affiliate link capture is completely disabled in this offline fork.
export function getAffiliateClientConfig(): { domain: string; publishableKey: string } | null {
  return null;
}

export class AffiliateInputError extends Error {}

export function parseAffiliateLink(_input: string, _domain: string): URL {
  throw new AffiliateInputError('Affiliate links are disabled in this offline build.');
}

export function parseAffiliateInput(_input: string, _domain: string): URL {
  throw new AffiliateInputError('Affiliate links are disabled in this offline build.');
}

export function captureAffiliateArrival(_value: string): boolean {
  return false;
}

export function isAffiliateDomainLink(_value: string): boolean {
  return false;
}

export function consumeAffiliateArrival(): string | null {
  return null;
}
