import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as rulesParser from '@firebase/eslint-plugin-security-rules/parser';

interface ParseNode {
  constructor?: { name?: string };
  children?: ParseNode[];
  getText(): string;
}

interface RuleFunctionDef {
  name: string;
  params: string[];
  returnExpr: ParseNode;
}

const FIRESTORE_TIMESTAMP_SENTINEL = Object.freeze({ __firestoreTimestamp: true });

class FirestoreSet {
  readonly items: string[];
  constructor(items: string[]) {
    this.items = items;
  }
  size(): number {
    return this.items.length;
  }
  hasAll(required: unknown): boolean {
    if (!Array.isArray(required)) throw new Error('hasAll expects list');
    const set = new Set(this.items);
    return required.every(k => set.has(String(k)));
  }
  hasOnly(allowed: unknown): boolean {
    if (!Array.isArray(allowed)) throw new Error('hasOnly expects list');
    const set = new Set(allowed.map(String));
    return this.items.every(k => set.has(k));
  }
}

/**
 * Faithful AST evaluator over the real ANTLR4 parse tree of `firestore.rules`.
 * Executes the exact functions declared in `firestore.rules` (including short-circuiting,
 * strict type checks, bounds checks, and out-of-bounds traps) without re-implementing rule logic.
 */
class FirestoreRulesEvaluator {
  private readonly functions = new Map<string, RuleFunctionDef>();
  private readonly globals: Record<string, unknown>;

  constructor(rulesSource: string, globals: Record<string, unknown> = {}) {
    this.globals = globals;
    const parsed = rulesParser.parseForESLint(rulesSource);
    const tree = parsed.services.tree as ParseNode;
    this.collectFunctions(tree);
  }

  private collectFunctions(node: ParseNode | undefined): void {
    if (!node) return;
    const typeName = node.constructor?.name;
    if (typeName === 'FunctionDeclarationContext' && Array.isArray(node.children)) {
      const nameNode = node.children.find(c => c.constructor?.name === 'LocalFunctionIdContext');
      const sigNode = node.children.find(c => c.constructor?.name === 'FunctionSignatureContext');
      const bodyNode = node.children.find(c => c.constructor?.name === 'FunctionBodyContext');
      if (nameNode && sigNode && bodyNode) {
        const name = nameNode.getText();
        const params: string[] = [];
        const paramList = sigNode.children?.find(c => c.constructor?.name === 'ParamListContext');
        if (paramList?.children) {
          for (const ch of paramList.children) {
            if (ch.constructor?.name === 'LocalVariableIdContext') {
              params.push(ch.getText());
            }
          }
        }
        const retStmt = bodyNode.children?.find(
          c => c.constructor?.name === 'ReturnStatementContext'
        );
        const returnExpr = retStmt?.children?.[1];
        if (returnExpr) {
          this.functions.set(name, { name, params, returnExpr });
        }
      }
      return;
    }
    if (Array.isArray(node.children)) {
      for (const ch of node.children) this.collectFunctions(ch);
    }
  }

  call(fnName: string, ...args: unknown[]): unknown {
    const fn = this.functions.get(fnName);
    if (!fn) {
      throw new Error(`Firestore rule function not found: ${fnName}`);
    }
    if (args.length !== fn.params.length) {
      throw new Error(`Arity mismatch for ${fnName}: expected ${fn.params.length}, got ${args.length}`);
    }
    const env: Record<string, unknown> = { ...this.globals };
    fn.params.forEach((p, idx) => {
      env[p] = args[idx];
    });
    return this.evalNode(fn.returnExpr, env);
  }

  private isPlainMap(v: unknown): v is Record<string, unknown> {
    return (
      v !== null &&
      typeof v === 'object' &&
      !Array.isArray(v) &&
      !(v instanceof FirestoreSet) &&
      !(v as Record<string, unknown>).__firestoreTimestamp
    );
  }

  private evalExprList(exprListNode: ParseNode | undefined, env: Record<string, unknown>): unknown[] {
    if (!exprListNode?.children) return [];
    const results: unknown[] = [];
    for (const ch of exprListNode.children) {
      if (ch.getText() === ',') continue;
      results.push(this.evalNode(ch, env));
    }
    return results;
  }

