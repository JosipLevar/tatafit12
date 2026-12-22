export type AppRoute =
  | { name: 'today' }
  | { name: 'diary'; date?: string }
  | { name: 'progress' }
  | { name: 'progress-weekly' }
  | { name: 'progress-benchmarks' }
  | { name: 'progress-load' }
  | { name: 'rewards' }
  | { name: 'rewards-store' }
  | { name: 'more' }
  | { name: 'more-equipment' }
  | { name: 'more-backup' }
  | { name: 'more-guide' }
  | { name: 'more-account' };

export type AppRouteName = AppRoute['name'];

const DATE_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function isValidDateKey(value: string): boolean {
  if (!DATE_KEY_PATTERN.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function parseAppRoute(pathname: string): AppRoute {
  const path = pathname.replace(/\/+$/, '') || '/';
  if (path === '/' || path === '/today') return { name: 'today' };
  if (path === '/diary') return { name: 'diary' };
  const diaryDate = path.match(/^\/diary\/(\d{4}-\d{2}-\d{2})$/);
  if (diaryDate && isValidDateKey(diaryDate[1])) {
    return { name: 'diary', date: diaryDate[1] };
  }
  if (path === '/progress') return { name: 'progress' };
  if (path === '/progress/weekly') return { name: 'progress-weekly' };
  if (path === '/progress/benchmarks') return { name: 'progress-benchmarks' };
  if (path === '/progress/load') return { name: 'progress-load' };
  if (path === '/rewards') return { name: 'rewards' };
  if (path === '/rewards/store') return { name: 'rewards-store' };
  if (path === '/more') return { name: 'more' };
  if (path === '/more/equipment') return { name: 'more-equipment' };
  if (path === '/more/backup') return { name: 'more-backup' };
  if (path === '/more/guide') return { name: 'more-guide' };
  if (path === '/more/account') return { name: 'more-account' };
  return { name: 'today' };
}

export function getAppRoutePath(route: AppRoute): string {
  switch (route.name) {
    case 'today': return '/today';
    case 'diary': return route.date && isValidDateKey(route.date) ? `/diary/${route.date}` : '/diary';
    case 'progress': return '/progress';
    case 'progress-weekly': return '/progress/weekly';
    case 'progress-benchmarks': return '/progress/benchmarks';
    case 'progress-load': return '/progress/load';
    case 'rewards': return '/rewards';
    case 'rewards-store': return '/rewards/store';
    case 'more': return '/more';
    case 'more-equipment': return '/more/equipment';
    case 'more-backup': return '/more/backup';
    case 'more-guide': return '/more/guide';
    case 'more-account': return '/more/account';
  }
}

export function subscribeToAppRoute(onChange: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  window.addEventListener('popstate', onChange);
  return () => window.removeEventListener('popstate', onChange);
}

export function getCurrentAppRoute(): AppRoute {
  if (typeof window === 'undefined') return { name: 'today' };
  return parseAppRoute(window.location.pathname);
}

export function navigateToAppRoute(route: AppRoute, options: { replace?: boolean } = {}): void {
  if (typeof window === 'undefined') return;
  const path = getAppRoutePath(route);
  if (window.location.pathname === path) return;
  if (options.replace) window.history.replaceState(null, '', path);
  else window.history.pushState(null, '', path);
  window.dispatchEvent(new PopStateEvent('popstate'));
}
