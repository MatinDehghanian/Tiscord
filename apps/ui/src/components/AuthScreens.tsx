import { Globe, KeyRound, Lock, User as UserIcon } from "lucide-react";
import { useState } from "react";

import { api, type AuthResult } from "../lib/api";
import { e2eeManager } from "../lib/crypto/e2eeManager";
import { nodeManager } from "../lib/nodes";
import { getServer, normalizeServer, setServer } from "../lib/session";
import { TiscordLogo } from "./TiscordLogo";
import { Button, Input, Segmented, Spinner } from "./ui";

function Brand() {
  return (
    <div className="brand">
      <div className="brand-mark" aria-hidden="true">
        <TiscordLogo size={54} badge />
      </div>
      <h1>Tiscord</h1>
      <p>Fast, lightweight voice &amp; chat with Close Friend remote desktop.</p>
    </div>
  );
}

export function ConnectScreen({ onDone }: { onDone: () => void }) {
  const [url, setUrl] = useState(getServer() || "localhost:8080");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function connect() {
    const norm = normalizeServer(url);
    if (!norm) return setError("Enter your server address");
    setBusy(true);
    setError("");
    try {
      await nodeManager.probeUrl(norm);
      setServer(norm);
      const active = nodeManager.getActiveNode();
      if (active) await nodeManager.refreshNodeInfo(active.id);
      onDone();
    } catch {
      setError("Couldn't reach a Tiscord server at that address");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-page">
      <div className="auth-card">
        <Brand />
        <form className="auth-form" onSubmit={(e) => { e.preventDefault(); void connect(); }}>
          <div className="field">
            <label htmlFor="server">Server address</label>
            <Input
              id="server"
              size="lg"
              icon={<Globe size={16} strokeWidth={1.8} />}
              placeholder="localhost:8080 or chat.example.com"
              value={url}
              onValueChange={setUrl}
              autoFocus
            />
          </div>
          {error && <p className="err-msg" role="alert">{error}</p>}
          <Button type="submit" variant="primary" size="lg" loading={busy} block>
            Continue
          </Button>
        </form>
        <p className="auth-foot">Tiscord remembers this server so you only set it up once.</p>
      </div>
    </div>
  );
}

export function AuthScreen({
  onAuthed,
  onChangeServer,
  canChangeServer,
}: {
  onAuthed: (r: AuthResult) => void;
  onChangeServer: () => void;
  canChangeServer: boolean;
}) {
  const [mode, setMode] = useState("login");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [recovery, setRecovery] = useState("");
  const [backup, setBackup] = useState<File | null>(null);
  const [code, setCode] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [resetDone, setResetDone] = useState(false);
  function switchMode(next: string) {
    setMode(next);
    setPassword("");
    setCode("");
    setConfirmation("");
    setError("");
    setResetDone(false);
  }
  const [keyBusy, setKeyBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit() {
    if (!username.trim() || !password) return;
    setBusy(true);
    setError("");
    try {
      if (mode === "reset") {
        if (password !== confirmation) throw new Error("Passwords do not match");
        await api("/auth/reset-password", "POST", { username: username.trim(), code: code.trim(), new_password: password });
        switchMode("login");
        setResetDone(true);
        return;
      }
      const r = await api<AuthResult>(`/auth/${mode}`, "POST", { username: username.trim(), password });
      onAuthed(r);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  async function submitKeyAuth() {
    const activeId = nodeManager.getActiveNodeId();
    if (!activeId || keyBusy) return;
    setKeyBusy(true);
    setError("");
    try {
      if (backup) {
        if (!recovery.trim() || backup.size > 65536) throw new Error("Select an encrypted backup and enter the recovery key");
        await e2eeManager.importVault(activeId, JSON.parse(await backup.text()), recovery.trim());
      }
      const r = await e2eeManager.authenticateNodeWithKey(activeId, username.trim() || undefined);
      onAuthed(r);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Cryptographic key login failed");
    } finally {
      setKeyBusy(false);
    }
  }

  return (
    <div className="auth-page">
      <div className="auth-card">
        <Brand />
        {mode === "reset" ? <h3>Reset password</h3> : <Segmented
          block
          aria-label="Log in or create account"
          items={[
            { value: "login", label: "Log in" },
            { value: "register", label: "Create account" },
          ]}
          value={mode}
          onValueChange={switchMode}
        />}
        <form className="auth-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <div className="field">
            <label htmlFor="u-input">Username</label>
            <Input
              id="u-input"
              size="lg"
              icon={<UserIcon size={16} strokeWidth={1.8} />}
              placeholder="Enter username"
              value={username}
              onValueChange={setUsername}
              autoComplete="username"
              autoFocus
            />
          </div>
          {mode === "reset" && <div className="field">
            <label htmlFor="recovery-code">One-time recovery code</label>
            <Input id="recovery-code" type="password" autoComplete="off" value={code} onValueChange={setCode} required />
            <p className="set-hint">Use the code you saved from Settings → Password on this server. Key-only accounts can restore a backup from Log in.</p>
          </div>}
          <div className="field">
            <label htmlFor="p-input">{mode === "reset" ? "New password" : "Password"}</label>
            <Input
              id="p-input"
              size="lg"
              icon={<Lock size={16} strokeWidth={1.8} />}
              type="password"
              placeholder={mode !== "login" ? "At least 8 characters" : "Enter password"}
              value={password}
              onValueChange={setPassword}
              autoComplete={mode === "login" ? "current-password" : "new-password"}
            />
          </div>
          {mode === "reset" && <Input type="password" required autoComplete="new-password" placeholder="Confirm new password" aria-label="Confirm new password" value={confirmation} onValueChange={setConfirmation} />}
          {resetDone && <p role="status">Password reset. Log in with your new password and create a fresh recovery code.</p>}
          {error && <p className="err-msg" role="alert">{error}</p>}
          <Button type="submit" variant="primary" size="lg" loading={busy} block>
            {mode === "reset" ? "Reset password" : mode === "login" ? "Log in" : "Create account"}
          </Button>
          {mode !== "register" && <button className="link-btn" type="button" disabled={busy} onClick={() => switchMode(mode === "login" ? "reset" : "login")}>
            {mode === "login" ? "Forgot password?" : "Back to log in"}
          </button>}
          {mode !== "reset" && <>
            <Button
              type="button"
              variant="secondary"
              size="lg"
              loading={keyBusy}
              icon={<KeyRound size={15} strokeWidth={1.9} />}
              onClick={() => void submitKeyAuth()}
              block
            >
              {backup ? "Restore and sign in" : "Continue with Unified Cryptographic Key"}
            </Button>
            <details>
              <summary>Recover a key-only account</summary>
              <label>Encrypted backup <input type="file" accept=".json" onChange={e => setBackup(e.target.files?.[0] ?? null)} /></label>
              <input type="password" autoComplete="off" placeholder="Recovery key" value={recovery} onChange={e => setRecovery(e.target.value)} />
              <p className="set-hint">Select your backup, enter the recovery key, then choose Restore and sign in.</p>
            </details>
          </>}
        </form>
        {canChangeServer && (
          <p className="auth-foot">
            Server: <b>{getServer().replace(/^https?:\/\//, "")}</b> ·{" "}
            <button type="button" className="link-btn" onClick={onChangeServer}>Change</button>
          </p>
        )}
      </div>
    </div>
  );
}

export function Splash({ text = "Connecting…" }: { text?: string }) {
  return (
    <div className="auth-page">
      <div className="splash-box">
        <Spinner size={24} />
        <p>{text}</p>
      </div>
    </div>
  );
}

export function Offline({
  onRetry,
  onChangeServer,
  canChangeServer,
}: {
  onRetry: () => void;
  onChangeServer: () => void;
  canChangeServer: boolean;
}) {
  return (
    <div className="auth-page">
      <div className="auth-card">
        <h2>Can't reach server</h2>
        <p className="auth-foot">Make sure Tiscord server is running and your connection is active.</p>
        <div className="auth-form">
          <Button variant="primary" size="lg" onClick={onRetry} block>Try again</Button>
          {canChangeServer && <Button size="lg" onClick={onChangeServer} block>Change server</Button>}
        </div>
      </div>
    </div>
  );
}
