/** Sign in, or on the very first visit set the one login this app has. */
import { useState } from "react";
import { api, ApiError } from "../lib/api";
import { Logo } from "../components/Logo";
import { inputCls } from "../components/ui";
import { cn } from "../lib/utils";

export function LoginPage({ configured, fresh }: { configured: boolean; fresh: boolean }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const setup = !configured;
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (setup && password !== confirm) { setErr("The two passwords don’t match"); return; }
    setBusy(true); setErr(null);
    try { await api("POST", setup ? "/api/auth/setup" : "/api/auth/login", { username, password }); location.reload(); }
    catch (x) { setErr((x as ApiError).message); setBusy(false); }
  };
  const field = cn(inputCls, "h-11 text-[14.5px]");
  return (
    <div className="grid min-h-screen place-items-center bg-white px-4">
      <form onSubmit={submit} className="rise w-full max-w-[360px]">
        <Logo height={20} className="mx-auto block text-ink" />
        <h1 className="mt-8 text-center text-[22px] font-semibold tracking-[-0.03em] text-ink">{!setup ? "Sign in" : fresh ? "Welcome to X-Cache" : "Set up your login"}</h1>
        <p className="mt-1.5 text-center text-[13.5px] text-mute">{!setup ? "Your bookmarks are behind this login." : fresh ? "Your X bookmarks, saved and sorted on your own machine. Start by picking a login." : "Pick a username and password. You can change the password later in Settings."}</p>
        <div className="mt-7 space-y-3">
          <label className="block"><span className="mb-1.5 block text-[12.5px] font-semibold text-mute">Username</span>
            <input className={field} value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoCapitalize="none" autoFocus required /></label>
          <label className="block"><span className="mb-1.5 block text-[12.5px] font-semibold text-mute">Password</span>
            <input className={field} type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={setup ? "new-password" : "current-password"} minLength={setup ? 8 : undefined} required /></label>
          {setup && <label className="block"><span className="mb-1.5 block text-[12.5px] font-semibold text-mute">Password again</span>
            <input className={field} type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" required /></label>}
        </div>
        {err && <p role="alert" className="mt-3 text-[13px] text-[#c4320a]">{err}</p>}
        <button type="submit" disabled={busy} className="mt-6 h-11 w-full rounded-full bg-ink text-[14.5px] font-medium text-white transition hover:bg-black disabled:opacity-50">
          {busy ? "One moment…" : setup ? "Create login" : "Sign in"}
        </button>
        {setup && <p className="mt-4 text-center text-[12px] text-faint">At least 8 characters. Only a hash of it is stored.</p>}
      </form>
    </div>
  );
}
