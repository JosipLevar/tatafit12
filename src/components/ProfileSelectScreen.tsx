import React, { useState, useEffect } from 'react';
import {
  Lock,
  ShieldCheck,
  KeyRound,
  CheckCircle2,
  AlertCircle,
  ArrowRight,
  Cloud,
  Loader2,
} from 'lucide-react';
import { ProfileId, ProfileMeta } from '../types/workout';
import { setActiveProfileSession } from '../utils/storage';
import { signInWithGoogle } from '../firebase';

interface ProfileSelectScreenProps {
  onAuthenticated: (profileId: ProfileId) => void;
}

const DEFAULT_JOZA_PROFILE: ProfileMeta = {
  id: 'joza',
  displayName: 'Joža',
  roleLabel: 'Tata · Osobni Plan',
  subtitle: 'Prilagođeni kućni treninzi za leđa, kuk, snagu i kondiciju',
  hasHealthProfile: true,
  hasPin: false,
};

export const ProfileSelectScreen: React.FC<ProfileSelectScreenProps> = ({ onAuthenticated }) => {
  const [profile, setProfile] = useState<ProfileMeta>(DEFAULT_JOZA_PROFILE);
  const [loadingStatus, setLoadingStatus] = useState<boolean>(true);
  const [showPinForm, setShowPinForm] = useState<boolean>(false);
  const [pin, setPin] = useState<string>('');
  const [confirmPin, setConfirmPin] = useState<string>('');
  const [rememberDevice, setRememberDevice] = useState<boolean>(true);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [googleLoading, setGoogleLoading] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const loadProfileStatus = async () => {
      setLoadingStatus(true);
      try {
        const res = await fetch('/api/profiles/status');
        const json = await res.json();
        if (active && json?.success && Array.isArray(json.profiles)) {
          const joza = json.profiles.find((p: ProfileMeta) => p.id === 'joza');
          if (joza) {
            setProfile(joza);
            if (joza.hasPin) setShowPinForm(true);
          }
        }
      } catch {
        // keep fallback metadata
      } finally {
        if (active) setLoadingStatus(false);
      }
    };
    loadProfileStatus();
    return () => {
      active = false;
    };
  }, []);

  const handleGoogleSignIn = async () => {
    if (googleLoading) return;
    setErrorMsg(null);
    setGoogleLoading(true);
    try {
      await signInWithGoogle();
      setActiveProfileSession('joza', '', true);
      onAuthenticated('joza');
    } catch (err: any) {
      const code = err?.code || '';
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        setErrorMsg('Prijava s Googleom je otkazana. Pokušaj ponovno kad budeš spreman.');
      } else if (code === 'auth/popup-blocked') {
        setErrorMsg('Preglednik je blokirao skočni prozor za Google prijavu. Dopusti pop-up i pokušaj ponovno.');
      } else {
        setErrorMsg('Nije uspjela Google prijava. Pokušaj ponovno ili uđi lokalno.');
      }
    } finally {
      setGoogleLoading(false);
    }
  };

  const handleEnterWithoutPin = () => {
    setActiveProfileSession('joza', '', rememberDevice);
    onAuthenticated('joza');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setErrorMsg(null);

    const cleanPin = pin.trim();
    if (!/^\d{4,6}$/.test(cleanPin)) {
      setErrorMsg('Unesi 4 do 6 znamenki (samo brojevi).');
      return;
    }

    if (!profile.hasPin && cleanPin !== confirmPin.trim()) {
      setErrorMsg('PIN-ovi se ne podudaraju. Provjeri oba polja.');
      return;
    }

    setSubmitting(true);
    try {
      const endpoint = profile.hasPin ? '/api/profiles/verify-pin' : '/api/profiles/set-pin';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          profileId: 'joza',
          pin: cleanPin,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        setErrorMsg(data.error || 'Neuspješna prijava. Provjeri PIN.');
        return;
      }

      setActiveProfileSession('joza', data.token || '', rememberDevice);
      onAuthenticated('joza');
    } catch {
      setErrorMsg('Greška veze s poslužiteljem. Pokušaj ponovno.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col items-center justify-center p-4 sm:p-6">
      <div className="w-full max-w-md space-y-6 animate-in fade-in duration-300">
        {/* Brand Header */}
        <div className="text-center space-y-2.5">
          <div className="inline-flex items-center justify-center w-14 h-14 rounded-2xl bg-gradient-to-br from-amber-500 to-emerald-600 text-slate-950 font-black text-2xl shadow-xl shadow-amber-500/20">
            TF
          </div>
          <h1 className="text-2xl sm:text-3xl font-black tracking-tight text-white">
            TataFit · Joža
          </h1>
          <p className="text-xs sm:text-sm text-slate-400 max-w-sm mx-auto leading-relaxed">
            {profile.subtitle}
          </p>
        </div>

        {/* Primary Cloud Auth Card */}
        <div className="bg-slate-900 border border-slate-800 rounded-3xl p-6 shadow-2xl space-y-5">
          <div className="text-center space-y-1.5">
            <div className="inline-flex items-center justify-center w-12 h-12 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 mb-1">
              <Cloud className="w-6 h-6" />
            </div>
            <h2 className="text-lg font-extrabold text-white">
              Trajna Cloud Pohrana
            </h2>
            <p className="text-xs text-slate-400 leading-relaxed">
              Prijavi se s Google računom da se tvoji treninzi, niz, XP, bedževi i procjene trajno čuvaju u Firebase oblaku — bez obzira na ažuriranja ili uređaj.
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
            onClick={handleGoogleSignIn}
            disabled={googleLoading}
            className="w-full py-3.5 px-4 rounded-2xl bg-gradient-to-r from-emerald-500 to-teal-500 hover:opacity-95 text-slate-950 font-black text-sm flex items-center justify-center gap-2.5 shadow-lg shadow-emerald-500/15 transition-all disabled:opacity-50 cursor-pointer"
          >
            {googleLoading ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Cloud className="w-4 h-4 stroke-[2.5]" />
            )}
            <span>
              {googleLoading ? 'Povezivanje s Googleom...' : 'Prijava s Googleom (Preporučeno)'}
            </span>
          </button>

          {/* Secondary Local / PIN Entry */}
          <div className="pt-3 border-t border-slate-800/80 space-y-3">
            {!showPinForm ? (
              <div className="space-y-2">
                <button
                  type="button"
                  onClick={handleEnterWithoutPin}
                  className="w-full py-3 rounded-2xl bg-slate-950 hover:bg-slate-800 border border-slate-700 text-slate-200 font-bold text-xs flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                >
                  <span>Nastavi lokalno bez clouda</span>
                  <ArrowRight className="w-3.5 h-3.5 text-slate-400" />
                </button>
                <button
                  type="button"
                  onClick={() => setShowPinForm(true)}
                  className="w-full py-1.5 text-[11px] font-semibold text-slate-500 hover:text-slate-300 flex items-center justify-center gap-1 transition-colors cursor-pointer"
                >
                  <KeyRound className="w-3 h-3" />
                  <span>Koristi lokalni PIN</span>
                </button>
              </div>
            ) : (
              <form onSubmit={handleSubmit} className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-300 flex items-center gap-1.5">
                    {profile.hasPin ? (
                      <Lock className="w-3.5 h-3.5 text-amber-400" />
                    ) : (
                      <KeyRound className="w-3.5 h-3.5 text-amber-400" />
                    )}
                    {profile.hasPin ? 'Lokalni PIN' : 'Postavi lokalni PIN'}
                  </span>
                  {!profile.hasPin && (
                    <button
                      type="button"
                      onClick={() => setShowPinForm(false)}
                      className="text-[11px] text-slate-500 hover:text-slate-300 cursor-pointer"
                    >
                      Sakrij
                    </button>
                  )}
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

                {!profile.hasPin && (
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
                )}

                <label className="flex items-center gap-2 text-xs text-slate-400 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={rememberDevice}
                    onChange={e => setRememberDevice(e.target.checked)}
                    className="w-4 h-4 rounded accent-amber-400"
                  />
                  <span>Ostani prijavljen na ovom uređaju</span>
                </label>

                <button
                  type="submit"
                  disabled={submitting || loadingStatus}
                  className="w-full py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-bold text-xs flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50 cursor-pointer"
                >
                  {profile.hasPin ? (
                    <ShieldCheck className="w-4 h-4 text-amber-400" />
                  ) : (
                    <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                  )}
                  <span>
                    {submitting
                      ? 'Provjeravam...'
                      : profile.hasPin
                      ? 'Otključaj PIN-om'
                      : 'Spremi PIN & Uđi'}
                  </span>
                </button>
              </form>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
