import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { onAuthStateChanged, User } from 'firebase/auth';
import { auth, signOutFromGoogle } from './firebase';
import {
  deleteWorkoutLogFromCloud,
  loadCloudOnlyForUser,
  mergeCloudAndLocalData,
  saveProfileToCloud,
  saveWorkoutLogToCloud,
  subscribeToCloudData,
  syncAllWithCloud,
} from './utils/cloudSync';
import {
  authenticatedFetch,
  logoutProfileSession,
  registerUnauthorizedHandler,
} from './utils/authClient';
import {
  archiveAndClearActiveLocalCache,
  bindLocalCacheToUid,
  createPreMigrationLocalBackup,
  evaluateLocalMigrationState,
  LocalMigrationEvaluation,
  readRawLocalDataForMigration,
} from './utils/localDataMigration';
import { LocalDataMigrationModal } from './components/LocalDataMigrationModal';
import { Header } from './components/Header';
import { BottomNav, NavTab } from './components/BottomNav';
import { DesktopNav } from './components/DesktopNav';
import { TodayStatusHeader } from './components/TodayStatusHeader';
import { DailyWorkoutCard } from './components/DailyWorkoutCard';
import { DailyCompletionCard } from './components/DailyCompletionCard';
import { ExerciseModal } from './components/ExerciseModal';
import { WorkoutCompletionModal, WorkoutCompletionExtras } from './components/WorkoutCompletionModal';
import { BadgesLocker } from './components/BadgesLocker';
import { ProgressionStats, ProgressSectionId, MoreSectionId } from './components/ProgressionStats';
import { DadGuideModal } from './components/DadGuideModal';
import { IntervalTimerModal } from './components/IntervalTimerModal';
import { BackupSyncModal } from './components/BackupSyncModal';
import { ReadinessModal } from './components/ReadinessModal';
import { XpStoreModal } from './components/XpStoreModal';
import { BenchmarkModal } from './components/BenchmarkModal';
import { TataModeModal } from './components/TataModeModal';
import { ProfileSelectScreen } from './components/ProfileSelectScreen';

import { 
  DailyWorkout, 
  EquipmentId,
  ExerciseExecutionFeedback,
  ExerciseItem, 
  PerformedSetRecord,
  UserProgression, 
  WorkoutLog, 
  Badge, 
  WorkoutType, 
  TataWorkoutMode,
  DailyReadiness,
  BenchmarkResult,
  ProfileId,
  PushupRegressionCalibration
} from './types/workout';
import { AdaptiveQueueCard } from './components/AdaptiveQueueCard';
import { getWorkoutDatabase } from './data/workouts';
import { getExerciseMetadata, isExerciseCompatibleWithEquipment, normalizeUserEquipmentInventory } from './data/exerciseCatalog';
import { assessExerciseAnatomicalSafety } from './utils/anatomicalSafetyEngine';
import { getZagrebDateString, getZagrebYesterdayDateString } from './utils/dateUtils';
import { generateDailyWorkout, getAdaptiveDailyPlan, getEquipmentFreeRestDayWorkout } from './utils/dailyWorkoutGenerator';
import { adaptWorkoutForOwnedEquipment, checkWorkoutEquipmentFeasibility } from './utils/trainingQueueEngine';
import { applyTransparentProgressionToWorkout } from './utils/exerciseProgression';
import {
  applyExerciseFeedbackToTodayState,
  applyExerciseSetsToTodayState,
  buildReliableWorkoutLog,
  scopeTodayStateToWorkout,
} from './utils/workoutLogging';
import {
  resolveActiveWorkoutExercises,
  filterCompatibleExerciseReplacements,
  resolveControlledSelectedExercise,
  setSectionCompletedStatus,
  createExerciseStatusVersions,
  createExerciseStatusDeletionLedger,
  summarizeResolvedWorkoutExecution,
  toggleExerciseCompletedStatus,
  toggleExerciseSkippedStatus,
} from './utils/workoutExecution';
import { 
  loadProgression, 
  getCleanInitialProgression,
  saveProgression, 
  loadWorkoutLogs, 
  loadPendingWorkoutLogDeletions,
  queuePendingWorkoutLogDeletion,
  clearPendingWorkoutLogDeletion,
  saveWorkoutLog,
  replaceWorkoutLogs,
  loadTodayState, 
  saveTodayState, 
  loadBadges,
  syncUserDataWithServer,
  setActiveProfileSession,
  clearActiveProfileSession,
  getProfileToken,
  setCloudPrimaryActive,
  TodayState
} from './utils/storage';
import { 
  processBenchmarkCompletion,
  processWorkoutCompletion, 
  processWorkoutSkip, 
  processRestDayLog,
  recordBenchmarkResult,
  reconcileProgressionAfterLogMove
} from './utils/progressionEngine';
import { applyXpReconciliation, getWorkoutLogKey } from './utils/xpEngine';
import { getEffectiveDailyTarget, getWorkoutDurationInfo, transformExerciseForMode } from './utils/exerciseTarget';
import { resolvePlannedRunningDistanceKm } from './utils/workoutMetrics';
import { generateWorkoutSessionId, getCanonicalWorkoutLogIdentity } from './utils/workoutLogSanitizer';
import {
  computeBenchmarkScaling,
  enforceBenchmarkPushupConstraintsOnExercise,
  enforceBenchmarkPushupConstraintsOnWorkout,
  resolveConfirmedTodayBenchmarkValues,
  sanitizePushupRegressionCalibration,
} from './utils/benchmarkProgression';
import {
  deriveMicroCompletionStatus,
  extractTataModeSafetyContext,
  formatMicroCompletionStatusHr,
  isStandaloneTataModeLog,
} from './utils/tataModeEngine';
import {
  WorkoutLogEditTarget,
  buildBenchmarkWorkoutLog,
  createWorkoutLogEditTarget,
  evaluateBenchmarkSaveGuard,
  evaluateMainWorkoutSaveGuard,
  evaluateTataModeSaveGuard,
  getDailyActivityStatus,
  getDailyCtaVisibility,
  getMovableMainSlotLog,
  resolveExistingLogForEditTarget,
} from './utils/dailyActivityStatus';
import { Sparkles, Trophy, Zap } from 'lucide-react';
import { getAppRoutePath, getCurrentAppRoute, navigateToAppRoute, subscribeToAppRoute, AppRoute } from './utils/appRouter';

let postProfileDataDisabled = false;

function postProfileData(
  profileId: ProfileId,
  payload: {
    progression: UserProgression;
    workoutLogs: WorkoutLog[];
    todayState: TodayState;
    removedLogKeys?: string[];
  }
) {
  if (auth.currentUser?.emailVerified || postProfileDataDisabled) {
    return Promise.resolve();
  }
  return authenticatedFetch(
    '/api/user-data',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        profileId,
        ...payload,
      }),
    },
    { profileId, notifyOnUnauthorized: false }
  )
    .then(res => {
      if (res.status === 410) {
        postProfileDataDisabled = true;
      }
    })
    .catch(e => console.warn('Sync error:', e));
}

export default function App() {
  const [activeProfileId, setActiveProfileId] = useState<ProfileId | null>(null);
  const [isProfileLocked, setIsProfileLocked] = useState<boolean>(false);
  const isProfileLockedRef = useRef<boolean>(false);
  isProfileLockedRef.current = isProfileLocked;
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState<boolean>(false);

  // Lock/Leave profile: revokes any dev PIN session token & clears local session keys,
  // but intentionally keeps Firebase Auth signed in so user can unlock or explicitly sign out.
  const handleLockProfile = useCallback(() => {
    void logoutProfileSession('joza');
    clearActiveProfileSession();
    isProfileLockedRef.current = true;
    setIsProfileLocked(true);
    setActiveProfileId(null);
  }, []);

  // Full sign-out: revokes server session token, clears all local session tokens, and signs out of Google/Firebase.
  const handleFullSignOut = useCallback(async () => {
    await logoutProfileSession('joza');
    clearActiveProfileSession();
    try {
      await signOutFromGoogle();
    } catch (err) {
      console.warn('Google sign-out warning:', err);
    }
    isProfileLockedRef.current = false;
    setIsProfileLocked(false);
    setActiveProfileId(null);
  }, []);

  useEffect(() => {
    registerUnauthorizedHandler(() => {
      if (!auth.currentUser?.emailVerified) {
        handleLockProfile();
      }
    });
    return () => registerUnauthorizedHandler(null);
  }, [handleLockProfile]);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, user => {
      setFirebaseUser(user);
      setAuthReady(true);
      if (user && user.emailVerified) {
        if (!isProfileLockedRef.current) {
          setActiveProfileSession('joza', '', true);
          setActiveProfileId('joza');
        }
      } else if (!getProfileToken('joza')) {
        setActiveProfileId(null);
      }
    });
    return () => unsub();
  }, []);

  const handleAuthenticated = useCallback((id: ProfileId) => {
    isProfileLockedRef.current = false;
    setIsProfileLocked(false);
    setActiveProfileId(id);
  }, []);

  if (!authReady) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-300 flex items-center justify-center">
        <div className="text-xs font-semibold tracking-wide text-slate-400">
          Učitavanje TataFit profila...
        </div>
      </div>
    );
  }

  if (!activeProfileId) {
    return (
      <ProfileSelectScreen
        firebaseUser={firebaseUser}
        isProfileLocked={isProfileLocked}
        onAuthenticated={handleAuthenticated}
        onFullSignOut={handleFullSignOut}
      />
    );
  }

  return (
    <TataFitDashboard
      key={`${activeProfileId}_${firebaseUser?.uid || 'dev'}`}
      profileId={activeProfileId}
      firebaseUser={firebaseUser}
      authReady={authReady}
      onSwitchProfile={handleLockProfile}
      onFullSignOut={handleFullSignOut}
    />
  );
}

interface TataFitDashboardProps {
  profileId: ProfileId;
  firebaseUser: User | null;
  authReady: boolean;
  onSwitchProfile: () => void;
  onFullSignOut: () => Promise<void>;
}

