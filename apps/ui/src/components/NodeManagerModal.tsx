import {
  CheckCircle2,
  Globe,
  KeyRound,
  Lock,
  LogIn,
  Plus,
  RefreshCw,
  Server,
  Shield,
  Trash2,
  Wifi,
  WifiOff,
} from "lucide-react";
import { useState } from "react";

import { version as clientVersion } from "../../package.json";
import { type AuthResult, nodeApi } from "../lib/api";
import {
  countryDisplayName,
  hostLabelOf,
  type NodeInfo,
  nodeManager,
  type NodeState,
  useNodes,
} from "../lib/nodes";
import { HybridSetup } from "./Hybrid";
import { toast } from "../lib/toast";
import { Button, Input, Modal, Segmented } from "./ui";

export function NodeManagerModal({
  open,
  onClose,
  onNodesChanged,
  onKeyAuthNode,
  hasKeyIdentity,
}: {
  open: boolean;
  onClose: () => void;
  onNodesChanged: () => void;
  /** Optional hook wired in Step 3 for 1-click Cryptographic Identity authentication on a node. */
  onKeyAuthNode?: (nodeId: string, preferredUsername?: string) => Promise<void>;
  hasKeyIdentity?: boolean;
}) {
  const { nodes, activeNodeId } = useNodes();
  const [tab, setTab] = useState<"list" | "add">("list");

  // Add node wizard state
  const [urlInput, setUrlInput] = useState("");
  const [customName, setCustomName] = useState("");
  const [fallbacksInput, setFallbacksInput] = useState("");
  const [probing, setProbing] = useState(false);
  const [probed, setProbed] = useState<{ url: string; info: NodeInfo | null; latencyMs: number } | null>(null);
  const [probeErr, setProbeErr] = useState("");

  // Inline auth on a newly added or auth_required node
  const [authNodeId, setAuthNodeId] = useState<string | null>(null);
  const [authMode, setAuthMode] = useState<"login" | "register">("login");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [authBusy, setAuthBusy] = useState(false);
  const [authErr, setAuthErr] = useState("");

  // Editing fallback endpoints / custom label on an existing node
  const [editingNodeId, setEditingNodeId] = useState<string | null>(null);
  const [editLabel, setEditLabel] = useState("");
  const [editFallbacks, setEditFallbacks] = useState("");
  const [refreshingId, setRefreshingId] = useState<string | null>(null);

  const authNode = nodes.find((n) => n.id === authNodeId) ?? null;

  async function probeNewNode() {
    if (!urlInput.trim() || probing) return;
    setProbing(true);
    setProbeErr("");
    setProbed(null);
    try {
      const res = await nodeManager.probeUrl(urlInput);
      setProbed(res);
    } catch (e) {
      setProbeErr(e instanceof Error ? e.message : "Could not reach node");
    } finally {
      setProbing(false);
    }
  }

  async function saveNewNode() {
    if (!urlInput.trim() || probing) return;
    setProbing(true);
    setProbeErr("");
    try {
      const fallbacks = fallbacksInput
        .split(/[\n,]/)
        .map((s) => s.trim())
        .filter(Boolean);
      const added = await nodeManager.addNode(urlInput, {
        customName: customName.trim(),
        fallbackUrls: fallbacks,
        activate: false,
      });
      setUrlInput("");
      setCustomName("");
      setFallbacksInput("");
      setProbed(null);
      toast(`Added node "${nodeManager.nodeDisplayName(added)}"`);
      if (!added.token) {
        setAuthNodeId(added.id);
        setAuthMode("login");
        setAuthErr("");
      }
      setTab("list");
      onNodesChanged();
    } catch (e) {
      setProbeErr(e instanceof Error ? e.message : "Failed to add node");
    } finally {
      setProbing(false);
    }
  }

  async function submitPasswordAuth() {
    if (!authNode || !username.trim() || !password || authBusy) return;
    setAuthBusy(true);
    setAuthErr("");
    try {
      const res = await nodeApi<AuthResult>(authNode.id, `/auth/${authMode}`, "POST", {
        username: username.trim(),
        password,
      });
      nodeManager.setNodeAuth(authNode.id, res.token, res.user);
      setUsername("");
      setPassword("");
      setAuthNodeId(null);
      toast(`Connected to ${nodeManager.nodeDisplayName(authNode)} as ${res.user.username}`);
      onNodesChanged();
    } catch (e) {
      setAuthErr(e instanceof Error ? e.message : "Authentication failed");
    } finally {
      setAuthBusy(false);
    }
  }

  async function submitKeyAuth(node: NodeState) {
    if (!onKeyAuthNode || authBusy) return;
    setAuthBusy(true);
    setAuthErr("");
    try {
      await onKeyAuthNode(node.id, username.trim() || node.user?.username || undefined);
      setAuthNodeId(null);
      toast(`Signed into ${nodeManager.nodeDisplayName(node)} with your Cryptographic Identity`);
      onNodesChanged();
    } catch (e) {
      setAuthErr(e instanceof Error ? e.message : "Key authentication failed");
    } finally {
      setAuthBusy(false);
    }
  }

  function startEdit(n: NodeState) {
    setEditingNodeId(n.id);
    setEditLabel(n.customName || "");
    setEditFallbacks(n.fallbackUrls.join("\n"));
  }

  function saveEdit(nodeId: string) {
    const fbs = editFallbacks
      .split(/[\n,]/)
      .map((s) => s.trim())
      .filter(Boolean);
    nodeManager.updateNodeConfig(nodeId, { customName: editLabel.trim(), fallbackUrls: fbs });
    setEditingNodeId(null);
    toast("Node settings updated");
    void nodeManager.refreshNodeInfo(nodeId);
  }

  async function refreshOne(nodeId: string) {
    setRefreshingId(nodeId);
    try {
      await nodeManager.refreshNodeInfo(nodeId);
      const n = nodeManager.getNode(nodeId);
      if (n?.token && n.status === "offline") {
        nodeManager.connectSocket(nodeId);
      }
    } finally {
      setRefreshingId(null);
    }
  }

  return (
    <Modal open={open} onClose={onClose} title="Network Nodes (Multi-Region)" size="md">
      <div className="modal-stack">
        <div className="node-card-title">
          <strong>Client v{clientVersion}</strong>
          <span className="set-hint">Each node runs its own server version.</span>
        </div>

        <Segmented
          block
          aria-label="Nodes list or add node"
          items={[
            { value: "list", label: `My Nodes (${nodes.length})` },
            { value: "add", label: "+ Add Node" },
          ]}
          value={tab}
          onValueChange={(v) => {
            setTab(v as "list" | "add");
            setProbeErr("");
          }}
        />

        {tab === "list" ? (
          <div className="node-list">
            {nodes.map((n) => {
              const isActive = n.id === activeNodeId;
              const isOnline = n.status === "online";
              const needsAuth = !n.token || n.status === "auth_required";
              const isEditing = editingNodeId === n.id;
              const isAuthing = authNodeId === n.id;
              const supportsKeyAuth = n.capabilities.includes("key-auth-v1");
              const supportsPq = n.capabilities.includes("pq-e2ee-v1");

              return (
                <div key={n.id} className={"node-card" + (isActive ? " active" : "") + (n.status === "offline" ? " offline" : "")}>
                  <div className="node-card-top">
                    <div className="node-card-title">
                      <span className={`node-dot ${n.status}`} title={n.status} />
                      {n.countryCode && <span className="node-cc-pill">{n.countryCode}</span>}
                      <strong>{nodeManager.nodeDisplayName(n)}</strong>
                      <span className="node-tag">Server {nodeManager.nodeVersionLabel(n)}</span>
                      {isActive && <span className="node-tag primary">Active</span>}
                      {supportsPq && (
                        <span className="node-tag pq" title="Supports Post-Quantum E2EE (X-Wing ML-KEM-768)">
                          <Lock size={10} strokeWidth={2.2} /> PQ-E2EE
                        </span>
                      )}
                    </div>
                    <div className="node-card-meta">
                      {n.latencyMs !== null ? (
                        <span className="node-ping">
                          <Wifi size={12} strokeWidth={2} /> {n.latencyMs}ms
                        </span>
                      ) : (
                        <span className="node-ping off">
                          <WifiOff size={12} strokeWidth={2} /> {needsAuth ? "Signed out" : "Offline"}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="node-card-sub">
                    <span>{hostLabelOf(n.activeUrl || n.url)}</span>
                    {n.region && <span> · {n.region}</span>}
                    {n.countryCode && <span> · {countryDisplayName(n.countryCode)}</span>}
                    {n.user && <span> · @{n.user.username}</span>}
                    {n.fallbackUrls.length > 0 && <span> · +{n.fallbackUrls.length} fallback</span>}
                  </div>

                  {isActive && n.token && n.user && n.serverNodeId &&
                    n.capabilities.includes("hybrid-discovery-v1") && <HybridSetup node={n} />}
                  {n.lastError && !isOnline && <p className="node-err-hint">{n.lastError}</p>}

                  <div className="node-card-actions">
                    {!isActive && n.token && (
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => {
                          nodeManager.setActiveNode(n.id);
                          onNodesChanged();
                        }}
                      >
                        Focus
                      </Button>
                    )}
                    {needsAuth && (
                      <Button
                        size="sm"
                        variant="primary"
                        icon={<LogIn size={13} />}
                        onClick={() => {
                          setAuthNodeId(isAuthing ? null : n.id);
                          setAuthErr("");
                        }}
                      >
                        Sign in
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      loading={refreshingId === n.id}
                      icon={<RefreshCw size={13} />}
                      onClick={() => void refreshOne(n.id)}
                    >
                      Ping
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => (isEditing ? setEditingNodeId(null) : startEdit(n))}>
                      {isEditing ? "Cancel" : "Endpoints"}
                    </Button>
                    {nodes.length > 1 && (
                      <Button
                        size="sm"
                        variant="danger"
                        icon={<Trash2 size={13} />}
                        onClick={() => {
                          nodeManager.removeNode(n.id);
                          toast(`Removed node "${nodeManager.nodeDisplayName(n)}"`);
                          onNodesChanged();
                        }}
                      >
                        Remove
                      </Button>
                    )}
                  </div>

                  {isEditing && (
                    <div className="node-subform">
                      <div className="field">
                        <label>Custom display name (optional)</label>
                        <Input
                          placeholder="e.g. Iran Home, Germany Gaming"
                          value={editLabel}
                          onValueChange={setEditLabel}
                        />
                      </div>
                      <div className="field">
                        <label>Fallback endpoints (one per line — used if primary DNS/URL fails)</label>
                        <textarea
                          className="ui-textarea"
                          rows={2}
                          placeholder="https://backup.example.ir&#10;https://1.2.3.4:8443"
                          value={editFallbacks}
                          onChange={(e) => setEditFallbacks(e.target.value)}
                        />
                      </div>
                      <div className="ui-dialog-actions">
                        <Button size="sm" variant="ghost" onClick={() => setEditingNodeId(null)}>Cancel</Button>
                        <Button size="sm" variant="primary" onClick={() => saveEdit(n.id)}>Save</Button>
                      </div>
                    </div>
                  )}

                  {isAuthing && (
                    <div className="node-subform">
                      {hasKeyIdentity && supportsKeyAuth && onKeyAuthNode && (
                        <div className="node-keyauth-box">
                          <div className="node-keyauth-info">
                            <KeyRound size={15} strokeWidth={2} />
                            <div>
                              <strong>1-Click Unified Identity Sign-In</strong>
                              <small>Authenticate with your local cryptographic key — no password shared with this node.</small>
                            </div>
                          </div>
                          <div className="srv-upload-row">
                            <Input
                              placeholder="Preferred username (for first-time signup)"
                              value={username}
                              onValueChange={setUsername}
                            />
                            <Button
                              size="sm"
                              variant="primary"
                              loading={authBusy}
                              onClick={() => void submitKeyAuth(n)}
                            >
                              Sign in with Key
                            </Button>
                          </div>
                        </div>
                      )}

                      <Segmented
                        block
                        aria-label="Password login or register"
                        items={[
                          { value: "login", label: "Password Login" },
                          { value: "register", label: "Create Account" },
                        ]}
                        value={authMode}
                        onValueChange={(v) => {
                          setAuthMode(v as "login" | "register");
                          setAuthErr("");
                        }}
                      />
                      <form
                        className="modal-stack"
                        onSubmit={(e) => {
                          e.preventDefault();
                          void submitPasswordAuth();
                        }}
                      >
                        <Input placeholder="Username" value={username} onValueChange={setUsername} />
                        <Input
                          type="password"
                          placeholder={authMode === "register" ? "Password (8+ chars)" : "Password"}
                          value={password}
                          onValueChange={setPassword}
                        />
                        {authErr && <p className="err-msg">{authErr}</p>}
                        <div className="ui-dialog-actions">
                          <Button size="sm" variant="ghost" onClick={() => setAuthNodeId(null)}>Cancel</Button>
                          <Button type="submit" size="sm" variant="primary" loading={authBusy} disabled={!username.trim() || !password}>
                            {authMode === "login" ? "Log in" : "Register"}
                          </Button>
                        </div>
                      </form>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <form
            className="modal-stack"
            onSubmit={(e) => {
              e.preventDefault();
              void saveNewNode();
            }}
          >
            <div className="field">
              <label htmlFor="new-node-url">Node address</label>
              <div className="srv-upload-row">
                <Input
                  id="new-node-url"
                  icon={<Globe size={15} strokeWidth={1.8} />}
                  placeholder="e.g. ir.mydomain.ir or de.mydomain.com or localhost:8081"
                  value={urlInput}
                  onValueChange={(v) => {
                    setUrlInput(v);
                    setProbed(null);
                    setProbeErr("");
                  }}
                  autoFocus
                />
                <Button type="button" variant="secondary" loading={probing} disabled={!urlInput.trim()} onClick={() => void probeNewNode()}>
                  Test
                </Button>
              </div>
            </div>

            {probed && (
              <div className="node-probe-ok">
                <CheckCircle2 size={15} strokeWidth={2} />
                <div>
                  <strong>
                    {probed.info?.name || hostLabelOf(probed.url)}
                    {probed.info?.country_code ? ` (${probed.info.country_code})` : ""}
                  </strong>
                  <small>
                    Reachable · {probed.latencyMs}ms
                    {probed.info?.region ? ` · ${probed.info.region}` : ""}
                    {probed.info?.capabilities.includes("pq-e2ee-v1") ? " · PQ-E2EE ready" : ""}
                  </small>
                </div>
              </div>
            )}

            <div className="field">
              <label htmlFor="new-node-label">Custom label (optional)</label>
              <Input
                id="new-node-label"
                icon={<Server size={15} strokeWidth={1.8} />}
                placeholder="e.g. Iran Private Node, EU Gaming Node"
                value={customName}
                onValueChange={setCustomName}
              />
            </div>

            <div className="field">
              <label htmlFor="new-node-fb">Fallback URLs (optional — for DNS / routing outages)</label>
              <textarea
                id="new-node-fb"
                className="ui-textarea"
                rows={2}
                placeholder="One per line, e.g. https://backup.example.ir"
                value={fallbacksInput}
                onChange={(e) => setFallbacksInput(e.target.value)}
              />
            </div>

            {probeErr && <p className="err-msg" role="alert">{probeErr}</p>}

            <div className="quota-banner">
              <Shield size={14} strokeWidth={2} />
              <span>
                Each node stores its own guilds &amp; LiveKit media independently. Adding a node never exposes your
                credentials from other nodes.
              </span>
            </div>

            <Button type="submit" variant="primary" loading={probing} disabled={!urlInput.trim()} icon={<Plus size={15} />} block>
              Add Node
            </Button>
          </form>
        )}
      </div>
    </Modal>
  );
}
