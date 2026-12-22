import React, { useRef, useState } from 'react';
import { useDialogAccessibility } from '../hooks/useDialogAccessibility';
import { 
  X, 
  Coins, 
  ShoppingBag, 
  Sparkles, 
  Check, 
  Moon, 
  Coffee, 
  BedDouble, 
  Pizza, 
  Film, 
  Gamepad2, 
  AlertCircle 
} from 'lucide-react';
import { XpReward, UserProgression } from '../types/workout';
import { XP_REWARDS } from '../data/rewards';
import { redeemXpReward } from '../utils/progressionEngine';
import { getLevelInfo } from '../utils/xpEngine';

interface XpStoreModalProps {
  isOpen: boolean;
  onClose: () => void;
  progression: UserProgression;
  onUpdateProgression: (updated: UserProgression) => void;
}

export const XpStoreModal: React.FC<XpStoreModalProps> = ({
  isOpen,
  onClose,
  progression,
  onUpdateProgression
}) => {
  const dialogRef = useDialogAccessibility(isOpen, onClose);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isRedeeming, setIsRedeeming] = useState<boolean>(false);
  const redeemLockRef = useRef<boolean>(false);

  if (!isOpen) return null;

  const totalXp = progression.xp;
  const spentXp = progression.spentXp || 0;
  const availableXp = Math.max(0, totalXp - spentXp);
  const levelInfo = getLevelInfo(totalXp);

  const getIconComponent = (iconName: string) => {
    switch (iconName) {
      case 'Moon': return <Moon className="w-5 h-5 text-indigo-400" />;
      case 'Coffee': return <Coffee className="w-5 h-5 text-amber-400" />;
      case 'BedDouble': return <BedDouble className="w-5 h-5 text-emerald-400" />;
      case 'Pizza': return <Pizza className="w-5 h-5 text-rose-400" />;
      case 'Film': return <Film className="w-5 h-5 text-purple-400" />;
      case 'Gamepad2': return <Gamepad2 className="w-5 h-5 text-sky-400" />;
      default: return <Sparkles className="w-5 h-5 text-amber-400" />;
    }
  };

  const handleRedeem = (reward: XpReward) => {
    if (redeemLockRef.current || isRedeeming) return;
    redeemLockRef.current = true;
    setIsRedeeming(true);
    setErrorMessage(null);
    setSuccessMessage(null);

    const result = redeemXpReward(reward.id, reward.xpCost, progression);
    if (!result.success) {
      setErrorMessage(result.error || 'Nema dovoljno XP bodova!');
      redeemLockRef.current = false;
      setIsRedeeming(false);
      return;
    }

    onUpdateProgression(result.updatedProgression);
    setSuccessMessage(`Uspješno otključano: "${reward.title}"!`);
    setTimeout(() => {
      redeemLockRef.current = false;
      setIsRedeeming(false);
    }, 350);
    setTimeout(() => {
      setSuccessMessage(null);
    }, 4000);
  };

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-labelledby="xp-store-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/85 backdrop-blur-md overflow-y-auto animate-in fade-in duration-200"
    >
      <div className="relative w-full max-w-xl bg-slate-900 border border-slate-800 rounded-3xl p-6 md:p-8 shadow-2xl text-slate-100 my-8">
        
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 pb-4 mb-6">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-center text-amber-400">
              <ShoppingBag className="w-5 h-5" />
            </div>
            <div>
              <h2 id="xp-store-title" className="text-xl font-bold tracking-tight text-white flex items-center gap-2">
                Tata Trgovina Nagrada
              </h2>
              <p className="text-xs text-slate-400">Zaradi bodove disciplinom, zamijeni ih za zaslužene nagrade</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Zatvori trgovinu"
            className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Balance Card */}
        <div className="bg-gradient-to-r from-amber-500/10 via-amber-600/5 to-slate-800/40 border border-amber-500/20 rounded-2xl p-4 mb-6 space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div>
              <span className="text-xs text-slate-400 block font-medium">Tvoj raspoloživi balans:</span>
              <div className="flex items-baseline gap-2">
                <span className="text-3xl font-extrabold text-amber-400 font-mono">{availableXp}</span>
                <span className="text-xs font-semibold text-amber-500/80">XP bodova</span>
              </div>
              <span className="text-[11px] text-slate-400">Ukupno zarađeno: {totalXp} XP · Potrošeno: {spentXp} XP</span>
            </div>

            <div className="text-right space-y-1.5">
              <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl bg-amber-500/15 border border-amber-500/30 text-xs font-bold text-amber-300">
                <span>Level {levelInfo.level}</span>
              </div>
              <div className="block">
                <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl bg-slate-800/80 border border-slate-700 text-xs font-medium text-slate-300">
                  <Moon className="w-3.5 h-3.5 text-indigo-400" />
                  <span>Freezova: <strong className="text-white">{progression.streakFreezes}</strong></span>
                </div>
              </div>
            </div>
          </div>

          <div className="pt-2 border-t border-slate-800/70">
            <div className="flex items-center justify-between text-[11px] text-slate-400 mb-1">
              <span>Napredak do Levela {levelInfo.level + 1}</span>
              <span className="font-mono text-slate-300">
                {levelInfo.xpIntoLevel} / {levelInfo.xpRequiredForNextLevel} XP
              </span>
            </div>
            <div className="h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-amber-400 to-emerald-400 transition-all duration-300"
                style={{ width: `${levelInfo.progressPercent}%` }}
              />
            </div>
          </div>
        </div>

        {/* Notifications */}
        {successMessage && (
          <div className="p-3 mb-4 rounded-xl bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 text-xs flex items-center gap-2">
            <Check className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>{successMessage}</span>
          </div>
        )}

        {errorMessage && (
          <div className="p-3 mb-4 rounded-xl bg-rose-500/20 border border-rose-500/40 text-rose-300 text-xs flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
            <span>{errorMessage}</span>
          </div>
        )}

        {/* Rewards List */}
        <div className="space-y-3 max-h-[380px] overflow-y-auto pr-1">
          {XP_REWARDS.map(reward => {
            const canAfford = availableXp >= reward.xpCost;
            const redeemedCount = (progression.redeemedRewardIds || []).filter(id => id === reward.id).length;

            return (
              <div
                key={reward.id}
                className="p-4 rounded-2xl bg-slate-950/70 border border-slate-800/80 hover:border-slate-700 transition-all flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="flex items-start gap-3.5">
                  <div className="w-10 h-10 rounded-2xl bg-slate-900 border border-slate-700 flex items-center justify-center shrink-0 mt-0.5">
                    {getIconComponent(reward.icon)}
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <h4 className="text-sm font-bold text-white">{reward.title}</h4>
                      <span className="text-[10px] uppercase font-semibold px-2 py-0.5 rounded-full bg-slate-800 text-slate-400 border border-slate-700">
                        {reward.tag}
                      </span>
                    </div>
                    <p className="text-xs text-slate-400 mt-1 leading-relaxed">{reward.description}</p>
                    {redeemedCount > 0 && (
                      <span className="text-[11px] text-emerald-400/90 font-medium mt-1 inline-block">
                        Iskorišteno do sada: {redeemedCount}x
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0 pt-2 sm:pt-0 border-t sm:border-0 border-slate-800/60">
                  <div className="flex items-center gap-1 font-mono font-bold text-amber-400 text-sm">
                    <Coins className="w-4 h-4" />
                    <span>{reward.xpCost}</span>
                    <span className="text-[10px] text-slate-400">XP</span>
                  </div>

                  <button
                    type="button"
                    onClick={() => handleRedeem(reward)}
                    disabled={!canAfford || isRedeeming}
                    className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-all ${
                      canAfford && !isRedeeming
                        ? 'bg-amber-400 hover:bg-amber-300 text-slate-950 cursor-pointer shadow-lg shadow-amber-500/10'
                        : 'bg-slate-800 text-slate-500 border border-slate-700/60 cursor-not-allowed'
                    }`}
                  >
                    {isRedeeming ? '...' : canAfford ? 'Kupi' : 'Nedovoljno'}
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        {/* Footer */}
        <div className="mt-6 pt-4 border-t border-slate-800 flex items-center justify-between gap-2 text-xs text-slate-400">
          <span>Snaga = 120 XP · Tata Mode = 20–75 XP · Tjedni bonusi = +140 XP</span>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-medium transition-colors shrink-0"
          >
            Zatvori
          </button>
        </div>

      </div>
    </div>
  );
};
