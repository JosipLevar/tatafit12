import React, { useState } from 'react';
import { Badge, UserProgression } from '../types/workout';
import { getLevelInfo } from '../utils/xpEngine';
import { 
  Trophy, 
  Baby, 
  ShieldCheck, 
  Flame, 
  Sparkles, 
  Moon, 
  HeartHandshake, 
  Activity, 
  Footprints, 
  Zap, 
  Compass, 
  Crown, 
  Award,
  Lock
} from 'lucide-react';

interface BadgesLockerProps {
  badges: Badge[];
  progression: UserProgression;
  activeSection: 'badges' | 'store';
  onSelectSection: (section: 'badges' | 'store') => void;
}

const ICON_MAP: Record<string, React.ComponentType<{ className?: string }>> = {
  Baby,
  Moon,
  HeartHandshake,
  ShieldCheck,
  Activity,
  Footprints,
  Flame,
  Trophy,
  Zap,
  Sparkles,
  Compass,
  Crown,
  Award,
};

export const BadgesLocker: React.FC<BadgesLockerProps> = ({ badges, progression, activeSection, onSelectSection }) => {
  const [categoryFilter, setCategoryFilter] = useState<string>('all');

  const unlockedCount = badges.filter(b => b.unlockedAt).length;
  const spentXp = progression.spentXp || 0;
  const availableXp = Math.max(0, progression.xp - spentXp);
  const levelInfo = getLevelInfo(progression.xp);

  const categories = [
    { id: 'all', label: 'Svi Bedževi' },
    { id: 'dad', label: 'Tate & Inkubator' },
    { id: 'back', label: 'Leđa & Gornji Lanac' },
    { id: 'strength', label: 'Snaga & Benchmark' },
    { id: 'animal', label: 'Animal Flow' },
    { id: 'bjj', label: 'Borilački Kardio' },
    { id: 'streak', label: 'Kontinuitet' },
    { id: 'recovery', label: 'Oporavak' },
  ];

  const filteredBadges = badges.filter(b => {
    if (categoryFilter === 'all') return true;
    return b.category === categoryFilter;
  });

  return (
    <div className="space-y-6">
      <nav aria-label="Navigacija nagrada" className="grid grid-cols-2 gap-2">
        <button
          type="button"
          data-testid="rewards-section-badges"
          aria-current={activeSection === 'badges' ? 'page' : undefined}
          onClick={() => onSelectSection('badges')}
          className={`min-h-11 rounded-xl border px-3 py-2 text-xs font-bold transition-colors ${
            activeSection === 'badges'
              ? 'border-amber-400/50 bg-amber-500/15 text-amber-200'
              : 'border-slate-800 bg-slate-900 text-slate-400 hover:border-slate-600 hover:text-slate-100'
          }`}
        >
          Bedževi
        </button>
        <button
          type="button"
          data-testid="rewards-section-store"
          aria-current={activeSection === 'store' ? 'page' : undefined}
          onClick={() => onSelectSection('store')}
          className={`min-h-11 rounded-xl border px-3 py-2 text-xs font-bold transition-colors ${
            activeSection === 'store'
              ? 'border-amber-400/50 bg-amber-500/15 text-amber-200'
              : 'border-slate-800 bg-slate-900 text-slate-400 hover:border-slate-600 hover:text-slate-100'
          }`}
        >
          Trgovina XP
        </button>
      </nav>

      {/* Overview Banner */}
      <div className="bg-gradient-to-r from-slate-900 via-amber-950/30 to-slate-900 border border-amber-500/30 rounded-3xl p-6 shadow-xl space-y-4">
        <div className="flex flex-col sm:flex-row items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-amber-500 to-emerald-500 flex items-center justify-center text-slate-950 shadow-lg shadow-amber-500/20 shrink-0">
              <Trophy className="w-7 h-7" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-xl font-extrabold text-white">Sustav Nagrada & Bedževi</h2>
                <span className="px-2.5 py-0.5 rounded-lg bg-amber-500/20 border border-amber-500/40 text-amber-300 text-xs font-extrabold">
                  Level {levelInfo.level}
                </span>
              </div>
              <p className="text-xs text-slate-300 mt-0.5">
                Slavi svaki mali korak povratka treninzima i čuvanja leđa uz bebu.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3 bg-slate-950/80 px-4 py-2.5 rounded-2xl border border-slate-800 shrink-0">
            <div className="text-right">
              <span className="text-[10px] uppercase font-bold text-slate-500 block">Otključano</span>
              <span className="text-lg font-bold font-mono text-amber-400">
                {unlockedCount} / {badges.length}
              </span>
            </div>
            <div className="w-px h-8 bg-slate-800" />
            {spentXp > 0 ? (
              <>
                <div className="text-left">
                  <span className="text-[10px] uppercase font-bold text-amber-400/80 block">Dostupno (Shop)</span>
                  <span className="text-lg font-bold font-mono text-amber-400">
                    {availableXp}
                  </span>
                </div>
                <div className="w-px h-8 bg-slate-800" />
                <div className="text-left">
                  <span className="text-[10px] uppercase font-bold text-slate-500 block">Ukupno zarađeno</span>
                  <span className="text-lg font-bold font-mono text-emerald-400">
                    {progression.xp}
                  </span>
                </div>
              </>
            ) : (
              <div className="text-left">
                <span className="text-[10px] uppercase font-bold text-slate-500 block">Ukupno XP</span>
                <span className="text-lg font-bold font-mono text-emerald-400">
                  {progression.xp}
                </span>
              </div>
            )}
          </div>
        </div>

        {/* Level Progress Bar */}
        <div className="pt-3 border-t border-slate-800/70">
          <div className="flex items-center justify-between text-xs text-slate-400 mb-1.5">
            <span>
              Napredak do <strong className="text-amber-300">Levela {levelInfo.level + 1}</strong>
            </span>
            <span className="font-mono text-slate-300">
              {levelInfo.xpIntoLevel} / {levelInfo.xpRequiredForNextLevel} XP
            </span>
          </div>
          <div className="h-2 w-full rounded-full bg-slate-950 border border-slate-800 overflow-hidden">
            <div
              className="h-full bg-gradient-to-r from-amber-400 to-emerald-400 transition-all duration-300"
              style={{ width: `${levelInfo.progressPercent}%` }}
            />
          </div>
        </div>
      </div>

      {/* Category Filter Tabs */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-2 scrollbar-none">
        {categories.map(cat => (
          <button
            key={cat.id}
            type="button"
            aria-pressed={categoryFilter === cat.id}
            onClick={() => setCategoryFilter(cat.id)}
            className={`px-3.5 py-2 rounded-xl text-xs font-semibold whitespace-nowrap shrink-0 transition-all ${
              categoryFilter === cat.id
                ? 'bg-amber-500 text-slate-950 shadow-md font-bold'
                : 'bg-slate-900 text-slate-400 border border-slate-800 hover:text-white'
            }`}
          >
            {cat.label}
          </button>
        ))}
      </div>

      {/* Badges Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {filteredBadges.map(badge => {
          const IconComponent = ICON_MAP[badge.icon] || Trophy;
          const isUnlocked = !!badge.unlockedAt;

          return (
            <div
              key={badge.id}
              className={`relative overflow-hidden rounded-2xl p-4 border transition-all ${
                isUnlocked
                  ? 'bg-slate-900 border-amber-500/40 shadow-lg shadow-amber-500/5'
                  : 'bg-slate-950/60 border-slate-800/80 opacity-60'
              }`}
            >
              <div className="flex items-start gap-3.5">
                <div
                  className={`w-12 h-12 rounded-2xl flex items-center justify-center shrink-0 border ${
                    isUnlocked
                      ? 'bg-amber-500/15 border-amber-500/40 text-amber-400'
                      : 'bg-slate-900 border-slate-800 text-slate-600'
                  }`}
                >
                  {isUnlocked ? (
                    <IconComponent className="w-6 h-6" />
                  ) : (
                    <Lock className="w-5 h-5" />
                  )}
                </div>

                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-1">
                    <h3 className={`text-sm font-bold truncate ${isUnlocked ? 'text-white' : 'text-slate-400'}`}>
                      {badge.title}
                    </h3>
                  </div>

                  <p className="text-xs text-slate-400 mt-1 leading-normal">
                    {badge.description}
                  </p>

                  <div className="mt-3 flex items-center justify-between text-[10px]">
                    <span className="text-slate-500 uppercase font-mono tracking-wider">
                      {badge.category}
                    </span>
                    {isUnlocked ? (
                      <span className="text-emerald-400 font-bold flex items-center gap-1">
                        <Sparkles className="w-3 h-3" />
                        Otključano!
                      </span>
                    ) : (
                      <span className="text-slate-600 italic">Zaključano</span>
                    )}
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
