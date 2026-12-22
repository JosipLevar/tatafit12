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


---


# TataFit – UX/UI Redesign Specification (Phase 6)

**Decision:** Hybrid Navigation (Model C) approved by the product owner on 2026-12-22.  
**Repository:** `JosipLevar/tatafit12`  
**Target branch:** `work/phase6-ux-navigation`  
**Baseline:** `main` at `22976d5d9d02e01958d7d83647a0d747c0b67aba`  
**Status:** Specification draft for review; implementation is not authorized until this specification is approved.  
**Source discovery audit:** `docs/ux-navigation-audit.md`

---

## 1. Product and UX objectives

TataFit is a personal adaptive training system, not a generic workout tracker. Its UX must expose the next useful action while keeping the underlying training, safety, progression, logging, benchmark, and synchronization systems intact.

### 1.1 Primary objectives

1. **Action first:** the user can understand today's state and start or resume the recommended activity immediately.
2. **Low friction:** minimize navigation and unnecessary confirmation steps in frequent journeys.
3. **Explainability:** the user can understand why a session is recommended, what readiness means, and how recorded activity affects progression.
4. **Trustworthy records:** historical data, exercise-level tracking, pain events, benchmark values, and sync state remain accurate and inspectable.
5. **Responsive consistency:** the same information architecture and feature set on mobile, tablet, and desktop.
6. **Progressive disclosure:** advanced statistics and configuration remain accessible without competing with the primary workout action.

### 1.2 Non-goals

This phase is not permission to:
- change workout generation, progression, training balance, readiness, safety, XP, benchmark, or sync business logic;
- remove or simplify data fields because they appear complex;
- redesign the training methodology;
- add AI Coach or AI Readiness;
- add a Journal, motivational quotes, GPS, social features, or new challenge systems;
- change profile security or data ownership behavior;
- perform a one-shot rewrite of the entire application.

Existing feature behavior and data contracts are assumed to remain authoritative unless a separate defect is found, documented, and explicitly approved.

## 2. Approved navigation architecture

### 2.1 Top-level destinations

The application has five destinations:

| ID | Label | Primary responsibility | Main user intent |
|---|---|---|---|
| `today` | Danas | Current state and action | What should I do now? |
| `diary` | Dnevnik | Historical activity records | What did I do, and when? |
| `progress` | Napredak | Trends and interpretation | Am I improving and managing load? |
| `rewards` | Nagrade | Achievement and XP rewards | What have I earned and unlocked? |
| `more` | Više | Configuration, help, account | Where do I manage the app? |

The first four are primary destinations. `Više` is an overflow/configuration destination, not a second dashboard.

### 2.2 Mobile navigation

- Fixed bottom navigation with four primary items and one `Više` item.
- The bar must respect iOS/Android safe-area insets.
- Main content must reserve enough bottom padding so no content or sticky control is obscured.
- Touch targets must be at least 44 × 44 CSS px (prefer 48 px where layout permits).
- Labels remain visible; do not rely on icons alone.
- Active item must be distinguishable by more than color alone and expose `aria-current="page"`.
- `Više` opens a clearly structured menu/sheet with secondary destinations.
- When a full-screen exercise or workout modal is open, the underlying navigation is visually and interactively subordinate; it must not overlap modal controls.
- During an active workout, changing top-level destination must not discard the active workout state. The product must define whether the workout continues in the background or is paused; the current behavior must be audited before changing it.

### 2.3 Desktop navigation

- Persistent left sidebar with the same five destinations.
- Expanded mode shows icon and label; compact mode may show icons with accessible names and tooltips.
- Sidebar collapse state is a presentation preference only; it must not affect route state or permissions.
- Main content uses a readable max-width and responsive grid rather than stretching every card.
- Optional right contextual rail may be used for secondary context only when it does not duplicate primary content or reduce the main task area excessively.
- No separate desktop-only feature set.

### 2.4 Tablet behavior

- Use the desktop sidebar when viewport width comfortably supports it.
- At intermediate widths, use a compact/collapsible sidebar or mobile-style bottom navigation based on measured available content width.
- Do not use a fixed breakpoint without validating the actual content width and modal behavior.
- Record final breakpoints in implementation after testing the app at representative widths.

### 2.5 Route and browser-history model

Recommended route model (exact router library to be selected after checking dependencies and current app constraints):

