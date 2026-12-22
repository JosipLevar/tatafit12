# TataFit – UX & Navigation Discovery Audit

**Date:** 2026-12-22  
**Repository:** `JosipLevar/tatafit12`  
**Audit baseline:** `main` at `22976d5d9d02e01958d7d83647a0d747c0b67aba`  
**Working branch:** `work/phase6-ux-navigation`  
**Status:** Discovery audit in progress; no product UI changes implemented.

## 1. Scope and constraints

This phase covers the information architecture, navigation, screen hierarchy, core user journeys, responsive behavior, accessibility, and consistency of the TataFit interface.

The functional roadmap areas C2, C3, C4 and C6 are treated as completed baseline functionality. The remaining end-to-end testing is not considered complete: the user will perform manual app testing. Existing automated tests and E2E coverage remain regression safeguards; they do not replace manual acceptance.

Implementation must not begin until the current-state inventory, target information architecture, complete UX specification, and acceptance criteria have been reviewed. No existing functional capability or data behavior may be removed or altered merely to simplify the interface.

Primary UX invariant:

> Starting a workout, continuing an in-progress workout, and recording its completion must remain the fastest and clearest core journeys.

## 2. Current application structure

### 2.1 Application shell

- The main authenticated experience is composed in `src/App.tsx` (approximately 98.6 KB at the audit baseline).
- The active section is local React state: `daily | badges | history`.
- The initial section is always `daily`.
- No route/deep-link layer is visible in the inspected application entry and shell.
- The same fixed bottom navigation is rendered across viewport sizes.
- The main content is centered with a maximum width; the header and bottom navigation have separate width constraints.
- Header actions currently include readiness, streak, XP store, cloud sync, guide, and profile lock/switch.

Implications to validate in the detailed specification:
- section state is not represented in the URL;
- direct links to a section or subview are not available through the current tab state;
- browser back/forward behavior is not coordinated with section changes;
- reload returns the user to the default tab;
- desktop does not have a dedicated navigation layout.

### 2.2 Current primary navigation

The current `BottomNav` contains three destinations:

1. Danas
2. Bedževi
3. Dnevnik

The component accepts `unlockedBadgeCount`, but does not currently render it. Active state is represented visually; explicit `aria-current` is absent, and the navigation landmark has no explicit accessible label.

### 2.3 Danas / workout execution

The daily screen currently combines:
- adaptive training recommendation and balance information;
- Tata Mode launcher;
- warm-up flow;
- workout mode and volume information;
- exercise list and section handling;
- exercise detail and logging modal;
- exercise completion / skip / replacement actions;
- timer;
- benchmark entry point when applicable;
- rest-day and workout completion actions;
- completed-day review and editing.

This is the most important journey and must remain the primary destination. The redesign should reduce friction around the next useful action without hiding readiness, safety context, workout state, or execution controls.

### 2.4 Bedževi / rewards

The current dedicated destination contains:
- badge collection and category filters;
- unlocked and total badge counts;
- level and XP progress;
- reward-related progress information.

The XP store is opened separately from the header. The target architecture must make the relationship between badges, levels, XP balance, and reward redemption understandable without duplicating unrelated dashboard metrics.

### 2.5 Dnevnik / current ProgressionStats composition

The current history destination renders the following distinct information groups in one long page:

1. Weekly review and historical week comparison.
2. Monthly calendar and selected-day workout inspector.
3. Active 72-hour load and joint-reaction monitoring.
4. Dad guide banner.
5. Cloud sync and backup banner.
6. Home equipment inventory.
7. Overview statistic cards.
8. Progressive development levels.
9. Monthly benchmark history and benchmark-driven scaling.
10. Workout log history and pain tracking.

This is an information-architecture issue, not evidence that the underlying features are unnecessary. Calendar/history, performance trends, configuration, and help have different user intents and should not remain one undifferentiated destination.

## 3. Confirmed UX findings

### P0 – Core navigation and information architecture

- Three top-level destinations currently carry very different amounts and types of content.
- The Dnevnik destination combines activity history, analytics, configuration, cloud/backup, and help.
- There is no dedicated, discoverable settings/configuration destination.
- There is no route model for deep links, browser history, or persistent section selection.
- The desktop layout uses the same fixed bottom navigation pattern as mobile.

