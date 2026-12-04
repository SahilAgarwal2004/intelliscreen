/**
 * Utilities for formatting and copying test join codes and invitation URLs.
 */

export const getPublicAppUrl = ({
  configuredUrl = import.meta.env?.VITE_PUBLIC_APP_URL,
  origin = typeof window !== "undefined" ? window.location.origin : "",
} = {}) => {
  const base = (configuredUrl && String(configuredUrl).trim()) || String(origin || "").trim();
  return base.replace(/\/+$/, "");
};

export const buildTestInviteUrl = (shareableLink, options = {}) => {
  const cleanCode = String(shareableLink || "").trim();
  if (!cleanCode) return "";
  const baseUrl = getPublicAppUrl(options);
  return baseUrl ? `${baseUrl}/test/${cleanCode}` : `/test/${cleanCode}`;
};

export const copyTextToClipboard = async (text) => {
  if (!navigator?.clipboard?.writeText) {
    throw new Error("Clipboard API unavailable");
  }
  await navigator.clipboard.writeText(text);
};