  private evalMemberCall(
    target: unknown,
    method: string,
    args: unknown[]
  ): unknown {
    if (method === 'size') {
      if (typeof target === 'string' || Array.isArray(target)) return target.length;
      if (target instanceof FirestoreSet) return target.size();
      if (this.isPlainMap(target)) return Object.keys(target).length;
      throw new Error(`size() unsupported on target type: ${typeof target}`);
    }
    if (method === 'keys') {
      if (this.isPlainMap(target)) return new FirestoreSet(Object.keys(target));
      throw new Error(`keys() unsupported on target type: ${typeof target}`);
    }
    if (method === 'hasAll') {
      if (target instanceof FirestoreSet) return target.hasAll(args[0]);
      if (Array.isArray(target)) return new FirestoreSet(target.map(String)).hasAll(args[0]);
      throw new Error(`hasAll() unsupported on target`);
    }
    if (method === 'hasOnly') {
      if (target instanceof FirestoreSet) return target.hasOnly(args[0]);
      if (Array.isArray(target)) return new FirestoreSet(target.map(String)).hasOnly(args[0]);
      throw new Error(`hasOnly() unsupported on target`);
    }
    if (method === 'matches') {
      if (typeof target !== 'string' || typeof args[0] !== 'string') {
        throw new Error('matches() requires string target and regex string');
      }
      return new RegExp(`^(?:${args[0]})$`).test(target);
    }
    throw new Error(`Unsupported Firestore member function: ${method}`);
  }

