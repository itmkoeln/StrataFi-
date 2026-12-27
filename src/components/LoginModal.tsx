import React, { useState } from 'react';
import { Eye, EyeOff, KeyRound, Lock, ShieldCheck, AlertCircle, Loader2 } from 'lucide-react';
import type { PqcPublicStatus } from '../types/cluster';

interface LoginModalProps {
  controllerName: string;
  defaultUsername: string;
  pqcStatus?: PqcPublicStatus;
  onAuthenticated: (token: string, username: string) => void;
}

export const LoginModal: React.FC<LoginModalProps> = ({
  controllerName,
  defaultUsername,
  pqcStatus,
  onAuthenticated,
}) => {
  const [username, setUsername] = useState<string>(defaultUsername || 'admin');
  const [password, setPassword] = useState<string>('');
  const [showPw, setShowPw] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password) {
      setError('Bitte Benutzername und Passwort eingeben.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: username.trim(), password }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        token?: string;
        username?: string;
        remainingAttempts?: number;
        error?: string;
      } | null;

      if (!res.ok || !data?.ok || !data.token) {
        const suffix =
          typeof data?.remainingAttempts === 'number'
            ? ` (noch ${data.remainingAttempts} Versuche)`
            : '';
        setError((data?.error ?? 'Anmeldung fehlgeschlagen.') + suffix);
        return;
      }

      onAuthenticated(data.token, data.username ?? username.trim());
    } catch {
      setError('Controller-Authentifizierungsdienst nicht erreichbar.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 backdrop-blur-xs p-4">
      <div className="w-full max-w-md rounded-xl bg-white dark:bg-[#131720] border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden">
        <div className="px-6 py-5 border-b border-slate-200 dark:border-slate-800 flex items-center gap-3">
          <div className="w-10 h-10 rounded-lg bg-[#006FFF]/10 text-[#006FFF] flex items-center justify-center shrink-0">
            <Lock className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white truncate">
              {controllerName || 'StrataFi Controller'}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Post-Quantum-gesicherte Administrator-Anmeldung
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {error && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-3.5 py-2.5 text-xs text-red-700 dark:text-red-300"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              Administrator-Benutzername
            </label>
            <input
              type="text"
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-3 py-2 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
              placeholder="admin"
              required
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              Passwort
            </label>
            <div className="relative">
              <input
                type={showPw ? 'text' : 'password'}
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] pl-3 pr-10 py-2 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
                placeholder="••••••••••••"
                required
              />
              <button
                type="button"
                onClick={() => setShowPw((v) => !v)}
                aria-label={showPw ? 'Passwort verbergen' : 'Passwort anzeigen'}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
              >
                {showPw ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[#006FFF] hover:bg-[#005CE6] disabled:opacity-60 text-white text-sm font-medium transition-colors"
          >
            {submitting ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <KeyRound className="w-4 h-4" />
            )}
            <span>{submitting ? 'Prüfe ML-DSA-87 Sitzung...' : 'Anmelden'}</span>
          </button>

          <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-1.5 text-[11px] text-slate-500 dark:text-slate-400">
            <div className="flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400 font-medium">
              <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
              <span>scrypt (N=32768) + ML-DSA-87 (NIST FIPS 204) Sitzungs-Signatur</span>
            </div>
            {pqcStatus?.mlDsa87Fingerprint && (
              <div className="font-mono text-[10.5px] text-slate-500 dark:text-slate-400 truncate">
                Signer-FP: {pqcStatus.mlDsa87Fingerprint}
              </div>
            )}
          </div>
        </form>
      </div>
    </div>
  );
};