| Route | Destination / view |
|---|---|
| `/today` | Danas |
| `/diary` | Dnevnik overview / calendar |
| `/diary/:date` | Selected date and its records |
| `/progress` | Napredak overview |
| `/progress/weekly` | Weekly review |
| `/progress/benchmarks` | Benchmark history and comparison |
| `/progress/load` | Load and joint-reaction monitoring |
| `/rewards` | Badge collection and XP overview |
| `/rewards/store` | XP reward store |
| `/more` | More / settings overview |
| `/more/equipment` | Equipment inventory |
| `/more/backup` | Cloud sync and backup |
| `/more/guide` | Dad guide |
| `/more/account` | Profile/security/account actions |

Route requirements:
- Direct route entry must render the correct destination after authentication.
- Browser back/forward must restore the prior route and relevant selected date/subview.
- Refresh must preserve the route.
- Invalid or inaccessible routes must fall back safely without losing user data.
- Authentication/profile lock must gate protected app routes.
- Query parameters may represent transient filters only when shareability/history is useful.
- Modal deep-linking is not required in the first navigation implementation; do not add it unless a concrete use case is approved.
- If a workout is in progress, route changes must not remount or reset the execution state owner.

## 3. Global application shell

### 3.1 Header

The current header has multiple independent actions (readiness, streak, XP/store, cloud, guide, profile). It must be simplified.

Target responsibilities:
- Brand/app identity and current destination context.
- One compact, understandable readiness indicator when relevant.
- One compact XP/level affordance leading to Nagrade.
- Profile/account entry.
- Optional sync status indicator, not a permanently prominent action.
- Avoid duplicating guide and backup actions in the header when they are accessible through Više.

Rules:
- Do not place every feature shortcut in the header.
- Icon-only actions require explicit accessible names and visible focus.
- Status indicators must communicate status, not pretend to be buttons.
- A sync indicator may show states such as syncing, synced, attention required, or offline, but must use the existing sync source of truth.
- Do not invent a sync state based on stale local assumptions.

### 3.2 Page title and content hierarchy

Each destination should have:
1. Clear page title.
2. One-sentence purpose or concise context only where needed.
3. One primary action, if the destination has an action.
4. Secondary information grouped below.
5. Consistent loading, empty, error, and stale-data states.

Avoid repeated card containers nested inside other card containers. Use hierarchy, spacing, and typography before borders and gradients.

### 3.3 Design system

Before styling individual screens, define tokens for:
- semantic colors (background, surface, elevated surface, primary, success, warning, danger, muted text, border);
- typography scale and weights;
- spacing scale;
- corner radius;
- elevation/shadow;
- focus ring;
- icon sizes;
- breakpoints;
- motion duration and easing.

Use semantic status colors consistently:
- success = positive/confirmed;
- warning = caution/attention;
- danger = error/unsafe/blocked;
- neutral = informational or inactive.

Never communicate pain/readiness/progression status by color alone. Pair color with text, icon, or explicit label. Maintain WCAG AA contrast for normal text and interactive states.

## 4. Screen-level specification

## 4.1 Danas

**Purpose:** the operational home screen. This is the highest-priority destination and must remain the fastest route to training.

### Content order

1. **Daily state header**
   - Date and concise state: workout available, in progress, completed, rest day, or activity locked.
   - Show relevant readiness state and a short explanation/entry point.
   - Do not make the user infer the current state from a decorative card.

2. **Primary recommendation**
   - Workout title/type.
   - Short reason/context based on existing recommendation data.
   - Expected duration and relevant volume/mode information when available.
   - Primary CTA: Start workout or Resume workout.
   - If completed: show the completion summary and a clear route to review; do not show a misleading Start CTA.
   - If locked: show the reason and the permitted next action.

3. **Tata Mode**
   - A secondary but prominent quick-action card.
   - Show duration options or a single launch CTA that opens the existing duration/category workflow.
   - Preserve safety filtering, equipment guarantees, queue behavior, explicit pain/difficulty feedback, and logging semantics.
   - Do not let Tata Mode visually compete with the main recommended workout when a regular session is due.

4. **Training context**
   - Compact balance/readiness context only if it helps the user understand today's recommendation.
   - Detailed trends and explanations belong in Napredak.

5. **Optional daily completion**
   - If activity is completed, display the existing DailyCompletionCard as the primary summary.
   - Preserve benchmark comparison, same-day logs, metrics, notes, historical update actions, and midnight date handling.

### Danas states

