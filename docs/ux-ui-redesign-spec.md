# TataFit – UX/UI Redesign Specification (Phase 6)

**Decision:** Hybrid Navigation (Model C) approved by the product owner on 2026-12-22.  
**Repository:** `JosipLevar/tatafit12`  
**Target branch:** `main`  
**Baseline:** `main` at `8529b07b5062ea89daf711f9a7902817e527e2da`  
**Status:** Approved by the product owner on 2026-12-22; UX-0 and UX-1 are complete. UX-2 shell/navigation is in implementation; later screen phases remain open.  
**Source discovery audit:** `docs/ux-navigation-audit.md`

---

## 1. Product and UX objectives

TataFit is a personal adaptive training system, not a generic workout tracker. Its UX must expose the next useful action while keeping the underlying training, safety, progression, logging, benchmark, and synchronization systems intact.

### 1.1 Primary objectives

1. **Action first:** the user can understand today's state and start or resume the recommended activity immediately.
2. **Low friction:** minimize navigation and unnecessary confirmation steps in frequent journeys.
3. **Explainability:** the user can understand why a session is recommended, what readiness means, and how recorded activity affects progression.
4. **Trustworthy records:** historical data, exercise-level tracking, pain events, benchmark values, and sync state remain accurate and inspectable.
5. **Responsive consistency:** the same information architecture and feature set on mobile, tablet, and desktop. Mobile must behave like a fixed app viewport, not a horizontally movable web page.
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


---

## 14. Mandatory mobile viewport and native-app-like behavior

This is a non-negotiable acceptance requirement explicitly added by the product owner.

### 14.1 Viewport behavior
- The application must fit the device's available viewport width. The document/root shell must not scroll horizontally at supported mobile widths.
- Do not solve overflow by shrinking text or controls below readable/touch-accessible sizes. Reflow content, use responsive grids, allow labels to wrap, and constrain child elements with `min-width: 0` where appropriate.
- Main navigation and app shell remain visually fixed/stable. The bottom navigation is fixed to the viewport and accounts for device safe-area insets.
- Vertical scrolling belongs to the main content region/page. The shell itself must not drift sideways.
- Avoid nested competing scroll containers. Any intentional horizontal scroller (for example, a dense data visualization) must be local, obvious, keyboard/touch accessible, and must not cause page-level horizontal movement.
- Modals and sheets must fit within the visual viewport, including mobile browser chrome and safe areas; their content may scroll vertically without moving the page behind them.
- Use responsive sizing for cards, charts, forms, tables, dialogs, and navigation. Long text, identifiers, and unbroken labels must wrap or truncate safely.
- Do not rely on `overflow-x: hidden` as the sole fix: identify and correct the overflowing component so controls and content are not silently clipped.
- Do not disable browser zoom as a substitute for responsive layout. Preserve user zoom accessibility; review the current viewport declaration that sets `maximum-scale=1.0, user-scalable=no` and remove that restriction as part of the responsive shell work.

### 14.2 Required viewport verification
At minimum, verify:
- 320 × 640
- 360 × 800
- 375 × 812
- 390 × 844
- 430 × 932
- landscape mobile where supported

Also verify tablet and desktop bands listed in section 9.

### 14.3 Acceptance criteria
- No page-level horizontal scrollbar at any required mobile viewport.
- No visible content, CTA, input, modal action, or navigation item is clipped off-screen.
- Bottom navigation stays anchored and does not cover the last content/control.
- Safe-area insets are respected on notched devices.
- User can zoom using browser accessibility controls.
- Active workout state and timers remain intact when navigating between destinations or resizing/orienting the device.
- Automated viewport tests and manual device/browser checks are both required; passing unit tests alone does not satisfy this requirement.

## 15. UX-0 technical decisions (2026-12-22)

### 15.1 Routing strategy
- Do not add a routing dependency for this phase unless implementation exposes a concrete requirement that the native History API adapter cannot satisfy.
- Implement a small typed route adapter using the browser History API and React subscription/state primitives. It must support the approved route table, push/replace navigation, popstate, direct URL parsing, and invalid-route fallback.
- Keep the authenticated TataFitDashboard mounted as the persistent state owner. Route changes update only the destination content. Do not key the dashboard by pathname and do not move workout execution state into route-level pages.
- Authentication/profile selection remains above the dashboard route layer. Protected routes are not rendered until the existing profile gate is satisfied.
- Existing Express development and production handlers both provide SPA index fallback for non-API paths, so direct route loading is supported by the current server structure. Preserve the explicit /api 404 behavior.

### 15.2 Workout execution and timer ownership
- Header, navigation, destination content, and global modals remain children of the persistent dashboard shell.
- ExerciseModal, IntervalTimerModal, completion/readiness and other global modals must not be unmounted merely because the active destination changes.
- Exercise and interval timers continue using their existing wall-clock reconciliation behavior. Do not rewrite timer logic as part of navigation.
- Workout state remains owned by TataFitDashboard and existing storage/logging utilities. A route transition must not clear, recreate, or reset todayState, sessionStartedAt, exercise sets/reps/feedback, replacements, completed/skipped IDs, or warm-up state.
- If a route transition occurs while an exercise modal is open, preserve its open state and selected exercise. Returning to Danas must restore the in-progress workout view.

### 15.3 Responsive shell implementation rules
- Use CSS environment safe-area insets explicitly for the fixed bottom navigation and app content spacing.
- Replace the existing pb-safe utility assumption with a verified CSS implementation.
- Remove maximum-scale and user-scalable restrictions from the viewport meta tag.
- Introduce a documented root sizing/overflow strategy using min-width: 0 and responsive reflow. Do not apply a blanket overflow-x clipping rule until overflowing descendants have been corrected.
- The header must collapse secondary actions into an accessible overflow control at narrow widths; never squeeze the brand, readiness, XP, sync, guide, and profile actions into one unbreakable row.
- Use min-height: 100dvh with a safe fallback where appropriate, and ensure the main content area reserves the actual bottom-navigation height plus safe-area inset.

### 15.4 Server/deep-link verification
- The current Express development middleware and production catch-all both return the SPA index for non-API paths. Preserve this behavior and verify direct loads for nested routes after the route adapter is introduced.
- Unknown /api routes must continue returning JSON 404 responses and must never fall through to the SPA shell.

### 15.5 UX-0 exit gate
UX-0 may close only after the route map and state ownership are implemented in a technical design, route/deep-link test cases are defined, safe-area and responsive viewport rules are specified, and the phase-by-phase implementation plan is ready. This is not permission to change workout business logic.