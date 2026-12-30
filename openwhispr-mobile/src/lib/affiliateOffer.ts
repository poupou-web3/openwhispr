// Affiliate offer lookup (RevenueCat + OpenWhispr API) is removed in this offline fork.
export interface AffiliateOffer {
  productId: string;
  offerId?: string;
  price?: string;
  redemptionUrl?: string;
}

export function validAffiliateOffer(_value: unknown, _country: string): _value is AffiliateOffer {
  return false;
}

export async function loadAffiliateOffer(
  _isCurrentOrCode?: (() => boolean) | string,
  _options?: unknown,
): Promise<AffiliateOffer | null> {
  return null;
}
