import React, { useState } from 'react';
import { useDialogAccessibility } from '../hooks/useDialogAccessibility';
import { User } from 'firebase/auth';
import {
  X,
  Download,
  Upload,
  Copy,
  Check,
  Cloud,
  RefreshCw,
  ShieldCheck,
  Flame,
  Dumbbell,
  FileText,
  LogOut,
  Loader2,
  AlertCircle,
} from 'lucide-react';
import { ProfileId, UserProgression, WorkoutLog } from '../types/workout';
import { exportBackupJSON, importBackupJSON } from '../utils/storage';
import { signInWithGoogle } from '../firebase';

interface BackupSyncModalProps {
  isOpen: boolean;
  onClose: () => void;
  profileId: ProfileId;
  progression: UserProgression;
  workoutLogs: WorkoutLog[];
  firebaseUser: User | null;
  onTriggerCloudSync: () => Promise<boolean>;
  onDataRestored: () => void;
  onFullSignOut: () => Promise<void>;
}

export const BackupSyncModal: React.FC<BackupSyncModalProps> = ({
  isOpen,
  onClose,
  profileId,
  progression,
  workoutLogs,
  firebaseUser,
  onTriggerCloudSync,
  onDataRestored,
  onFullSignOut,
}) => {
  const dialogRef = useDialogAccessibility(isOpen, onClose);
  const [copied, setCopied] = useState<boolean>(false);
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [authBusy, setAuthBusy] = useState<boolean>(false);
  const [syncStatusMessage, setSyncStatusMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [importJsonText, setImportJsonText] = useState<string>('');
  const [showImportBox, setShowImportBox] = useState<boolean>(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importSuccess, setImportSuccess] = useState<string | null>(null);

  if (!isOpen) return null;

  const profileName = 'Joža';

  const handleCopyJSON = async () => {
    try {
      const json = exportBackupJSON(profileId);
      await navigator.clipboard.writeText(json);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      // Fallback
    }
  };

  const handleDownloadFile = () => {
    try {
      const json = exportBackupJSON(profileId);
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `tatafit_${profileId}_backup_${new Date().toISOString().split('T')[0]}.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      console.warn('Download error:', e);
    }
  };

  const handleConnectGoogle = async () => {
    if (authBusy) return;
    setAuthBusy(true);
    setSyncStatusMessage(null);
    try {
      await signInWithGoogle();
      setSyncStatusMessage({
        ok: true,
        text: 'Povezan si s Firebase Cloudom! Tvoji treninzi se automatski sinkroniziraju.',
      });
    } catch (err: any) {
      const code = err?.code || '';
      if (code === 'auth/popup-closed-by-user') {
        setSyncStatusMessage({ ok: false, text: 'Google prijava je otkazana.' });
      } else {
        setSyncStatusMessage({
          ok: false,
          text: 'Nije uspjelo povezivanje s Googleom. Provjeri jesu li dopušteni pop-up prozori.',
        });
      }
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSignOutCloud = async () => {
    if (authBusy) return;
    setAuthBusy(true);
    setSyncStatusMessage(null);
    try {
      await onFullSignOut();
      onClose();
    } catch {
      setSyncStatusMessage({ ok: false, text: 'Greška pri odjavi iz Google računa.' });
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSyncWithCloud = async () => {
    if (!firebaseUser) {
      await handleConnectGoogle();
      return;
    }
    setIsSyncing(true);
    setSyncStatusMessage(null);
    try {
      const ok = await onTriggerCloudSync();
      if (ok) {
        setSyncStatusMessage({
          ok: true,
          text: 'Svi podaci su uspješno sinkronizirani s Firebase oblakom!',
        });
      } else {
        setSyncStatusMessage({
          ok: false,
          text: 'Nije moguće dovršiti sinkronizaciju. Provjeri internetsku vezu.',
        });
      }
    } catch (e: any) {
      setSyncStatusMessage({
        ok: false,
        text: 'Greška pri sinkronizaciji: ' + (e?.message || 'Nepoznata greška'),
      });
    } finally {
      setIsSyncing(false);
    }
  };

  const handleRunImport = () => {
    setImportError(null);
    setImportSuccess(null);
    if (!importJsonText.trim()) {
      setImportError('Zalijepi JSON sadržaj sigurnosne kopije.');
      return;
    }

    const res = importBackupJSON(importJsonText, profileId);
    if (res.success) {
      setImportSuccess('Podaci su uspješno vraćeni i poslani u oblak!');
      onDataRestored();
      setTimeout(() => {
        setShowImportBox(false);
        setImportSuccess(null);
      }, 1500);
    } else {
      setImportError(res.message);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-950/85 backdrop-blur-md animate-in fade-in duration-200">
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="backup-sync-title"
        className="w-full max-w-lg bg-slate-900 border border-slate-800 rounded-3xl p-5 sm:p-6 shadow-2xl flex flex-col space-y-4 max-h-[92vh] overflow-y-auto"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800/80 pb-3">
          <div className="flex items-center gap-2.5">
            <div
              className={`w-10 h-10 rounded-2xl flex items-center justify-center font-bold shrink-0 ${
                firebaseUser
                  ? 'bg-emerald-500/15 text-emerald-400'
                  : 'bg-sky-500/15 text-sky-400'
              }`}
            >
              <Cloud className="w-5 h-5" />
            </div>
            <div>
              <h3 id="backup-sync-title" className="text-base font-extrabold text-white">
                {profileName} · Firebase Cloud & Kopija
              </h3>
              <p className="text-[11px] text-slate-400">
                Trajna cloud baza podataka i sigurnosni izvoz
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Zatvori sigurnosnu kopiju i sinkronizaciju"
            className="w-9 h-9 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-white flex items-center justify-center transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Current State Summary */}
        <div className="grid grid-cols-3 gap-2 bg-slate-950 p-3 rounded-2xl border border-slate-800 text-center">
          <div>
            <span className="text-[10px] text-slate-500 font-semibold block">Treninzi</span>
            <span className="text-base font-black font-mono text-white flex items-center justify-center gap-1 mt-0.5">
              <Dumbbell className="w-3.5 h-3.5 text-amber-400" />
              {progression.totalWorkoutsCompleted}
            </span>
          </div>

          <div>
            <span className="text-[10px] text-slate-500 font-semibold block">Aktivni Niz</span>
            <span className="text-base font-black font-mono text-orange-400 flex items-center justify-center gap-1 mt-0.5">
              <Flame className="w-3.5 h-3.5 text-orange-400 fill-orange-400/20" />
              {progression.currentStreak}d
            </span>
          </div>

          <div>
            <span className="text-[10px] text-slate-500 font-semibold block">Zapisi</span>
            <span className="text-base font-black font-mono text-emerald-400 flex items-center justify-center gap-1 mt-0.5">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
              {workoutLogs.length}
            </span>
          </div>
        </div>

        {/* Real Firebase Cloud Card */}
        <div
          className={`rounded-2xl p-4 space-y-3 border ${
            firebaseUser
              ? 'bg-emerald-950/20 border-emerald-500/30'
              : 'bg-slate-950/90 border-sky-500/30'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span
                  className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                    firebaseUser ? 'bg-emerald-400' : 'bg-amber-400'
                  }`}
                />
                <span className="text-xs font-extrabold text-white">
                  {firebaseUser ? 'Firebase Cloud aktivan' : 'Cloud pohrana nije povezana'}
                </span>
              </div>
              {firebaseUser?.email && (
                <p className="text-[11px] text-emerald-300/90 font-mono truncate mt-0.5">
                  {firebaseUser.email}
                </p>
              )}
            </div>

            {firebaseUser ? (
              <button
                onClick={handleSyncWithCloud}
                disabled={isSyncing}
                className="px-3 py-1.5 rounded-xl bg-slate-900 border border-slate-700 hover:border-emerald-500/40 text-xs text-slate-200 font-bold flex items-center gap-1.5 transition-colors disabled:opacity-50 shrink-0 cursor-pointer"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 text-emerald-400 ${isSyncing ? 'animate-spin' : ''}`}
                />
                <span>{isSyncing ? 'Sinkroniziram...' : 'Sinkroniziraj'}</span>
              </button>
            ) : null}
          </div>

          <p className="text-[11px] text-slate-400 leading-relaxed">
            {firebaseUser
              ? 'Svaki tvoj odrađeni trening, pametni odmor, procjena, XP i bedž automatski se trajno čuvaju u Firebase Firestore bazi u stvarnom vremenu i ostaju sačuvani na svim uređajima i nakon svih izmjena aplikacije.'
              : 'Prijavi se s Google računom da povežeš pravu Firebase cloud bazu. Svi tvoji trenutni podaci automatski će se spremiti u oblak.'}
          </p>

          {!firebaseUser ? (
            <button
              type="button"
              onClick={handleConnectGoogle}
              disabled={authBusy}
              className="w-full py-2.5 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-500 hover:opacity-95 text-slate-950 font-black text-xs flex items-center justify-center gap-2 shadow-md transition-opacity disabled:opacity-50 cursor-pointer"
            >
              {authBusy ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Cloud className="w-4 h-4 stroke-[2.5]" />
              )}
              <span>{authBusy ? 'Povezivanje...' : 'Prijava s Googleom & Uključi Cloud'}</span>
            </button>
          ) : (
            <div className="flex justify-end">
              <button
                type="button"
                onClick={handleSignOutCloud}
                disabled={authBusy}
                className="text-[11px] font-semibold text-slate-400 hover:text-rose-300 flex items-center gap-1 transition-colors cursor-pointer"
              >
                <LogOut className="w-3 h-3" />
                <span>Odjavi Google račun</span>
              </button>
            </div>
          )}

          {syncStatusMessage && (
            <div
              className={`p-2.5 rounded-xl text-xs font-medium flex items-center gap-2 ${
                syncStatusMessage.ok
                  ? 'bg-emerald-500/10 border border-emerald-500/25 text-emerald-300'
                  : 'bg-rose-500/10 border border-rose-500/25 text-rose-300'
              }`}
            >
              {syncStatusMessage.ok ? (
                <Check className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              )}
              <span>{syncStatusMessage.text}</span>
            </div>
          )}
        </div>

        {/* Export Options */}
        <div className="space-y-2">
          <label className="text-xs font-extrabold text-slate-300 flex items-center gap-1.5">
            <Download className="w-3.5 h-3.5 text-amber-400" />
            Ručni izvoz sigurnosne kopije (JSON)
          </label>
          <div className="grid grid-cols-2 gap-2">
            <button
              onClick={handleCopyJSON}
              className="py-2.5 px-3 rounded-2xl bg-slate-950 border border-slate-800 hover:border-amber-500/40 text-xs text-white font-bold flex items-center justify-center gap-1.5 transition-colors shadow-sm cursor-pointer"
            >
              {copied ? (
                <Check className="w-4 h-4 text-emerald-400" />
              ) : (
                <Copy className="w-4 h-4 text-amber-400" />
              )}
              <span>{copied ? 'Kopirano!' : 'Kopiraj JSON'}</span>
            </button>

            <button
              onClick={handleDownloadFile}
              className="py-2.5 px-3 rounded-2xl bg-slate-950 border border-slate-800 hover:border-amber-500/40 text-xs text-white font-bold flex items-center justify-center gap-1.5 transition-colors shadow-sm cursor-pointer"
            >
              <FileText className="w-4 h-4 text-sky-400" />
              <span>Preuzmi .json</span>
            </button>
          </div>
        </div>

        {/* Import / Restore Section */}
        <div className="space-y-2 pt-2 border-t border-slate-800/80">
          <div className="flex items-center justify-between">
            <label className="text-xs font-extrabold text-slate-300 flex items-center gap-1.5">
              <Upload className="w-3.5 h-3.5 text-emerald-400" />
              Vraćanje podataka (Restore)
            </label>
            <button
              onClick={() => setShowImportBox(!showImportBox)}
              className="text-xs text-amber-400 font-bold hover:underline cursor-pointer"
            >
              {showImportBox ? 'Sakrij unos' : 'Otvori uvoz'}
            </button>
          </div>

          {showImportBox && (
            <div className="space-y-2.5 animate-in fade-in duration-150">
              <textarea
                rows={4}
                value={importJsonText}
                onChange={e => setImportJsonText(e.target.value)}
                placeholder='Zalijepi ovdje svoj JSON backup (npr. {"progression": {...}, "workoutLogs": [...]})'
                className="w-full bg-slate-950 border border-slate-800 rounded-2xl p-3 text-xs font-mono text-slate-200 placeholder:text-slate-600 focus:border-amber-400 outline-none resize-none"
              />

              {importError && (
                <div className="text-xs text-rose-400 font-medium bg-rose-500/10 border border-rose-500/20 p-2 rounded-xl">
                  {importError}
                </div>
              )}

              {importSuccess && (
                <div className="text-xs text-emerald-400 font-medium bg-emerald-500/10 border border-emerald-500/20 p-2 rounded-xl">
                  {importSuccess}
                </div>
              )}

              <button
                onClick={handleRunImport}
                className="w-full py-2.5 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-500 text-slate-950 font-black text-xs flex items-center justify-center gap-2 hover:opacity-95 transition-opacity shadow-md cursor-pointer"
              >
                <Check className="w-4 h-4 stroke-[3]" />
                <span>Uvezi i Sinkroniziraj s Oblakom</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
