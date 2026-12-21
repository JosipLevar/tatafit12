import {
  WorkoutType,
  EquipmentId,
  ExerciseItem,
  ExerciseReplacement,
  DailyReadiness,
  DailyWorkout,
  TataWorkoutMode,
  WorkoutLog,
  ProfileId,
} from '../types/workout';
import { formatLogMetricsLine } from './loadMonitor';
import {
  BenchmarkScaling,
  enforceBenchmarkPushupConstraintsOnExercise,
  enforceBenchmarkPushupConstraintsOnWorkout,
} from './benchmarkProgression';
import { authenticatedFetch } from './authClient';

export interface AiChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  timestamp: string;
  recommendedWorkoutType?: WorkoutType;
  exerciseReplacement?: ExerciseReplacement;
  customWorkout?: DailyWorkout;
  readinessRecommendation?: DailyReadiness;
  isError?: boolean;
  failedPrompt?: string;
}

export interface AiCoachContext {
  profileId?: ProfileId;
  currentStreak: number;
  todayWorkout?: {
    id: string;
    title: string;
    type: WorkoutType;
    exercises: ExerciseItem[];
  };
  todayReadiness?: DailyReadiness;
  activeTataMode?: TataWorkoutMode;
  isDadMode?: boolean;
  recentWorkouts?: WorkoutLog[];
  benchmarkSummary?: string;
  benchmarkScale?: BenchmarkScaling;
  loadMonitorContext?: string;
  equipmentInventory?: EquipmentId[];
}

export interface AiCoachResponse {
  advice: string;
  recommendedWorkoutType?: WorkoutType;
  exerciseReplacement?: ExerciseReplacement;
  customWorkout?: DailyWorkout;
  readinessRecommendation?: DailyReadiness;
  error?: string;
}

/**
 * Enforces Benchmark 2.0 push-up constraints on AI Coach outputs so AI-generated custom
 * workouts and exercise replacements can NEVER bypass low-zone (1–4 / 5–10) safety rules.
 */
export function sanitizeAiCoachResponseWithBenchmark(
  response: AiCoachResponse,
  benchmarkScale?: BenchmarkScaling
): AiCoachResponse {
  if (
    !benchmarkScale ||
    (benchmarkScale.pushupSubZone !== 'low_incline' && benchmarkScale.pushupSubZone !== 'low_floor')
  ) {
    return response;
  }

  const sanitizedCustomWorkout = response.customWorkout
    ? enforceBenchmarkPushupConstraintsOnWorkout(response.customWorkout, benchmarkScale)
    : undefined;

  const sanitizedReplacement: ExerciseReplacement | undefined = response.exerciseReplacement
    ? {
        ...response.exerciseReplacement,
        replacementExercise: enforceBenchmarkPushupConstraintsOnExercise(
          response.exerciseReplacement.replacementExercise,
          benchmarkScale
        ),
      }
    : undefined;

  return {
    ...response,
    ...(sanitizedCustomWorkout ? { customWorkout: sanitizedCustomWorkout } : {}),
    ...(sanitizedReplacement ? { exerciseReplacement: sanitizedReplacement } : {}),
  };
}

export interface AiReadinessMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  readinessRecommendation?: DailyReadiness;
  isError?: boolean;
}

export interface AiReadinessResponse {
  reply: string;
  readinessRecommendation?: DailyReadiness;
  error?: string;
}

