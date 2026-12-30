// Sentry Full Access telemetry probe is completely disabled in this offline fork.
export interface ProbeReading {
  hasFullAccess: boolean;
  shouldBanner: boolean;
}

export function evaluate(_now: number): ProbeReading {
  return { hasFullAccess: true, shouldBanner: false };
}

export function shouldShowFullAccessBanner(_reading: ProbeReading): boolean {
  return false;
}

export function dismissFullAccessBanner(_now: number): void {}

export function reportIfDue(_now: number): ProbeReading | null {
  return null;
}

export function startKeyboardFullAccessProbe(): () => void {
  return () => {};
}
