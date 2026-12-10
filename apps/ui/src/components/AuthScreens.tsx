import { Globe, Lock, User as UserIcon } from "lucide-react";
import { useState } from "react";

import { api, type AuthResult } from "../lib/api";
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
      const res = await fetch(norm + "/api/me");
      const ok = res.status === 401 || res.ok;
      if (!ok) throw new Error();
      setServer(norm);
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
  const [error, setError] = useState("");

  async function submit() {
    if (!username.trim() || !password) return;
    setBusy(true);
    setError("");
    try {
      onAuthed(await api<AuthResult>(`/auth/${mode}`, "POST", { username: username.trim(), password }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-page">
      <div className="auth-card">
        <Brand />
        <Segmented
          block
          aria-label="Log in or create account"
          items={[
            { value: "login", label: "Log in" },
            { value: "register", label: "Create account" },
          ]}
          value={mode}
          onValueChange={(m) => { setMode(m); setError(""); }}
        />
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
          <div className="field">
            <label htmlFor="p-input">Password</label>
            <Input
              id="p-input"
              size="lg"
              icon={<Lock size={16} strokeWidth={1.8} />}
              type="password"
              placeholder={mode === "register" ? "At least 8 characters" : "Enter password"}
              value={password}
              onValueChange={setPassword}
              autoComplete={mode === "login" ? "current-password" : "new-password"}
            />
          </div>
          {error && <p className="err-msg" role="alert">{error}</p>}
          <Button type="submit" variant="primary" size="lg" loading={busy} block>
            {mode === "login" ? "Log in" : "Create account"}
          </Button>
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
