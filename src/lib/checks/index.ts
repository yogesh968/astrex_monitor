import { domainCheck } from "./domain";
import { pageCheck } from "./page";
import { performanceCheck } from "./performance";
import { sslCheck } from "./ssl";
import type { Check, CheckType } from "./types";
import { uptimeCheck } from "./uptime";

/** To add a new kind of check: write one module and list it here. */
export const checks: Record<CheckType, Check> = {
  uptime: uptimeCheck,
  ssl: sslCheck,
  domain: domainCheck,
  page: pageCheck,
  performance: performanceCheck,
};

export function getCheck(type: string): Check | undefined {
  return (checks as Record<string, Check>)[type];
}

/** The monitors a new site starts with. */
export function defaultMonitorTypes(url: string): CheckType[] {
  const https = url.startsWith("https:");
  return https ? ["uptime", "ssl", "domain", "page", "performance"] : ["uptime", "domain", "page", "performance"];
}

export * from "./types";
