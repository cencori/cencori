import { type ProjectSettingsTab } from "./types";

export const PROJECT_SETTINGS_TABS = [
  'general',
  'budget',
  'providers',
  'infrastructure',
  'networking',
  'integrations',
  'api',
  'webhooks',
] as const;

export function isProjectSettingsTab(value: string | null): value is ProjectSettingsTab {
  return PROJECT_SETTINGS_TABS.some((tab) => tab === value);
}

export const WEBHOOK_EVENTS = [
  { value: 'request.completed', label: 'Request Completed' },
  { value: 'request.failed', label: 'Request Failed' },
  { value: 'video.completed', label: 'Video Ready' },
  { value: 'video.failed', label: 'Video Failed' },
  { value: 'security.violation', label: 'Security Violation' },
  { value: 'rate_limit.exceeded', label: 'Rate Limit Exceeded' },
  { value: 'cost.threshold', label: 'Cost Threshold Reached' },
  { value: 'credits.low', label: 'Credits Running Low' },
  { value: 'spending_cap.threshold', label: 'Spending Cap Alert' },
  { value: 'end_user.limit_exceeded', label: 'Customer Over a Limit' },
  { value: 'end_user_invoice.paid', label: 'Customer Invoice Paid' },
  { value: 'model.fallback', label: 'Model Fallback Triggered' },
];

// Every project is served from one place: the app, database, files and logs all run on
// Brimble afr-west in Lagos. projects.region is a leftover from a multi-region picker that
// never routed anything, so it is deliberately not read here.
export const PLATFORM_REGION = { name: 'Lagos, Nigeria', code: 'afr-west', flag: '🇳🇬' } as const;

export const GATEWAY_ENDPOINT = 'https://api.cencori.com/v1';
