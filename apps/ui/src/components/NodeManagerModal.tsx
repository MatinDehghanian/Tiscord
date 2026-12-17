import { KeyRound, LogIn, Trash2 } from "lucide-react";
import { useState } from "react";
import { type AuthResult, nodeApi } from "../lib/api";
import { hostLabelOf, nodeManager, type NodeState, useNodes } from "../lib/nodes";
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
  const [urlInput, setUrlInput] = useState("");
  const [authNodeId, setAuthNodeId] = useState<string | null>(null);
  const [authMode, setAuthMode] = useState<"login" | "register">("login");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [authBusy, setAuthBusy] = useState(false);
  const [authErr, setAuthErr] = useState("");

  const authNode = nodes.find(n => n.id === authNodeId);

  async function connect() {
    if (!urlInput.trim() || authBusy) return;
    setAuthBusy(true);
    try {
      const account = await nodeManager.addNode(urlInput, { activate: false });
      setUrlInput("");
      setAuthErr("");
      setPassword("");
      setAuthNodeId(account.token ? null : account.id);
      onNodesChanged();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally { setAuthBusy(false); }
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
  return (
    <Modal open={open} onClose={() => {setPassword(""); setAuthNodeId(null); onClose();}} title="Connected accounts" size="md">
      <form className="srv-upload-row" onSubmit={e => {e.preventDefault(); void connect();}}>
        <Input placeholder="Community URL" value={urlInput} onValueChange={setUrlInput} />
        <Button type="submit" disabled={!urlInput.trim() || authBusy}>Add account</Button>
      </form>
      <div className="node-list">
        {nodes.map(n => {
          const isActive = n.id === activeNodeId;
          const needsAuth = !n.token || n.status === "auth_required";
          const isAuthing = authNodeId === n.id;
          const supportsKeyAuth = n.capabilities.includes("key-auth-v1");
          return (
            <div key={n.id} className={"node-card" + (isActive ? " active" : "")}>
              <strong>{n.user?.username ?? "Sign in"} · {nodeManager.nodeDisplayName(n)}</strong>
              <small>{hostLabelOf(n.url)} · {n.status}</small>
                  {n.lastError && n.status !== "online" && <p className="node-err-hint">{n.lastError}</p>}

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
                        Switch
                      </Button>
                    )}
                    {needsAuth && (
                      <Button
                        size="sm"
                        variant="primary"
                        icon={<LogIn size={13} />}
                        onClick={() => {
                          setPassword("");
                          setAuthNodeId(isAuthing ? null : n.id);
                          setAuthErr("");
                        }}
                      >
                        Sign in
                      </Button>
                    )}
                    {nodes.length > 1 && (
                      <Button
                        size="sm"
                        variant="danger"
                        icon={<Trash2 size={13} />}
                        onClick={() => {
                          nodeManager.removeNode(n.id);
                          toast(`Disconnected "${nodeManager.nodeDisplayName(n)}"`);
                          onNodesChanged();
                        }}
                      >
                        Disconnect
                      </Button>
                    )}
                  </div>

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
    </Modal>
  );
}
