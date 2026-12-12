// LiveKit WebRTC E2EE KeyProvider backed by Tiscord's Post-Quantum X-Wing Epoch Keys.
// Uses per-participant 256-bit AES-GCM SFrame keys (128-bit post-quantum Grover security)
// inside `livekit-client/e2ee-worker` so LiveKit SFU forwards opaque encrypted audio/video frames.
import { BaseKeyProvider } from "livekit-client";

const KEYRING_SIZE = 16;

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const ab = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(ab).set(bytes);
  return ab;
}

export class PqVoiceKeyProvider extends BaseKeyProvider {
  constructor() {
    super({
      sharedKey: false,
      ratchetSalt: "tiscord-pq-voice-sframe-v1",
      ratchetWindowSize: 16,
      failureTolerance: 30,
      keyringSize: KEYRING_SIZE,
      keySize: 256,
    });
  }

  /** Inject per-participant 256-bit HKDF-derived keys from the active PQ-E2EE epoch into the E2EE worker. */
  async applyParticipantKeys(epoch: number, keysByUserId: Map<string, Uint8Array>): Promise<void> {
    const keyIndex = Math.abs(epoch) % KEYRING_SIZE;
    for (const [userId, rawKey] of keysByUserId.entries()) {
      const cryptoKey = await crypto.subtle.importKey(
        "raw",
        toArrayBuffer(rawKey),
        { name: "HKDF" },
        false,
        ["deriveBits", "deriveKey"],
      );
      this.onSetEncryptionKey(cryptoKey, userId, keyIndex);
    }
  }
}

export function createLiveKitE2eeWorker(): Worker | null {
  try {
    return new Worker(new URL("livekit-client/e2ee-worker", import.meta.url), { type: "module" });
  } catch {
    return null;
  }
}
