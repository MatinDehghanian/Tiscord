import type { VoicePolicy, VoiceRegion } from "./api";

// Admin discovery also returns eligible regions that haven't been enabled.
export function joinRegions(policy: VoicePolicy): VoiceRegion[] {
  if (policy.current) return [policy.current];
  return policy.options.filter(o => o.id === "default" || policy.allowed.includes(o.id));
}