  private evalNode(node: ParseNode, env: Record<string, unknown>): unknown {
    const typeName = node.constructor?.name;
    const ch = node.children || [];

    switch (typeName) {
      case 'PrimaryExpressionContext':
      case 'IndexLookupContext':
        return this.evalNode(ch[0], env);

      case 'ParenSimpleExpressionContext':
        return this.evalNode(ch[1], env);

      case 'LogicalOrExpressionContext': {
        const left = this.evalNode(ch[0], env);
        if (typeof left !== 'boolean') throw new Error('|| requires boolean left operand');
        if (left) return true; // short-circuit
        const right = this.evalNode(ch[2], env);
        if (typeof right !== 'boolean') throw new Error('|| requires boolean right operand');
        return right;
      }

      case 'LogicalAndExpressionContext': {
        const left = this.evalNode(ch[0], env);
        if (typeof left !== 'boolean') throw new Error('&& requires boolean left operand');
        if (!left) return false; // short-circuit
        const right = this.evalNode(ch[2], env);
        if (typeof right !== 'boolean') throw new Error('&& requires boolean right operand');
        return right;
      }

      case 'NotExpressionContext': {
        const v = this.evalNode(ch[1], env);
        if (typeof v !== 'boolean') throw new Error('! requires boolean operand');
        return !v;
      }

      case 'EqualityExpressionContext': {
        const left = this.evalNode(ch[0], env);
        const op = ch[1].getText();
        const right = this.evalNode(ch[2], env);
        return op === '==' ? left === right : left !== right;
      }

      case 'RelationalExpressionContext': {
        const left = this.evalNode(ch[0], env) as number;
        const op = ch[1].getText();
        const right = this.evalNode(ch[2], env) as number;
        if (op === '<') return left < right;
        if (op === '<=') return left <= right;
        if (op === '>') return left > right;
        if (op === '>=') return left >= right;
        throw new Error(`Unknown relational operator: ${op}`);
      }

      case 'AdditiveExpressionContext': {
        const left = this.evalNode(ch[0], env) as number;
        const op = ch[1].getText();
        const right = this.evalNode(ch[2], env) as number;
        return op === '+' ? left + right : left - right;
      }

      case 'UnaryAdditiveExpressionContext': {
        const op = ch[0].getText();
        const v = this.evalNode(ch[1], env) as number;
        return op === '-' ? -v : +v;
      }

      case 'ExprInExpressionContext': {
        const left = this.evalNode(ch[0], env);
        const right = this.evalNode(ch[2], env);
        if (Array.isArray(right)) return right.includes(left);
        if (right instanceof FirestoreSet) return right.items.includes(String(left));
        if (this.isPlainMap(right)) {
          return typeof left === 'string' && Object.prototype.hasOwnProperty.call(right, left);
        }
        throw new Error(`'in' operator requires list or map on RHS`);
      }

      case 'ExprIsTypeIdExpressionContext': {
        const val = this.evalNode(ch[0], env);
        const typeId = ch[2].getText();
        switch (typeId) {
          case 'map':
            return this.isPlainMap(val);
          case 'list':
            return Array.isArray(val);
          case 'string':
            return typeof val === 'string';
          case 'bool':
            return typeof val === 'boolean';
          case 'int':
            return typeof val === 'number' && Number.isInteger(val);
          case 'number':
            return typeof val === 'number' && Number.isFinite(val);
          case 'timestamp':
            return Boolean(
              val && typeof val === 'object' && (val as Record<string, unknown>).__firestoreTimestamp
            );
          default:
            throw new Error(`Unsupported 'is' type: ${typeId}`);
        }
      }

      case 'ListSimpleExpressionContext': {
        const listNode = ch.find(c => c.constructor?.name === 'ExpressionListContext');
        return this.evalExprList(listNode, env);
      }

      case 'ListLookupSimpleExpressionContext': {
        const container = this.evalNode(ch[0], env);
        const keyOrIdx = this.evalNode(ch[2], env);
        if (Array.isArray(container)) {
          if (typeof keyOrIdx !== 'number' || !Number.isInteger(keyOrIdx)) {
            throw new Error(`List index must be integer, got ${String(keyOrIdx)}`);
          }
          if (keyOrIdx < 0 || keyOrIdx >= container.length) {
            throw new Error(`List index out of bounds: ${keyOrIdx} (size=${container.length})`);
          }
          return container[keyOrIdx];
        }
        if (container instanceof FirestoreSet) {
          if (typeof keyOrIdx !== 'number' || !Number.isInteger(keyOrIdx)) {
            throw new Error(`Set index must be integer, got ${String(keyOrIdx)}`);
          }
          if (keyOrIdx < 0 || keyOrIdx >= container.items.length) {
            throw new Error(`Set index out of bounds: ${keyOrIdx} (size=${container.items.length})`);
          }
          return container.items[keyOrIdx];
        }
        if (this.isPlainMap(container)) {
          const k = String(keyOrIdx);
          if (!Object.prototype.hasOwnProperty.call(container, k)) {
            throw new Error(`Missing map key: ${k}`);
          }
          return container[k];
        }
        throw new Error(`Index lookup unsupported on target`);
      }

      case 'MemberLookupSimpleExpressionContext': {
        const obj = this.evalNode(ch[0], env);
        const prop = ch[2].getText();
        if (!this.isPlainMap(obj)) {
          throw new Error(`Property lookup .${prop} on non-map`);
        }
        if (!Object.prototype.hasOwnProperty.call(obj, prop)) {
          throw new Error(`Missing property .${prop} on map`);
        }
        return obj[prop];
      }

      case 'MemberFunctionCallSimpleExpressionContext':
      case 'IdMemberFunctionCallSimpleExpressionContext': {
        const target = this.evalNode(ch[0], env);
        const method = ch[2].getText();
        const exprList = ch.find(c => c.constructor?.name === 'ExpressionListContext');
        const args = this.evalExprList(exprList, env);
        return this.evalMemberCall(target, method, args);
      }

      case 'FunctionCallSimpleExpressionContext': {
        const fnName = ch[0].getText();
        const exprList = ch.find(c => c.constructor?.name === 'ExpressionListContext');
        const args = this.evalExprList(exprList, env);
        return this.call(fnName, ...args);
      }

      case 'VariableSimpleExpressionContext':
      case 'LocalVariableIdContext':
      case 'IdContext': {
        const varName = node.getText();
        if (!Object.prototype.hasOwnProperty.call(env, varName)) {
          throw new Error(`Undefined variable in rules evaluation: ${varName}`);
        }
        return env[varName];
      }

      case 'LiteralExpressionContext':
      case 'LiteralContext': {
        const text = node.getText();
        if (text === 'true') return true;
        if (text === 'false') return false;
        if (text === 'null') return null;
        if (
          (text.startsWith("'") && text.endsWith("'")) ||
          (text.startsWith('"') && text.endsWith('"'))
        ) {
          return text.slice(1, -1).replace(/\\\\/g, '\\');
        }
        const num = Number(text);
        if (!Number.isNaN(num)) return num;
        throw new Error(`Unsupported literal: ${text}`);
      }

      default:
        if (ch.length === 1) return this.evalNode(ch[0], env);
        throw new Error(`Unhandled Firestore AST node: ${typeName} (${node.getText()})`);
    }
  }
}