- No readiness assessment yet.
- Readiness recorded / recommendation available.
- Workout not started.
- Workout in progress.
- Workout completed.
- Rest day.
- Benchmark day.
- Daily activity lock.
- No safe/eligible exercises or insufficient safe selection.
- Offline / sync attention (non-blocking unless existing logic requires otherwise).

### Acceptance

- User identifies the current state and primary next action without scrolling on a common mobile viewport, where feasible.
- Start/resume action is visually dominant.
- Tata Mode remains reachable in one action from Danas.
- No completed/locked state offers an invalid action.
- No business logic is reimplemented in presentation components.

## 4.2 Dnevnik

**Purpose:** inspect and maintain historical activity records, not analyze long-term performance or configure the app.

### Content

1. Calendar overview with month navigation and clear activity markers.
2. Selected date summary.
3. All logs for the selected date, preserving multiple sessions and canonical log identity.
4. Workout/rest-day/benchmark detail.
5. Exercise detail and pain history associated with the selected log.
6. Historical edit/review actions where currently permitted.
7. Clear empty state when no activity exists for the selected date.

### Rules

- Preserve all current calendar behavior, including Zagreb date semantics, historical date selection, future-date restrictions, rest-day logging, benchmark dates, and move-today-log-to-yesterday support.
- Multiple same-day logs must not be hidden behind one primary summary.
- Distinguish the primary daily log from additional logs without implying that additional sessions were lost.
- Do not put equipment settings, cloud backup, guide, or broad analytics in the diary.
- Weekly review and long-term statistics move to Napredak.
- Historical editing must preserve WorkoutLog identity/save guards and must not accidentally create a new workout.

### Acceptance

- Every existing log remains reachable by date.
- All same-day sessions remain visible.
- Selected date and month state survive navigation/back where appropriate.
- Historical editing retains existing integrity protections.

## 4.3 Napredak

**Purpose:** interpret trends, progression, benchmark performance, and training load.

### Proposed internal sections

1. **Pregled**
   - Key summary metrics.
   - Weekly review (current week vs previous period).
   - High-level progression signals.

2. **Benchmarki**
   - Benchmark history.
   - Comparable test values and quality context.
   - Benchmark 2.0 scaling/working targets.
   - Clear distinction between recorded result, target, and recommendation.

3. **Opterećenje**
   - 72-hour overload/joint-reaction monitor.
   - Relevant follow-up signals and pain/body-area context.
   - Training balance trends.

4. **Razvoj**
   - Existing progressive levels and development areas (cardio, calisthenics upper/lower, shadow boxing, animal flow, and other supported pillars).
   - Exercise progression and history where available.

### Rules

- Keep the existing calculation engines as source of truth.
- Do not calculate new metrics in UI components.
- Clearly label time windows, units, and comparison periods.
- Distinguish no data from zero performance.
- Avoid presenting a single score as a medical or injury-risk diagnosis.
- Pain and load warnings must be descriptive and grounded in recorded data.
- Do not expose unsupported precision or imply causality from correlation.

### Acceptance

- Every chart/card identifies its metric, time range, and unit.
- Benchmark values are not confused with live working targets.
- Missing data is represented honestly.
- Napredak does not contain backup or equipment configuration.

## 4.4 Nagrade

**Purpose:** make achievement, levels, XP balance, and redemption understandable in one place.

### Content hierarchy

1. Current level and XP balance.
2. Progress toward next level.
3. Badge collection and category filters.
4. Unlocked vs locked badge states and criteria where available.
5. XP store and reward redemption.
6. Redemption history/status if supported by current data; do not invent a history feature if no reliable record exists.

### Rules

- XP total, spent XP, available XP, level, and reward redemption continue to use existing XP engine/source of truth.
- Never imply that spent XP reduces earned XP.
- Locked badge criteria should be shown only when supported by the badge definition.
- Do not make reward redemption possible through a stale balance.
- The header XP shortcut may navigate to Nagrade or directly to the store subroute, but should not create a second independent reward experience.

### Acceptance

- User can see earned, spent, and available XP distinctly.
- User can access badges and store without searching other pages.
- Redemption errors and success states remain clear and protected against double submission.

## 4.5 Više

**Purpose:** house infrequent configuration, support, and account functions.

### Menu groups

**Postavke treninga**
- Equipment inventory.
- Default workout mode/preferences only if those settings already exist and are editable.

