import type { UserConfig } from '@/types';

// Usage analytics and telemetry are disabled unconditionally in this offline fork.
export function isUsageAnalyticsAllowed(_config: UserConfig | null): boolean {
  return false;
}