### P1 – Redundancy and discoverability

- Guide access exists in the header and inside the Dnevnik content.
- Backup/cloud access exists in the header and inside the Dnevnik content.
- Equipment configuration is embedded in the long Dnevnik page.
- XP store access is in the header while badge and level information are in a separate destination.
- The relationship between Dnevnik, weekly review, benchmark history, and long-term progress is not obvious from navigation labels alone.

### P1 – Accessibility and interaction semantics

- Bottom navigation lacks an explicit accessible landmark label.
- Active navigation state is visual and does not expose `aria-current`.
- The badge count prop is passed to BottomNav but unused.
- Icon-only header actions rely mainly on title text; accessible naming must be audited and made explicit.
- Focus visibility, keyboard traversal, reduced motion, modal focus management, and touch target sizing require a systematic audit during component-level specification.

### P2 – Consistency and maintainability

- Several large UI components contain multiple responsibilities: App shell, DailyWorkoutCard, ExerciseModal, ProgressionStats, WorkoutCalendar and modal flows.
- Navigation state is coupled to the main App component rather than a dedicated navigation model.
- User-facing naming and capitalization are not fully consistent across destinations and embedded sections.
- A redesign must avoid a large one-shot rewrite of the workout execution flow; navigation and content decomposition should be introduced incrementally.

## 4. Candidate target information architecture (not yet approved)

A candidate hybrid structure is:

| Destination | Responsibility | Candidate content |
|---|---|---|
| Danas | Immediate action | Readiness, today's recommendation, workout, Tata Mode, completion state |
| Dnevnik | Historical record | Calendar, selected-day detail, workout log, editing historical entries |
| Napredak | Interpretation and trends | Weekly review, long-term statistics, benchmark history/scaling, load monitoring |
| Nagrade | Motivation and rewards | Badges, levels, XP balance, XP store |
| Više | Configuration and help | Equipment, cloud sync, backup/import/export, guide, profile/security actions |

Responsive navigation candidate:
- Mobile: bottom navigation for primary destinations, with a compact overflow destination for secondary functions.
- Desktop: persistent side navigation with the same destination model and a wider content area.
- The responsive layout must not create different feature sets or inconsistent navigation semantics.

This is a candidate, not a final decision. The earlier discussion considered three models (simplified bottom navigation, sidebar, and hybrid); hybrid was an initial preference only and has not been approved as final.

## 5. Design principles and non-negotiable constraints

1. Danas remains the fastest path to start or continue a workout.
2. A user must be able to identify the current workout state immediately: not started, in progress, completed, rest day, or locked by a daily activity.
3. Workout execution and logging semantics must remain unchanged during navigation refactoring.
4. Safety/readiness context must remain visible at the point where it affects training decisions.
5. Historical records and analytics must not be conflated with configuration.
6. Rewards must remain discoverable; do not bury XP redemption behind several navigation levels.
7. The same information architecture must work on mobile and desktop.
8. Navigation must support keyboard operation, accessible names, active-state semantics, focus management, and sensible browser history.
9. No user data migration should be needed for a purely presentational/navigation change.
10. No new feature (Journal, motivational quotes, or GPS system) is included in this phase unless explicitly moved into scope later.

## 6. Required follow-up before implementation

The discovery audit is not yet a complete UX specification. The following work remains:

- Map all current screens, modals, overlays, actions, and entry points.
- Map primary journeys: readiness → recommendation → workout → exercise logging → completion; Tata Mode; benchmark; rest day; historical editing; equipment setup; backup/restore; reward redemption; profile lock/sign-out.
- Inspect responsive behavior at narrow mobile, standard mobile, tablet, and desktop breakpoints.
- Audit modal hierarchy, return paths, state preservation, empty states, errors, and confirmation flows.
- Audit accessibility and keyboard behavior.
- Compare the three navigation models against task frequency, screen width, discoverability, and navigation depth.
- Produce a complete target sitemap, screen-level content hierarchy, interaction rules, migration plan, and measurable acceptance criteria.
- Obtain approval of the target architecture/specification before UI implementation.

## 7. Acceptance criteria for the UX phase

