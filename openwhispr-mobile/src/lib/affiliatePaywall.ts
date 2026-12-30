import type { AffiliateOffer } from './affiliateOffer';

// Superwall/RevenueCat affiliate paywall callbacks are removed in this offline fork.
export const CREATOR_INPUT_KEY = 'node.o9Et2gOJEgdSPj0nV1CkE.value';
export const CREATOR_PLAN_KEY = 'products.selectedIndex';
export const CREATOR_PRODUCT_KEY = 'products.secondary.identifier';
export const CREATOR_TOKEN_KEY = 'callbacks.creatorCodeApply.data.offerToken';

export function formatAffiliateOffer(_offer: AffiliateOffer): Record<string, string> {
  return {};
}

export function createAffiliatePaywallSession(_deps?: unknown) {
  return {
    handleCustomCallback: async () => ({ status: 'failure' as const }),
    dispose: () => {},
  };
}
