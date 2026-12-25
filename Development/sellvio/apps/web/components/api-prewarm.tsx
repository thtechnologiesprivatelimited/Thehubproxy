"use client";

import { useEffect } from "react";
import { getApiUrl } from "@/lib/api";

/**
 * Wakes the API as soon as someone lands on a public page.
 *
 * The API sleeps after 15 minutes idle on Render's free tier and takes
 * ~30-60s to boot. A visitor spends far longer than that reading the landing
 * page or typing credentials, so firing this on mount means the backend is
 * already awake by the time they actually need it — the cold start happens in
 * the background instead of in front of them.
 */
export function ApiPrewarm() {
  useEffect(() => {
    const url = `${getApiUrl()}/api/keep-alive`;
    // keepalive so it survives the navigation away from this page
    fetch(url, { method: "GET", keepalive: true }).catch(() => {});
  }, []);

  return null;
}
