import { BalanceCategory, BodyLocationId, ExerciseMetadata, ExercisePainEvent } from '../types/workout';

export const BODY_LOCATION_BALANCE_CATEGORIES: Record<BodyLocationId, readonly BalanceCategory[]> = {
  neck_cervical: ['shoulder_stability', 'spine_thoracic_mobility'],
  upper_back_thoracic: ['shoulder_stability', 'horizontal_pull', 'vertical_pull', 'spine_thoracic_mobility'],
  lower_back_lumbar: ['anti_extension', 'anti_rotation', 'lateral_trunk_stability', 'hip_dominant', 'spine_thoracic_mobility'],
  si_joint_pelvis: ['anti_rotation', 'lateral_trunk_stability', 'gluteus', 'hip_dominant', 'hip_mobility'],
  hip: ['hip_dominant', 'unilateral_lower_body', 'gluteus', 'hip_mobility', 'knee_dominant'],
  groin_adductor: ['hip_mobility', 'unilateral_lower_body', 'hip_dominant', 'knee_dominant'],
  glute_piriformis: ['gluteus', 'hip_dominant', 'hamstrings', 'unilateral_lower_body', 'hip_mobility'],
  knee: ['knee_dominant', 'unilateral_lower_body', 'aerobic_conditioning'],
  hamstring: ['hamstrings', 'hip_dominant', 'unilateral_lower_body'],
  quad: ['knee_dominant', 'unilateral_lower_body'],
  calf_achilles: ['calves', 'tibialis', 'foot_strength', 'aerobic_conditioning', 'conditioning_intervals'],
  ankle_foot: ['foot_strength', 'calves', 'tibialis', 'unilateral_lower_body', 'aerobic_conditioning', 'conditioning_intervals'],
  shoulder: ['shoulder_stability', 'horizontal_push', 'vertical_push', 'horizontal_pull', 'vertical_pull'],
  elbow: ['elbow_flexion', 'elbow_extension', 'horizontal_push', 'vertical_push', 'horizontal_pull', 'vertical_pull'],
  wrist_hand: ['shoulder_stability', 'horizontal_push', 'vertical_push', 'movement_skills'],
};

export type AnatomicalSafetyLevel = 'clear' | 'monitor' | 'reduce' | 'block';
export interface AnatomicalSafetyAssessment {
  level: AnatomicalSafetyLevel;
  blocked: boolean;
  doseMultiplier: number;
  maxIntensity: number;
  matchingEvents: ExercisePainEvent[];
  affectedCategories: BalanceCategory[];
  reason: string | null;
}

export function getBalanceCategoriesForBodyLocation(location: BodyLocationId): readonly BalanceCategory[] {
  return BODY_LOCATION_BALANCE_CATEGORIES[location] || [];
}

export function mapPainIntensityToLegacyRating(intensity: number): number {
  if (!Number.isFinite(intensity) || intensity <= 0) return 1;
  if (intensity <= 2) return 2;
  if (intensity <= 4) return 3;
  if (intensity <= 6) return 4;
  return 5;
}

function getMetadataCategories(meta: ExerciseMetadata): Set<BalanceCategory> {
  const categories = new Set<BalanceCategory>([meta.primaryCategory]);
  for (const contribution of meta.secondaryCategories || []) {
    if (contribution.weight >= 0.2) categories.add(contribution.category);
  }
  return categories;
}

/**
 * before_exercise is pre-existing pain: >=7/10 blocks and >=3/10 reduces dose.
 * during/after pain >=3/10 blocks the matching exercise. Missing feedback is neutral.
 */
export function assessExerciseAnatomicalSafety(
  meta: ExerciseMetadata,
  events: readonly ExercisePainEvent[] = []
): AnatomicalSafetyAssessment {
  const categories = getMetadataCategories(meta);
  const matchingEvents = events.filter(event =>
    getBalanceCategoriesForBodyLocation(event.location).some(category => categories.has(category))
  );
  if (matchingEvents.length === 0) {
    return { level: 'clear', blocked: false, doseMultiplier: 1, maxIntensity: 0, matchingEvents: [], affectedCategories: [], reason: null };
  }
  const maxIntensity = Math.max(...matchingEvents.map(event => event.intensity));
  const provoked = matchingEvents.some(event => event.onset !== 'before_exercise' && event.intensity >= 3);
  const severePreExisting = matchingEvents.some(event => event.onset === 'before_exercise' && event.intensity >= 7);
  const moderatePreExisting = matchingEvents.some(event => event.onset === 'before_exercise' && event.intensity >= 3);
  const anyPain = matchingEvents.some(event => event.intensity > 0);
  const blocked = provoked || severePreExisting;
  const level: AnatomicalSafetyLevel = blocked ? 'block' : moderatePreExisting ? 'reduce' : anyPain ? 'monitor' : 'clear';
  return {
    level, blocked,
    doseMultiplier: level === 'reduce' ? 0.7 : level === 'monitor' ? 0.85 : 1,
    maxIntensity, matchingEvents,
    affectedCategories: Array.from(new Set(matchingEvents.flatMap(event => [...getBalanceCategoriesForBodyLocation(event.location)]))),
    reason: blocked
      ? 'Prijavljena je bol u anatomskom području koje opterećuje ova vježba.'
      : moderatePreExisting
        ? 'Postojeća bol u povezanom području zahtijeva smanjenje opterećenja.'
        : anyPain
          ? 'Zabilježena je blaga nelagoda u povezanom području; zadrži kontroliranu izvedbu.'
          : null,
  };
}
