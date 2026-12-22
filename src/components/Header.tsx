import React, { useState, useEffect } from 'react';
import { Flame, Clock, Zap, Info, Cloud, Lock, MoreHorizontal } from 'lucide-react';
import { getTimeUntilZagrebMidnight } from '../utils/dateUtils';
import { getLevelInfo } from '../utils/xpEngine';
import { DailyReadiness, ProfileId, UserProgression } from '../types/workout';

interface HeaderProps {
  profileId: ProfileId;
  progression: UserProgression;
  todayReadiness?: DailyReadiness;
  cloudUserEmail?: string | null;
  onOpenReadinessModal?: () => void;
  onOpenDadGuide: () => void;
  onOpenBackupSync?: () => void;
  onOpenXpStore?: () => void;
  onSwitchProfile?: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  progression,
  todayReadiness,
  cloudUserEmail,
  onOpenReadinessModal,
  onOpenDadGuide,
  onOpenBackupSync,
  onOpenXpStore,
  onSwitchProfile,
}) => {
  const [countdown, setCountdown] = useState(getTimeUntilZagrebMidnight());
  const [isQuickMenuOpen, setIsQuickMenuOpen] = useState(false);

  useEffect(() => {
    const timer = setInterval(() => {
      setCountdown(getTimeUntilZagrebMidnight());
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  const availableXp = Math.max(0, progression.xp - (progression.spentXp || 0));
  const spentXp = progression.spentXp || 0;
  const levelInfo = getLevelInfo(progression.xp);

  const zoneMeta = !todayReadiness
    ? {
        dotClass: 'bg-slate-600 ring-2 ring-slate-500/40',
        label: 'Procjena spremnosti nije odrađena — klikni za procjenu',
      }
    : todayReadiness.level === 'green'
    ? {
        dotClass: 'bg-emerald-400 ring-4 ring-emerald-500/25 shadow-[0_0_10px_rgba(52,211,153,0.45)]',
        label: 'Zelena zona spremnosti — klikni za ponovnu procjenu',
      }
    : todayReadiness.level === 'yellow'
    ? {
        dotClass: 'bg-amber-400 ring-4 ring-amber-500/25 shadow-[0_0_10px_rgba(251,191,36,0.45)]',
        label: 'Žuta zona spremnosti — klikni za ponovnu procjenu',
      }
    : {
        dotClass: 'bg-rose-500 ring-4 ring-rose-500/25 shadow-[0_0_10px_rgba(244,63,94,0.45)]',
        label: 'Crvena zona spremnosti — klikni za ponovnu procjenu',
      };

  return (
    <header className="sticky top-0 z-30 bg-slate-950/95 backdrop-blur-md border-b border-slate-800/80 px-3 sm:px-6 py-2">
      <div className="max-w-5xl mx-auto flex items-center justify-between gap-2 min-h-[44px]">
        {/* Brand + Clickable Readiness Zone Dot */}
        <div className="flex items-center gap-2 shrink-0">
          <div className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-gradient-to-br from-amber-500 to-emerald-600 flex items-center justify-center text-slate-950 font-black text-sm sm:text-base shadow-md shadow-amber-500/10 shrink-0">
            TF
          </div>
          <div className="flex items-center gap-1">
            <h1 className="text-sm sm:text-base font-extrabold tracking-tight text-white whitespace-nowrap">
              TataFit
            </h1>
            {onOpenReadinessModal && (
              <button
                type="button"
                onClick={onOpenReadinessModal}
                aria-label={zoneMeta.label}
                title={zoneMeta.label}
                className="hidden sm:flex min-w-[36px] min-h-[36px] sm:min-w-[40px] sm:min-h-[40px] items-center justify-center rounded-full hover:bg-slate-900/90 transition-colors cursor-pointer"
              >
                <span className={`w-3.5 h-3.5 rounded-full transition-all ${zoneMeta.dotClass}`} />
              </button>
            )}
          </div>
        </div>

        {/* Center: Midnight Countdown (Desktop only) */}
        <div className="hidden sm:flex items-center gap-2 text-xs">
          <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-900 border border-slate-800 text-slate-300">
            <Clock className="w-3.5 h-3.5 text-amber-400" />
            <span>Reset:</span>
            <span className="font-mono font-bold text-amber-400">
              {countdown.formatted}
            </span>
          </div>
        </div>

        {/* Right Stats & Quick Actions */}
        <div className="flex items-center gap-1 sm:gap-2 shrink-0">
          {/* Streak Counter */}
          <div className="flex items-center gap-1 px-2 py-1.5 rounded-xl bg-slate-900 border border-slate-800 text-slate-300 text-xs">
            <Flame className="w-3.5 h-3.5 text-orange-500 fill-orange-500/20 shrink-0" />
            <span className="font-bold text-white text-xs">{progression.currentStreak}d</span>
          </div>

          {/* XP Store Button */}
          {onOpenXpStore ? (
            <button
              onClick={onOpenXpStore}
              className="flex items-center gap-1.5 px-2.5 py-1.5 min-h-[36px] rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-300 hover:bg-amber-500/25 transition-all text-xs font-mono font-bold cursor-pointer"
              title={
                spentXp > 0
                  ? `Level ${levelInfo.level} (${levelInfo.xpIntoLevel}/${levelInfo.xpRequiredForNextLevel} XP) · Dostupno za Shop: ${availableXp} XP (Ukupno: ${progression.xp} XP · Potrošeno: ${spentXp} XP)`
                  : `Level ${levelInfo.level} (${levelInfo.xpIntoLevel}/${levelInfo.xpRequiredForNextLevel} XP) · Otvori Trgovinu Nagrada (${availableXp} XP)`
              }
            >
              <span className="text-[10px] font-sans font-extrabold px-1.5 py-0.5 rounded-md bg-amber-400/20 text-amber-200">
                Lv.{levelInfo.level}
              </span>
              <Zap className="w-3.5 h-3.5 fill-amber-400 text-amber-400 shrink-0" />
              <span>{availableXp}</span>
            </button>
          ) : (
            <div
              className="flex items-center gap-1.5 px-2 py-1.5 rounded-xl bg-slate-900 border border-slate-800 text-emerald-400 font-mono text-xs font-medium"
              title={`Level ${levelInfo.level} (${levelInfo.xpIntoLevel}/${levelInfo.xpRequiredForNextLevel} XP)`}
            >
              <span className="text-[10px] font-sans font-bold text-slate-300">Lv.{levelInfo.level}</span>
              <Zap className="w-3 h-3 fill-emerald-400 shrink-0" />
              <span>{progression.xp}</span>
            </div>
          )}

          {/* Cloud Sync Status Button (Mobile & Desktop) */}
          {onOpenBackupSync && (
            <button
              onClick={onOpenBackupSync}
              className={`hidden sm:flex w-9 h-9 rounded-xl border items-center justify-center transition-colors shrink-0 cursor-pointer ${
                cloudUserEmail
                  ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-400 hover:bg-emerald-500/25'
                  : 'bg-slate-900 border-slate-800 hover:border-sky-500/40 text-sky-400 hover:text-sky-300'
              }`}
              title={
                cloudUserEmail
                  ? `Cloud sinkronizacija aktivna (${cloudUserEmail})`
                  : 'Poveži Google Cloud za trajno čuvanje podataka'
              }
            >
              <Cloud className="w-4 h-4" />
            </button>
          )}

          {/* Dad Guide (Info) */}
          <button
            onClick={onOpenDadGuide}
            className="hidden sm:flex w-9 h-9 rounded-xl bg-slate-900 border border-slate-800 hover:border-slate-700 items-center justify-center text-slate-300 hover:text-white transition-colors shrink-0 cursor-pointer"
            title="Vodič kroz aplikaciju"
          >
            <Info className="w-4 h-4 text-emerald-400" />
          </button>

          {/* Lock Profile (keeps Google sign-in active; full sign-out is separate) */}
          {onSwitchProfile && (
            <button
              onClick={onSwitchProfile}
              className="hidden sm:flex w-9 h-9 rounded-xl bg-slate-900 border border-slate-800 hover:border-amber-500/40 items-center justify-center text-slate-300 hover:text-amber-300 transition-colors shrink-0 cursor-pointer"
              title="Zaključaj profil (Google prijava ostaje aktivna)"
            >
              <Lock className="w-3.5 h-3.5 text-amber-400" />
            </button>
          )}

          {/* Compact mobile overflow for secondary global actions */}
          <div className="relative sm:hidden">
            <button
              type="button"
              aria-label="Ostale opcije"
              aria-haspopup="menu"
              aria-expanded={isQuickMenuOpen}
              onClick={() => setIsQuickMenuOpen(open => !open)}
              className="w-9 h-9 rounded-xl border border-slate-800 bg-slate-900 flex items-center justify-center text-slate-300"
            >
              <MoreHorizontal className="w-4 h-4" />
            </button>
            {isQuickMenuOpen && (
              <div role="menu" aria-label="Ostale opcije" className="absolute right-0 top-full mt-2 w-56 rounded-xl border border-slate-700 bg-slate-900 p-2 shadow-xl z-50">
                {onOpenReadinessModal && (
                  <button type="button" role="menuitem" onClick={() => { setIsQuickMenuOpen(false); onOpenReadinessModal(); }} className="w-full min-h-11 rounded-lg px-3 text-left text-sm text-slate-200 hover:bg-slate-800 flex items-center gap-2">
                    <span className={`h-2.5 w-2.5 rounded-full ${zoneMeta.dotClass.split(' ')[0]}`} /> Procjena spremnosti
                  </button>
                )}
                {onOpenBackupSync && (
                  <button type="button" role="menuitem" onClick={() => { setIsQuickMenuOpen(false); onOpenBackupSync(); }} className="w-full min-h-11 rounded-lg px-3 text-left text-sm text-slate-200 hover:bg-slate-800 flex items-center gap-2">
                    <Cloud className="w-4 h-4" /> Sigurnosna kopija i sinkronizacija
                  </button>
                )}
                <button type="button" role="menuitem" onClick={() => { setIsQuickMenuOpen(false); onOpenDadGuide(); }} className="w-full min-h-11 rounded-lg px-3 text-left text-sm text-slate-200 hover:bg-slate-800 flex items-center gap-2">
                  <Info className="w-4 h-4" /> Vodič kroz aplikaciju
                </button>
                {onSwitchProfile && (
                  <button type="button" role="menuitem" onClick={() => { setIsQuickMenuOpen(false); onSwitchProfile(); }} className="w-full min-h-11 rounded-lg px-3 text-left text-sm text-slate-200 hover:bg-slate-800 flex items-center gap-2">
                    <Lock className="w-4 h-4" /> Zaključaj profil
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </header>
  );
};