**Podaci i sinkronizacija**
- Cloud sync status and manual sync.
- Export backup.
- Import/restore backup.
- Local data migration where applicable.

**Pomoć**
- Dad guide.
- App information/help where currently supported.

**Račun i sigurnost**
- Current profile.
- Profile lock/unlock or account actions.
- Full sign-out.

### Rules

- Do not create new settings that have no existing state/logic.
- Equipment changes must continue to affect exercise availability and substitution logic.
- Backup/import must retain existing warnings, validation, and identity binding.
- Account and security actions require clear consequences and confirmation where appropriate.
- The guide should have one canonical destination. Remove duplicate entry points only after a clear replacement is available.

## 5. Workout execution – protected workflow

The execution workflow is the most sensitive area of the redesign. It should be improved incrementally and separately from the navigation shell.

### 5.1 Workout entry

- Start and Resume must open the correct current workout/session.
- Warm-up remains a distinct first step when required.
- The user must understand when main exercises become available.
- Mode/volume reductions and safety context remain visible.
- Exercise order must continue to follow the canonical resolver.

### 5.2 Exercise detail and tracking

Preserve the complete existing ExerciseModal capabilities:
- previous/current/next exercise navigation;
- exercise description and contextual guidance;
- rest controls, automatic rest, presets, and timer;
- benchmark result entry and calibration where applicable;
- per-set tracking, load, RIR, laterality, and legacy tracking paths;
- timed exercise stopwatch and WakeLock;
- progression/regression cues;
- optional feedback and per-exercise RPE;
- execution quality;
- structured pain location/intensity tracking, including explicit 0/10 confirmation;
- completed/skipped controls.

UX changes may reorganize sections, collapse secondary guidance, or improve spacing. They must not silently change defaults, omit fields, auto-select feedback, or change save timing.

### 5.3 Workout completion

Preserve:
- completed vs skipped vs unconfirmed exercise distinctions;
- session difficulty feedback;
- optional session RPE;
- pain and sore-area inputs;
- optional notes;
- canonical exercise status summary;
- explicit whole-session confirmation only under the existing conditions.

Do not turn completion into an unnecessary multi-screen wizard. Keep the final save action and its consequences unambiguous.

### 5.4 In-progress state and navigation

- Active workout state must have a single stable owner.
- Navigating to another top-level destination must not reset or duplicate the active session.
- Returning to the workout must restore the same exercise, set values, completed/skipped status, rest timer state as supported, and feedback state.
- The exact behavior of background timer progression must be tested before being changed.
- Browser refresh/recovery behavior must follow the existing persistence guarantees; do not claim unsaved in-memory state is recoverable unless implemented and tested.
- Do not permit a second active session to be created accidentally by repeated navigation or CTA clicks.

## 6. Modal, overlay, and contextual-panel rules

Classify UI surfaces by scope:

| Surface | Examples | Navigation behavior |
|---|---|---|
| Full page | Danas, Dnevnik, Napredak | Has route and page title |
| Subpage | Benchmark history, equipment | Has nested route |
| Modal workflow | Exercise, completion, readiness, benchmark | Contextual, dismiss/return behavior defined |
| Sheet/menu | Mobile Više menu | Temporary navigation surface |
| Inline panel | Daily status, calendar day detail | Remains within parent page |

Rules:
- Every modal has a clear title, close/cancel behavior, and focus management.
- Escape closes only dismissible dialogs and must not silently discard critical unsaved work.
- Unsaved changes require explicit warning only when data would actually be lost.
- Modal scroll must not scroll the page behind it.
- On mobile, full-screen modal presentation is acceptable for dense workflows.
- Modal footer controls must remain reachable above the keyboard and safe-area inset.
- Avoid stacking multiple modal layers. Where unavoidable, define a single clear return path and focus restoration.
- Opening a modal must not unexpectedly alter the underlying route or selected date.

## 7. Visual design and component system

### 7.1 Visual direction

Retain the existing dark visual identity as a starting point, but reduce unnecessary decoration and improve hierarchy:
- dark neutral app background;
- distinct surface levels for page, card, and overlay;
- restrained accent color for primary action;
- semantic status colors;
- consistent icon stroke/size;
- less reliance on gradients, glow, and nested borders;
- typography optimized for quick scanning during training.

This is a direction, not a mandate to keep every current color token. Final tokens must be documented and contrast-checked.

### 7.2 Component patterns

