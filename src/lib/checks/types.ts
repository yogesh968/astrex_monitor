export const CHECK_TYPES = ["uptime", "ssl", "domain", "page", "performance"] as const;
export type CheckType = (typeof CHECK_TYPES)[number];

export interface CheckInput {
  url: string;
  config: Record<string, unknown>;
}

export interface CheckResult {
  ok: boolean;
  message: string;
  responseTimeMs?: number;
  statusCode?: number;
  /** The check could not reach a verdict (for example a third-party API was down). Never opens an incident. */
  inconclusive?: boolean;
  /** For expiry checks: when the certificate or domain expires. Drives staged warnings. */
  expiresAt?: Date;
  details?: Record<string, unknown>;
}

export interface Check {
  type: CheckType;
  label: string;
  defaultIntervalSeconds: number;
  /** Consecutive failures needed before an incident opens. */
  failureThreshold: number;
  timeoutMs: number;
  run(input: CheckInput): Promise<CheckResult>;
}

export const USER_AGENT = "AstrexMonitor/1.0 (+website monitoring)";
