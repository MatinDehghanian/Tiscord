import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  KeyRound,
  Lock,
  RefreshCw,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  UploadCloud,
  UserCheck,
  UserX,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { type Channel, type Guild, nodeApi } from "../lib/api";
import { e2eeManager, type GuildDeviceEntry, useE2ee } from "../lib/crypto/e2eeManager";
import { nodeManager } from "../lib/nodes";
import { isDesktop } from "../lib/session";
import { toast } from "../lib/toast";
import { Button, Input, Modal, Segmented } from "./ui";

interface MyE2eeDevice {
  id: string;
  user_id: string;
  label: string;
  created_at: number;
  last_seen_at: number;
  revoked_at: number | null;
}

export function E2eeSecurityModal({
  open,
  onClose,
  nodeId,
  guild,
  channel,
  allTextChannelIds,
  canManage,
  selfUserId,
  voiceEpochCode,
}: {
  open: boolean;
  onClose: () => void;
  nodeId: string;
  guild: Guild | null;
  channel: Channel | null;
  allTextChannelIds: string[];
  canManage: boolean;
  selfUserId: string;
  voiceEpochCode?: string | null;
}) {
  const e2ee = useE2ee();
  const [tab, setTab] = useState<"overview" | "members" | "vault">("overview");
  const [devices, setDevices] = useState<GuildDeviceEntry[]>([]);
  const [myDevices, setMyDevices] = useState<MyE2eeDevice[]>([]);
  const [myDevicesLoading, setMyDevicesLoading] = useState(false);
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rotating, setRotating] = useState(false);

  // Recovery vault state
  const [showRecovery, setShowRecovery] = useState(false);
  const [restoreInput, setRestoreInput] = useState("");
  const [ticket, setTicket] = useState("");
  const [vaultBusy, setVaultBusy] = useState(false);

  const groupState = channel ? e2eeManager.getGroupState(nodeId, channel.id) : null;
  const downgradeAlert = guild ? e2eeManager.getDowngradeAlert(nodeId, guild.id) : null;
  const recoveryKey = e2eeManager.getRecoveryKey();

  const loadDirectory = useCallback(async () => {
    if (!guild || !guild.is_encrypted || !nodeId) return;
    setLoading(true);
    try {
      const list = await e2eeManager.listGuildDevices(nodeId, guild.id);
      setDevices(list);
    } catch (err) {
      setDevices([]);
      toast(String(err), "error");
    } finally {
      setLoading(false);
    }
  }, [guild, nodeId]);

  const loadMyDevices = useCallback(async () => {
    if (!nodeId) return;
    setMyDevicesLoading(true);
    try {
      const list = await nodeApi<MyE2eeDevice[]>(nodeId, "/e2ee/devices");
      setMyDevices(Array.isArray(list) ? list : []);
    } catch (err) {
      setMyDevices([]);
      toast(String(err), "error");
    } finally {
      setMyDevicesLoading(false);
    }
  }, [nodeId]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setConfirmRevokeId(null);
    void e2eeManager
      .ensureIdentity(nodeId)
      .catch(err => toast(String(err), "error"))
      .finally(() => {
        if (cancelled) return;
        void loadDirectory();
        void loadMyDevices();
      });
    return () => { cancelled = true; };
  }, [open, loadDirectory, loadMyDevices, nodeId]);

  async function revokeMyDevice(d: MyE2eeDevice) {
    setBusyId(d.id);
    try {
      const revokingCurrent = d.id === e2ee.deviceId;
      await nodeApi(nodeId, `/e2ee/devices/${encodeURIComponent(d.id)}`, "DELETE");
      setConfirmRevokeId(null);
      if (revokingCurrent) {
        e2eeManager.clearSession(nodeId);
        toast(`Revoked this device ("${d.label}"). Sign back in or re-initialize E2EE to register a new device.`);
      } else {
        toast(`Revoked E2EE device "${d.label}"`);
      }
      await loadMyDevices();
      if (guild?.is_encrypted) {
        await loadDirectory();
      }
    } catch (e) {
      toast(e instanceof Error ? e.message : "Failed to revoke device", "error");
    } finally {
      setBusyId(null);
    }
  }

  const pendingDevices = devices.filter((d) => d.admission_status === "pending");
  const uniqueUsers = Array.from(
    new Map(devices.map((d) => [d.user_id, d])).values(),
  );

  async function approveDevice(d: GuildDeviceEntry) {
    if (!guild) return;
    setBusyId(d.device_id);
    try {
      await e2eeManager.admitDeviceAndRotate(nodeId, guild.id, d.device_id, allTextChannelIds);
      toast(`Admitted ${d.username}'s device & rotated Post-Quantum keys`);
      await loadDirectory();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Failed to admit device", "error");
    } finally {
      setBusyId(null);
    }
  }

  async function rejectDevice(d: GuildDeviceEntry) {
    if (!guild) return;
    setBusyId(d.device_id);
    try {
      await nodeApi(nodeId, `/guilds/${guild.id}/e2ee/admissions/${encodeURIComponent(d.device_id)}`, "POST", {
        approve: false,
      });
      toast(`Rejected ${d.username}'s device request`);
      await loadDirectory();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Failed to reject device", "error");
    } finally {
      setBusyId(null);
    }
  }

  async function rotateNow() {
    if (!guild || !channel || rotating) return;
    setRotating(true);
    try {
      await e2eeManager.commitNewEpoch(nodeId, channel.id, "text", guild.id, true);
      toast("Post-Quantum X-Wing epoch rotated (fresh ML-KEM-768 + X25519 keys)");
    } catch (e) {
      toast(e instanceof Error ? e.message : "Key rotation failed", "error");
    } finally {
      setRotating(false);
    }
  }

  async function backupVault() {
    setVaultBusy(true);
    try {
      await e2eeManager.backupVaultToNode(nodeId);
      toast("Encrypted Recovery Vault backed up (Zero-Knowledge Argon2id + AES-256-GCM)");
    } catch (e) {
      toast(e instanceof Error ? e.message : "Backup failed", "error");
    } finally {
      setVaultBusy(false);
    }
  }

  async function restoreVault() {
    if (!restoreInput.trim()) return;
    setVaultBusy(true);
    try {
      await e2eeManager.restoreVaultFromNode(nodeId, restoreInput.trim());
      setRestoreInput("");
      toast("Identity & device keys restored from Recovery Vault!");
    } catch (e) {
      toast(e instanceof Error ? e.message : "Restore failed — check your Recovery Key", "error");
    } finally {
      setVaultBusy(false);
    }
  }

  const node = nodeManager.getNode(nodeId);

  return (
    <Modal open={open} onClose={onClose} title="Post-Quantum E2EE Security Center" size="md">
      <div className="modal-stack">
        {downgradeAlert && (
          <div className="e2ee-banner danger">
            <ShieldAlert size={16} strokeWidth={2} />
            <span>{downgradeAlert}</span>
          </div>
        )}

        {!isDesktop && (
          <div className="e2ee-banner warn">
            <AlertTriangle size={15} strokeWidth={2} />
            <span>
              Your browser stores identity secrets locally. Scripts served by this node can access them. Use a trusted desktop build for OS key storage.
            </span>
          </div>
        )}

        <Segmented
          block
          aria-label="Security tabs"
          items={[
            {
              value: "overview",
              label: pendingDevices.length > 0 ? `Overview (${pendingDevices.length} Pending)` : "Overview & Epochs",
            },
            { value: "members", label: "Safety Numbers" },
            { value: "vault", label: "Identity & Vault" },
          ]}
          value={tab}
          onValueChange={(v) => setTab(v as "overview" | "members" | "vault")}
        />

        {tab === "overview" && (
          <div className="modal-stack">
            <div className="node-card">
              <div className="node-card-top">
                <div className="node-card-title">
                  <ShieldCheck size={16} style={{ color: "#23a55a" }} />
                  <strong>Cipher Suite: X-Wing Hybrid Post-Quantum</strong>
                </div>
                <span className="node-tag pq">FIPS 203</span>
              </div>
              <div className="node-card-sub">
                KEM: <b>ML-KEM-768 + X25519 (X-Wing)</b> · AEAD: <b>AES-256-GCM</b> · Signatures: <b>Ed25519</b> ·
                Voice: <b>LiveKit SFrame 256-bit</b>
              </div>
              <div className="node-card-sub">
                Engine: <b>{e2ee.nativeCrypto ? "Native signing and WebCrypto" : "WebCrypto + @noble/post-quantum"}</b>{" "}
                · Key Storage: <b>{e2ee.keychainBacked ? "OS Native Keychain" : isDesktop ? "Unavailable" : "Browser Local Storage"}</b>
              </div>
            </div>

            {groupState && channel && (
              <div className="node-card">
                <div className="node-card-top">
                  <div className="node-card-title">
                    <Lock size={14} style={{ color: "#23a55a" }} />
                    <strong>
                      #{channel.name} · Epoch #{groupState.currentEpoch}
                    </strong>
                  </div>
                  <Button size="sm" variant="secondary" loading={rotating} icon={<RefreshCw size={13} />} onClick={() => void rotateNow()}>
                    Rotate PQ Keys
                  </Button>
                </div>
                <div className="node-card-sub">
                  Admitted devices in epoch: <b>{groupState.roster.length}</b> · Auto-ratchets via X-Wing every 50 messages
                </div>
                {groupState.verificationCode && (
                  <>
                    <small className="set-hint">Channel Epoch Verification Code (compare out-of-band with peers):</small>
                    <div className="e2ee-safety-grid">
                      {groupState.verificationCode.split(" ").map((grp, i) => (
                        <span key={i}>{grp}</span>
                      ))}
                    </div>
                  </>
                )}
              </div>
            )}

            {voiceEpochCode && (
              <div className="node-card">
                <div className="node-card-title">
                  <Shield size={14} style={{ color: "#23a55a" }} />
                  <strong>Active Voice Call Verification Code (SFrame 256-bit)</strong>
                </div>
                <div className="e2ee-safety-grid">
                  {voiceEpochCode.split(" ").map((grp, i) => (
                    <span key={i}>{grp}</span>
                  ))}
                </div>
              </div>
            )}

            {guild?.is_encrypted && (
              <div className="node-card">
                <div className="node-card-top">
                  <strong>Zero-Trust Device Admission Queue ({pendingDevices.length})</strong>
                  <Button size="sm" variant="ghost" loading={loading} icon={<RefreshCw size={13} />} onClick={() => void loadDirectory()}>
                    Refresh
                  </Button>
                </div>
                <p className="set-hint">
                  Verify the device fingerprint with its owner before signing an admission.
                </p>
                {guild.e2ee_admission_mode === "signed_ticket" && !canManage && (
                  <div className="srv-upload-row">
                    <Input placeholder="Single-use ticket from the server owner" value={ticket} onValueChange={setTicket} />
                    <Button disabled={!ticket.trim()} onClick={() => void e2eeManager.redeemTicket(nodeId, guild.id, ticket.trim())
                      .then(() => { setTicket(""); void loadDirectory(); }).catch(err => toast(String(err), "error"))}>Redeem</Button>
                  </div>
                )}
                {pendingDevices.length === 0 ? (
                  <p className="set-hint">No pending device admission requests.</p>
                ) : (
                  pendingDevices.map((d) => (
                    <div key={d.device_id} className="node-subform">
                      <div className="node-card-top">
                        <div>
                          <strong>{d.username}</strong> · <small>{d.device_label}</small>
                          <div className="node-card-sub">
                            Fingerprint: <code>{d.fingerprint ?? "unlinked"}</code>
                            <div>Device {d.device_id}</div>
                          </div>
                        </div>
                        {canManage && (
                          <div className="node-card-actions">
                            {guild.e2ee_admission_mode === "signed_ticket" && (
                              <Button size="sm" onClick={() => void e2eeManager.signAdmission(nodeId, guild.id, d.device_id)
                                .then(proof => navigator.clipboard.writeText(proof)).then(() => toast("Device ticket copied"))
                                .catch(err => toast(String(err), "error"))}>Copy signed ticket</Button>
                            )}
                            <Button
                              size="sm"
                              variant="primary"
                              loading={busyId === d.device_id}
                              icon={<UserCheck size={13} />}
                              onClick={() => void approveDevice(d)}
                            >
                              Approve &amp; Grant Keys
                            </Button>
                            <Button
                              size="sm"
                              variant="danger"
                              loading={busyId === d.device_id}
                              icon={<UserX size={13} />}
                              onClick={() => void rejectDevice(d)}
                            >
                              Reject
                            </Button>
                          </div>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        )}

        {tab === "members" && (
          <div className="node-list">
            {uniqueUsers.length === 0 ? (
              <p className="set-hint">Open an encrypted server to verify member Safety Numbers.</p>
            ) : (
              uniqueUsers.map((u) => {
                const isSelf = u.user_id === selfUserId;
                const trust = e2eeManager.getPeerTrust(nodeId, u.user_id);
                const sn = !isSelf && u.identity_pubkey ? e2eeManager.getSafetyNumberWith(u.identity_pubkey) : null;
                const userDevices = devices.filter((d) => d.user_id === u.user_id);
                return (
                  <div key={u.user_id} className="node-card">
                    <div className="node-card-top">
                      <div className="node-card-title">
                        <strong>{u.username}</strong>
                        {isSelf && <span className="node-tag primary">You</span>}
                        {trust?.verified && (
                          <span className="node-tag pq">
                            <CheckCircle2 size={11} /> Verified
                          </span>
                        )}
                        {trust?.changedWarning && (
                          <span className="node-tag" style={{ background: "var(--bad-soft)", color: "var(--bad)" }}>
                            Key Changed!
                          </span>
                        )}
                      </div>
                      {!isSelf && u.identity_pubkey && !trust?.verified && (
                        <Button
                          size="sm"
                          variant="secondary"
                          icon={<Check size={13} />}
                          onClick={() => {
                            e2eeManager.markPeerVerified(nodeId, u.user_id);
                            toast(`Marked ${u.username} as cryptographically verified`);
                          }}
                        >
                          Mark Verified
                        </Button>
                      )}
                    </div>
                    <div className="node-card-sub">
                      Devices: {userDevices.map((d) => `${d.device_label} (${d.admission_status ?? "none"})`).join(", ")}
                    </div>
                    {sn && (
                      <div className="e2ee-safety-grid">
                        {sn.split(" ").map((g, idx) => (
                          <span key={idx}>{g}</span>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}

        {tab === "vault" && (
          <div className="modal-stack">
            <div className="node-card">
              <div className="node-card-title">
                <KeyRound size={15} />
                <strong>Unified Cryptographic Identity</strong>
              </div>
              <div className="node-card-sub">
                Fingerprint: <code>{e2ee.fingerprint ?? "Initializing..."}</code>
              </div>
              <div className="node-card-sub">
                Device ID: <code>{e2ee.deviceId ?? "—"}</code>
              </div>
              <div className="node-card-sub">
                Active Node: <b>{node ? nodeManager.nodeDisplayName(node) : "Current"}</b>
              </div>
            </div>

            <div className="node-card">
              <div className="node-card-top">
                <strong>My Registered E2EE Devices ({myDevices.filter((d) => !d.revoked_at).length})</strong>
                <Button size="sm" variant="ghost" loading={myDevicesLoading} icon={<RefreshCw size={13} />} onClick={() => void loadMyDevices()}>
                  Refresh
                </Button>
              </div>
              <p className="set-hint">
                Revoking a device permanently removes it from future Post-Quantum key rotations.
              </p>
              {myDevices.filter((d) => !d.revoked_at).length === 0 ? (
                <p className="set-hint">{myDevicesLoading ? "Loading devices…" : "No active E2EE devices registered on this node."}</p>
              ) : (
                myDevices
                  .filter((d) => !d.revoked_at)
                  .map((d) => {
                    const isCurrent = d.id === e2ee.deviceId;
                    const confirming = confirmRevokeId === d.id;
                    return (
                      <div key={d.id} className="node-subform">
                        <div className="node-card-top">
                          <div>
                            <strong>{d.label}</strong>{" "}
                            {isCurrent && <span className="node-tag primary">This device</span>}
                            <div className="node-card-sub">
                              Device <code>{d.id}</code> · Added {new Date(d.created_at * 1000).toLocaleDateString()}
                            </div>
                          </div>
                          <div className="node-card-actions">
                            {confirming ? (
                              <>
                                <Button
                                  size="sm"
                                  variant="danger"
                                  loading={busyId === d.id}
                                  icon={<Trash2 size={13} />}
                                  onClick={() => void revokeMyDevice(d)}
                                >
                                  Confirm revoke
                                </Button>
                                <Button size="sm" variant="ghost" onClick={() => setConfirmRevokeId(null)}>
                                  Cancel
                                </Button>
                              </>
                            ) : (
                              <Button
                                size="sm"
                                variant="danger"
                                icon={<Trash2 size={13} />}
                                onClick={() => setConfirmRevokeId(d.id)}
                              >
                                Revoke
                              </Button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })
              )}
            </div>

            <div className="node-card">
              <strong>Master Recovery Key (Keep Offline!)</strong>
              <p className="set-hint">
                This key encrypts your Zero-Knowledge Vault locally with Argon2id + AES-256-GCM before uploading. The
                server never sees your Recovery Key and cannot decrypt your backup even with root SSH.
              </p>
              <div className="srv-upload-row">
                <Input
                  readOnly
                  value={showRecovery ? (recoveryKey ?? "") : "••••••-••••••-••••••-••••••-••••••-••••••-••••••-••••••"}
                />
                <Button size="sm" variant="secondary" onClick={() => setShowRecovery((s) => !s)}>
                  {showRecovery ? "Hide" : "Reveal"}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<Copy size={13} />}
                  onClick={() => {
                    if (recoveryKey) {
                      void navigator.clipboard?.writeText(recoveryKey);
                      toast("Recovery Key copied — store it offline safely!");
                    }
                  }}
                >
                  Copy
                </Button>
              </div>
              <div className="node-card-actions">
                <Button size="sm" variant="primary" loading={vaultBusy} icon={<UploadCloud size={14} />} onClick={() => void backupVault()}>
                  Backup Encrypted Vault to Node
                </Button>
                <Button size="sm" variant="secondary" onClick={() => void e2eeManager.exportVault(nodeId).then(vault => {
                  const link = document.createElement("a");
                  link.href = URL.createObjectURL(new Blob([JSON.stringify(vault)], {type:"application/json"}));
                  link.download = "tiscord-recovery.json";
                  link.click();
                  window.setTimeout(() => URL.revokeObjectURL(link.href), 5000);
                }).catch(err => toast(String(err), "error"))}>Download encrypted backup</Button>
                <p className="set-hint">For key-only sign-in, save this file and the recovery key separately. The backup restores your identity. Message history keys stay on this device.</p>
              </div>
            </div>

            <div className="node-card">
              <strong>Restore Identity on a New Device</strong>
              <div className="srv-upload-row">
                <Input
                  placeholder="Paste your Recovery Key"
                  value={restoreInput}
                  onValueChange={setRestoreInput}
                />
                <Button size="sm" variant="secondary" loading={vaultBusy} disabled={!restoreInput.trim()} onClick={() => void restoreVault()}>
                  Restore
                </Button>
              </div>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
