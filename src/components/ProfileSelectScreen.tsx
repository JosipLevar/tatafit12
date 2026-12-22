import React, { useState, useEffect } from 'react';
import { User } from 'firebase/auth';
import {
  Lock,
  ShieldCheck,
  KeyRound,
  CheckCircle2,
  AlertCircle,
  Cloud,
  Loader2,
  LogOut,
  Unlock,
} from 'lucide-react';
import { ProfileId } from '../types/workout';
import { setActiveProfileSession } from '../utils/storage';
import { getAuthHeaders } from '../utils/authClient';
import { signInWithGoogle } from '../firebase';

interface ProfileSelectScreenProps {
  firebaseUser: User | null;
  isProfileLocked: boolean;
  onAuthenticated: (profileId: ProfileId) => void;
  onFullSignOut: () => Promise<void>;
}

interface AuthStatusResponse {
  success?: boolean;
  mode?: 'production' | 'development';
  authRequired?: boolean;
  firebaseConfigured?: boolean;
  devLocalPinEnabled?: boolean;
  hasPin?: boolean;
}

export const ProfileSelectScreen: React.FC<ProfileSelectScreenProps> = ({
  firebaseUser,
  isProfileLocked,
  onAuthenticated,
  onFullSignOut,
}) => {
  const [devLocalPinEnabled, setDevLocalPinEnabled] = useState<boolean>(false);
  const [hasPin, setHasPin] = useState<boolean>(false);
  const [firebaseConfigured, setFirebaseConfigured] = useState<boolean>(true);
  const [loadingStatus, setLoadingStatus] = useState<boolean>(true);
  const [showPinForm, setShowPinForm] = useState<boolean>(false);
  const [pin, setPin] = useState<string>('');
  const [confirmPin, setConfirmPin] = useState<string>('');
  const [bootstrapCode, setBootstrapCode] = useState<string>('');
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [googleLoading, setGoogleLoading] = useState<boolean>(false);
  const [signingOut, setSigningOut] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const loadProfileStatus = async () => {
      setLoadingStatus(true);
      try {
        const res = await fetch('/api/profiles/status');
        const json: AuthStatusResponse = await res.json();
        if (active && json?.success) {
          const pinEnabled = Boolean(json.devLocalPinEnabled);
          setDevLocalPinEnabled(pinEnabled);
          setHasPin(Boolean(json.hasPin));
          setFirebaseConfigured(json.firebaseConfigured !== false);
          if (pinEnabled && json.hasPin && !firebaseUser) {
            setShowPinForm(true);
          }
        }
      } catch {
        // fail-safe: keep devLocalPinEnabled=false
      } finally {
        if (active) setLoadingStatus(false);
      }
    };
    loadProfileStatus();
    return () => {
      active = false;
    };
  }, [firebaseUser]);

  const handleGoogleSignIn = async () => {
    if (googleLoading) return;
    setErrorMsg(null);
    setGoogleLoading(true);
    try {
      const cred = await signInWithGoogle();
      if (!cred.user?.emailVerified) {
        setErrorMsg('Tvoj Google račun nema verificiranu e-mail adresu.');
        return;
      }
      setActiveProfileSession('joza', '', true);
      onAuthenticated('joza');
    } catch (err: any) {
      const code = err?.code || '';
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        setErrorMsg('Prijava s Googleom je otkazana. Pokušaj ponovno kad budeš spreman.');
      } else if (code === 'auth/popup-blocked') {
        setErrorMsg(
          'Preglednik je blokirao skočni prozor za Google prijavu. Dopusti pop-up i pokušaj ponovno.'
        );
      } else {
        console.error('Google sign-in failed:', { code, message: err?.message, error: err });
        setErrorMsg(
          code
            ? `Google prijava nije uspjela (\${code}). Provjeri Firebase Authentication postavke i dopuštenu domenu aplikacije.`
            : 'Google prijava nije uspjela. Provjeri konzolu preglednika za detalje.'
        );
      }
    } finally {
      setGoogleLoading(false);
    }
  };

  const handleUnlockActiveGoogleSession = () => {
    if (!firebaseUser?.emailVerified) return;
    setActiveProfileSession('joza', '', true);
    onAuthenticated('joza');
  };

  const handleSignOutClick = async () => {
    if (signingOut) return;
    setSigningOut(true);
    setErrorMsg(null);
    try {
      await onFullSignOut();
    } catch {
      setErrorMsg('Greška pri potpunoj odjavi s Google računa.');
    } finally {
      setSigningOut(false);
    }
  };

  const handlePinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || !devLocalPinEnabled) return;
    setErrorMsg(null);

    const cleanPin = pin.trim();
    if (!/^\d{4,6}$/.test(cleanPin)) {
      setErrorMsg('Unesi 4 do 6 znamenki (samo brojevi).');
      return;
    }

    if (!hasPin && cleanPin !== confirmPin.trim()) {
      setErrorMsg('PIN-ovi se ne podudaraju. Provjeri oba polja.');
      return;
    }

    setSubmitting(true);
    try {
      const endpoint = hasPin ? '/api/profiles/verify-pin' : '/api/profiles/set-pin';
      const authHeaders = await getAuthHeaders('joza');
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...authHeaders,
        },
        body: JSON.stringify({
          profileId: 'joza',
          pin: cleanPin,
          ...(!hasPin && bootstrapCode.trim() ? { bootstrapCode: bootstrapCode.trim() } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok || typeof data.token !== 'string' || !data.token) {
        setErrorMsg(data.error || 'Neuspješna prijava. Provjeri PIN.');
        return;
      }

      // Session token is stored strictly in memory (never in localStorage/sessionStorage)
      setActiveProfileSession('joza', data.token, false);
      onAuthenticated('joza');
    } catch {
      setErrorMsg('Greška veze s poslužiteljem. Pokušaj ponovno.');
    } finally {
      setSubmitting(false);
    }
  };

  const hasVerifiedGoogleUser = Boolean(firebaseUser && firebaseUser.emailVerified);

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col items-center justify-center p-4 sm:p-6">
      <div className="w-full max-w-md space-y-6 animate-in fade-in duration-300">
        {/* Brand Header */}
        <div className="text-center space-y-2.5">
          <div className="inline-flex items-center justify-center w-14 h-14 rounded-2xl bg-gradient-to-br from-amber-500 to-emerald-600 text-slate-950 font-black text-2xl shadow-xl shadow-amber-500/20">
            TF
          </div>
          <h1 className="text-2xl sm:text-3xl font-black tracking-tight text-white">TataFit</h1>
          <p className="text-xs sm:text-sm text-slate-400 max-w-sm mx-auto leading-relaxed">
            Osobni sustav za trening snage, mobilnosti i oporavka
          </p>
        </div>

        {/* Primary Auth Card */}
        <div className="bg-slate-900 border border-slate-800 rounded-3xl p-6 shadow-2xl space-y-5">
          {hasVerifiedGoogleUser ? (
            <div className="space-y-4">
              <div className="text-center space-y-1.5">
                <div className="inline-flex items-center justify-center w-12 h-12 rounded-2xl bg-amber-500/15 border border-amber-500/30 text-amber-400 mb-1">
                  <Lock className="w-6 h-6" />
                </div>
                <h2 className="text-lg font-extrabold text-white">
                  {isProfileLocked ? 'Profil je zaključan' : 'Aktivna Google prijava'}
                </h2>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Prijavljen račun:{' '}
                  <span className="font-mono font-semibold text-emerald-300 break-all">
                    {firebaseUser?.email}
                  </span>
                </p>
              </div>

              {errorMsg && (
                <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/40 text-rose-300 text-xs flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{errorMsg}</span>
                </div>
              )}

              <button
                type="button"
                onClick={handleUnlockActiveGoogleSession}
                className="w-full py-3.5 px-4 rounded-2xl bg-gradient-to-r from-emerald-500 to-teal-500 hover:opacity-95 text-slate-950 font-black text-sm flex items-center justify-center gap-2 shadow-lg shadow-emerald-500/15 transition-all cursor-pointer"
              >
                <Unlock className="w-4 h-4 stroke-[2.5]" />
                <span>Otključaj profil</span>
              </button>

              <button
                type="button"
                onClick={handleSignOutClick}
                disabled={signingOut}
                className="w-full py-3 px-4 rounded-2xl bg-slate-950 hover:bg-slate-800 border border-slate-700 text-slate-300 hover:text-rose-300 font-bold text-xs flex items-center justify-center gap-2 transition-colors disabled:opacity-50 cursor-pointer"
              >
                {signingOut ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <LogOut className="w-3.5 h-3.5" />
                )}
                <span>Potpuna odjava s Google računa</span>
              </button>
            </div>
          ) : (
            <>
              <div className="text-center space-y-1.5">
                <div className="inline-flex items-center justify-center w-12 h-12 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 mb-1">
                  <Cloud className="w-6 h-6" />
                </div>
                <h2 className="text-lg font-extrabold text-white">Sigurna Cloud Prijava</h2>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Prijavi se s Google računom za pristup svom profilu i Firestore bazi.
                  Tvoji podaci su vezani isključivo uz tvoj verificirani Google račun.
                </p>
              </div>

              {!firebaseConfigured && (
                <div className="p-3 rounded-xl bg-amber-500/15 border border-amber-500/40 text-amber-200 text-xs flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>
                    Firebase konfiguracija na poslužitelju nije valjana. Pristup je privremeno
                    blokiran (fail-closed).
                  </span>
                </div>
              )}

              {errorMsg && (
                <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/40 text-rose-300 text-xs flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{errorMsg}</span>
                </div>
              )}

              <button
                type="button"
                onClick={handleGoogleSignIn}
                disabled={googleLoading || !firebaseConfigured}
                className="w-full py-3.5 px-4 rounded-2xl bg-gradient-to-r from-emerald-500 to-teal-500 hover:opacity-95 text-slate-950 font-black text-sm flex items-center justify-center gap-2.5 shadow-lg shadow-emerald-500/15 transition-all disabled:opacity-50 cursor-pointer"
              >
                {googleLoading ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Cloud className="w-4 h-4 stroke-[2.5]" />
                )}
                <span>{googleLoading ? 'Povezivanje s Googleom...' : 'Prijava s Googleom'}</span>
              </button>

              {/* Development-only PIN fallback (never shown in production) */}
              {devLocalPinEnabled && (
                <div className="pt-3 border-t border-slate-800/80 space-y-3">
                  {!showPinForm ? (
                    <button
                      type="button"
                      onClick={() => setShowPinForm(true)}
                      className="w-full py-2 text-[11px] font-semibold text-slate-400 hover:text-slate-200 flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                    >
                      <KeyRound className="w-3.5 h-3.5" />
                      <span>Razvojni lokalni PIN pristup</span>
                    </button>
                  ) : (
                    <form onSubmit={handlePinSubmit} className="space-y-3">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-slate-300 flex items-center gap-1.5">
                          {hasPin ? (
                            <Lock className="w-3.5 h-3.5 text-amber-400" />
                          ) : (
                            <KeyRound className="w-3.5 h-3.5 text-amber-400" />
                          )}
                          {hasPin ? 'Razvojni lokalni PIN' : 'Postavi razvojni PIN'}
                        </span>
                        <button
                          type="button"
                          onClick={() => setShowPinForm(false)}
                          className="text-[11px] text-slate-500 hover:text-slate-300 cursor-pointer"
                        >
                          Sakrij
                        </button>
                      </div>

                      <input
                        type="password"
                        inputMode="numeric"
                        pattern="\d*"
                        maxLength={6}
                        value={pin}
                        onChange={e => setPin(e.target.value.replace(/\D/g, ''))}
                        placeholder="••••"
                        className="w-full text-center tracking-[0.5em] text-xl font-mono font-black py-2.5 px-4 rounded-xl bg-slate-950 border border-slate-800 focus:border-amber-400 outline-none text-white"
                      />

                      {!hasPin && (
                        <>
                          <input
                            type="password"
                            inputMode="numeric"
                            pattern="\d*"
                            maxLength={6}
                            value={confirmPin}
                            onChange={e => setConfirmPin(e.target.value.replace(/\D/g, ''))}
                            placeholder="Potvrdi PIN"
                            className="w-full text-center tracking-[0.35em] text-base font-mono font-bold py-2.5 px-4 rounded-xl bg-slate-950 border border-slate-800 focus:border-emerald-400 outline-none text-white"
                          />
                          <input
                            type="password"
                            value={bootstrapCode}
                            onChange={e => setBootstrapCode(e.target.value)}
                            placeholder="Razvojni bootstrap kod (DEV_PIN_BOOTSTRAP_CODE)"
                            className="w-full text-xs font-mono py-2.5 px-3 rounded-xl bg-slate-950 border border-slate-800 focus:border-amber-400 outline-none text-white placeholder:text-slate-600"
                          />
                        </>
                      )}

                      <button
                        type="submit"
                        disabled={submitting || loadingStatus}
                        className="w-full py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-bold text-xs flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50 cursor-pointer"
                      >
                        {hasPin ? (
                          <ShieldCheck className="w-4 h-4 text-amber-400" />
                        ) : (
                          <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                        )}
                        <span>
                          {submitting
                            ? 'Provjeravam...'
                            : hasPin
                            ? 'Otključaj PIN-om'
                            : 'Postavi PIN & Uđi'}
                        </span>
                      </button>
                    </form>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
