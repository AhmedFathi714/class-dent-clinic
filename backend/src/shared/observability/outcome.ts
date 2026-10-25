export const EVENT_OUTCOMES = [
  "SUCCESS",
  "HUMAN_INPUT_ERROR",
  "BUSINESS_REJECTION",
  "TECHNICAL_FAILURE",
] as const;

export type EventOutcome = (typeof EVENT_OUTCOMES)[number];

export function outcomeForStatus(statusCode: number): EventOutcome {
  if (statusCode < 400) return "SUCCESS";
  if (statusCode === 400 || statusCode === 413 || statusCode === 422) return "HUMAN_INPUT_ERROR";
  if (statusCode >= 500) return "TECHNICAL_FAILURE";
  return "BUSINESS_REJECTION";
}
