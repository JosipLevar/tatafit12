import test from 'node:test';
import assert from 'node:assert/strict';
import { getExerciseMetadata } from '../src/data/exerciseCatalog';
import { BODY_LOCATION_BALANCE_CATEGORIES, assessExerciseAnatomicalSafety, getBalanceCategoriesForBodyLocation, mapPainIntensityToLegacyRating } from '../src/utils/anatomicalSafetyEngine';
import type { BodyLocationId, ExercisePainEvent } from '../src/types/workout';

const locations: BodyLocationId[] = ['neck_cervical','upper_back_thoracic','lower_back_lumbar','si_joint_pelvis','hip','groin_adductor','glute_piriformis','knee','hamstring','quad','calf_achilles','ankle_foot','shoulder','elbow','wrist_hand'];
const event = (location: BodyLocationId, intensity: number, onset: ExercisePainEvent['onset'] = 'during_exercise'): ExercisePainEvent => ({ location, side: 'bilateral', intensity, onset });

test('all 15 supported body locations map to balance categories', () => {
  assert.equal(Object.keys(BODY_LOCATION_BALANCE_CATEGORIES).length, 15);
  for (const location of locations) assert.ok(getBalanceCategoriesForBodyLocation(location).length > 0, location);
});
test('knee pain blocks squat pattern but not an upper-body row', () => {
  assert.equal(assessExerciseAnatomicalSafety(getExerciseMetadata('legs_tempo_box_squat'), [event('knee',4)]).blocked, true);
  assert.equal(assessExerciseAnatomicalSafety(getExerciseMetadata('band_seated_row'), [event('knee',4)]).blocked, false);
});
test('calf/Achilles and foot pain propagate to lower-leg exercises and walking', () => {
  assert.equal(assessExerciseAnatomicalSafety(getExerciseMetadata('bent_knee_soleus_raise'), [event('calf_achilles',3)]).blocked, true);
  assert.equal(assessExerciseAnatomicalSafety(getExerciseMetadata('back_tibialis_raise'), [event('ankle_foot',3)]).blocked, true);
  assert.equal(assessExerciseAnatomicalSafety(getExerciseMetadata('walk_morning'), [event('ankle_foot',3)]).blocked, true);
});
test('shoulder pain blocks a shoulder push but not an unrelated squat', () => {
  assert.equal(assessExerciseAnatomicalSafety(getExerciseMetadata('upper_pike_shoulder_pushup'), [event('shoulder',5)]).blocked, true);
  assert.equal(assessExerciseAnatomicalSafety(getExerciseMetadata('legs_tempo_box_squat'), [event('shoulder',5)]).blocked, false);
});
test('moderate pre-existing pain reduces dose; severe pre-existing pain blocks', () => {
  const meta = getExerciseMetadata('legs_tempo_box_squat');
  const moderate = assessExerciseAnatomicalSafety(meta, [event('knee',4,'before_exercise')]);
  const severe = assessExerciseAnatomicalSafety(meta, [event('knee',8,'before_exercise')]);
  assert.equal(moderate.level,'reduce'); assert.equal(moderate.doseMultiplier,0.7); assert.equal(severe.blocked,true);
});
test('mild provoked pain is monitored and moderate provoked pain blocks', () => {
  const meta = getExerciseMetadata('legs_tempo_box_squat');
  assert.equal(assessExerciseAnatomicalSafety(meta,[event('knee',2)]).level,'monitor');
  assert.equal(assessExerciseAnatomicalSafety(meta,[event('knee',3)]).blocked,true);
});
test('missing pain events remain neutral and do not fabricate pain-free confirmation', () => {
  const result = assessExerciseAnatomicalSafety(getExerciseMetadata('legs_tempo_box_squat'));
  assert.equal(result.level,'clear'); assert.equal(result.matchingEvents.length,0);
});
test('0–10 pain intensity is conservatively projected to the legacy 1–5 scale', () => {
  assert.deepEqual([0,1,2,3,4,5,6,7,10].map(mapPainIntensityToLegacyRating),[1,2,2,3,3,4,4,5,5]);
});
