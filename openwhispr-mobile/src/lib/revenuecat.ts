// RevenueCat SDK is completely removed in this offline fork.
export function configureRevenueCat(): void {}

export async function identifyRevenueCatUser(_userId: string): Promise<boolean> {
  return false;
}

export async function resetRevenueCatUser(): Promise<void> {}

export async function reconcileRevenueCatPurchases(
  _userId?: string,
  _options?: unknown,
): Promise<boolean> {
  return false;
}

export async function recordRevenueCatPurchase(_productId: string): Promise<boolean> {
  return false;
}

export async function getAppStorefrontCountryCode(): Promise<string | null> {
  return null;
}

export async function showAppStoreManageSubscriptions(): Promise<boolean> {
  return false;
}
