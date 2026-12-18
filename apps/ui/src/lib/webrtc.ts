import { openValidatedLink } from "./links";
import { getServer, isDesktop } from "./session";
import { toast } from "./toast";

export const WEBRTC_UNAVAILABLE_MESSAGE =
  "Voice chat requires WebRTC, which is unavailable in this WebView (common on some Linux WebKitGTK builds). Open Tiscord in your browser to join voice.";

export const WEBRTC_UNAVAILABLE_BROWSER_MESSAGE =
  "Voice chat requires WebRTC, which is unavailable in this browser. Update your browser or disable extensions blocking WebRTC.";

export function isWebRtcSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.RTCPeerConnection !== "undefined" &&
    typeof window.RTCSessionDescription !== "undefined"
  );
}

/** Returns only the origin of the configured server URL (never paths, queries, or tokens). */
export function getBrowserFallbackUrl(nodeId?: string | null): string | null {
  const raw = getServer(nodeId);
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function notifyWebRtcUnavailable(nodeId?: string | null): void {
  const url = getBrowserFallbackUrl(nodeId);
  const message = isDesktop ? WEBRTC_UNAVAILABLE_MESSAGE : WEBRTC_UNAVAILABLE_BROWSER_MESSAGE;
  toast(
    message,
    "error",
    isDesktop && url ? { label: "Open in Browser", onClick: () => void openValidatedLink(url) } : undefined,
  );
}