function TataFitDashboard({
  profileId,
  firebaseUser,
  authReady,
  onSwitchProfile,
  onFullSignOut,
}: TataFitDashboardProps) {
  const isHealthProfile = profileId === 'joza';
  const [currentDateStr, setCurrentDateStr] = useState<string>(getZagrebDateString());

  // Evaluate UID isolation & local migration state BEFORE touching loadProgression/loadWorkoutLogs
  // so ensureSeedData() never pollutes an empty browser before migration check!
  const initialMigrationDecision = useMemo(() => {
    if (!firebaseUser || !firebaseUser.emailVerified) return null;
    return evaluateLocalMigrationState(profileId, {
      uid: firebaseUser.uid,
      email: firebaseUser.email,
    });
  }, [firebaseUser, profileId]);

  const shouldDeferLocalLoad = Boolean(
    initialMigrationDecision && initialMigrationDecision.decision !== 'matched_uid'
  );

  const [progression, setProgression] = useState<UserProgression>(() =>
    shouldDeferLocalLoad ? getCleanInitialProgression() : loadProgression(profileId)
  );
  const [workoutLogs, setWorkoutLogs] = useState<WorkoutLog[]>(() =>
    shouldDeferLocalLoad ? [] : loadWorkoutLogs(profileId)
  );
  const workoutLogsRef = useRef<WorkoutLog[]>(workoutLogs);
  workoutLogsRef.current = workoutLogs;
  const [todayState, setTodayState] = useState<TodayState>(() =>
    shouldDeferLocalLoad
      ? {
          dateKey: currentDateStr,
          workoutId: null,
          completedExerciseIds: [],
          skippedExerciseIds: [],
          exerciseReps: {},
          exerciseReplacements: {},
          exerciseSets: {},
          exerciseFeedback: {},
          sessionStartedAt: null,
          customWorkoutSwap: null,
          customAiWorkout: null,
          warmupCompleted: false,
        }
      : loadTodayState(currentDateStr, profileId)
  );
  const todayStateRef = useRef<TodayState>(todayState);
  todayStateRef.current = todayState;
  const [activeRoute, setActiveRoute] = useState<AppRoute>(() => getCurrentAppRoute());
  useEffect(() => subscribeToAppRoute(() => setActiveRoute(getCurrentAppRoute())), []);
  useEffect(() => {
    const route = getCurrentAppRoute();
    if (window.location.pathname !== getAppRoutePath(route)) {
      navigateToAppRoute(route, { replace: true });
    }
  }, []);
  const activeTab: NavTab =
    activeRoute.name === 'today' ? 'daily'
    : activeRoute.name === 'diary' ? 'history'
    : activeRoute.name === 'progress' || activeRoute.name === 'progress-weekly' || activeRoute.name === 'progress-benchmarks' || activeRoute.name === 'progress-load' ? 'progress'
    : activeRoute.name === 'rewards' || activeRoute.name === 'rewards-store' ? 'badges'
    : activeRoute.name === 'more' || activeRoute.name.startsWith('more-') ? 'more'
    : 'daily';
  const handleProgressSectionChange = (section: ProgressSectionId) => {
    const route: AppRoute =
      section === 'overview' ? { name: 'progress' }
      : section === 'weekly' ? { name: 'progress-weekly' }
      : section === 'benchmarks' ? { name: 'progress-benchmarks' }
      : { name: 'progress-load' };
    navigateToAppRoute(route);
  };

  const handleMoreSectionChange = (section: MoreSectionId) => {
    const route: AppRoute =
      section === 'overview' ? { name: 'more' }
      : section === 'equipment' ? { name: 'more-equipment' }
      : section === 'backup' ? { name: 'more-backup' }
      : section === 'guide' ? { name: 'more-guide' }
      : { name: 'more-account' };
    navigateToAppRoute(route);
  };

  const handleTabChange = (tab: NavTab) => {
    if (tab === activeTab && !(tab === 'badges' && activeRoute.name === 'rewards-store')) return;
    const route: AppRoute = tab === 'daily'
      ? { name: 'today' }
      : tab === 'history'
      ? { name: 'diary' }
      : tab === 'progress'
      ? { name: 'progress' }
      : tab === 'badges'
      ? { name: 'rewards' }
      : { name: 'more' };
    navigateToAppRoute(route);
  };
  const [customWorkoutSwap, setCustomWorkoutSwap] = useState<WorkoutType | null>(todayState.customWorkoutSwap || null);
  const [exerciseReplacements, setExerciseReplacements] = useState<Record<string, ExerciseItem>>(todayState.exerciseReplacements || {});
  const exerciseFeedback: Record<string, ExerciseExecutionFeedback> = todayState.exerciseFeedback || {};
  const [tataWorkoutMode, setTataWorkoutMode] = useState<TataWorkoutMode>(
    progression.preferences.activeTataMode || 'standard'
  );
  const cloudProfileWriteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Explicit non-destructive local-to-cloud migration & UID isolation state
  const [pendingMigration, setPendingMigration] = useState<LocalMigrationEvaluation | null>(() =>
    initialMigrationDecision &&
    (initialMigrationDecision.decision === 'needs_confirmation_unbound' ||
      initialMigrationDecision.decision === 'needs_confirmation_different_uid')
      ? initialMigrationDecision
      : null
  );
  const [migrationBusy, setMigrationBusy] = useState<boolean>(false);
  const [migrationError, setMigrationError] = useState<string | null>(null);
  const [cloudSessionVersion, setCloudSessionVersion] = useState<number>(0);

  // Modals (active daily exercise controlled strictly by exercise ID; history preview kept separate)
  const [selectedActiveExerciseId, setSelectedActiveExerciseId] = useState<string | null>(null);
  const [previewExercise, setPreviewExercise] = useState<ExerciseItem | null>(null);
  const [isExerciseModalOpen, setIsExerciseModalOpen] = useState<boolean>(false);
  const [isCompletionModalOpen, setIsCompletionModalOpen] = useState<boolean>(false);
  const [completionModalEditTarget, setCompletionModalEditTarget] =
    useState<WorkoutLogEditTarget | null>(null);
  const completionModalEditTargetRef = useRef<WorkoutLogEditTarget | null>(null);
  const [calendarCompletionTarget, setCalendarCompletionTarget] = useState<{
    dateKey: string;
    workout: DailyWorkout;
    mode: TataWorkoutMode;
  } | null>(null);
  const [isDadGuideOpen, setIsDadGuideOpen] = useState<boolean>(false);
  const [isTimerModalOpen, setIsTimerModalOpen] = useState<boolean>(false);
  const [timerSectionId, setTimerSectionId] = useState<string | null>(null);
  const [isBackupModalOpen, setIsBackupModalOpen] = useState<boolean>(false);
  const [isReadinessModalOpen, setIsReadinessModalOpen] = useState<boolean>(false);
  const [hasDismissedReadinessPrompt, setHasDismissedReadinessPrompt] = useState<boolean>(() => {
    try {
      return sessionStorage.getItem(`readiness_dismissed_${profileId}_${getZagrebDateString()}`) === 'true';
    } catch {
      return false;
    }
  });
  const isXpStoreModalOpen = activeRoute.name === 'rewards-store';
  const [isBenchmarkModalOpen, setIsBenchmarkModalOpen] = useState<boolean>(false);
  const [benchmarkTargetDateKey, setBenchmarkTargetDateKey] = useState<string | null>(null);
  const benchmarkModalEditTargetRef = useRef<WorkoutLogEditTarget | null>(null);
  const [isTataModeModalOpen, setIsTataModeModalOpen] = useState<boolean>(false);
  const [showCompletedExerciseReview, setShowCompletedExerciseReview] = useState<boolean>(false);
  const [dailyActionNotice, setDailyActionNotice] = useState<string | null>(null);
  const [unlockedBadgeBanner, setUnlockedBadgeBanner] = useState<Badge | null>(null);

  const openCompletionModalForNew = (
    calendarTarget: { dateKey: string; workout: DailyWorkout; mode: TataWorkoutMode } | null = null
  ) => {
    const targetDate = calendarTarget?.dateKey || currentDateStr;
    if (getDailyActivityStatus(workoutLogsRef.current, targetDate).isDailyActivityLocked) {
      setDailyActionNotice(
        'Za ovaj datum je već završena trening-aktivnost ili dan odmora. Novi trening nije moguće pokrenuti.'
      );
      return;
    }
    completionModalEditTargetRef.current = null;
    setCompletionModalEditTarget(null);
    setCalendarCompletionTarget(calendarTarget);
    setIsCompletionModalOpen(true);
  };

  const openCompletionModalForEdit = (log: WorkoutLog) => {
    if (log.type === 'benchmark' || isStandaloneTataModeLog(log) || log.status !== 'completed') {
      return;
    }
    const target = createWorkoutLogEditTarget(log);
    completionModalEditTargetRef.current = target;
    setCompletionModalEditTarget(target);
    setCalendarCompletionTarget(null);
    setIsCompletionModalOpen(true);
  };

  const closeCompletionModal = () => {
    setIsCompletionModalOpen(false);
    setCalendarCompletionTarget(null);
    completionModalEditTargetRef.current = null;
    setCompletionModalEditTarget(null);
  };

  const openBenchmarkModalForNew = (dateKey: string | null = null) => {
    const targetDate = dateKey || currentDateStr;
    if (getDailyActivityStatus(workoutLogsRef.current, targetDate).isDailyActivityLocked) {
      setDailyActionNotice(
        'Za ovaj datum je već završena trening-aktivnost ili dan odmora. Novi benchmark nije moguće pokrenuti.'
      );
      return;
    }
    benchmarkModalEditTargetRef.current = null;
    setBenchmarkTargetDateKey(dateKey);
    setIsBenchmarkModalOpen(true);
  };

  const openBenchmarkModalForEdit = (log: WorkoutLog) => {
    if (log.type !== 'benchmark' || log.status !== 'completed') {
      return;
    }
    const target = createWorkoutLogEditTarget(log);
    benchmarkModalEditTargetRef.current = target;
    setBenchmarkTargetDateKey(log.dateKey);
    setIsBenchmarkModalOpen(true);
  };

  const closeBenchmarkModal = () => {
    setIsBenchmarkModalOpen(false);
    setBenchmarkTargetDateKey(null);
    benchmarkModalEditTargetRef.current = null;
  };

  const scheduleCloudProfileSave = useCallback(
    (nextProg: UserProgression, nextToday: TodayState, immediate = false) => {
      if (!firebaseUser || !firebaseUser.emailVerified) return;
      if (cloudProfileWriteTimer.current) {
        clearTimeout(cloudProfileWriteTimer.current);
      }
      const run = () => {
        saveProfileToCloud(firebaseUser, nextProg, nextToday).catch(err =>
          console.warn('Cloud profile sync warning:', err)
        );
      };
      if (immediate) {
        run();
      } else {
        cloudProfileWriteTimer.current = setTimeout(run, 600);
      }
    },
    [firebaseUser]
  );

  const applyMergedStateLocally = useCallback(
    (merged: { progression: UserProgression; workoutLogs: WorkoutLog[]; todayState: TodayState }) => {
      setProgression(merged.progression);
      workoutLogsRef.current = merged.workoutLogs;
      setWorkoutLogs(merged.workoutLogs);
      todayStateRef.current = merged.todayState;
      setTodayState(merged.todayState);
      setExerciseReplacements(merged.todayState.exerciseReplacements || {});
      setCustomWorkoutSwap(merged.todayState.customWorkoutSwap || null);
      if (merged.progression.preferences?.activeTataMode) {
        setTataWorkoutMode(merged.progression.preferences.activeTataMode);
      }
      try {
        localStorage.setItem(`tatafit_${profileId}_progression_v1`, JSON.stringify(merged.progression));
        localStorage.setItem(`tatafit_${profileId}_logs_v1`, JSON.stringify(merged.workoutLogs));
        localStorage.setItem(`tatafit_${profileId}_today_v1`, JSON.stringify(merged.todayState));
      } catch {}
    },
    [profileId]
  );

  const triggerManualCloudSync = useCallback(async (): Promise<boolean> => {
    if (!firebaseUser || !firebaseUser.emailVerified) return false;
    const merged = await syncAllWithCloud(
      firebaseUser,
      loadProgression(profileId),
      loadWorkoutLogs(profileId),
      loadTodayState(getZagrebDateString(), profileId),
      { profileId, pendingLogs: loadPendingWorkoutLogDeletions(firebaseUser.uid, profileId) }
    );
    applyMergedStateLocally(merged);
    return true;
  }, [firebaseUser, profileId, applyMergedStateLocally]);

  const handleConfirmMergeLocalToCloud = useCallback(async () => {
    if (!firebaseUser || !firebaseUser.emailVerified || !pendingMigration) return;
    if (pendingMigration.decision !== 'needs_confirmation_unbound') return;
    setMigrationBusy(true);
    setMigrationError(null);
    try {
      // Non-destructive backup snapshot BEFORE any cloud sync. Abort if it cannot be verified.
      const backupKey = createPreMigrationLocalBackup(profileId, `merge_to_${firebaseUser.uid}`);
      if (!backupKey) {
        throw new Error('Pre-migration local backup could not be persisted.');
      }

      const rawLocal = readRawLocalDataForMigration(profileId, undefined, getZagrebDateString());
      const baseProg: UserProgression = {
        ...getCleanInitialProgression(),
        ...(rawLocal.progression || {}),
        preferences: {
          ...getCleanInitialProgression().preferences,
          ...(rawLocal.progression?.preferences || {}),
          backInjuryAwareness: true,
        },
      };
      const baseToday: TodayState = {
        dateKey: getZagrebDateString(),
        workoutId: null,
        completedExerciseIds: [],
        skippedExerciseIds: [],
        exerciseReps: {},
        exerciseReplacements: {},
        exerciseSets: {},
        exerciseFeedback: {},
        sessionStartedAt: null,
        customWorkoutSwap: null,
        customAiWorkout: null,
        warmupCompleted: false,
        ...(rawLocal.todayState || {}),
      };

      const merged = await syncAllWithCloud(
        firebaseUser,
        baseProg,
        rawLocal.workoutLogs,
        baseToday,
        { profileId, pendingLogs: loadPendingWorkoutLogDeletions(firebaseUser.uid, profileId) }
      );
      bindLocalCacheToUid(firebaseUser.uid, firebaseUser.email || '');
      applyMergedStateLocally(merged);
      setPendingMigration(null);
      setCloudSessionVersion(v => v + 1);
    } catch (err: any) {
      setMigrationError(
        'Prijenos u Firestore nije uspio. Tvoji lokalni podaci ostali su potpuno netaknuti. Provjeri vezu i pokušaj ponovno.'
      );
      console.warn('Confirmed local-to-cloud migration failed:', err);
    } finally {
      setMigrationBusy(false);
    }
  }, [firebaseUser, pendingMigration, profileId, applyMergedStateLocally]);

  const handleUseCloudOnlyAndArchiveLocal = useCallback(async () => {
    if (!firebaseUser || !firebaseUser.emailVerified || !pendingMigration) return;
    setMigrationBusy(true);
    setMigrationError(null);
    try {
      const archiveTag = pendingMigration.inspection.boundOwner?.uid || 'unbound';
      const archivedKey = archiveAndClearActiveLocalCache(profileId, archiveTag);
      if (!archivedKey) {
        setMigrationError(
          'Nije moguće sigurno arhivirati postojeće lokalne podatke u pregledniku. Pokušaj ponovno ili se odjavi.'
        );
        return;
      }

      const cloudOnly = await loadCloudOnlyForUser(firebaseUser, getCleanInitialProgression());
      bindLocalCacheToUid(firebaseUser.uid, firebaseUser.email || '');
      applyMergedStateLocally(cloudOnly);
      setPendingMigration(null);
      setCloudSessionVersion(v => v + 1);
    } catch (err: any) {
      setMigrationError(
        'Učitavanje Cloud podataka nije uspjelo. Arhivirana lokalna kopija ostaje sačuvana. Pokušaj ponovno.'
      );
      console.warn('Cloud-only load failed:', err);
    } finally {
      setMigrationBusy(false);
    }
  }, [firebaseUser, pendingMigration, profileId, applyMergedStateLocally]);

  // Sync with local Express fallback (dev only) or with Firebase Firestore (production & authenticated cloud)
  useEffect(() => {
    if (!authReady) return;

    const isCloudPrimary = Boolean(firebaseUser && firebaseUser.emailVerified);
    setCloudPrimaryActive(isCloudPrimary);

    if (!firebaseUser || !firebaseUser.emailVerified) {
      setPendingMigration(null);
      syncUserDataWithServer(profileId).then(res => {
        if (res.authInvalid) {
          onSwitchProfile();
          return;
        }
        setProgression(res.progression);
        if (res.synced) {
          setWorkoutLogs(res.workoutLogs);
          setTodayState(res.todayState);
          if (res.todayState.exerciseReplacements) {
            setExerciseReplacements(res.todayState.exerciseReplacements);
          }
          if (res.todayState.customWorkoutSwap) {
            setCustomWorkoutSwap(res.todayState.customWorkoutSwap);
          }
          if (res.progression.preferences?.activeTataMode) {
            setTataWorkoutMode(res.progression.preferences.activeTataMode);
          }
        }
      });
      return;
    }

    // UID isolation & explicit migration gate BEFORE any cloud read/write
    const migrationEval = evaluateLocalMigrationState(profileId, {
      uid: firebaseUser.uid,
      email: firebaseUser.email,
    });

    if (
      migrationEval.decision === 'needs_confirmation_unbound' ||
      migrationEval.decision === 'needs_confirmation_different_uid'
    ) {
      setPendingMigration(migrationEval);
      return;
    }

    setPendingMigration(null);
    let cancelled = false;
    let unsubscribe: (() => void) | null = null;

    const initialSyncPromise =
      migrationEval.decision === 'no_local_data'
        ? loadCloudOnlyForUser(firebaseUser, getCleanInitialProgression()).then(res => {
            bindLocalCacheToUid(firebaseUser.uid, firebaseUser.email || '');
            return res;
          })
        : syncAllWithCloud(
            firebaseUser,
            loadProgression(profileId),
            loadWorkoutLogs(profileId),
            loadTodayState(getZagrebDateString(), profileId),
            { profileId, pendingLogs: loadPendingWorkoutLogDeletions(firebaseUser.uid, profileId) }
          );

    initialSyncPromise
      .then(merged => {
        if (cancelled) return;
        applyMergedStateLocally(merged);

        // Attach real-time Firestore listeners ONLY after auth & UID ownership are verified
        unsubscribe = subscribeToCloudData(
          firebaseUser,
          (cloudProg, cloudToday) => {
            if (cancelled) return;
            const liveMerged = mergeCloudAndLocalData(
              loadProgression(profileId),
              loadWorkoutLogs(profileId),
              loadTodayState(getZagrebDateString(), profileId),
              cloudProg,
              [],
              cloudToday
            );
            applyMergedStateLocally(liveMerged);
          },
          cloudLogs => {
            if (cancelled) return;
            const prevLocalProg = loadProgression(profileId);
            const liveMerged = mergeCloudAndLocalData(
              prevLocalProg,
              loadWorkoutLogs(profileId),
              loadTodayState(getZagrebDateString(), profileId),
              null,
              cloudLogs,
              null,
              { authoritativeCloudLogs: true }
            );
            applyMergedStateLocally(liveMerged);
            if (liveMerged.progression.xp !== prevLocalProg.xp) {
              scheduleCloudProfileSave(liveMerged.progression, liveMerged.todayState, false);
            }
          },
          () => loadPendingWorkoutLogDeletions(firebaseUser.uid, profileId)
        );
      })
      .catch(err => {
        console.warn('Initial Firebase Cloud sync warning:', err);
      });

    return () => {
      cancelled = true;
      if (unsubscribe) unsubscribe();
      if (cloudProfileWriteTimer.current) {
        clearTimeout(cloudProfileWriteTimer.current);
      }
    };
  }, [
    authReady,
    firebaseUser,
    profileId,
    cloudSessionVersion,
    applyMergedStateLocally,
    onSwitchProfile,
    scheduleCloudProfileSave,
  ]);

  // Periodically check if date changed (at midnight Zagreb time)
  useEffect(() => {
    const interval = setInterval(() => {
      const freshDate = getZagrebDateString();
      if (freshDate !== currentDateStr) {
        setCurrentDateStr(freshDate);
        setHasDismissedReadinessPrompt(false);
        const freshState = loadTodayState(freshDate, profileId);
        todayStateRef.current = freshState;
        setTodayState(freshState);
        setCustomWorkoutSwap(freshState.customWorkoutSwap || null);
        setExerciseReplacements(freshState.exerciseReplacements || {});
      }
    }, 10000);
    return () => clearInterval(interval);
  }, [currentDateStr, profileId]);

  // Today's readiness assessment
  const todayReadiness = progression.readinessHistory?.[currentDateStr];
  const hasAssessedToday = !!todayReadiness;

  // Auto-open morning readiness questionnaire when opening app if not yet assessed today
  useEffect(() => {
    if (pendingMigration) return;
    if (!hasAssessedToday && !hasDismissedReadinessPrompt) {
      const timer = setTimeout(() => {
        setIsReadinessModalOpen(true);
      }, 500);
      return () => clearTimeout(timer);
    }
  }, [currentDateStr, hasAssessedToday, hasDismissedReadinessPrompt, pendingMigration]);

  const handleCloseReadinessModal = () => {
    setIsReadinessModalOpen(false);
    setHasDismissedReadinessPrompt(true);
    try {
      sessionStorage.setItem(`readiness_dismissed_${profileId}_${currentDateStr}`, 'true');
    } catch {}
  };

  // Base generated workout & Phase 2 Adaptive Queue + Balance recommendation
  const ownedEquipment = normalizeUserEquipmentInventory(progression.equipmentInventory);
  const anatomicalSafetyContext = extractTataModeSafetyContext(currentDateStr, workoutLogs, todayReadiness);
  const isExerciseAnatomicallySafe = (exercise: ExerciseItem): boolean =>
    assessExerciseAnatomicalSafety(getExerciseMetadata(exercise), anatomicalSafetyContext.anatomicalPainEvents).level === 'clear';
  const equipmentSafeExerciseReplacements = Object.fromEntries(
    Object.entries(filterCompatibleExerciseReplacements(exerciseReplacements, ownedEquipment)).filter(([, replacement]) =>
      isExerciseAnatomicallySafe(replacement)
    )
  );
  const isWorkoutAnatomicallySafe = (workout: DailyWorkout): boolean => {
    const exercises = [
      ...(workout.exercises || []),
      ...(workout.sections || []).flatMap(section => section.exercises || []),
      ...(workout.microExercises || []),
    ];
    return exercises.every(ex => ex.id === 'rec_rest_day_log' || isExerciseAnatomicallySafe(ex));
  };
  const { workout: generatedWorkout, recommendation: dailyRecommendation } = getAdaptiveDailyPlan(
    currentDateStr,
    progression,
    workoutLogs,
    todayReadiness?.level,
    todayReadiness,
    tataWorkoutMode
  );

  // Centralized daily activity status (Phase 5.6): single source of truth derived strictly from workoutLogs.
  // Keeps `isCurrentWorkoutAlreadyLogged` (main daily slot) strictly separate from `dailyActivityStatus` (daily lock).
  const dailyActivityStatus = useMemo(
    () => getDailyActivityStatus(workoutLogs, currentDateStr),
    [workoutLogs, currentDateStr]
  );
  const dailyCtaVisibility = useMemo(
    () => getDailyCtaVisibility(dailyActivityStatus),
    [dailyActivityStatus]
  );
  const todayLog = dailyActivityStatus.mainSlotLog || undefined;
  const isCurrentWorkoutAlreadyLogged = !!todayLog;
  const todayTataModeLogs = dailyActivityStatus.tataModeLogs;

  // Reset completed-exercise review view whenever date or primary completed activity changes
  useEffect(() => {
    setShowCompletedExerciseReview(false);
  }, [currentDateStr, dailyActivityStatus.primaryLog?.workoutId, dailyActivityStatus.status]);

  const activeBenchmarkScaling = useMemo(
    () => computeBenchmarkScaling(progression, workoutLogs, currentDateStr),
    [progression, workoutLogs, currentDateStr]
  );

  // Base planned workout (before per-exercise swaps/replacements)
  const getPlannedBaseWorkout = (): DailyWorkout => {
    if (todayLog && todayLog.status === 'completed') {
      const db = getWorkoutDatabase(progression, workoutLogs, currentDateStr);
      const matched = db.find(w => w.id === todayLog.workoutId || w.type === todayLog.type) || generatedWorkout;
      return {
        ...matched,
        id: todayLog.workoutId,
        dateKey: currentDateStr,
        title: todayLog.title || matched.title,
        type: todayLog.type || matched.type,
      };
    }
    if (customWorkoutSwap) {
      const db = getWorkoutDatabase(progression, workoutLogs, currentDateStr);
      const swappedRaw = db.find(w => w.type === customWorkoutSwap) || generatedWorkout;
      const adapted = adaptWorkoutForOwnedEquipment(
        swappedRaw,
        ownedEquipment,
        activeBenchmarkScaling
      );
      const safeAdapted = adapted.equipmentAdaptation?.isFeasible === false || !isWorkoutAnatomicallySafe(adapted)
        ? getEquipmentFreeRestDayWorkout(currentDateStr)
        : adapted;
      const priorLogs = workoutLogs.filter(l => l.dateKey < currentDateStr);
      const { workout: progressed } = applyTransparentProgressionToWorkout(
        safeAdapted,
        priorLogs,
        currentDateStr
      );
      return enforceBenchmarkPushupConstraintsOnWorkout(
        {
          ...progressed,
          id: `${progressed.id}_${currentDateStr}`,
          dateKey: currentDateStr,
          title: progressed.title,
          description: progressed.description,
        },
        activeBenchmarkScaling
      );
    }
    return generatedWorkout;
  };

  const plannedBaseWorkout = getPlannedBaseWorkout();

  // Allow completed workout display + apply per-exercise manual replacements
  const getActiveWorkout = (baseWorkout: DailyWorkout): DailyWorkout => {
    if (todayLog?.status === 'completed') return baseWorkout;
    if (Object.keys(equipmentSafeExerciseReplacements).length > 0) {
      const resolveReplacement = (ex: ExerciseItem): ExerciseItem => {
        const rep = equipmentSafeExerciseReplacements[ex.id];
        if (!rep) return ex;
        return enforceBenchmarkPushupConstraintsOnExercise(rep, activeBenchmarkScaling);
      };

      const updatedExercises = baseWorkout.exercises.map(resolveReplacement);

      const updatedSections = baseWorkout.sections?.map(sec => ({
        ...sec,
        exercises: sec.exercises.map(resolveReplacement),
      }));
      const updatedMicroExercises = baseWorkout.microExercises?.map(resolveReplacement);
      const updatedWorkout = {
        ...baseWorkout,
        exercises: updatedExercises,
        sections: updatedSections,
        ...(updatedMicroExercises ? { microExercises: updatedMicroExercises } : {}),
      };
      return checkWorkoutEquipmentFeasibility(updatedWorkout, ownedEquipment).isEquipmentFeasible && isWorkoutAnatomicallySafe(updatedWorkout)
        ? updatedWorkout
        : getEquipmentFreeRestDayWorkout(currentDateStr);
    }

    return checkWorkoutEquipmentFeasibility(baseWorkout, ownedEquipment).isEquipmentFeasible && isWorkoutAnatomicallySafe(baseWorkout)
      ? baseWorkout
      : getEquipmentFreeRestDayWorkout(currentDateStr);
  };

  const handleManualSwapExercise = (original: ExerciseItem, replacement: ExerciseItem) => {
    const safeReplacement = enforceBenchmarkPushupConstraintsOnExercise(
      replacement,
      activeBenchmarkScaling
    );
    if (!isExerciseCompatibleWithEquipment(safeReplacement, ownedEquipment)) return;
    if (assessExerciseAnatomicalSafety(getExerciseMetadata(safeReplacement), anatomicalSafetyContext.anatomicalPainEvents).level !== 'clear') return;
    const mutationAt = new Date().toISOString();
    const updated = {
      ...exerciseReplacements,
      [original.id]: safeReplacement,
    };
    setExerciseReplacements(updated);
    const base = todayStateRef.current;
    const updatedState: TodayState = {
      ...base,
      dateKey: currentDateStr,
      updatedAt: mutationAt,
      workoutId: plannedBaseWorkout.id,
      completedExerciseIds: base.completedExerciseIds.filter(id => id !== original.id),
      skippedExerciseIds: (base.skippedExerciseIds || []).filter(id => id !== original.id),
      exerciseStatusVersions: createExerciseStatusVersions(
        base.completedExerciseIds.filter(id => id !== original.id),
        (base.skippedExerciseIds || []).filter(id => id !== original.id),
        new Date().toISOString(),
        base.exerciseStatusVersions
      ),
      deletionLedger: {
        ...createExerciseStatusDeletionLedger(
          base.deletionLedger,
          base.completedExerciseIds,
          base.skippedExerciseIds || [],
          base.completedExerciseIds.filter(id => id !== original.id),
          (base.skippedExerciseIds || []).filter(id => id !== original.id),
          mutationAt
        ),
        [`replacement::${original.id}::active::${mutationAt}`]: mutationAt,
      },
      exerciseReplacements: updated,
    };
    todayStateRef.current = updatedState;
    setTodayState(updatedState);
    saveTodayState(updatedState, profileId);
    scheduleCloudProfileSave(progression, updatedState);
  };

  const handleResetExercise = (exerciseId: string) => {
    const copy = { ...exerciseReplacements };
    const mutationAt = new Date().toISOString();
    const removedIds = new Set<string>([exerciseId]);
    const removedReplacementIds = new Set<string>();
    if (copy[exerciseId]?.id) {
      removedIds.add(copy[exerciseId].id);
      removedReplacementIds.add(exerciseId);
    }
    delete copy[exerciseId];
    for (const [origId, repEx] of Object.entries(copy)) {
      if (repEx.id === exerciseId) {
        removedIds.add(repEx.id);
        removedReplacementIds.add(origId);
        delete copy[origId];
      }
    }
    setExerciseReplacements(copy);
    const base = todayStateRef.current;
    const updatedState: TodayState = {
      ...base,
      dateKey: currentDateStr,
      updatedAt: new Date().toISOString(),
      workoutId: plannedBaseWorkout.id,
      completedExerciseIds: base.completedExerciseIds.filter(id => !removedIds.has(id)),
      skippedExerciseIds: (base.skippedExerciseIds || []).filter(id => !removedIds.has(id)),
      exerciseStatusVersions: createExerciseStatusVersions(
        base.completedExerciseIds.filter(id => !removedIds.has(id)),
        (base.skippedExerciseIds || []).filter(id => !removedIds.has(id)),
        new Date().toISOString(),
        base.exerciseStatusVersions
      ),
      deletionLedger: {
        ...createExerciseStatusDeletionLedger(
          base.deletionLedger,
          base.completedExerciseIds,
          base.skippedExerciseIds || [],
          base.completedExerciseIds.filter(id => !removedIds.has(id)),
          (base.skippedExerciseIds || []).filter(id => !removedIds.has(id)),
          mutationAt
        ),
        ...Object.fromEntries(
          Array.from(removedReplacementIds, id => [
            `replacement::${id}::deleted::${mutationAt}`,
            mutationAt,
          ])
        ),
      },
      exerciseReplacements: copy,
    };
    todayStateRef.current = updatedState;
    setTodayState(updatedState);
    saveTodayState(updatedState, profileId);
    scheduleCloudProfileSave(progression, updatedState);
  };

  const handleApplyWorkoutSwap = (type: WorkoutType) => {
    const db = getWorkoutDatabase(progression, workoutLogs, currentDateStr);
    const targetSwapped = db.find(w => w.type === type);
    const targetWorkoutId = targetSwapped ? `${targetSwapped.id}_${currentDateStr}` : null;
    const targetWorkout = targetSwapped
      ? ({ ...targetSwapped, id: targetWorkoutId as string } as DailyWorkout)
      : ({ ...displayedWorkout, id: '', exercises: [] } as DailyWorkout);
    const { scopedState } = scopeTodayStateToWorkout(
      todayStateRef.current,
      targetWorkout,
      tataWorkoutMode,
      !!todayReadiness?.isVolumeReduced,
      true
    );
    setCustomWorkoutSwap(type);
    setExerciseReplacements({});
    const updatedState: TodayState = {
      ...scopedState,
      dateKey: currentDateStr,
      workoutId: targetWorkoutId,
      exerciseReplacements: {},
      customWorkoutSwap: type,
      customAiWorkout: null,
    };
    todayStateRef.current = updatedState;
    setTodayState(updatedState);
    saveTodayState(updatedState, profileId);
    scheduleCloudProfileSave(progression, updatedState);
  };

  const handleResetWorkoutSwap = () => {
    const { scopedState } = scopeTodayStateToWorkout(
      todayStateRef.current,
      generatedWorkout,
      tataWorkoutMode,
      !!todayReadiness?.isVolumeReduced,
      true
    );
    setCustomWorkoutSwap(null);
    setExerciseReplacements({});
    const updatedState: TodayState = {
      ...scopedState,
      dateKey: currentDateStr,
      workoutId: generatedWorkout.id,
      exerciseReplacements: {},
      customWorkoutSwap: null,
      customAiWorkout: null,
    };
    todayStateRef.current = updatedState;
    setTodayState(updatedState);
    saveTodayState(updatedState, profileId);
    scheduleCloudProfileSave(progression, updatedState);
  };

  const handleSetWarmupCompleted = (completed: boolean) => {
    const mutationAt = new Date().toISOString();
    const resetAtMs = Object.entries(todayStateRef.current.deletionLedger || {}).reduce(
      (latest, [key, value]) => {
        if (!key.startsWith('reset::')) return latest;
        const parsed = Date.parse(value);
        return Number.isFinite(parsed) ? Math.max(latest, parsed) : latest;
      },
      0
    );
    const currentSessionStartedAt = todayStateRef.current.sessionStartedAt;
    const currentSessionStartedAtMs =
      typeof currentSessionStartedAt === 'string' ? Date.parse(currentSessionStartedAt) : Number.NaN;
    const sessionStartedAt =
      completed &&
      (!Number.isFinite(currentSessionStartedAtMs) || currentSessionStartedAtMs <= resetAtMs)
        ? mutationAt
        : currentSessionStartedAt ?? null;
    const updatedState: TodayState = {
      ...todayStateRef.current,
      dateKey: currentDateStr,
      updatedAt: mutationAt,
      workoutId: displayedWorkout.id,
      sessionStartedAt,
      warmupCompleted: completed,
    };
    todayStateRef.current = updatedState;
    setTodayState(updatedState);
    saveTodayState(updatedState, profileId);
    scheduleCloudProfileSave(progression, updatedState);
  };

  const handleChangeTataMode = (mode: TataWorkoutMode) => {
    setTataWorkoutMode(mode);
    const updated = {
      ...progression,
      preferences: {
        ...progression.preferences,
        activeTataMode: mode,
      },
    };
    setProgression(updated);
    saveProgression(updated, profileId);
    scheduleCloudProfileSave(updated, todayState);
  };

  const handleSaveReadiness = (readiness: DailyReadiness) => {
    const recommendedMode = readiness.recommendedMode || 'standard';
    setTataWorkoutMode(recommendedMode);

    const shouldSplit = readiness.recommendedSplit !== undefined 
      ? readiness.recommendedSplit 
      : progression.preferences.dadMode;

    const updated: UserProgression = {
      ...progression,
      preferences: {
        ...progression.preferences,
        activeTataMode: recommendedMode,
        dadMode: shouldSplit,
      },
      readinessHistory: {
        ...(progression.readinessHistory || {}),
        [readiness.dateKey]: readiness,
      },
    };
    setProgression(updated);
    saveProgression(updated, profileId);
    postProfileData(profileId, { progression: updated, workoutLogs, todayState });
    scheduleCloudProfileSave(updated, todayState, true);
  };

  const handleLogRestDay = (targetDateKey?: string) => {
    const effectiveDate = targetDateKey || currentDateStr;
    const targetDailyStatus = getDailyActivityStatus(workoutLogsRef.current, effectiveDate);
    if (
      targetDailyStatus.status === 'completed_training' ||
      targetDailyStatus.status === 'rest_day'
    ) {
      return;
    }

    const newLog: WorkoutLog = {
      sessionId: generateWorkoutSessionId(effectiveDate, `rest_${effectiveDate}`),
      dateKey: effectiveDate,
      workoutId: `rest_${effectiveDate}`,
      title: 'Pametan Odmor & Regeneracija',
      type: 'recovery_choice',
      status: 'rest_day',
      completedAt: new Date().toISOString(),
      durationMinutes: 0,
      userNotes: 'Svjesno odabran dan odmora za regeneraciju zglobova i oporavak uz bebu.',
      completedExerciseIds: [],
    };

    const updatedLogs = saveWorkoutLog(newLog, profileId);
    workoutLogsRef.current = updatedLogs;
    setWorkoutLogs(updatedLogs);

    const result = processRestDayLog('Pametan odmor uz bebu', progression, effectiveDate, updatedLogs);
    setProgression(result.updatedProgression);
    saveProgression(result.updatedProgression, profileId);

    if (result.newlyUnlockedBadges.length > 0) {
      const allBadges = loadBadges(profileId);
      const firstUnlocked = allBadges.find(b => b.id === result.newlyUnlockedBadges[0]);
      if (firstUnlocked) {
        setUnlockedBadgeBanner(firstUnlocked);
      }
    }

    postProfileData(profileId, {
      progression: result.updatedProgression,
      workoutLogs: updatedLogs,
      todayState,
    });
    if (firebaseUser) {
      saveProfileToCloud(firebaseUser, result.updatedProgression, todayState)
        .then(() => saveWorkoutLogToCloud(firebaseUser, newLog, result.updatedProgression, todayState))
        .catch(err => console.warn('Cloud rest day sync warning:', err));
    }
  };

  const handleMoveTodayLogToYesterday = () => {
    const yesterdayStr = getZagrebYesterdayDateString(currentDateStr);
    const currentLogs = workoutLogsRef.current;
    const todayActiveLog = getMovableMainSlotLog(currentLogs, currentDateStr);
    if (!todayActiveLog) return;

    const yesterdayOccupied = currentLogs.some(
      l =>
        l.dateKey === yesterdayStr &&
        !isStandaloneTataModeLog(l) &&
        (l.status === 'completed' || l.status === 'rest_day')
    );
    if (yesterdayOccupied) return;

    const oldLogKey = `${todayActiveLog.dateKey}_${todayActiveLog.workoutId}`;
    const originalIdentity = getCanonicalWorkoutLogIdentity(todayActiveLog);

    // Keep workoutId and sessionId unchanged; only the date changes when moving a session.
    const movedLog: WorkoutLog = {
      ...todayActiveLog,
      dateKey: yesterdayStr,
    };

    // Persist the old identity before mutating local history. If offline, the deletion
    // survives restart and is drained before the next cloud merge.
    if (firebaseUser?.uid) queuePendingWorkoutLogDeletion(todayActiveLog, firebaseUser.uid, profileId);

    const nextLogs = replaceWorkoutLogs(
      [
        movedLog,
        ...currentLogs.filter(
          l =>
            getCanonicalWorkoutLogIdentity(l) !== originalIdentity &&
            !(l.dateKey === yesterdayStr && l.status === 'skipped')
        ),
      ],
      profileId
    );
    workoutLogsRef.current = nextLogs;
    setWorkoutLogs(nextLogs);

    const reconciledBase = reconcileProgressionAfterLogMove(
      currentDateStr,
      yesterdayStr,
      movedLog,
      nextLogs,
      progression
    );
    const reconciledProgression = applyXpReconciliation(reconciledBase, nextLogs).updatedProgression;
    setProgression(reconciledProgression);
    saveProgression(reconciledProgression, profileId);

    // Free up today's workout state. Use the same durable tombstone path as an explicit
    // workout switch so the old normalized session cannot rehydrate after this reset.
    const { scopedState } = scopeTodayStateToWorkout(
      todayStateRef.current,
      { ...displayedWorkout, id: '', exercises: [] } as DailyWorkout,
      tataWorkoutMode,
      !!todayReadiness?.isVolumeReduced,
      true
    );
    const freshTodayState: TodayState = {
      ...scopedState,
      dateKey: currentDateStr,
      workoutId: null,
      exerciseReplacements: {},
      customWorkoutSwap: null,
      customAiWorkout: null,
      warmupCompleted: false,
    };
    todayStateRef.current = freshTodayState;
    setTodayState(freshTodayState);
    setCustomWorkoutSwap(null);
    setExerciseReplacements({});
    saveTodayState(freshTodayState, profileId);

    postProfileData(profileId, {
      progression: reconciledProgression,
      workoutLogs: nextLogs,
      todayState: freshTodayState,
      removedLogKeys: [oldLogKey, originalIdentity],
    });

    if (firebaseUser && firebaseUser.emailVerified) {
      saveProfileToCloud(firebaseUser, reconciledProgression, freshTodayState)
        .then(() => saveWorkoutLogToCloud(firebaseUser, movedLog, reconciledProgression, freshTodayState))
        .then(() => deleteWorkoutLogFromCloud(firebaseUser, todayActiveLog))
        .then(() => clearPendingWorkoutLogDeletion(todayActiveLog, firebaseUser.uid, profileId))
        .catch(err => console.warn('Cloud move-to-yesterday sync warning:', err));
    }
  };

  const handleUpdateProgression = (updated: UserProgression) => {
    setProgression(updated);
    saveProgression(updated, profileId);
    postProfileData(profileId, { progression: updated, workoutLogs, todayState });
    scheduleCloudProfileSave(updated, todayState, true);
  };

  const handleUpdateEquipmentInventory = (equipment: EquipmentId[]) => {
    const normalized = normalizeUserEquipmentInventory(equipment);
    const updated: UserProgression = {
      ...progression,
      equipmentInventory: normalized,
    };
    setProgression(updated);
    saveProgression(updated, profileId);
    postProfileData(profileId, { progression: updated, workoutLogs, todayState: todayStateRef.current });
    scheduleCloudProfileSave(updated, todayStateRef.current, true);
  };

  const handleSavePushupCalibration = (calibration: PushupRegressionCalibration) => {
    const cleanCal = sanitizePushupRegressionCalibration(calibration);
    if (!cleanCal) return;
    const updated: UserProgression = {
      ...progression,
      pushupRegressionCalibration: cleanCal,
    };
    setProgression(updated);
    saveProgression(updated, profileId);
    postProfileData(profileId, { progression: updated, workoutLogs, todayState: todayStateRef.current });
    scheduleCloudProfileSave(updated, todayStateRef.current, true);
  };

  const displayedWorkout = getActiveWorkout(plannedBaseWorkout);

  // Single canonical exercise sequence for DailyWorkoutCard, ExerciseModal navigation, and status summaries
  const resolvedActiveExercises = useMemo(
    () =>
      resolveActiveWorkoutExercises({
        workout: displayedWorkout,
        mode: tataWorkoutMode,
        isVolumeReduced: !!todayReadiness?.isVolumeReduced,
        exerciseReplacements: equipmentSafeExerciseReplacements,
        completedExerciseIds: todayState.completedExerciseIds,
        skippedExerciseIds: todayState.skippedExerciseIds || [],
      }),
    [
      displayedWorkout,
      tataWorkoutMode,
      todayReadiness?.isVolumeReduced,
      equipmentSafeExerciseReplacements,
      todayState.completedExerciseIds,
      todayState.skippedExerciseIds,
    ]
  );

  const selectedResolvedExercise = useMemo(
    () => resolveControlledSelectedExercise(resolvedActiveExercises, selectedActiveExerciseId),
    [resolvedActiveExercises, selectedActiveExerciseId]
  );

  // Guard: if the active workout, mode, or replacement removes the currently open exercise ID,
  // close safely instead of silently jumping to a different exercise by array index.
  useEffect(() => {
    if (isExerciseModalOpen && selectedActiveExerciseId && !selectedResolvedExercise) {
      setSelectedActiveExerciseId(null);
      setIsExerciseModalOpen(false);
    }
  }, [isExerciseModalOpen, selectedActiveExerciseId, selectedResolvedExercise]);

  const activeModalExercise = selectedResolvedExercise?.exercise ?? previewExercise;
  const isExerciseModalVisible = isExerciseModalOpen && Boolean(activeModalExercise);

  // Guard: keep TodayState strictly bound to the active displayedWorkout.id and strip any stale foreign IDs
  // (prevents 25.11.2026 anomaly where IDs from a previous workout bled into a newly generated workout)
  useEffect(() => {
    if (pendingMigration || isCurrentWorkoutAlreadyLogged) return;
    const current = todayStateRef.current;
    const { scopedState, didStripStaleIds } = scopeTodayStateToWorkout(
      current,
      displayedWorkout,
      tataWorkoutMode,
      !!todayReadiness?.isVolumeReduced
    );
    if (scopedState !== current) {
      todayStateRef.current = scopedState;
      setTodayState(scopedState);
      saveTodayState(scopedState, profileId);
      if (didStripStaleIds) {
        scheduleCloudProfileSave(progression, scopedState);
      }
    }
  }, [
    pendingMigration,
    displayedWorkout.id,
    isCurrentWorkoutAlreadyLogged,
    tataWorkoutMode,
    todayReadiness?.isVolumeReduced,
    currentDateStr,
    profileId,
  ]);

  const adjustedDurationMin = getWorkoutDurationInfo(
    displayedWorkout,
    tataWorkoutMode,
    !!todayReadiness?.isVolumeReduced
  ).minutes;

  // Handlers for exercise completion (uses todayStateRef to avoid stale overwrites on rapid back-to-back calls)
  const commitTodayState = (next: TodayState) => {
    const mutationAt = new Date().toISOString();
    const resetAtMs = Object.entries(next.deletionLedger || {}).reduce(
      (latest, [key, value]) => {
        if (!key.startsWith('reset::')) return latest;
        const parsed = Date.parse(value);
        return Number.isFinite(parsed) ? Math.max(latest, parsed) : latest;
      },
      0
    );
    const currentSessionStartedAtMs =
      typeof next.sessionStartedAt === 'string' ? Date.parse(next.sessionStartedAt) : Number.NaN;
    const hasExecutionData =
      (next.completedExerciseIds?.length || 0) > 0 ||
      (next.skippedExerciseIds?.length || 0) > 0 ||
      Object.keys(next.exerciseStatusVersions || {}).length > 0 ||
      Object.keys(next.exerciseReps || {}).length > 0 ||
      Object.values(next.exerciseSets || {}).some(sets => Array.isArray(sets) && sets.length > 0) ||
      Object.keys(next.exerciseFeedback || {}).length > 0;
    const sessionStartedAt =
      hasExecutionData &&
      (!Number.isFinite(currentSessionStartedAtMs) || currentSessionStartedAtMs <= resetAtMs)
        ? mutationAt
        : next.sessionStartedAt ?? null;
    const boundNext: TodayState = {
      ...next,
      dateKey: currentDateStr,
      updatedAt: mutationAt,
      sessionStartedAt,
      workoutId: next.workoutId ?? displayedWorkout.id,
      skippedExerciseIds: next.skippedExerciseIds || [],
    };
    todayStateRef.current = boundNext;
    setTodayState(boundNext);
    saveTodayState(boundNext, profileId);
    scheduleCloudProfileSave(progression, boundNext);
  };

  const handleUpdateExerciseFeedback = (
    exId: string,
    nextEntry: ExerciseExecutionFeedback
  ) => {
    const updated = applyExerciseFeedbackToTodayState(
      todayStateRef.current,
      exId,
      nextEntry
    );
    commitTodayState(updated);
  };

  const handleUpdateExerciseSets = (
    exId: string,
    nextSets: PerformedSetRecord[]
  ) => {
    const updated = applyExerciseSetsToTodayState(
      todayStateRef.current,
      exId,
      nextSets
    );
    commitTodayState(updated);
  };

  const handleToggleExercise = (exId: string) => {
    const base = todayStateRef.current;
    const nextStatuses = toggleExerciseCompletedStatus(
      {
        completedExerciseIds: base.completedExerciseIds,
        skippedExerciseIds: base.skippedExerciseIds || [],
        exerciseStatusVersions: base.exerciseStatusVersions,
        deletionLedger: base.deletionLedger,
      },
      exId
    );

    commitTodayState({
      ...base,
      dateKey: currentDateStr,
      workoutId: displayedWorkout.id,
      completedExerciseIds: nextStatuses.completedExerciseIds,
      skippedExerciseIds: nextStatuses.skippedExerciseIds,
      exerciseStatusVersions: nextStatuses.exerciseStatusVersions,
      deletionLedger: nextStatuses.deletionLedger,
    });
  };

  const handleToggleSkipExercise = (exId: string) => {
    const base = todayStateRef.current;
    const nextStatuses = toggleExerciseSkippedStatus(
      {
        completedExerciseIds: base.completedExerciseIds,
        skippedExerciseIds: base.skippedExerciseIds || [],
        exerciseStatusVersions: base.exerciseStatusVersions,
        deletionLedger: base.deletionLedger,
      },
      exId
    );

    commitTodayState({
      ...base,
      dateKey: currentDateStr,
      workoutId: displayedWorkout.id,
      completedExerciseIds: nextStatuses.completedExerciseIds,
      skippedExerciseIds: nextStatuses.skippedExerciseIds,
      exerciseStatusVersions: nextStatuses.exerciseStatusVersions,
      deletionLedger: nextStatuses.deletionLedger,
    });
  };

  const handleCompleteSection = (exerciseIds: string[], targetState: boolean) => {
    const base = todayStateRef.current;
    const nextStatuses = setSectionCompletedStatus(
      {
        completedExerciseIds: base.completedExerciseIds,
        skippedExerciseIds: base.skippedExerciseIds || [],
        exerciseStatusVersions: base.exerciseStatusVersions,
        deletionLedger: base.deletionLedger,
      },
      exerciseIds,
      targetState
    );

    commitTodayState({
      ...base,
      dateKey: currentDateStr,
      workoutId: displayedWorkout.id,
      completedExerciseIds: nextStatuses.completedExerciseIds,
      skippedExerciseIds: nextStatuses.skippedExerciseIds,
      exerciseStatusVersions: nextStatuses.exerciseStatusVersions,
      deletionLedger: nextStatuses.deletionLedger,
    });
  };

  const handleSetExerciseResult = (exId: string, value: number, markCompleted = false) => {
    const base = todayStateRef.current;
    const clamped = Math.max(0, Math.min(9999, Math.round(value)));
    const updatedReps = { ...base.exerciseReps, [exId]: clamped };
    let updatedIds = base.completedExerciseIds;
    let updatedSkipped = base.skippedExerciseIds || [];
    if (markCompleted && clamped > 0 && !updatedIds.includes(exId)) {
      updatedIds = [...updatedIds, exId];
      updatedSkipped = updatedSkipped.filter(id => id !== exId);
    }

    commitTodayState({
      ...base,
      dateKey: currentDateStr,
      workoutId: displayedWorkout.id,
      completedExerciseIds: updatedIds,
      skippedExerciseIds: updatedSkipped,
      exerciseStatusVersions: createExerciseStatusVersions(
        updatedIds,
        updatedSkipped,
        new Date().toISOString(),
        base.exerciseStatusVersions
      ),
      exerciseReps: updatedReps,
    });
  };

  const handleUpdateAccumulatedReps = (exId: string, delta: number) => {
    const base = todayStateRef.current;
    const currentReps = base.exerciseReps[exId] || 0;
    const newReps = Math.max(0, currentReps + delta);
    const updatedReps = { ...base.exerciseReps, [exId]: newReps };

    // Auto mark as done if effective daily target (sets * perSet) reached
    let effectiveTarget: number | undefined;
    const resolvedTarget = resolvedActiveExercises.find(item => item.exerciseId === exId);
    if (resolvedTarget) {
      effectiveTarget = getEffectiveDailyTarget(resolvedTarget.exercise);
    } else if (activeModalExercise?.id === exId) {
      effectiveTarget = getEffectiveDailyTarget(activeModalExercise);
    } else if (exId.startsWith('full_bonus_')) {
      effectiveTarget = 120;
    } else {
      const rawTargetEx =
        displayedWorkout.exercises.find(e => e.id === exId) ||
        displayedWorkout.microExercises?.find(e => e.id === exId);
      if (rawTargetEx) {
        const adapted = transformExerciseForMode(
          rawTargetEx,
          tataWorkoutMode,
          !!todayReadiness?.isVolumeReduced,
          displayedWorkout.type
        );
        effectiveTarget = getEffectiveDailyTarget(adapted);
      }
    }
    let updatedIds = base.completedExerciseIds;
    let updatedSkipped = base.skippedExerciseIds || [];

    if (!exId.startsWith('bench_') && effectiveTarget && newReps >= effectiveTarget) {
      if (!updatedIds.includes(exId)) {
        updatedIds = [...updatedIds, exId];
        updatedSkipped = updatedSkipped.filter(id => id !== exId);
      }
    }

    commitTodayState({
      ...base,
      dateKey: currentDateStr,
      workoutId: displayedWorkout.id,
      completedExerciseIds: updatedIds,
      skippedExerciseIds: updatedSkipped,
      exerciseStatusVersions: createExerciseStatusVersions(
        updatedIds,
        updatedSkipped,
        new Date().toISOString(),
        base.exerciseStatusVersions
      ),
      exerciseReps: updatedReps,
    });
  };

  const handleToggleDadMode = () => {
    const updated = {
      ...progression,
      preferences: {
        ...progression.preferences,
        dadMode: !progression.preferences.dadMode,
      },
    };
    setProgression(updated);
    saveProgression(updated, profileId);
    scheduleCloudProfileSave(updated, todayState);
  };

  const handleSubmitLog = (
    difficulty: 'too_easy' | 'just_right' | 'too_hard' | undefined,
    painRating: number | undefined,
    userNotes: string,
    extras?: WorkoutCompletionExtras
  ) => {
    const effectiveDate = calendarCompletionTarget?.dateKey || currentDateStr;
    const isRetroactiveDate = effectiveDate !== currentDateStr;
    const targetWorkout = calendarCompletionTarget?.workout || displayedWorkout;
    const targetPlannedWorkout = calendarCompletionTarget?.workout || plannedBaseWorkout;
    const targetMode = calendarCompletionTarget?.mode || tataWorkoutMode;
    const targetVolumeReduced = !isRetroactiveDate && !!todayReadiness?.isVolumeReduced;
    const actualDurationMinutes = extras?.actualDurationMinutes;

    const mainGuard = evaluateMainWorkoutSaveGuard(workoutLogsRef.current, effectiveDate, {
      editTarget: completionModalEditTargetRef.current,
    });
    if (!mainGuard.allowed) {
      setDailyActionNotice(mainGuard.messageHr);
      closeCompletionModal();
      return;
    }

    const existingLogForDate = mainGuard.mode === 'update_existing' ? mainGuard.existingLog : undefined;
    const isUpdatingExistingCompleted = mainGuard.mode === 'update_existing';

    const newLog = buildReliableWorkoutLog({
      dateKey: effectiveDate,
      plannedWorkout: targetPlannedWorkout,
      activeWorkout: targetWorkout,
      modeUsed: targetMode,
      isVolumeReduced: targetVolumeReduced,
      isRetroactiveDate,
      todayState: todayStateRef.current,
      exerciseReplacements: isRetroactiveDate ? {} : exerciseReplacements,
      ...(difficulty ? { difficulty } : {}),
      ...(painRating !== undefined ? { painRating } : {}),
      userNotes,
      durationMinutes: actualDurationMinutes,
      extras,
      existingCompletedLog: existingLogForDate,
      exerciseFeedback: isRetroactiveDate ? undefined : todayStateRef.current.exerciseFeedback,
      sessionConfirmedWithoutExerciseTracking:
        extras?.sessionConfirmedWithoutExerciseTracking === true,
    });

    const completedExIds = newLog.completedExerciseIds;

    const updatedLogs = saveWorkoutLog(newLog, profileId);
    workoutLogsRef.current = updatedLogs;
    setWorkoutLogs(updatedLogs);

    // If marking a prior day's workout done changes today's unlogged workout, reset today's state cleanly
    let nextTodayState = todayStateRef.current;
    if (isRetroactiveDate && !isCurrentWorkoutAlreadyLogged) {
      const nextGeneratedForToday = generateDailyWorkout(
        currentDateStr,
        progression,
        updatedLogs,
        todayReadiness?.level
      );
      if (nextGeneratedForToday.id !== generatedWorkout.id) {
        const { scopedState } = scopeTodayStateToWorkout(
          todayStateRef.current,
          nextGeneratedForToday,
          tataWorkoutMode,
          !!todayReadiness?.isVolumeReduced,
          true
        );
        nextTodayState = {
          ...scopedState,
          workoutId: nextGeneratedForToday.id,
          warmupCompleted: false,
          exerciseReplacements: {},
        };
        todayStateRef.current = nextTodayState;
        setTodayState(nextTodayState);
        setExerciseReplacements({});
        saveTodayState(nextTodayState, profileId);
      }
    }

    if (isUpdatingExistingCompleted) {
      const reconciled = applyXpReconciliation(progression, updatedLogs);
      setProgression(reconciled.updatedProgression);
      saveProgression(reconciled.updatedProgression, profileId);

      postProfileData(profileId, {
        progression: reconciled.updatedProgression,
        workoutLogs: updatedLogs,
        todayState: nextTodayState,
      });
      if (firebaseUser) {
        saveProfileToCloud(firebaseUser, reconciled.updatedProgression, nextTodayState)
          .then(() =>
            saveWorkoutLogToCloud(firebaseUser, newLog, reconciled.updatedProgression, nextTodayState)
          )
          .catch(err => console.warn('Cloud sync warning:', err));
      }
      setCalendarCompletionTarget(null);
      completionModalEditTargetRef.current = null;
      setCompletionModalEditTarget(null);
      return;
    }

    // Run Progression Engine for effectiveDate (today or historical calendar date)
    const result = processWorkoutCompletion(
      targetWorkout.type,
      targetWorkout.id,
      difficulty,
      painRating,
      progression,
      updatedLogs,
      targetMode,
      completedExIds,
      effectiveDate,
      extras?.metrics,
      getCanonicalWorkoutLogIdentity(newLog)
    );

    const finalProgression = applyXpReconciliation(
      result.updatedProgression,
      updatedLogs
    ).updatedProgression;

    setProgression(finalProgression);
    saveProgression(finalProgression, profileId);

    // Show badge popup if unlocked
    if (result.newlyUnlockedBadges.length > 0) {
      const allBadges = loadBadges(profileId);
      const firstUnlocked = allBadges.find(b => b.id === result.newlyUnlockedBadges[0]);
      if (firstUnlocked) {
        setUnlockedBadgeBanner(firstUnlocked);
      }
    }

    postProfileData(profileId, {
      progression: finalProgression,
      workoutLogs: updatedLogs,
      todayState: nextTodayState,
    });
    if (firebaseUser) {
      saveProfileToCloud(firebaseUser, finalProgression, nextTodayState)
        .then(() =>
          saveWorkoutLogToCloud(firebaseUser, newLog, finalProgression, nextTodayState)
        )
        .catch(err => console.warn('Cloud workout sync warning:', err));
    }
    setCalendarCompletionTarget(null);
    completionModalEditTargetRef.current = null;
    setCompletionModalEditTarget(null);
  };

  const handleSaveBenchmarkResult = (result: BenchmarkResult) => {
    const effectiveDate = result.dateKey || benchmarkTargetDateKey || currentDateStr;
    const isRetroactiveDate = effectiveDate !== currentDateStr;

    const benchGuard = evaluateBenchmarkSaveGuard(workoutLogsRef.current, effectiveDate, {
      editTarget: benchmarkModalEditTargetRef.current,
    });
    if (!benchGuard.allowed) {
      setDailyActionNotice(benchGuard.messageHr);
      closeBenchmarkModal();
      return;
    }

    const benchOutcome = recordBenchmarkResult({ ...result, dateKey: effectiveDate }, progression);
    const isUpdatingExistingBenchmark = benchGuard.mode === 'update_existing';

    const benchmarkLog = buildBenchmarkWorkoutLog({
      dateKey: effectiveDate,
      result: { ...result, dateKey: effectiveDate },
      modeUsed: tataWorkoutMode,
      existingBenchmarkLog: isUpdatingExistingBenchmark ? benchGuard.existingLog : undefined,
    });

    const updatedLogs = saveWorkoutLog(benchmarkLog, profileId);
    workoutLogsRef.current = updatedLogs;
    setWorkoutLogs(updatedLogs);

    // Updating an existing benchmark for the same date MUST NOT re-run processBenchmarkCompletion
    // or grant duplicate XP / streak / totalWorkoutsCompleted.
    if (isUpdatingExistingBenchmark) {
      const finalProg = applyXpReconciliation(
        benchOutcome.updatedProgression,
        updatedLogs
      ).updatedProgression;
      setProgression(finalProg);
      saveProgression(finalProg, profileId);

      if (benchOutcome.newlyUnlockedBadges.length > 0) {
        const allBadges = loadBadges(profileId);
        const firstUnlocked = allBadges.find(b => b.id === benchOutcome.newlyUnlockedBadges[0]);
        if (firstUnlocked) {
          setUnlockedBadgeBanner(firstUnlocked);
        }
      }

      postProfileData(profileId, {
        progression: finalProg,
        workoutLogs: updatedLogs,
        todayState: todayStateRef.current,
      });
      if (firebaseUser) {
        saveProfileToCloud(firebaseUser, finalProg, todayStateRef.current)
          .then(() =>
            saveWorkoutLogToCloud(firebaseUser, benchmarkLog, finalProg, todayStateRef.current)
          )
          .catch(err => console.warn('Cloud benchmark update warning:', err));
      }
      setBenchmarkTargetDateKey(null);
      benchmarkModalEditTargetRef.current = null;
      return;
    }

    // Creating a new benchmark log: retroactive entries NEVER clear or lock today's TodayState.
    let nextTodayState = todayStateRef.current;
    if (!isRetroactiveDate) {
      nextTodayState = {
        ...todayStateRef.current,
        dateKey: currentDateStr,
        updatedAt: new Date().toISOString(),
        workoutId: benchmarkLog.workoutId,
        completedExerciseIds: [...benchmarkLog.completedExerciseIds],
        skippedExerciseIds: [...(benchmarkLog.skippedExerciseIds || [])],
        exerciseStatusVersions: createExerciseStatusVersions(
          benchmarkLog.completedExerciseIds,
          benchmarkLog.skippedExerciseIds || [],
          new Date().toISOString(),
          todayStateRef.current.exerciseStatusVersions
        ),
        deletionLedger: createExerciseStatusDeletionLedger(
          todayStateRef.current.deletionLedger,
          todayStateRef.current.completedExerciseIds,
          todayStateRef.current.skippedExerciseIds || [],
          benchmarkLog.completedExerciseIds,
          benchmarkLog.skippedExerciseIds || [],
          new Date().toISOString()
        ),
      };
      todayStateRef.current = nextTodayState;
      setTodayState(nextTodayState);
      saveTodayState(nextTodayState, profileId);
    }

    const completionOutcome = processBenchmarkCompletion(
      { ...result, dateKey: effectiveDate },
      benchmarkLog,
      benchOutcome.updatedProgression,
      updatedLogs,
      effectiveDate
    );

    const finalBenchProgression = applyXpReconciliation(
      completionOutcome.updatedProgression,
      updatedLogs
    ).updatedProgression;

    setProgression(finalBenchProgression);
    saveProgression(finalBenchProgression, profileId);

    const allUnlockedIds = Array.from(
      new Set([...benchOutcome.newlyUnlockedBadges, ...completionOutcome.newlyUnlockedBadges])
    );
    if (allUnlockedIds.length > 0) {
      const allBadges = loadBadges(profileId);
      const firstUnlocked = allBadges.find(b => b.id === allUnlockedIds[0]);
      if (firstUnlocked) {
        setUnlockedBadgeBanner(firstUnlocked);
      }
    }

    postProfileData(profileId, {
      progression: finalBenchProgression,
      workoutLogs: updatedLogs,
      todayState: nextTodayState,
    });
    if (firebaseUser) {
      saveProfileToCloud(firebaseUser, finalBenchProgression, nextTodayState)
        .then(() =>
          saveWorkoutLogToCloud(
            firebaseUser,
            benchmarkLog,
            finalBenchProgression,
            nextTodayState
          )
        )
        .catch(err => console.warn('Cloud benchmark sync warning:', err));
    }
    setBenchmarkTargetDateKey(null);
    benchmarkModalEditTargetRef.current = null;
  };

  const handleSkipWorkout = () => {
    const plannedIds = plannedBaseWorkout.exercises.map(e => e.id);
    const newLog: WorkoutLog = {
      sessionId: generateWorkoutSessionId(currentDateStr, displayedWorkout.id),
      schemaVersion: 2,
      dateKey: currentDateStr,
      workoutId: displayedWorkout.id,
      title: displayedWorkout.title,
      type: displayedWorkout.type,
      status: 'skipped',
      completedAt: new Date().toISOString(),
      durationMinutes: 0,
      userNotes: 'Preskočen trening za danas.',
      completedExerciseIds: [],
      plannedWorkoutId: plannedBaseWorkout.id,
      plannedTitle: plannedBaseWorkout.title,
      plannedType: plannedBaseWorkout.type,
      plannedExerciseIds: plannedIds,
      skippedExerciseIds: plannedIds,
    };

    const updatedLogs = saveWorkoutLog(newLog, profileId);
    workoutLogsRef.current = updatedLogs;
    setWorkoutLogs(updatedLogs);

    const updatedProgression = processWorkoutSkip(
      displayedWorkout.type,
      progression,
      getCanonicalWorkoutLogIdentity(newLog),
      currentDateStr
    );
    setProgression(updatedProgression);
    saveProgression(updatedProgression, profileId);

    postProfileData(profileId, {
      progression: updatedProgression,
      workoutLogs: updatedLogs,
      todayState,
    });
    if (firebaseUser) {
      saveProfileToCloud(firebaseUser, updatedProgression, todayState)
        .then(() => saveWorkoutLogToCloud(firebaseUser, newLog, updatedProgression, todayState))
        .catch(err => console.warn('Cloud skip sync warning:', err));
    }
  };

  const badges = loadBadges(profileId);
  const unlockedBadgeCount = badges.filter(b => b.unlockedAt).length;

  // Save standalone Tata Mode micro-session directly into WorkoutLog v2 + cloud sync
  // and reconcile XP Engine Lite WITHOUT shifting the A/B/C/D strength queue.
  // Phase 5.6: Re-checks daily activity lock synchronously via workoutLogsRef to prevent
  // stale-modal / race-condition / double-click duplicate saves.
  const handleSaveTataModeLog = (microLog: WorkoutLog) => {
    const tataGuard = evaluateTataModeSaveGuard(workoutLogsRef.current, microLog);
    if (!tataGuard.allowed) {
      setIsTataModeModalOpen(false);
      setDailyActionNotice(tataGuard.messageHr);
      return;
    }

    const updatedLogs = saveWorkoutLog(microLog, profileId);
    workoutLogsRef.current = updatedLogs;
    setWorkoutLogs(updatedLogs);

    const finalProg = applyXpReconciliation(progression, updatedLogs, {
      excludeLogKeysFromLegacyBaseline: [getWorkoutLogKey(microLog)],
    }).updatedProgression;

    setProgression(finalProg);
    saveProgression(finalProg, profileId);

    postProfileData(profileId, {
      progression: finalProg,
      workoutLogs: updatedLogs,
      todayState: todayStateRef.current,
    });

    if (firebaseUser) {
      saveProfileToCloud(firebaseUser, finalProg, todayStateRef.current)
        .then(() =>
          saveWorkoutLogToCloud(
            firebaseUser,
            microLog,
            finalProg,
            todayStateRef.current
          )
        )
        .catch(err => console.warn('Cloud Tata Mode sync warning:', err));
    }
  };

  const completionTargetDate = calendarCompletionTarget?.dateKey || currentDateStr;
  const existingLogForCompletionModal = resolveExistingLogForEditTarget(
    workoutLogs,
    completionModalEditTarget
  );
  const initialChallengeRepsForModal =
    !calendarCompletionTarget
      ? resolvedActiveExercises.reduce(
          (sum, item) => sum + (todayState.exerciseReps[item.exerciseId] || 0),
          0
        )
      : undefined;

  if (pendingMigration) {
    return (
      <LocalDataMigrationModal
        evaluation={pendingMigration}
        busy={migrationBusy}
        errorMsg={migrationError}
        onConfirmMergeToCloud={handleConfirmMergeLocalToCloud}
        onUseCloudOnlyAndArchiveLocal={handleUseCloudOnlyAndArchiveLocal}
        onSignOut={() => {
          void onFullSignOut();
        }}
      />
    );
  }

  return (
    <div className="min-h-[100dvh] bg-slate-950 text-slate-100 flex flex-col pb-[calc(5rem+env(safe-area-inset-bottom))] lg:pb-0 font-sans min-w-0">
      {/* Header */}
      <Header
        profileId={profileId}
        progression={progression}
        todayReadiness={todayReadiness}
        cloudUserEmail={firebaseUser?.email || null}
        onOpenReadinessModal={() => setIsReadinessModalOpen(true)}
        onOpenDadGuide={() => setIsDadGuideOpen(true)}
        onOpenBackupSync={() => setIsBackupModalOpen(true)}
        onOpenXpStore={() => navigateToAppRoute({ name: 'rewards-store' })}
        onSwitchProfile={onSwitchProfile}
      />

      <div className="flex flex-1 min-w-0 w-full">
        <DesktopNav activeTab={activeTab} onTabChange={handleTabChange} />
        {/* Main Container */}
        <main className="flex-1 min-w-0 w-full max-w-4xl mx-auto p-3 sm:p-6 space-y-5">
        {/* Newly Unlocked Badge Celebratory Banner */}
        {unlockedBadgeBanner && (
          <div className="bg-gradient-to-r from-amber-500 via-emerald-500 to-amber-500 p-0.5 rounded-3xl shadow-xl animate-in zoom-in-95 duration-300">
            <div className="bg-slate-900 rounded-[22px] p-4 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-amber-500/20 text-amber-400 flex items-center justify-center shrink-0">
                  <Trophy className="w-5 h-5" />
                </div>
                <div>
                  <div className="flex items-center gap-1.5">
                    <Sparkles className="w-4 h-4 text-amber-400" />
                    <span className="text-xs font-bold text-amber-400 uppercase tracking-wider">
                      Novi Bedž Otključan!
                    </span>
                  </div>
                  <h4 className="text-sm font-extrabold text-white">
                    {unlockedBadgeBanner.title}
                  </h4>
                  <p className="text-xs text-slate-300">
                    {unlockedBadgeBanner.description}
                  </p>
                </div>
              </div>
              <button
                onClick={() => setUnlockedBadgeBanner(null)}
                className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-bold text-slate-300 shrink-0"
              >
                Super!
              </button>
            </div>
          </div>
        )}

        {/* Dismissible Daily Activity Lock Notice (e.g. stale modal save rejected) */}
        {dailyActionNotice && (
          <div
            data-testid="daily-action-notice"
            role="status"
            className="bg-slate-900 border border-amber-500/40 rounded-2xl p-3.5 flex items-center justify-between gap-3"
          >
            <p className="text-xs font-semibold text-amber-200 leading-snug">
              {dailyActionNotice}
            </p>
            <button
              type="button"
              onClick={() => setDailyActionNotice(null)}
              className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-bold text-slate-200 shrink-0 cursor-pointer"
            >
              U redu
            </button>
          </div>
        )}

        {/* Tab 1: Daily Workout (Focused & Clean) */}
        {activeTab === 'daily' && (() => {
          const yesterdayStr = getZagrebYesterdayDateString(currentDateStr);
          const yesterdayHasActiveLog = workoutLogs.some(
            l =>
              l.dateKey === yesterdayStr &&
              !isStandaloneTataModeLog(l) &&
              (l.status === 'completed' || l.status === 'rest_day')
          );
          const canMoveTodayToYesterday =
            Boolean(todayLog && (todayLog.status === 'completed' || todayLog.status === 'rest_day')) &&
            !yesterdayHasActiveLog;
          const yesterdayDateLabel = `${yesterdayStr.slice(8, 10)}.${yesterdayStr.slice(5, 7)}.`;

          const isShowingUnifiedCompletionOrRest =
            (dailyCtaVisibility.showDailyCompletionCard || dailyCtaVisibility.showRestDayCard) &&
            !showCompletedExerciseReview;

          const isReviewingCompletedMainExercises =
            dailyCtaVisibility.showDailyCompletionCard &&
            showCompletedExerciseReview &&
            !dailyActivityStatus.isPrimaryStandaloneTataMode;

          return (
            <div className="space-y-4">
              <TodayStatusHeader
                dateKey={currentDateStr}
                activityStatus={dailyActivityStatus.status}
                readiness={todayReadiness}
                isWorkoutInProgress={
                  todayState.completedExerciseIds.length > 0 ||
                  Boolean(todayState.warmupCompleted) ||
                  Object.values(todayState.exerciseReps).some(reps => reps > 0) ||
                  Object.values(todayState.exerciseSets || {}).some(sets => sets.length > 0)
                }
                onOpenReadiness={() => setIsReadinessModalOpen(true)}
              />
              {isShowingUnifiedCompletionOrRest ? (
                <DailyCompletionCard
                  activityStatus={dailyActivityStatus}
                  benchmarkHistory={progression.benchmarkHistory}
                  onReviewExercises={
                    dailyCtaVisibility.showDailyCompletionCard &&
                    !dailyActivityStatus.isPrimaryStandaloneTataMode
                      ? () => setShowCompletedExerciseReview(true)
                      : undefined
                  }
                  onEditPrimaryLog={
                    dailyCtaVisibility.showDailyCompletionCard &&
                    !dailyActivityStatus.isPrimaryStandaloneTataMode
                      ? () => {
                          const targetLog = dailyActivityStatus.primaryLog;
                          if (!targetLog) return;
                          if (dailyActivityStatus.isPrimaryBenchmark) {
                            openBenchmarkModalForEdit(targetLog);
                          } else {
                            openCompletionModalForEdit(targetLog);
                          }
                        }
                      : undefined
                  }
                  canMoveTodayToYesterday={canMoveTodayToYesterday}
                  yesterdayDateLabel={yesterdayDateLabel}
                  onMoveTodayLogToYesterday={handleMoveTodayLogToYesterday}
                />
              ) : isReviewingCompletedMainExercises ? (
                <DailyWorkoutCard
                  workout={displayedWorkout}
                  resolvedExercises={resolvedActiveExercises}
                  completedExerciseIds={todayState.completedExerciseIds}
                  exerciseReps={todayState.exerciseReps}
                  exerciseSets={todayState.exerciseSets}
                  onSelectExercise={ex => {
                    setPreviewExercise(null);
                    setSelectedActiveExerciseId(ex.id);
                    setIsExerciseModalOpen(true);
                  }}
                  onToggleExercise={handleToggleExercise}
                  onCompleteWorkout={() => {
                    const targetLog = dailyActivityStatus.primaryLog;
                    if (!targetLog) return;
                    if (dailyActivityStatus.isPrimaryBenchmark) {
                      openBenchmarkModalForEdit(targetLog);
                    } else {
                      openCompletionModalForEdit(targetLog);
                    }
                  }}
                  isDadMode={progression.preferences.dadMode}
                  isWorkoutAlreadyLogged={true}
                  todayLog={todayLog}
                  onOpenTimer={secId => {
                    setTimerSectionId(secId || null);
                    setIsTimerModalOpen(true);
                  }}
                  onCompleteSection={handleCompleteSection}
                  onSwapExercise={handleManualSwapExercise}
                  isExerciseAlternativeAllowed={isExerciseAnatomicallySafe}
                  onResetExercise={handleResetExercise}
                  exerciseReplacements={exerciseReplacements}
                  tataWorkoutMode={tataWorkoutMode}
                  onChangeTataWorkoutMode={handleChangeTataMode}
                  todayReadiness={todayReadiness}
                  onToggleDadMode={handleToggleDadMode}
                  customWorkoutSwap={customWorkoutSwap}
                  onResetWorkoutSwap={handleResetWorkoutSwap}
                  isWarmupCompleted={Boolean(todayState.warmupCompleted)}
                  onSetWarmupCompleted={handleSetWarmupCompleted}
                  canMoveTodayToYesterday={canMoveTodayToYesterday}
                  yesterdayDateLabel={yesterdayDateLabel}
                  onMoveTodayLogToYesterday={handleMoveTodayLogToYesterday}
                  ownedEquipment={ownedEquipment}
                  benchmarkScale={activeBenchmarkScaling}
                  skippedExerciseIds={todayState.skippedExerciseIds || []}
                  onToggleSkipExercise={handleToggleSkipExercise}
                  initialShowExerciseReview={true}
                  onExitExerciseReview={() => setShowCompletedExerciseReview(false)}
                />
              ) : (
                <>
                  <DailyWorkoutCard
                    workout={displayedWorkout}
                    resolvedExercises={resolvedActiveExercises}
                    completedExerciseIds={todayState.completedExerciseIds}
                    exerciseReps={todayState.exerciseReps}
                    exerciseSets={todayState.exerciseSets}
                    onSelectExercise={ex => {
                      setPreviewExercise(null);
                      setSelectedActiveExerciseId(ex.id);
                      setIsExerciseModalOpen(true);
                    }}
                    onToggleExercise={handleToggleExercise}
                    onCompleteWorkout={() => openCompletionModalForNew(null)}
                    onSkipWorkout={handleSkipWorkout}
                    isDadMode={progression.preferences.dadMode}
                    isWorkoutAlreadyLogged={isCurrentWorkoutAlreadyLogged}
                    todayLog={todayLog}
                    onOpenTimer={secId => {
                      setTimerSectionId(secId || null);
                      setIsTimerModalOpen(true);
                    }}
                    onCompleteSection={handleCompleteSection}
                    onSwapExercise={handleManualSwapExercise}
                  isExerciseAlternativeAllowed={isExerciseAnatomicallySafe}
                    onResetExercise={handleResetExercise}
                    exerciseReplacements={exerciseReplacements}
                    tataWorkoutMode={tataWorkoutMode}
                    onChangeTataWorkoutMode={handleChangeTataMode}
                    todayReadiness={todayReadiness}
                    onOpenBenchmarkModal={
                      dailyCtaVisibility.showBenchmarkStartCta
                        ? () => openBenchmarkModalForNew(null)
                        : undefined
                    }
                    onLogRestDay={() => handleLogRestDay()}
                    onToggleDadMode={handleToggleDadMode}
                    customWorkoutSwap={customWorkoutSwap}
                    onResetWorkoutSwap={handleResetWorkoutSwap}
                    isWarmupCompleted={Boolean(todayState.warmupCompleted)}
                    onSetWarmupCompleted={handleSetWarmupCompleted}
                    canMoveTodayToYesterday={canMoveTodayToYesterday}
                    yesterdayDateLabel={yesterdayDateLabel}
                    onMoveTodayLogToYesterday={handleMoveTodayLogToYesterday}
                    ownedEquipment={ownedEquipment}
                    benchmarkScale={activeBenchmarkScaling}
                    skippedExerciseIds={todayState.skippedExerciseIds || []}
                    onToggleSkipExercise={handleToggleSkipExercise}
                  />

                  {dailyCtaVisibility.showAdaptiveQueue && (
                    <AdaptiveQueueCard
                      recommendation={dailyRecommendation}
                      activeWorkoutType={displayedWorkout.type}
                      isSwappedByUser={Boolean(customWorkoutSwap)}
                      isWorkoutAlreadyLogged={isCurrentWorkoutAlreadyLogged}
                      onSelectWorkoutType={handleApplyWorkoutSwap}
                      onResetToRecommended={handleResetWorkoutSwap}
                      onLogRestDay={() => handleLogRestDay()}
                    />
                  )}

                  {/* Tata Mode Quick Micro-Session Launcher (3–15 min) — hidden & blocked once daily activity is locked */}
                  {dailyCtaVisibility.showTataModeLauncher && (
                    <div
                      data-testid="tata-mode-launcher"
                      className="bg-slate-900/90 border border-slate-800 rounded-2xl p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="flex items-start sm:items-center gap-3 min-w-0">
                        <div className="w-10 h-10 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 flex items-center justify-center shrink-0">
                          <Zap className="w-5 h-5" />
                        </div>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="text-sm font-extrabold text-white">
                              Tata Mode (3–15 min)
                            </h3>
                            {todayTataModeLogs.length > 0 && (
                              <span className="text-[11px] font-bold px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                                Danas: {todayTataModeLogs.length}× ·{' '}
                                {formatMicroCompletionStatusHr(
                                  deriveMicroCompletionStatus(todayTataModeLogs[0])
                                )}
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-slate-400 mt-0.5">
                            Kratki mikro-trening po tvojoj kućnoj opremi. Ne pomiče A/B/C/D redoslijed snage.
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        data-testid="launch-tata-mode-btn"
                        disabled={dailyActivityStatus.isDailyActivityLocked}
                        onClick={() => {
                          if (getDailyActivityStatus(workoutLogsRef.current, currentDateStr).isDailyActivityLocked) {
                            return;
                          }
                          setIsTataModeModalOpen(true);
                        }}
                        className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-extrabold inline-flex items-center justify-center gap-1.5 transition-colors shrink-0 shadow-md shadow-emerald-500/15 cursor-pointer"
                      >
                        <Zap className="w-3.5 h-3.5" />
                        Pokreni Tata Mode
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          );
        })()}

        {/* Tab: Badges */}
        {activeTab === 'badges' && (
          <BadgesLocker
            badges={badges}
            progression={progression}
            activeSection={activeRoute.name === 'rewards-store' ? 'store' : 'badges'}
            onSelectSection={section =>
              navigateToAppRoute({ name: section === 'store' ? 'rewards-store' : 'rewards' })
            }
          />
        )}

        {/* Tab 4: History, Interactive Calendar & Integrated Dad Guide */}
        {(activeTab === 'history' || activeTab === 'progress' || activeTab === 'more') && (
          <ProgressionStats
            view={activeTab === 'history' ? 'diary' : activeTab === 'progress' ? 'progress' : 'more'}
            progressSection={
              activeRoute.name === 'progress-weekly' ? 'weekly'
              : activeRoute.name === 'progress-benchmarks' ? 'benchmarks'
              : activeRoute.name === 'progress-load' ? 'load'
              : 'overview'
            }
            onSelectProgressSection={handleProgressSectionChange}
            moreSection={
              activeRoute.name === 'more-equipment' ? 'equipment'
              : activeRoute.name === 'more-backup' ? 'backup'
              : activeRoute.name === 'more-guide' ? 'guide'
              : activeRoute.name === 'more-account' ? 'account'
              : 'overview'
            }
            onSelectMoreSection={handleMoreSectionChange}
            profileLabel={firebaseUser?.email || 'Lokalni profil'}
            onSwitchProfile={onSwitchProfile}
            selectedDateKey={activeRoute.name === 'diary' ? activeRoute.date || currentDateStr : currentDateStr}
            onSelectedDateChange={dateKey => navigateToAppRoute({ name: 'diary', date: dateKey })}
            progression={progression}
            logs={workoutLogs}
            todayReadinessLevel={todayReadiness?.level}
            activeTataMode={tataWorkoutMode}
            onSelectExercise={ex => {
              setSelectedActiveExerciseId(null);
              setPreviewExercise(ex);
              setIsExerciseModalOpen(true);
            }}
            onRequestCompleteDate={(dateKey, workout, mode) =>
              openCompletionModalForNew({ dateKey, workout, mode })
            }
            onRequestBenchmarkDate={dateKey => openBenchmarkModalForNew(dateKey)}
            onLogRestDayForDate={dateKey => handleLogRestDay(dateKey)}
            onMoveTodayLogToYesterday={handleMoveTodayLogToYesterday}
            onOpenDadGuide={() => setIsDadGuideOpen(true)}
            onOpenBackupSync={() => setIsBackupModalOpen(true)}
            onUpdateEquipmentInventory={handleUpdateEquipmentInventory}
            onSavePushupCalibration={handleSavePushupCalibration}
          />
        )}
        </main>
      </div>

      {/* Bottom Thumb Navigation */}
      <BottomNav
        activeTab={activeTab}
        onTabChange={handleTabChange}
        unlockedBadgeCount={unlockedBadgeCount}
      />

      {/* Modals */}
      <ExerciseModal
        exercise={activeModalExercise}
        isOpen={isExerciseModalVisible}
        onClose={() => {
          setIsExerciseModalOpen(false);
          setSelectedActiveExerciseId(null);
          setPreviewExercise(null);
        }}
        isCompleted={
          selectedResolvedExercise
            ? selectedResolvedExercise.isCompleted
            : activeModalExercise
            ? todayState.completedExerciseIds.includes(activeModalExercise.id)
            : false
        }
        isSkipped={
          selectedResolvedExercise
            ? selectedResolvedExercise.isSkipped
            : activeModalExercise
            ? (todayState.skippedExerciseIds || []).includes(activeModalExercise.id)
            : false
        }
        onToggleComplete={handleToggleExercise}
        onToggleSkip={selectedResolvedExercise ? handleToggleSkipExercise : undefined}
        resolvedExercise={selectedResolvedExercise}
        onNavigateExercise={
          selectedResolvedExercise
            ? nextExerciseId => {
                const target = resolveControlledSelectedExercise(
                  resolvedActiveExercises,
                  nextExerciseId
                );
                if (target) {
                  setPreviewExercise(null);
                  setSelectedActiveExerciseId(target.exerciseId);
                }
              }
            : undefined
        }
        accumulatedReps={
          activeModalExercise ? todayState.exerciseReps[activeModalExercise.id] || 0 : 0
        }
        onUpdateAccumulatedReps={handleUpdateAccumulatedReps}
        onSetExerciseResult={handleSetExerciseResult}
        feedback={activeModalExercise ? exerciseFeedback[activeModalExercise.id] : undefined}
        onUpdateFeedback={handleUpdateExerciseFeedback}
        sets={activeModalExercise ? todayState.exerciseSets?.[activeModalExercise.id] : undefined}
        onUpdateSets={selectedResolvedExercise ? handleUpdateExerciseSets : undefined}
        laterality={selectedResolvedExercise?.laterality}
        benchmarkScaling={activeBenchmarkScaling}
        todayDateKey={currentDateStr}
        onSavePushupCalibration={handleSavePushupCalibration}
      />

      {(() => {
        const modalWorkout = calendarCompletionTarget?.workout || displayedWorkout;
        const modalMode = calendarCompletionTarget?.mode || tataWorkoutMode;
        const isModalRetroactive = completionTargetDate !== currentDateStr;
        const isTodayStateAlignedForModal =
          !isModalRetroactive &&
          todayState.dateKey === completionTargetDate &&
          (!todayState.workoutId || todayState.workoutId === modalWorkout.id);
        const modalEffectiveExercises = resolveActiveWorkoutExercises({
          workout: modalWorkout,
          mode: modalMode,
          isVolumeReduced: !isModalRetroactive && !!todayReadiness?.isVolumeReduced,
          exerciseReplacements: isModalRetroactive ? {} : equipmentSafeExerciseReplacements,
          completedExerciseIds: isTodayStateAlignedForModal ? todayState.completedExerciseIds : [],
          skippedExerciseIds: isTodayStateAlignedForModal
            ? todayState.skippedExerciseIds || []
            : [],
        });
        const modalExecutionSummary = summarizeResolvedWorkoutExecution(
          modalEffectiveExercises,
          isTodayStateAlignedForModal
            ? {
                exerciseReps: todayState.exerciseReps,
                exerciseSets: todayState.exerciseSets,
              }
            : undefined
        );
        const modalConfirmedCount = modalExecutionSummary.completedCount;

        return (
          <WorkoutCompletionModal
            workout={modalWorkout}
            displayDurationMin={
              calendarCompletionTarget
                ? getWorkoutDurationInfo(
                    calendarCompletionTarget.workout,
                    calendarCompletionTarget.mode,
                    false
                  ).minutes
                : adjustedDurationMin
            }
            targetDateKey={completionTargetDate}
            existingLog={existingLogForCompletionModal}
            plannedDistanceKm={resolvePlannedRunningDistanceKm(modalWorkout, progression.runningDistanceKm)}
            plannedSteps={progression.walkingStepsTarget}
            initialChallengeReps={initialChallengeRepsForModal}
            confirmedExercisesCount={modalConfirmedCount}
            skippedExercisesCount={modalExecutionSummary.skippedCount}
            unconfirmedExercisesCount={modalExecutionSummary.unconfirmedCount}
            totalExercisesCount={modalEffectiveExercises.length}
            hasIndividualExerciseTracking={modalExecutionSummary.hasIndividualTracking}
            isOpen={isCompletionModalOpen}
            onClose={closeCompletionModal}
            onSubmitLog={handleSubmitLog}
          />
        );
      })()}

      <DadGuideModal
        isOpen={isDadGuideOpen}
        onClose={() => setIsDadGuideOpen(false)}
        profileId={profileId}
      />

      <IntervalTimerModal
        isOpen={isTimerModalOpen}
        onClose={() => setIsTimerModalOpen(false)}
        workout={displayedWorkout}
        initialSectionId={timerSectionId}
        tataWorkoutMode={tataWorkoutMode}
        isVolumeReduced={!!todayReadiness?.isVolumeReduced}
        onRecordBenchmarkSeconds={(exId, sec) => handleSetExerciseResult(exId, sec, true)}
      />

      <BackupSyncModal
        isOpen={isBackupModalOpen}
        onClose={() => setIsBackupModalOpen(false)}
        profileId={profileId}
        progression={progression}
        workoutLogs={workoutLogs}
        firebaseUser={firebaseUser}
        onTriggerCloudSync={triggerManualCloudSync}
        onFullSignOut={onFullSignOut}
        onDataRestored={() => {
          const restoredProg = loadProgression(profileId);
          const restoredLogs = loadWorkoutLogs(profileId);
          const ts = loadTodayState(currentDateStr, profileId);
          setProgression(restoredProg);
          setWorkoutLogs(restoredLogs);
          setTodayState(ts);
          setExerciseReplacements(ts.exerciseReplacements || {});
          setCustomWorkoutSwap(ts.customWorkoutSwap || null);
          if (firebaseUser) {
            triggerManualCloudSync().catch(err => console.warn('Cloud restore sync warning:', err));
          }
        }}
      />

      <ReadinessModal
        isOpen={isReadinessModalOpen}
        onClose={handleCloseReadinessModal}
        currentReadiness={todayReadiness}
        dateKey={currentDateStr}
        isHealthProfile={isHealthProfile}
        onSave={handleSaveReadiness}
      />

      <XpStoreModal
        isOpen={isXpStoreModalOpen}
        onClose={() => navigateToAppRoute({ name: 'rewards' })}
        progression={progression}
        onUpdateProgression={handleUpdateProgression}
      />

      <BenchmarkModal
        isOpen={isBenchmarkModalOpen}
        onClose={closeBenchmarkModal}
        progression={progression}
        confirmedTodayValues={resolveConfirmedTodayBenchmarkValues({
          todayState,
          targetDateKey: benchmarkTargetDateKey || currentDateStr,
          currentDateStr,
        })}
        targetDateKey={benchmarkTargetDateKey || currentDateStr}
        onSaveBenchmarkResult={handleSaveBenchmarkResult}
        onSavePushupCalibration={handleSavePushupCalibration}
      />

      <TataModeModal
        isOpen={isTataModeModalOpen && !dailyActivityStatus.isDailyActivityLocked}
        onClose={() => setIsTataModeModalOpen(false)}
        dateKey={currentDateStr}
        workoutLogs={workoutLogs}
        ownedEquipment={ownedEquipment}
        progression={progression}
        balanceReport={dailyRecommendation.balanceReport}
        todayReadiness={todayReadiness}
        onSaveTataModeLog={handleSaveTataModeLog}
      />
    </div>
  );
}
