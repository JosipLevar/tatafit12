import React from 'react';
import { Trophy, History, Sparkles } from 'lucide-react';

export type NavTab = 'daily' | 'badges' | 'history';

export const BOTTOM_NAV_TAB_IDS: readonly NavTab[] = ['daily', 'badges', 'history'];

interface BottomNavProps {
  activeTab: NavTab;
  onTabChange: (tab: NavTab) => void;
  unlockedBadgeCount: number;
}

export const BottomNav: React.FC<BottomNavProps> = ({
  activeTab,
  onTabChange,
}) => {
  const tabs: {
    id: NavTab;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }[] = [
    { id: 'daily', label: 'Danas', icon: Sparkles },
    { id: 'badges', label: 'Bedževi', icon: Trophy },
    { id: 'history', label: 'Dnevnik', icon: History },
  ];

  return (
    <nav aria-label="Glavna navigacija" className="fixed bottom-0 left-0 right-0 z-40 lg:hidden bg-slate-950/95 backdrop-blur-md border-t border-slate-800/80 px-2 pt-1.5 pb-[calc(0.375rem+env(safe-area-inset-bottom))]">
      <div className="max-w-lg mx-auto grid grid-cols-3 items-center h-14 gap-1">
        {tabs.map(tab => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => onTabChange(tab.id)}
              aria-current={isActive ? 'page' : undefined}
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

