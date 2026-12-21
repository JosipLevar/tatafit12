import React from 'react';
import {
  AlertTriangle,
  Cloud,
  Database,
  Dumbbell,
  FileCheck2,
  Loader2,
  LogOut,
  ShieldAlert,
  UserCheck,
} from 'lucide-react';
import { LocalMigrationEvaluation } from '../utils/localDataMigration';

interface LocalDataMigrationModalProps {
  evaluation: LocalMigrationEvaluation;
  busy: boolean;
  errorMsg: string | null;
  onConfirmMergeToCloud: () => void;
  onUseCloudOnlyAndArchiveLocal: () => void;
  onSignOut: () => void;
}

function shortenUid(uid: string): string {
  if (uid.length <= 14) return uid;
  return `${uid.slice(0, 8)}…${uid.slice(-4)}`;
}

export const LocalDataMigrationModal: React.FC<LocalDataMigrationModalProps> = ({
  evaluation,
  busy,
  errorMsg,
  onConfirmMergeToCloud,
  onUseCloudOnlyAndArchiveLocal,
  onSignOut,
}) => {
  const { decision, inspection, targetEmail, targetUid } = evaluation;
  const isDifferentUid = decision === 'needs_confirmation_different_uid';

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-4 sm:p-6">
      <div className="w-full max-w-lg bg-slate-900 border border-slate-800 rounded-3xl p-5 sm:p-6 shadow-2xl space-y-5 animate-in fade-in duration-200">
        {/* Header */}
        <div className="flex items-start gap-3 border-b border-slate-800 pb-4">
          <div
            className={`w-11 h-11 rounded-2xl flex items-center justify-center shrink-0 border ${
              isDifferentUid
                ? 'bg-rose-500/15 border-rose-500/40 text-rose-400'
                : 'bg-amber-500/15 border-amber-500/40 text-amber-400'
            }`}
          >
            {isDifferentUid ? (
              <ShieldAlert className="w-6 h-6" />
            ) : (
              <Database className="w-6 h-6" />
            )}
          </div>
          <div className="min-w-0">
            <h2 className="text-lg font-extrabold text-white leading-tight">
              {isDifferentUid
                ? 'Lokalni podaci pripadaju drugom Google računu'
                : 'Potvrda prijenosa lokalnih podataka u Cloud'}
            </h2>
            <p className="text-xs text-slate-400 mt-1 leading-relaxed">
              {isDifferentUid
                ? 'Spajanje lokalnih podataka drugog računa u ovaj Google račun je blokirano radi zaštite privatnosti i integriteta podataka.'
                : 'Pronađeni su lokalni podaci u ovom pregledniku. Prije spajanja s Firestore bazom pregledaj sažetak i potvrdi radnju.'}
            </p>
          </div>
        </div>

        {/* Warning banner when cache is bound to a different UID */}
        {isDifferentUid && inspection.boundOwner && (
          <div className="p-3.5 rounded-2xl bg-rose-950/50 border border-rose-500/40 text-rose-200 text-xs space-y-1.5">
            <div className="flex items-center gap-2 font-bold text-rose-300">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>Upozorenje: detektiran drugi vlasnik lokalne predmemorije</span>
            </div>
            <p className="leading-relaxed">
              Lokalni zapisi su prethodno vezani uz račun:{' '}
              <span className="font-mono font-semibold text-white">
                {inspection.boundOwner.email || shortenUid(inspection.boundOwner.uid)}
              </span>{' '}
              (UID: <span className="font-mono">{shortenUid(inspection.boundOwner.uid)}</span>).
            </p>
            <p className="text-rose-200/90 leading-relaxed">
              Ako nastaviš sa samo-Cloud učitavanjem, prethodni lokalni podaci neće biti izbrisani bez traga nego će se sigurno arhivirati odvojeno, a aplikacija će učitati isključivo podatke novog Google računa.
            </p>
          </div>
        )}

        {/* Target Google Account */}
        <div className="p-3.5 rounded-2xl bg-slate-950 border border-slate-800 space-y-1.5">
          <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-wider text-emerald-400">
            <UserCheck className="w-3.5 h-3.5" />
            <span>Ciljni Google račun (Firestore)</span>
          </div>
          <div className="text-sm font-bold text-white break-all">
            {targetEmail || 'Verificirani Google račun'}
          </div>
          <div className="text-[11px] font-mono text-slate-400">
            UID: {shortenUid(targetUid)}
          </div>
        </div>

        {/* Local Data Summary Counts */}
        <div className="grid grid-cols-2 gap-3">
          <div className="p-3.5 rounded-2xl bg-slate-950 border border-slate-800 space-y-1">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-400">
              <Dumbbell className="w-3.5 h-3.5 text-amber-400" />
              <span>Lokalni treninzi</span>
            </div>
            <div className="text-2xl font-black font-mono text-white">
              {inspection.workoutLogsCount}
            </div>
          </div>

          <div className="p-3.5 rounded-2xl bg-slate-950 border border-slate-800 space-y-1">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-400">
              <FileCheck2 className="w-3.5 h-3.5 text-sky-400" />
              <span>Ostali lokalni zapisi</span>
            </div>
            <div className="text-2xl font-black font-mono text-white">
              {inspection.otherRecordsCount}
            </div>
            <div className="text-[10px] text-slate-500 leading-snug">
              Benchmark: {inspection.benchmarksCount} · Spremnost: {inspection.readinessCount} · Danas: {inspection.todayActiveItemsCount}
              {inspection.hasCalibration ? ' · Kalibracija: 1' : ''}
            </div>
          </div>
        </div>

        {/* Safety Guarantee */}
        <div className="text-[11px] text-slate-400 bg-slate-950/60 border border-slate-800/80 rounded-xl p-3 leading-relaxed">
          Prijenos je <strong className="text-slate-200">nedestruktivan</strong>: prije sinkronizacije stvara se lokalna sigurnosna kopija, a lokalni podaci ostaju netaknuti ako prijenos u Firestore ne uspije.
        </div>

        {errorMsg && (
          <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/40 text-rose-200 text-xs flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Actions */}
        <div className="space-y-2.5 pt-1">
          {!isDifferentUid && (
            <button
              type="button"
              disabled={busy}
              onClick={onConfirmMergeToCloud}
              className="w-full py-3.5 px-4 rounded-2xl bg-gradient-to-r from-emerald-500 to-teal-500 hover:opacity-95 text-slate-950 font-black text-sm flex items-center justify-center gap-2 shadow-lg shadow-emerald-500/15 transition-all disabled:opacity-50 cursor-pointer"
            >
              {busy ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Cloud className="w-4 h-4 stroke-[2.5]" />
              )}
              <span>
                {busy
                  ? 'Sinkronizacija u tijeku...'
                  : 'Potvrdi i spoji lokalne podatke u Firestore'}
              </span>
            </button>
          )}

          <button
            type="button"
            disabled={busy}
            onClick={onUseCloudOnlyAndArchiveLocal}
            className={`w-full py-3 px-4 rounded-2xl font-bold text-xs flex items-center justify-center gap-2 transition-colors disabled:opacity-50 cursor-pointer ${
              isDifferentUid
                ? 'bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-sm py-3.5'
                : 'bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700'
            }`}
          >
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Cloud className="w-4 h-4" />}
            <span>
              {isDifferentUid
                ? 'Učitaj samo podatke ovog Google računa (bez spajanja)'
                : 'Koristi samo Cloud podatke (arhiviraj lokalnu kopiju)'}
            </span>
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={onSignOut}
            className="w-full py-2.5 px-4 rounded-xl bg-slate-950 hover:bg-slate-800 border border-slate-800 text-slate-400 hover:text-rose-300 font-semibold text-xs flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Odjavi se iz Google računa</span>
          </button>
        </div>
      </div>
    </div>
  );
};