Create/reuse shared patterns for:
- page header;
- primary/secondary action;
- status banner;
- metric card;
- section heading;
- empty/loading/error state;
- navigation item;
- bottom sheet;
- modal shell;
- segmented subnavigation;
- chart/metric explanation;
- confirmation and destructive action.

Avoid building a new generic abstraction for every one-off card. Extract shared components only where repeated behavior and visual semantics are real.

### 7.3 Content density

- Danas: low-to-medium density; prioritize current action.
- Dnevnik: medium density; calendar and selected-day detail.
- Napredak: medium-to-high density, with progressive disclosure and subnavigation.
- Nagrade: medium density, badge collection and XP hierarchy.
- Više: low density, grouped settings list.
- Workout execution: high information density is acceptable, but fields must be grouped by task and remain usable on mobile.

## 8. Accessibility and interaction requirements

Minimum requirements:
- Semantic landmarks: header, nav, main, complementary where appropriate.
- Navigation landmark has an accessible name.
- Current destination exposes `aria-current="page"`.
- Icon-only controls have explicit accessible names.
- Buttons and links are semantically correct; no clickable generic divs.
- Full keyboard access and visible focus indicators.
- Focus moves into dialogs on open and returns to the invoking control on close.
- Focus is trapped in modal dialogs when appropriate.
- Status changes are announced appropriately without excessive live-region chatter.
- Color is never the only status indicator.
- Text contrast meets WCAG 2.2 AA targets.
- Touch targets at least 44 × 44 CSS px.
- Respect reduced-motion preference.
- Avoid motion that blocks or delays workout controls.
- Form fields have persistent labels, validation messages, and understandable error recovery.
- Charts have textual summaries or accessible data alternatives.
- Zoom/reflow must not hide critical controls.

## 9. Responsive behavior and test matrix

Validate at minimum:
- narrow mobile: 320–359 CSS px;
- standard mobile: 360–430 CSS px;
- large mobile: 431–599 CSS px;
- tablet: 600–899 CSS px;
- compact desktop: 900–1199 CSS px;
- wide desktop: 1200+ CSS px.

These are test bands, not final hard-coded breakpoints. Choose implementation breakpoints after checking actual component fit.

Test:
- navigation visibility and overflow;
- page content width and card grids;
- sticky header/footer collisions;
- bottom safe-area and keyboard behavior;
- calendar usability;
- charts and tables;
- exercise modal and completion modal;
- Tata Mode;
- timer;
- benchmark form;
- profile/auth screens.

## 10. Navigation and user-journey acceptance criteria

### Core journeys

1. **Daily workout:** open app → identify state → readiness if required → start/resume → warm-up → exercise tracking → completion → saved summary.
2. **Tata Mode:** Danas → launch → duration/category → review safe queue → execute/log → explicit feedback → save.
3. **Historical review:** Dnevnik → select date → inspect every same-day log → open exercise details → edit only where permitted.
4. **Progress analysis:** Napredak → weekly review → benchmark history → load monitor → inspect metric details.
5. **Rewards:** Nagrade → inspect badge/level/XP → open store → redeem → confirm updated balance.
6. **Equipment:** Više → equipment → toggle item → verify availability/substitution behavior in generated workouts.
7. **Backup:** Više → backup → export/import/sync → inspect success/error state and data integrity.
8. **Account:** Više → account/security → lock/unlock/sign-out with correct confirmation and route protection.

### Acceptance checklist

- [ ] The user can reach the daily workout from app launch in one primary destination.
- [ ] Start and Resume are mutually appropriate to the current workout state.
- [ ] Active workout state survives supported route changes.
- [ ] Dnevnik contains historical records, not configuration and analytics overload.
- [ ] Napredak contains trends and interpretation, not backup/configuration.
- [ ] Nagrade unifies badges, levels, XP, and redemption.
- [ ] Više contains configuration, help, and account actions.
- [ ] Mobile bottom navigation respects safe areas and never covers content.
- [ ] Desktop sidebar and mobile navigation expose the same destinations.
- [ ] Routes support direct entry, refresh, and browser back/forward.
- [ ] All existing features remain reachable.
- [ ] Existing workout, pain, benchmark, progression, and sync data semantics are unchanged.
- [ ] Accessible names, active state, focus, keyboard, and contrast are verified.
- [ ] Existing automated test suites pass.
- [ ] New navigation and journey tests pass.
- [ ] E2E automation is run to the extent supported by the environment.
- [ ] Remaining manual acceptance is explicitly left to the user and is not reported as completed by automation.

