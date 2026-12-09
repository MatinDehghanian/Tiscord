import { Button, Glass, Input, SegmentedControl, Spinner } from "glisse";
import { useState } from "react";
import { Globe, Lock, User as UserIcon } from "lucide-react";

import { api, type AuthResult } from "../lib/api";
import { getServer, normalizeServer, setServer } from "../lib/session";

function Brand() {
  return (
    <div className="brand">
      <div className="logo">T</div>
      <h1>Tiscord</h1>
      <p>Voice chat that stays out of your way.</p>
    </div>
  );
}

export function ConnectScreen({ onDone }: { onDone: () => void }) {
  const [url, setUrl] = useState(getServer());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function connect() {
    const norm = normalizeServer(url);
    if (!norm) return setError("Enter your server address");
    setBusy(true); setError("");
    try {
      const res = await fetch(norm + "/api/me");
      const ok = res.status === 401 || res.ok; // a Tiscord server answers 401 without a token
      if (!ok) throw new Error();
      setServer(norm);
      onDone();
    } catch {
      setError("Couldn't reach a Tiscord server at that address");
    } finally { setBusy(false); }
  }

  return (
    <div className="center">
      <Glass className="card" variant="regular">
        <Brand />
        <form onSubmit={(e) => { e.preventDefault(); void connect(); }}>
          <label className="field-label" htmlFor="server">Server address</label>
          <Input id="server" size="lg" icon={<Globe size={18} />} placeholder="chat.example.com" value={url} onValueChange={setUrl} autoFocus />
          {error && <p className="error" role="alert">{error}</p>}
          <Button type="submit" variant="filled" size="lg" loading={busy} className="wide">Continue</Button>
        </form>
        <p className="hint">You only enter this once. Tiscord remembers it, and your account is stored on that server.</p>
      </Glass>
    </div>
  );
}

export function AuthScreen({ onAuthed, onChangeServer, canChangeServer }: { onAuthed: (r: AuthResult) => void; onChangeServer: () => void; canChangeServer: boolean }) {
  const [mode, setMode] = useState("login");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit() {
    setBusy(true); setError("");
    try {
      onAuthed(await api<AuthResult>(`/auth/${mode}`, "POST", { username, password }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally { setBusy(false); }
  }

  return (
    <div className="center">
      <Glass className="card" variant="regular">
        <Brand />
        <SegmentedControl aria-label="Log in or register" items={[{ value: "login", label: "Log in" }, { value: "register", label: "Create account" }]} value={mode} onValueChange={setMode} />
        <form onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <Input size="lg" icon={<UserIcon size={18} />} placeholder="Username" value={username} onValueChange={setUsername} autoComplete="username" autoFocus aria-label="Username" />
          <Input size="lg" icon={<Lock size={18} />} type="password" placeholder={mode === "register" ? "Password (8+ characters)" : "Password"} value={password} onValueChange={setPassword} autoComplete={mode === "login" ? "current-password" : "new-password"} aria-label="Password" />
          {error && <p className="error" role="alert">{error}</p>}
          <Button type="submit" variant="filled" size="lg" loading={busy} className="wide">{mode === "login" ? "Log in" : "Create account"}</Button>
        </form>
        {canChangeServer && (
          <p className="hint">Server: {getServer().replace(/^https?:\/\//, "")} · <button className="link" onClick={onChangeServer}>Change</button></p>
        )}
      </Glass>
    </div>
  );
}

export function Splash({ text = "Connecting…" }: { text?: string }) {
  return <div className="center"><div className="splash"><Spinner size="lg" /><p>{text}</p></div></div>;
}

export function Offline({ onRetry, onChangeServer, canChangeServer }: { onRetry: () => void; onChangeServer: () => void; canChangeServer: boolean }) {
  return (
    <div className="center">
      <Glass className="card" variant="regular">
        <h2>Can't reach your server</h2>
        <p className="hint">You're still signed in. Check your connection or that the server is running.</p>
        <Button variant="filled" size="lg" onClick={onRetry} className="wide">Try again</Button>
        {canChangeServer && <Button size="lg" onClick={onChangeServer} className="wide">Change server</Button>}
      </Glass>
    </div>
  );
}
