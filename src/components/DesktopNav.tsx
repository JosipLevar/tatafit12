import React from 'react';
import { CalendarDays, Home, Trophy, TrendingUp, MoreHorizontal } from 'lucide-react';
import type { NavTab } from './BottomNav';

interface DesktopNavProps {
  activeTab: NavTab;
  onTabChange: (tab: NavTab) => void;
}

const items: {
  id: NavTab;
  label: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
}[] = [
  { id: 'daily', label: 'Danas', description: 'Dnevni trening', icon: Home },
  { id: 'history', label: 'Dnevnik', description: 'Povijest aktivnosti', icon: CalendarDays },
  { id: 'progress', label: 'Napredak', description: 'Trendovi i opterećenje', icon: TrendingUp },
  { id: 'badges', label: 'Nagrade', description: 'Bedževi i XP', icon: Trophy },
  { id: 'more', label: 'Više', description: 'Oprema i postavke', icon: MoreHorizontal },
];

export const DesktopNav: React.FC<DesktopNavProps> = ({ activeTab, onTabChange }) => (
  <aside className="hidden lg:flex w-60 shrink-0 border-r border-slate-800/80 bg-slate-950/70">
    <nav aria-label="Glavna navigacija" className="sticky top-[65px] flex h-[calc(100dvh-65px)] w-full flex-col gap-1 p-3">
      <p className="px-3 pb-2 pt-3 text-[10px] font-bold uppercase tracking-[0.16em] text-slate-500">
        Izbornik
      </p>
      {items.map(item => {
        const Icon = item.icon;
        const active = activeTab === item.id;
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => onTabChange(item.id)}
            aria-label={item.label}
            aria-current={active ? 'page' : undefined}
            className={`flex min-h-14 w-full items-center gap-3 rounded-xl px-3 text-left transition-colors ${
              active
                ? 'bg-amber-500/10 text-amber-300 ring-1 ring-inset ring-amber-500/20'
                : 'text-slate-400 hover:bg-slate-900 hover:text-slate-100'
            }`}
          >
            <Icon className="h-5 w-5 shrink-0" />
            <span className="min-w-0">
              <span className="block text-sm font-bold">{item.label}</span>
              <span className="block text-[11px] text-slate-500">{item.description}</span>
            </span>
          </button>
        );
      })}
      <div className="mt-auto px-3 pb-2 text-[10px] text-slate-600">TataFit</div>
    </nav>
  </aside>
);