## 11. Technical implementation plan (after specification approval)

Implementation must be incremental and independently reviewable.

### UX-0 – Specification and architecture gate
- Finish component inventory and route/state dependency map.
- Confirm exact routes and navigation state ownership.
- Confirm final design tokens and responsive rules.
- Obtain product-owner approval.
- No UI code changes in this gate.

### UX-1 – Navigation foundation
- Add route/navigation layer using the lightest compatible solution.
- Add mobile bottom navigation and desktop sidebar.
- Add active route semantics, browser history, direct-entry behavior.
- Preserve auth/profile guards and active workout state.
- Add navigation tests.

### UX-2 – Global shell and header
- Simplify header actions.
- Introduce shared page layout, page title, and responsive content containers.
- Add design tokens and common interaction primitives.
- Verify modal layering and safe-area behavior.

### UX-3 – Danas
- Reorganize daily state, primary recommendation, Tata Mode, and completion summary.
- Preserve all training logic and save callbacks.
- Add core daily journey tests.

### UX-4 – Dnevnik
- Extract calendar/history into a dedicated destination.
- Preserve all date, same-day log, and historical editing semantics.
- Add calendar and log integrity navigation tests.

### UX-5 – Napredak
- Move weekly review, metrics, benchmark history, progression, and load monitoring into structured subviews.
- Preserve engine outputs and metric definitions.
- Add view-level and regression tests.

### UX-6 – Nagrade
- Unify badge, level, XP and store entry points.
- Preserve XP source of truth and redemption lock behavior.
- Add redemption and route tests.

### UX-7 – Više
- Move equipment, backup/sync, guide, migration, and account entry points into grouped destinations.
- Preserve equipment effects, backup validation, identity-bound behavior, and security.
- Add settings/backup navigation tests.

### UX-8 – Visual refinement and accessibility
- Normalize spacing, typography, colors, focus, motion, and responsive behavior.
- Audit keyboard and screen-reader semantics.
- Fix layout and accessibility regressions.

### UX-9 – Full regression and acceptance
- Run unit/integration suites, Firestore Rules tests, build/lint/typecheck, and available E2E flows.
- Perform route transition and in-progress workout tests.
- Produce a changed-files report, test report, known limitations, and manual acceptance checklist.
- Merge to main only after independent review and acceptance criteria are met.

Each implementation increment follows:
**audit → precise task specification → implementation → independent code review → automated tests → acceptance report.**

No phase is closed solely because the build or unit tests pass.

## 12. Risks and unresolved implementation decisions

These items must be resolved during UX-0 before coding:
1. Confirm actual router/dependency setup and whether a router already exists elsewhere in the app.
2. Determine how active workout state is currently owned and which components remount on tab changes.
3. Determine whether timers and WakeLock should continue while another route is active.
4. Decide whether readiness is a header status, a Danas card, or both (avoid duplicate entry points).
5. Confirm whether all ProgressionStats sections have standalone props/state boundaries suitable for extraction.
6. Determine exact breakpoint values through rendered testing.
7. Define offline and sync indicator behavior from actual sync state contracts.
8. Confirm all existing routes/entry points, including auth, profile lock, migration, and error states.

## 13. Change log

- 2026-12-22: Model C hybrid navigation explicitly approved by product owner.
- 2026-12-22: This document records the complete target UX/UI specification and phased implementation plan.
- 2026-12-22: No application UI implementation is included in this commit.


## 14. Specification cross-check against current implementation

A final targeted check against the current `main` source and package manifest adds these implementation constraints:

- The package manifest currently has no dedicated client-side routing dependency. Route implementation must therefore select and justify a compatible lightweight solution (or a deliberately small custom History API adapter) before UX-1; do not assume React Router is already installed.
- The current `activeTab` is local state in `App.tsx` with values `daily | badges | history`. The current `BottomNav` is a three-item navigation component. The five-destination model therefore requires a deliberate migration of navigation identifiers and active-tab ownership, not a superficial label replacement.
- `App.tsx` owns substantial workout state, including `todayState`, completed/skipped exercise IDs, reps, sets, replacements, feedback, and warm-up completion. This is a useful starting point for preserving the active workout, but route changes must be proven not to remount or reset the state owner.
- Existing `todayState` is loaded through the current date/profile persistence path. Do not infer that every transient UI state (for example, open modal, focused exercise, timer display, unsaved input) is persisted merely because workout state is persisted.
- The current `BottomNav` does not use its `unlockedBadgeCount` prop and has no explicit navigation label or `aria-current`. The redesigned navigation must decide whether to show a meaningful unread/unlocked count; if no clear user benefit exists, remove the unused prop rather than displaying a misleading badge.
- The current app uses React 19, Vite 8, and Tailwind 4. Any routing or layout implementation must be compatible with this stack and must not introduce a heavyweight dependency without a concrete requirement.

