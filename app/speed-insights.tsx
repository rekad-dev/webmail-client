"use client";

import { SpeedInsights } from "@vercel/speed-insights/next";
import { redactSpeedInsightsEvent } from "@/lib/speed-insights.mts";

export function MailSpeedInsights() {
  return <SpeedInsights beforeSend={redactSpeedInsightsEvent} />;
}