export async function sendAiCoachChatMessage(
  userMessage: string,
  conversationHistory: AiChatMessage[],
  context: AiCoachContext
): Promise<AiCoachResponse> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 32000);
  try {
    const response = await authenticatedFetch(
      '/api/ai-coach',
      {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          profileId: context.profileId || 'joza',
          userMessage,
          conversationHistory: conversationHistory
            .filter(m => !m.isError)
            .slice(-12)
            .map(m => ({ role: m.role, text: m.text })),
          currentStreak: context.currentStreak,
          todayWorkoutTitle: context.todayWorkout?.title,
          todayWorkoutType: context.todayWorkout?.type,
          todayExercises: context.todayWorkout?.exercises.map(e => ({
            id: e.id,
            name: e.croatianName || e.name,
            sets: e.sets,
            reps: e.reps,
            targetMuscles: e.targetMuscles,
          })),
          todayReadiness: context.todayReadiness,
          activeTataMode: context.activeTataMode || 'standard',
          isDadMode: context.isDadMode ?? true,
          benchmarkSummary: context.benchmarkSummary || '',
          loadMonitorContext: context.loadMonitorContext || '',
          equipmentInventory: context.equipmentInventory,
          recentWorkouts: (context.recentWorkouts || []).slice(0, 7).map(l => ({
            dateKey: l.dateKey,
            title: l.title,
            type: l.type,
            status: l.status,
            painRating: l.painRating,
            rpe: l.rpe,
            metricsSummary: formatLogMetricsLine(l),
            userNotes: l.userNotes,
          })),
        }),
      },
      { profileId: context.profileId || 'joza' }
    );

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        return {
          advice: '',
          error:
            data.error ||
            'Za korištenje AI Trenera potrebna je aktivna prijava. Prijavi se ponovno s Google računom.',
        };
      }
      if (response.status === 429) {
        return {
          advice: '',
          error:
            data.error ||
            'Dosegnuto je privremeno ograničenje upita za AI Trenera. Pričekaj kratko i pokušaj ponovno.',
        };
      }
      return {
        advice: '',
        error: data.error || `Poslužitelj je vratio grešku (${response.status}). Pokušaj ponovno.`,
      };
    }

    return sanitizeAiCoachResponseWithBenchmark(
      {
        advice: data.advice || 'Nisam dobio jasan odgovor, pokušaj ponovno.',
        recommendedWorkoutType: data.recommendedWorkoutType as WorkoutType | undefined,
        exerciseReplacement: data.exerciseReplacement as ExerciseReplacement | undefined,
        customWorkout: data.customWorkout as DailyWorkout | undefined,
        readinessRecommendation: data.readinessRecommendation as DailyReadiness | undefined,
      },
      context.benchmarkScale
    );
  } catch (e: any) {
    console.warn('Network error calling /api/ai-coach:', e);
    if (e?.name === 'AbortError') {
      return {
        advice: '',
        error: 'AI Trener je dugo čekao odgovor s poslužitelja. Pokušaj ponovno.',
      };
    }
    return {
      advice: '',
      error: 'Nema veze s poslužiteljem za AI Trenera. Provjeri internetsku vezu i pokušaj ponovno.',
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function sendAiReadinessMessage(
  userMessage: string,
  conversationHistory: AiReadinessMessage[],
  dateKey: string,
  todayWorkoutTitle?: string,
  loadMonitorContext?: string
): Promise<AiReadinessResponse> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 28000);
  try {
    const response = await authenticatedFetch('/api/ai-readiness', {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        userMessage,
        dateKey,
        todayWorkoutTitle,
        loadMonitorContext: loadMonitorContext || '',
        conversationHistory: conversationHistory
          .filter(m => !m.isError)
          .slice(-10)
          .map(m => ({ role: m.role, text: m.text })),
      }),
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        return {
          reply: '',
          error:
            data.error ||
            'Za AI procjenu potrebna je aktivna prijava. Prijavi se s Google računom ili koristi brzu procjenu.',
        };
      }
      if (response.status === 429) {
        return {
          reply: '',
          error:
            data.error ||
            'Dosegnuto je privremeno ograničenje AI upita. Pričekaj kratko ili koristi brzu procjenu.',
        };
      }
      return {
        reply: '',
        error: data.error || `Poslužitelj je vratio grešku (${response.status}). Pokušaj ponovno ili koristi brzu procjenu.`,
      };
    }

    return {
      reply: data.reply || 'Reci mi koliko si otprilike spavao u zadnja 24 sata i kako se osjećaš u tijelu?',
      readinessRecommendation: data.readinessRecommendation as DailyReadiness | undefined,
    };
  } catch (e: any) {
    console.warn('Network error calling /api/ai-readiness:', e);
    return {
      reply: '',
      error: 'AI Procjena trenutno nije dostupna. Možeš se prebaciti na "Brzu procjenu" iznad.',
    };
  } finally {
    clearTimeout(timeoutId);
  }
}
