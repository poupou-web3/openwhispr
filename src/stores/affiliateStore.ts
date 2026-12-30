import { create } from "zustand";

// Dub.co affiliate tracking is disabled in this privacy-hardened offline fork.
interface Candidate {
  link: string;
  clickId: string | null;
  saved: boolean;
}

interface AffiliateState extends Candidate {
  enabled: boolean;
  checking: boolean;
  error: "unavailable" | "privacy" | "review" | null;
  setLink: (link: string) => void;
}

const empty: Candidate = { link: "", clickId: null, saved: false };

export const useAffiliateStore = create<AffiliateState>(() => ({
  ...empty,
  enabled: false,
  checking: false,
  error: null,
  setLink: () => {},
}));

export function startAffiliateAttribution(): () => void {
  return () => {};
}

export async function refresh(): Promise<void> {}

export async function prepareAffiliateCheckout(): Promise<boolean> {
  return true;
}

export function setAffiliateLink(_link: string): void {}

export async function submitAffiliateLink(_link?: string): Promise<boolean> {
  return false;
}

export async function clearAffiliateLink(): Promise<void> {
  useAffiliateStore.setState({ ...empty, enabled: false, checking: false, error: null });
}
