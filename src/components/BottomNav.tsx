import React from 'react';
import { Trophy, History, Sparkles, Target } from 'lucide-react';

export type NavTab = 'daily' | 'challenges' | 'badges' | 'history';

export const BOTTOM_NAV_TAB_IDS: readonly NavTab[] = ['daily', 'challenges', 'badges', 'history'];

interface BottomNavProps {
  activeTab: NavTab;
  onTabChange: (tab: NavTab) => void;
  unlockedBadgeCount: number;
  activeChallengesCount?: number;
}

export const BottomNav: React.FC<BottomNavProps> = ({
  activeTab,
  onTabChange,
  activeChallengesCount = 0,
}) => {
  const tabs: {
    id: NavTab;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    count?: number;
  }[] = [
    { id: 'daily', label: 'Danas', icon: Sparkles },
    { id: 'challenges', label: 'Izazovi', icon: Target, count: activeChallengesCount },
    { id: 'badges', label: 'Bedževi', icon: Trophy },
    { id: 'history', label: 'Dnevnik', icon: History },
  ];

  return (
    <nav className="fixed bottom-0 left-0 right-0 z-40 bg-slate-950/95 backdrop-blur-md border-t border-slate-800/80 px-2 py-1.5 pb-safe">
      <div className="max-w-lg mx-auto grid grid-cols-4 items-center h-14 gap-1">
        {tabs.map(tab => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => onTabChange(tab.id)}
              className={`relative flex flex-col items-center justify-center h-full min-h-[44px] transition-colors rounded-xl cursor-pointer ${
                isActive
                  ? 'text-amber-400 font-semibold'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <div className="relative">
                <Icon
                  className={`w-5 h-5 transition-transform ${
                    isActive ? 'scale-105 text-amber-400' : 'text-slate-400'
                  }`}
                />
                {typeof tab.count === 'number' && tab.count > 0 && (
                  <span className="absolute -top-1.5 -right-2.5 min-w-[16px] h-4 px-1 rounded-full bg-amber-500 text-slate-950 text-[10px] font-extrabold flex items-center justify-center">
                    {tab.count}
                  </span>
                )}
              </div>
              <span
                className={`text-[10px] tracking-tight mt-1 whitespace-nowrap ${
                  isActive ? 'text-amber-300 font-bold' : 'text-slate-400'
                }`}
              >
                {tab.label}
              </span>
              {isActive && (
                <div className="absolute top-0 w-8 h-0.5 rounded-full bg-gradient-to-r from-amber-500 to-emerald-500" />
              )}
            </button>
          );
        })}
      </div>
    </nav>
  );
};

