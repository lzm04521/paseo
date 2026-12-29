// Fork feature: defaults for the daemon idle auto-restart setting. Kept out of messages.ts so
// lightweight entry points (such as @getpaseo/server/configuration) can read the defaults without
// loading the wire schemas.
export const DEFAULT_IDLE_AUTO_RESTART_CONFIG = {
  enabled: false,
  uptimeThresholdMinutes: 240,
  idleThresholdMinutes: 10,
} as const;