- A user can reach and start today's workout without navigating through secondary sections.
- An in-progress workout can be resumed without losing execution state when moving between supported sections.
- Dnevnik, Napredak, Nagrade, and configuration/help have clear and non-overlapping responsibilities.
- Mobile and desktop navigation are responsive and consistent.
- Browser back/forward and direct navigation behave predictably if route-based navigation is introduced.
- All existing actions remain available and preserve their current data semantics.
- Navigation and icon controls have accessible names and state semantics.
- Automated checks, relevant component tests, existing regression suites, and available E2E scenarios pass.
- Manual user acceptance is recorded separately; automated E2E passing is not described as full manual validation.

## 8. Change log

- 2026-12-22: Created isolated branch `work/phase6-ux-navigation` from main baseline `22976d5`.
- 2026-12-22: Completed first code-based inventory of App shell, BottomNav, Header, DailyWorkoutCard, ProgressionStats, WorkoutCalendar, WeeklyReviewCard, BadgesLocker, guide, backup/sync, readiness, XP store, and profile selection.
- 2026-12-22: No source UI changes made. This document records discovery findings and a candidate architecture only.


## 9. Additional journey and interaction inventory

The detailed component review confirms that workout execution is not a simple checklist and must not be flattened during redesign.

### 9.1 Exercise detail and logging

`ExerciseModal` currently contains:
- previous / current-position / next exercise navigation;
- a scrollable exercise detail body;
- contextual rest actions, automatic rest, presets, and inline rest timer;
- benchmark result entry and incline push-up calibration where relevant;
- per-set tracking, load, RIR, laterality, and legacy rep/set tracking;
- timed exercise stopwatch and WakeLock;
- exercise description, back-friendly guidance, progression/regression cues;
- optional exercise feedback, per-exercise RPE, execution quality, structured pain tracking;
- completed / skipped controls.

This is a high-density workflow with important safety and data-entry semantics. The UX phase should improve hierarchy and reduce visual overload while preserving all fields, explicit selection behavior, and per-exercise records.

### 9.2 Workout completion

`WorkoutCompletionModal` includes difficulty feedback, optional session RPE, pain, optional sore-area chips, notes, canonical exercise status summary, and explicit whole-session confirmation only when no individual exercise tracking exists. The redesign must preserve the difference between confirmed completed, skipped, and unconfirmed exercises.

`DailyCompletionCard` is the post-save summary surface. It includes the primary activity status, benchmark comparison, workout metrics, exercise/Tata Mode summaries, other same-day logs, and review/update actions. It must not be confused with a new-workout CTA.

### 9.3 Specialized flows

- `TataModeModal`: recommendation, duration and category selection, safe-exercise filtering, queue/equipment context, live elapsed time, exercise checklist, swap flow, and required explicit pain/difficulty feedback.
- `BenchmarkModal`: four test cards, prior-value reference, numeric inputs, quality selection, attempted-test details, structured pain, notes, and save summary.
- `IntervalTimerModal`: today's workout section filters, manual timer configuration, presets, timer display and controls.
- `ReadinessModal`: 24-hour sleep, energy, joint/spine pain, soreness, and deterministic readiness outcome.
- `BackupSyncModal`: cloud connect/sync/sign-out, backup export, import, and error/success feedback.
- `LocalDataMigrationModal`: explicit local-to-cloud migration decision and data-safety messaging.
- `ProfileSelectScreen`: Google authentication, local PIN setup/unlock, and full sign-out.

These flows are not all navigation destinations. The specification must distinguish full pages, contextual panels, modal workflows, and account-level/security actions.

## 10. Implementation risk controls

- Keep workout-domain state and save guards outside presentation-only navigation changes.
- Keep global modal ownership and save callbacks stable while moving entry points.
- Avoid rewriting large workout components in the same commit as the navigation shell.
- Split the current long Dnevnik content into separate page-level sections before restyling each section.
- Add navigation state tests before changing route semantics.
- Add explicit tests for tab/route transitions while a workout is in progress, while an exercise modal is open, and after a workout has been completed.
- Verify mobile safe-area padding and bottom-nav overlap with sticky headers, modal footers, and exercise controls.
- Verify that switching sections does not accidentally clear exercise replacements, completed/skipped status, set records, feedback, or the selected workout context.
