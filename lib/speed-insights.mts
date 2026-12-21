import type { BeforeSendMiddleware } from "@vercel/speed-insights";

const trackedPaths = new Set(["/", "/settings", "/message/original"]);

export const redactSpeedInsightsEvent: BeforeSendMiddleware = (event) => {
  let url: URL;
  try {
    url = new URL(event.url);
  } catch {
    return null;
  }

  if (!trackedPaths.has(url.pathname) || (url.protocol !== "https:" && url.protocol !== "http:")) {
    return null;
  }

  // The tracking script keeps its original route when the hook rewrites the URL.
  if (event.route !== undefined && event.route !== url.pathname) return null;

  return { ...event, url: url.origin + url.pathname };
};
