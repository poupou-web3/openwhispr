import type { UsageInfo } from '@/data/remote/usageApi';

// Superwall paywall SDK is completely removed in this offline fork.
export const SUPERWALL_APP_ENTITLEMENT_ID = 'pro';
export const SUPERWALL_WORDS_REMAINING_SENTINEL = 1_000_000_000;

export const SUPERWALL_PLACEMENTS = {
  onboardingPaywall: 'onboarding_paywall',
  accountBillingOpen: 'account_billing_open',
  cloudUsageWarningTapped: 'cloud_usage_warning_tapped',
  cloudUsageLimitReached: 'cloud_usage_limit_reached',
  cloudSyncRequired: 'cloud_sync_required',
  cloudTranscriptionStart: 'cloud_transcription_start',
  audioUploadStart: 'audio_upload_start',
  noteDictationStart: 'note_dictation_start',
  aiActionRun: 'ai_action_run',
  noteChatStart: 'note_chat_start',
  meetingRecordStart: 'meeting_record_start',
  voiceProfileAdditionalSpeaker: 'voice_profile_additional_speaker',
} as const;

export type SuperwallPlacement = (typeof SUPERWALL_PLACEMENTS)[keyof typeof SUPERWALL_PLACEMENTS];
export const CREATOR_CODE_PAYWALL_PLACEMENT = 'creator_code_paywall';

export function resolveSuperwallPlacementName(
  placement: SuperwallPlacement,
  _options?: unknown,
): string {
  return placement;
}

export type SuperwallAttributes = Record<string, string | number | boolean | null>;
export type SubscriptionStatus = { status: 'ACTIVE' | 'INACTIVE' };

export function isTransactionalSuperwallPlacement(_placement: SuperwallPlacement): boolean {
  return false;
}

export function buildSuperwallSubscriptionStatus(_usage: UsageInfo): SubscriptionStatus {
  return { status: 'INACTIVE' };
}

export function serializeSuperwallSubscriptionStatus(status: SubscriptionStatus): string {
  return JSON.stringify(status);
}

export function buildUsageGateParams(_usage: UsageInfo): SuperwallAttributes {
  return {};
}

export function buildSuperwallAttributes(_params: {
  usage?: UsageInfo | null;
  activeMode?: string | null;
}): SuperwallAttributes {
  return {};
}

export function getSuperwallAppInfo(): { appEnvironment: string; appVersion: string } {
  return { appEnvironment: 'offline', appVersion: '0.0.0' };
}
