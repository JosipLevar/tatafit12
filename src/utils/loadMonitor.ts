import { DailyReadiness, WorkoutLog } from '../types/workout';

export interface OverloadEvent {
  dateKey: string;
  daysAgo: number;
  workoutTitle: string;
  workoutType: string;
  summary: string;
  deltaPct?: number;
  followUpSignals: string[];
  hasNegativeReaction: boolean;
}

export interface LoadMonitorAnalysis {
  activeWatchEvents: OverloadEvent[];     // Skokovi volumena u zadnja 3 dana (24-72h prozor nadzora)
  recentOverloadEvents: OverloadEvent[];  // Svi skokovi u zadnjih 14 dana s eventualnim naknadnim reakcijama
  aiLoadContext: string;                  // Sažetak za AI Trenera i AI Procjenu spremnosti
}

export function computePaceSecPerKm(distanceKm: number, durationSec: number): number | undefined {
  if (!distanceKm || distanceKm <= 0 || !durationSec || durationSec <= 0) return undefined;
  const pace = Math.round(durationSec / distanceKm);
  if (pace < 150 || pace > 1500) return undefined; // 2:30/km – 25:00/km sanity bounds
  return pace;
}

export function formatPaceMinPerKm(paceSecPerKm?: number): string {
  if (!paceSecPerKm || paceSecPerKm <= 0) return '';
  const mins = Math.floor(paceSecPerKm / 60);
  const secs = Math.round(paceSecPerKm % 60);
  return `${mins}:${secs.toString().padStart(2, '0')} /km`;
}

export function formatDurationMmSs(durationSec?: number): string {
  if (!durationSec || durationSec <= 0) return '';
  const mins = Math.floor(durationSec / 60);
  const secs = Math.round(durationSec % 60);
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

function daysBetweenDateKeys(fromKey: string, toKey: string): number {
  const [fy, fm, fd] = fromKey.split('-').map(Number);
  const [ty, tm, td] = toKey.split('-').map(Number);
  if (!fy || !fm || !fd || !ty || !tm || !td) return 999;
  const fromUtc = Date.UTC(fy, fm - 1, fd);
  const toUtc = Date.UTC(ty, tm - 1, td);
  return Math.round((toUtc - fromUtc) / (1000 * 60 * 60 * 24));
}

function addDaysToDateKey(dateKey: string, offset: number): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + offset);
  return dt.toISOString().slice(0, 10);
}

/**
 * Formats a concise human/AI-readable metrics summary for a single workout log.
 */
export function formatLogMetricsLine(log: WorkoutLog): string {
  const parts: string[] = [];
  const m = log.metrics;

  if (m?.actualDistanceKm && m.actualDistanceKm > 0) {
    const planPart =
      m.plannedDistanceKm && Math.abs(m.actualDistanceKm - m.plannedDistanceKm) >= 0.1
        ? ` (plan ${m.plannedDistanceKm.toFixed(1)} km)`
        : '';
    parts.push(`${m.actualDistanceKm.toFixed(2).replace(/\.00$/, '.0')} km${planPart}`);
  }
  if (m?.paceSecPerKm) {
    parts.push(`pace ${formatPaceMinPerKm(m.paceSecPerKm)}`);
  }
  if (m?.avgHeartRate) {
    parts.push(`${m.avgHeartRate} bpm`);
  }
  if (m?.actualSteps && m.actualSteps > 0) {
    parts.push(`${m.actualSteps.toLocaleString('hr-HR')} koraka`);
  }
  if (log.challengeRepsCompleted && log.challengeRepsCompleted > 0) {
    parts.push(`${log.challengeRepsCompleted} pon.`);
  }
  if (typeof log.rpe === 'number' && log.rpe > 0) {
    parts.push(`RPE ${log.rpe}/10`);
  }
  if (m?.volumeVsPlan === 'exceeded') {
    parts.push(m.volumeDeltaPct ? `+${m.volumeDeltaPct}% iznad plana` : 'iznad plana');
  } else if (m?.volumeVsPlan === 'less') {
    parts.push('manje od plana');
  }
  if (m?.soreAreas && m.soreAreas.length > 0) {
    parts.push(`osjetljivo: ${m.soreAreas.join(', ')}`);
  }

  return parts.join(' · ');
}

/**
 * Tracks self-directed volume increases (e.g. running 2.0 km vs planned 1.3 km, or volumeVsPlan === 'exceeded')
 * and correlates them with joint/spine pain or DOMS reported 1–3 days afterwards (24-72h delayed reaction window).
 */