const RULES_SOURCE = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');
const rulesEval = new FirestoreRulesEvaluator(RULES_SOURCE, {
  request: {
    auth: {
      uid: 'uid_owner_test',
      token: { email_verified: true },
    },
  },
});

function makeValidSet(setNumber: number): Record<string, unknown> {
  return {
    setNumber,
    status: 'completed',
    reps: 10,
    rir: 2,
    load: { type: 'weight_kg', valueKg: 12.5, label: 'prsluk' },
    completedAt: '2026-12-18T10:00:00.000Z',
  };
}

function makeValidPainEvent(setNumber = 1): Record<string, unknown> {
  return {
    location: 'hip',
    side: 'right',
    intensity: 2.5,
    onset: 'during_exercise',
    setNumber,
    note: 'Blago zatezanje',
  };
}

function makeValidFeedbackEntry(): Record<string, unknown> {
  return {
    rpe: 7.5,
    executionQuality: 'solid',
    painRating: 2,
    painEvents: [makeValidPainEvent(1)],
    explicitPainFreeConfirmed: false,
    updatedAt: '2026-12-18T10:10:00.000Z',
  };
}

function makeValidPerformedExercise(index: number): Record<string, unknown> {
  return {
    exerciseId: `ex_${index}`,
    name: `Vježba ${index}`,
    status: 'completed',
    plannedSets: 3,
    completedSets: 3,
    plannedReps: '10',
    actualCount: 30,
    rpe: 7,
    executionQuality: 'clean',
    painRating: 1,
    painRatingSource: 'projected_from_pain_events',
    laterality: 'bilateral',
    sets: [makeValidSet(1), makeValidSet(2)],
    painEvents: [makeValidPainEvent(1)],
    isTimed: false,
    wasReplaced: false,
    activityType: 'strength',
    primaryCategory: 'lower_body_quad',
  };
}

function makeValidTodayState(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    dateKey: '2026-12-18',
    workoutId: 'workout_strength_a_2026-12-18',
    completedExerciseIds: ['ex_0'],
    skippedExerciseIds: [],
    exerciseReps: { ex_0: 30 },
    exerciseReplacements: {},
    warmupCompleted: true,
    ...overrides,
  };
}

function makeValidWorkoutLog(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ownerId: 'uid_owner_test',
    dateKey: '2026-12-18',
    workoutId: 'workout_strength_a_2026-12-18',
    title: 'Trening A',
    type: 'strength_a',
    status: 'completed',
    completedAt: '2026-12-18T11:00:00.000Z',
    durationMinutes: 40,
    painRating: 2,
    difficultyFeedback: 'just_right',
    userNotes: 'Stabilno',
    completedExerciseIds: ['ex_0'],
    schemaVersion: 2,
    createdAt: FIRESTORE_TIMESTAMP_SENTINEL,
    updatedAt: FIRESTORE_TIMESTAMP_SENTINEL,
    ...overrides,
  };
}