This cross-check does not authorize implementation. It narrows the technical choices to be resolved in UX-0.


## Product-owner approval and mandatory mobile constraint (2026-12-22)

The product owner approved the complete UX/UI specification and all planned UX phases, with follow-up adjustments allowed after using the redesigned app. Model C (mobile bottom navigation + desktop sidebar) remains the approved architecture.

Additional non-negotiable requirement: mobile must behave like a fixed native-app-style viewport. The page must not move horizontally. At supported phone widths, all primary content and controls must reflow within the viewport; only intentionally local content (if unavoidable) may scroll horizontally. Bottom navigation remains fixed and safe-area aware. Modals fit the visual viewport and scroll internally as needed. Browser zoom must remain accessible. Acceptance requires no document-level horizontal overflow, no clipped controls, and validation at 320, 360, 375, 390, and 430 CSS-pixel widths plus manual device checks.

## UX-0 technical findings

- The app currently has no routing dependency in `package.json`; navigation is a local `activeTab` state inside `TataFitDashboard`.
- `TataFitDashboard` owns the workout execution state and many related modal states. Route rendering must be introduced without unmounting this owner or resetting its state when changing destinations.
- `index.html` currently disables browser zoom using `maximum-scale=1.0, user-scalable=no`. This conflicts with accessibility and must be removed during the responsive shell work.
- `src/index.css` currently has no global viewport/overflow or safe-area layout rules.
- The current dashboard root uses `min-h-screen` and bottom padding, while the bottom nav uses `fixed` positioning and a non-standard `pb-safe` class. Confirm whether the class is actually generated and replace with explicit safe-area handling if not.
- Current page content uses a fixed `max-w-4xl` container and responsive padding, but no verified document-level overflow guard or mobile viewport acceptance tests were found in the reviewed entry/shell files.
- Do not globally hide horizontal overflow until the source of each overflow has been identified; that would mask clipped content.

UX-0 remains open until the route/state ownership strategy, workout/timer behavior on navigation, responsive shell structure, safe-area implementation, and test strategy are documented and reviewed.

### Additional UX-0 findings: shell width and execution state

- The current Header keeps the brand/readiness group and action group non-shrinking, while the app name and several actions have fixed/minimum widths. At 320–360 px, this is a credible horizontal-overflow risk and must be redesigned as a responsive action hierarchy rather than compressed indiscriminately.
- The current ExerciseModal and IntervalTimerModal are rendered at the dashboard root, outside the active tab content. Their timer state therefore has a viable path to survive destination changes as long as the dashboard owner remains mounted.
- ExerciseModal reconciles its running timers against wall-clock time and visibility changes. IntervalTimerModal also uses wall-clock targets and an interval loop while open. Navigation implementation must preserve these components and must not key/remount the dashboard by route.
- The daily workout card has a local midnight countdown interval. Switching away from Danas unmounts that card; this is display-only and should restart on return. The authoritative daily session state is held in the dashboard and persisted via todayState, including sessionStartedAt.
- The dashboard already runs its Zagreb-midnight date reconciliation independently of the active tab. This behavior must remain at the stable app-shell/dashboard owner level.
- The Header currently exposes cloud, guide, XP store, and profile lock actions simultaneously. This is inconsistent with the approved simplified header and is a likely source of mobile width pressure; secondary actions should move to the appropriate destinations in Više/Nagrade without losing access.
- BottomNav currently has three items and uses pb-safe; the approved navigation needs five destinations (four primary plus Više). The implementation must use a verified safe-area CSS rule, not assume a utility class exists.

UX-0 design decision: preserve TataFitDashboard as the persistent state owner and introduce route state beneath it. Prefer a small, explicit route adapter (or a router whose route elements do not remount the dashboard) over moving workout state into route components. Select the routing implementation only after confirming the repository lockfile and deployment fallback behavior. Browser history and direct-link fallback must be covered by tests.