export function analyzeLoadAndJointReaction(
  logs: WorkoutLog[],
  readinessHistory: Record<string, DailyReadiness> | undefined,
  todayDateKey: string
): LoadMonitorAnalysis {
  const completedLogs = logs
    .filter(l => l.status === 'completed')
    .sort((a, b) => b.dateKey.localeCompare(a.dateKey));

  const recentOverloadEvents: OverloadEvent[] = [];

  for (const log of completedLogs) {
    const daysAgo = daysBetweenDateKeys(log.dateKey, todayDateKey);
    if (daysAgo < 0 || daysAgo > 14) continue;

    const m = log.metrics;
    const isDistanceOverload =
      Boolean(m?.actualDistanceKm && m?.plannedDistanceKm) &&
      (m!.actualDistanceKm! >= m!.plannedDistanceKm! * 1.15 || m!.actualDistanceKm! - m!.plannedDistanceKm! >= 0.3);
    const isStepsOverload =
      Boolean(m?.actualSteps && m?.plannedSteps) && m!.actualSteps! >= m!.plannedSteps! * 1.25;
    const isExplicitOverload = m?.volumeVsPlan === 'exceeded';
    const isHighRpe = typeof log.rpe === 'number' && log.rpe >= 9;

    if (!isDistanceOverload && !isStepsOverload && !isExplicitOverload && !isHighRpe) {
      continue;
    }

    let deltaPct = m?.volumeDeltaPct;
    let summary = '';
    if (isDistanceOverload && m?.actualDistanceKm && m?.plannedDistanceKm) {
      deltaPct = deltaPct ?? Math.round(((m.actualDistanceKm - m.plannedDistanceKm) / m.plannedDistanceKm) * 100);
      const paceText = m.paceSecPerKm ? ` @ ${formatPaceMinPerKm(m.paceSecPerKm)}` : '';
      summary = `${m.actualDistanceKm.toFixed(1)} km umjesto planiranih ${m.plannedDistanceKm.toFixed(1)} km (+${deltaPct}%)${paceText}`;
    } else if (isStepsOverload && m?.actualSteps && m?.plannedSteps) {
      deltaPct = deltaPct ?? Math.round(((m.actualSteps - m.plannedSteps) / m.plannedSteps) * 100);
      summary = `${m.actualSteps.toLocaleString('hr-HR')} koraka umjesto ${m.plannedSteps.toLocaleString('hr-HR')} (+${deltaPct}%)`;
    } else if (isExplicitOverload) {
      summary = `Samostalno povećan volumen iznad plana${log.rpe ? ` (RPE ${log.rpe}/10)` : ''}`;
    } else {
      summary = `Vrlo visok napor (RPE ${log.rpe}/10)`;
    }

    // Check 1–3 days after this overload for delayed joint/spine pain or severe DOMS
    const followUpSignals: string[] = [];
    let hasNegativeReaction = false;

    for (let offset = 1; offset <= 3; offset++) {
      const checkDate = addDaysToDateKey(log.dateKey, offset);
      if (checkDate > todayDateKey) break;

      const rd = readinessHistory?.[checkDate];
      if (rd) {
        if (rd.jointOrSpinePain === 'moderate' || rd.jointOrSpinePain === 'severe') {
          hasNegativeReaction = true;
          followUpSignals.push(
            `+${offset}d (${checkDate}): procjena spremnosti zabilježila ${
              rd.jointOrSpinePain === 'severe' ? 'jaču' : 'umjerenu'
            } nelagodu u zglobovima/leđima`
          );
        } else if (rd.jointOrSpinePain === 'mild') {
          followUpSignals.push(`+${offset}d (${checkDate}): blaga ukočenost zglobova u procjeni`);
        }

        if (rd.muscleSoreness === 'moderate' || rd.muscleSoreness === 'severe') {
          hasNegativeReaction = true;
          followUpSignals.push(
            `+${offset}d (${checkDate}): ${
              rd.muscleSoreness === 'severe' ? 'jaka' : 'umjerena'
            } mišićna upala (DOMS)`
          );
        }
      }

      const nextLog = logs.find(l => l.dateKey === checkDate && l.status === 'completed');
      if (nextLog) {
        const soreTxt =
          nextLog.metrics?.soreAreas && nextLog.metrics.soreAreas.length > 0
            ? ` (${nextLog.metrics.soreAreas.join(', ')})`
            : '';
        if (typeof nextLog.painRating === 'number' && nextLog.painRating >= 3) {
          hasNegativeReaction = true;
          followUpSignals.push(
            `+${offset}d (${checkDate}): ocjena boli ${nextLog.painRating}/5 na treningu "${nextLog.title}"${soreTxt}`
          );
        } else if (nextLog.metrics?.soreAreas && nextLog.metrics.soreAreas.length > 0) {
          followUpSignals.push(`+${offset}d (${checkDate}): zabilježena osjetljivost${soreTxt}`);
        }
      }
    }

    recentOverloadEvents.push({
      dateKey: log.dateKey,
      daysAgo,
      workoutTitle: log.title,
      workoutType: log.type,
      summary,
      deltaPct,
      followUpSignals,
      hasNegativeReaction,
    });
  }

  const activeWatchEvents = recentOverloadEvents.filter(e => e.daysAgo >= 0 && e.daysAgo <= 3);

  const aiLines: string[] = [];
  if (activeWatchEvents.length > 0) {
    aiLines.push('AKTIVNI 72-SATNI NADZOR POVEĆANOG VOLUMENA (provjeri stopala, desni kuk, donja leđa i DOMS!):');
    activeWatchEvents.forEach(ev => {
      const whenLabel = ev.daysAgo === 0 ? 'danas' : ev.daysAgo === 1 ? 'jučer' : `prije ${ev.daysAgo} dana`;
      const reactText =
        ev.followUpSignals.length > 0
          ? ` | Zabilježene reakcije nakon toga: ${ev.followUpSignals.join('; ')}`
          : ' | Zasad bez zabilježene negativne reakcije (ali prati idućih 24-48h!)';
      aiLines.push(`- ${ev.dateKey} (${whenLabel}) — ${ev.workoutTitle}: ${ev.summary}${reactText}`);
    });
  }

  const pastReactions = recentOverloadEvents.filter(e => e.daysAgo > 3 && e.hasNegativeReaction);
  if (pastReactions.length > 0) {
    aiLines.push('NEDAVNI OBRASCI NAKNADNIH REAKCIJA NAKON SKOKA VOLUMENA (zadnjih 14 dana):');
    pastReactions.slice(0, 3).forEach(ev => {
      aiLines.push(
        `- ${ev.dateKey} ${ev.workoutTitle} (${ev.summary}) -> ${ev.followUpSignals.join('; ')}`
      );
    });
  }

  return {
    activeWatchEvents,
    recentOverloadEvents,
    aiLoadContext: aiLines.join('\n'),
  };
}