describe('Phase 5.1.2 – Potpuna Firestore validacija svih elemenata lista i mapa (izvršavanje AST pravila)', () => {
  it('1) sets (isValidPerformedSetList): odbacuje neispravan SetStatus i RIR na 3. poziciji, u sredini i na SVAKOJ poziciji 0..29', () => {
    const valid30 = Array.from({ length: 30 }, (_, i) => makeValidSet(i + 1));
    assert.equal(rulesEval.call('isValidPerformedSetList', valid30), true);
    assert.equal(rulesEval.call('isValidPerformedSetList', []), true);

    // Over max limit (31) rejected
    const tooMany = Array.from({ length: 31 }, (_, i) => makeValidSet(i + 1));
    assert.equal(rulesEval.call('isValidPerformedSetList', tooMany), false);

    // 3rd position (index 2): invalid SetStatus
    const badStatusAt3rd = valid30.map((s, i) => (i === 2 ? { ...s, status: 'invalid_status' } : s));
    assert.equal(rulesEval.call('isValidPerformedSetList', badStatusAt3rd), false);

    // 3rd position (index 2): invalid RIR (> 10 and < 0)
    const badRirHighAt3rd = valid30.map((s, i) => (i === 2 ? { ...s, rir: 10.5 } : s));
    assert.equal(rulesEval.call('isValidPerformedSetList', badRirHighAt3rd), false);
    const badRirNegAt3rd = valid30.map((s, i) => (i === 2 ? { ...s, rir: -1 } : s));
    assert.equal(rulesEval.call('isValidPerformedSetList', badRirNegAt3rd), false);

    // Middle of list (index 14): invalid SetStatus & invalid RIR
    const badStatusMid = valid30.map((s, i) => (i === 14 ? { ...s, status: 'done' } : s));
    assert.equal(rulesEval.call('isValidPerformedSetList', badStatusMid), false);
    const badRirMid = valid30.map((s, i) => (i === 14 ? { ...s, rir: 12 } : s));
    assert.equal(rulesEval.call('isValidPerformedSetList', badRirMid), false);

    // Exhaustive check across EVERY index 0..29: zero blind spots allowed
    for (let pos = 0; pos < 30; pos += 1) {
      const poisoned = valid30.map((s, i) => (i === pos ? { ...s, status: 'bad' } : s));
      assert.equal(
        rulesEval.call('isValidPerformedSetList', poisoned),
        false,
        `Invalid SetStatus at sets[${pos}] was NOT rejected`
      );
    }
  });

  it('2) painEvents (isValidExercisePainEventList): odbacuje neispravan intenzitet boli na 3. poziciji, u sredini i na SVAKOJ poziciji 0..19', () => {
    const valid20 = Array.from({ length: 20 }, (_, i) => makeValidPainEvent((i % 5) + 1));
    assert.equal(rulesEval.call('isValidExercisePainEventList', valid20), true);
    assert.equal(rulesEval.call('isValidExercisePainEventList', []), true);

    // Over max limit (21) rejected
    const tooMany = Array.from({ length: 21 }, (_, i) => makeValidPainEvent((i % 5) + 1));
    assert.equal(rulesEval.call('isValidExercisePainEventList', tooMany), false);

    // 3rd position (index 2): invalid pain intensity (> 10 and < 0)
    const badIntensityHigh3rd = valid20.map((e, i) => (i === 2 ? { ...e, intensity: 11 } : e));
    assert.equal(rulesEval.call('isValidExercisePainEventList', badIntensityHigh3rd), false);
    const badIntensityNeg3rd = valid20.map((e, i) => (i === 2 ? { ...e, intensity: -0.5 } : e));
    assert.equal(rulesEval.call('isValidExercisePainEventList', badIntensityNeg3rd), false);

    // Middle of list (index 9 & 10): invalid intensity & invalid onset
    const badIntensityMid = valid20.map((e, i) => (i === 9 ? { ...e, intensity: 15 } : e));
    assert.equal(rulesEval.call('isValidExercisePainEventList', badIntensityMid), false);
    const badOnsetMid = valid20.map((e, i) => (i === 10 ? { ...e, onset: 'later_today' } : e));
    assert.equal(rulesEval.call('isValidExercisePainEventList', badOnsetMid), false);

    // Exhaustive check across EVERY index 0..19: zero blind spots allowed
    for (let pos = 0; pos < 20; pos += 1) {
      const poisoned = valid20.map((e, i) => (i === pos ? { ...e, intensity: 10.1 } : e));
      assert.equal(
        rulesEval.call('isValidExercisePainEventList', poisoned),
        false,
        `Invalid intensity at painEvents[${pos}] was NOT rejected`
      );
    }
  });

  it('3) exerciseSets (isValidExerciseSetsMap + isValidTodayState): odbacuje neispravan SetStatus/RIR na 3. i srednjoj poziciji mape te na SVAKOJ poziciji 0..59', () => {
    const buildMap = (count: number) => {
      const m: Record<string, unknown> = {};
      for (let i = 0; i < count; i += 1) {
        m[`ex_${String(i).padStart(2, '0')}`] = [makeValidSet(1), makeValidSet(2), makeValidSet(3)];
      }
      return m;
    };

    const valid60 = buildMap(60);
    assert.equal(rulesEval.call('isValidExerciseSetsMap', valid60), true);
    assert.equal(rulesEval.call('isValidTodayState', makeValidTodayState({ exerciseSets: valid60 })), true);

    // Over max limit (61) rejected
    assert.equal(rulesEval.call('isValidExerciseSetsMap', buildMap(61)), false);

    // 3rd map key (ex_02), 3rd set (index 2): invalid SetStatus
    const bad3rdKey = buildMap(10);
    bad3rdKey.ex_02 = [makeValidSet(1), makeValidSet(2), { ...makeValidSet(3), status: 'broken' }];
    assert.equal(rulesEval.call('isValidTodayState', makeValidTodayState({ exerciseSets: bad3rdKey })), false);

    // Middle map key (ex_30 of 60), 3rd set (index 2): invalid RIR
    const badMidKey = buildMap(60);
    badMidKey.ex_30 = [makeValidSet(1), makeValidSet(2), { ...makeValidSet(3), rir: 14 }];
    assert.equal(rulesEval.call('isValidTodayState', makeValidTodayState({ exerciseSets: badMidKey })), false);

    // Exhaustive check across EVERY map slot 0..59
    for (let pos = 0; pos < 60; pos += 1) {
      const m = buildMap(60);
      const key = `ex_${String(pos).padStart(2, '0')}`;
      m[key] = [makeValidSet(1), makeValidSet(2), { ...makeValidSet(3), rir: -2 }];
      assert.equal(
        rulesEval.call('isValidExerciseSetsMap', m),
        false,
        `Invalid set inside exerciseSets['${key}'] (pos ${pos}) was NOT rejected`
      );
    }
  });

  it('4) exerciseFeedback (isValidExerciseFeedbackMap + isValidTodayState): odbacuje neispravan feedback i bol na srednjoj i SVAKOJ poziciji mape 0..59', () => {
    const buildFeedbackMap = (count: number) => {
      const m: Record<string, unknown> = {};
      for (let i = 0; i < count; i += 1) {
        m[`ex_${String(i).padStart(2, '0')}`] = makeValidFeedbackEntry();
      }
      return m;
    };

    const valid60 = buildFeedbackMap(60);
    assert.equal(rulesEval.call('isValidExerciseFeedbackMap', valid60), true);
    assert.equal(rulesEval.call('isValidTodayState', makeValidTodayState({ exerciseFeedback: valid60 })), true);

    // Over max limit (61) rejected
    assert.equal(rulesEval.call('isValidExerciseFeedbackMap', buildFeedbackMap(61)), false);

    // Middle map position (ex_29 of 60): invalid feedback fields (bad executionQuality, bad rpe, ghost field)
    const badQualityMid = buildFeedbackMap(60);
    badQualityMid.ex_29 = { ...makeValidFeedbackEntry(), executionQuality: 'sloppy' };
    assert.equal(rulesEval.call('isValidTodayState', makeValidTodayState({ exerciseFeedback: badQualityMid })), false);

    const badRpeMid = buildFeedbackMap(60);
    badRpeMid.ex_29 = { ...makeValidFeedbackEntry(), rpe: 11 };
    assert.equal(rulesEval.call('isValidTodayState', makeValidTodayState({ exerciseFeedback: badRpeMid })), false);

    const ghostFieldMid = buildFeedbackMap(60);
    ghostFieldMid.ex_29 = { ...makeValidFeedbackEntry(), injectedField: true };
    assert.equal(rulesEval.call('isValidTodayState', makeValidTodayState({ exerciseFeedback: ghostFieldMid })), false);

    // Middle map position (ex_30 of 60): invalid pain intensity at 3rd position inside painEvents
    const badNestedPainMid = buildFeedbackMap(60);
    badNestedPainMid.ex_30 = {
      ...makeValidFeedbackEntry(),
      painEvents: [
        makeValidPainEvent(1),
        makeValidPainEvent(2),
        { ...makeValidPainEvent(3), intensity: 12 },
      ],
    };
    assert.equal(rulesEval.call('isValidTodayState', makeValidTodayState({ exerciseFeedback: badNestedPainMid })), false);

    // Exhaustive check across EVERY map slot 0..59
    for (let pos = 0; pos < 60; pos += 1) {
      const m = buildFeedbackMap(60);
      const key = `ex_${String(pos).padStart(2, '0')}`;
      m[key] = { ...makeValidFeedbackEntry(), painRating: 6 };
      assert.equal(
        rulesEval.call('isValidExerciseFeedbackMap', m),
        false,
        `Invalid feedback at exerciseFeedback['${key}'] (pos ${pos}) was NOT rejected`
      );
    }
  });

  it('5) performedExercises (isValidPerformedExerciseList + isValidWorkoutLog): odbacuje neispravan zapis, set i bol na 3., srednjoj i SVAKOJ poziciji 0..29', () => {
    const valid30 = Array.from({ length: 30 }, (_, i) => makeValidPerformedExercise(i));
    assert.equal(rulesEval.call('isValidPerformedExerciseList', valid30), true);
    assert.equal(rulesEval.call('isValidWorkoutLog', makeValidWorkoutLog({ performedExercises: valid30 })), true);

    // Over max limit (31) rejected
    const tooMany = Array.from({ length: 31 }, (_, i) => makeValidPerformedExercise(i));
    assert.equal(rulesEval.call('isValidPerformedExerciseList', tooMany), false);

    // 3rd position (index 2): invalid nested SetStatus at 3rd set
    const badSetAt3rdEx = valid30.map((ex, i) =>
      i === 2
        ? {
            ...ex,
            sets: [makeValidSet(1), makeValidSet(2), { ...makeValidSet(3), status: 'invalid' }],
          }
        : ex
    );
    assert.equal(rulesEval.call('isValidWorkoutLog', makeValidWorkoutLog({ performedExercises: badSetAt3rdEx })), false);

    // Middle position (index 14): invalid nested RIR and invalid nested pain intensity
    const badRirMidEx = valid30.map((ex, i) =>
      i === 14
        ? {
            ...ex,
            sets: [makeValidSet(1), makeValidSet(2), { ...makeValidSet(3), rir: 11 }],
          }
        : ex
    );
    assert.equal(rulesEval.call('isValidWorkoutLog', makeValidWorkoutLog({ performedExercises: badRirMidEx })), false);

    const badPainMidEx = valid30.map((ex, i) =>
      i === 14
        ? {
            ...ex,
            painEvents: [
              makeValidPainEvent(1),
              makeValidPainEvent(2),
              { ...makeValidPainEvent(3), intensity: -1 },
            ],
          }
        : ex
    );
    assert.equal(rulesEval.call('isValidWorkoutLog', makeValidWorkoutLog({ performedExercises: badPainMidEx })), false);

    // Exhaustive check across EVERY index 0..29
    for (let pos = 0; pos < 30; pos += 1) {
      const poisoned = valid30.map((ex, i) => (i === pos ? { ...ex, status: 'bogus_status' } : ex));
      assert.equal(
        rulesEval.call('isValidPerformedExerciseList', poisoned),
        false,
        `Invalid record at performedExercises[${pos}] was NOT rejected`
      );
    }
  });

  it('6) čuva potpunu kompatibilnost sa starijim TodayState i WorkoutLog dokumentima bez novih polja', () => {
    const legacyToday = {
      dateKey: '2026-11-12',
      completedExerciseIds: ['emom_hollow_minute'],
      exerciseReps: { emom_hollow_minute: 40 },
    };
    assert.equal(rulesEval.call('isValidTodayState', legacyToday), true);

    const legacyLog = makeValidWorkoutLog();
    delete legacyLog.schemaVersion;
    assert.equal(rulesEval.call('isValidWorkoutLog', legacyLog), true);

    const legacyV2Performed = [
      {
        exerciseId: 'emom_hollow_minute',
        name: 'Hollow Hold',
        status: 'completed',
        plannedSets: 4,
        completedSets: 4,
      },
    ];
    assert.equal(
      rulesEval.call('isValidWorkoutLog', makeValidWorkoutLog({ performedExercises: legacyV2Performed })),
      true
    );
  });
});
