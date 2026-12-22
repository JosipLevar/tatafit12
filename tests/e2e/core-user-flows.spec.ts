import { test, expect, type Page } from '@playwright/test';

const TEST_PIN = '4826';
const TEST_BOOTSTRAP = 'tatafit-playwright-bootstrap-only';

async function signInWithDevelopmentPin(page: Page, initialSetup = false) {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'TataFit' })).toBeVisible();

  const pinAccess = page.getByRole('button', { name: 'Razvojni lokalni PIN pristup' });
  const passwordInputs = page.locator('input[type="password"]');
  await expect.poll(async () =>
    (await passwordInputs.count()) > 0 || await pinAccess.isVisible()
  ).toBe(true);

  if (await passwordInputs.count() === 0) {
    await pinAccess.click();
  }

  await expect.poll(async () => passwordInputs.count()).toBeGreaterThan(0);
  const passwordCount = await passwordInputs.count();
  expect([1, 3]).toContain(passwordCount);
  if (passwordCount === 3) {
    await passwordInputs.nth(0).fill(TEST_PIN);
    await passwordInputs.nth(1).fill(TEST_PIN);
    await passwordInputs.nth(2).fill(TEST_BOOTSTRAP);
    await page.getByRole('button', { name: 'Postavi PIN & Uđi' }).click();
  } else {
    await passwordInputs.first().fill(TEST_PIN);
    await page.getByRole('button', { name: 'Otključaj PIN-om' }).click();
  }

  await expect(page.getByRole('navigation')).toBeVisible({ timeout: 20_000 });
}

test('development login, readiness, navigation, rest-day logging and re-authentication', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', error => pageErrors.push(error.message));

  // 1. Create an isolated development PIN session using the CI-only bootstrap secret.
  await signInWithDevelopmentPin(page, true);

  // 2. First-run readiness modal must appear and save the selected red-zone assessment.
  await expect(page.getByRole('region', { name: 'Stanje dana' })).toBeVisible();
  const readinessHeading = page.getByRole('heading', { name: 'Procjena Spremnosti' });
  const readinessDialog = page.getByRole('dialog', { name: 'Procjena Spremnosti' });
  await expect(readinessDialog).toBeVisible({ timeout: 15_000 });
  await page.keyboard.press('Shift+Tab');
  await expect.poll(() =>
    readinessDialog.evaluate(dialog => dialog.contains(document.activeElement))
  ).toBe(true);
  await expect(readinessHeading).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: /7\.5h\+/ }).click();
  await page.getByRole('button', { name: 'Dobro i fokusirano' }).click();
  await page.getByRole('button', { name: 'Jača bol / flare' }).click();
  await page.getByRole('button', { name: 'Mišići odmorni' }).click();
  await expect(page.getByText('Crvena zona')).toBeVisible();
  await page.getByRole('button', { name: 'Spremi procjenu' }).click();
  await expect(readinessHeading).toBeHidden();

  // 3. Five-destination navigation and Rewards store route must work with browser history.
  await page.getByRole('button', { name: 'Nagrade', exact: true }).click();
  await expect(page).toHaveURL(/\/rewards$/);
  await expect(page.getByText('Sustav Nagrada & Bedževi')).toBeVisible();
  await page.getByTestId('rewards-section-store').click();
  await expect.poll(() => page.url()).toContain('/rewards/store');
  const xpStoreDialog = page.getByRole('dialog', { name: 'Tata Trgovina Nagrada' });
  await expect(xpStoreDialog).toBeVisible();
  await page.goBack();
  await expect.poll(() => page.url()).toContain('/rewards');
  await expect(xpStoreDialog).toBeHidden();
  await page.goForward();
  await expect.poll(() => page.url()).toContain('/rewards/store');
  await expect(xpStoreDialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect.poll(() => page.url()).toContain('/rewards');
  await expect(page.getByTestId('rewards-section-store')).toBeFocused();
  await page.getByRole('button', { name: 'Dnevnik', exact: true }).click();
  await expect(page).toHaveURL(/\/diary$/);
  await expect(page.getByText('Dnevnik Treninga & Status Boli Leđa', { exact: false }).first()).toBeVisible();
  const firstAvailableCalendarDay = page.locator('button[data-testid^="calendar-day-"]:not([disabled])').first();
  const selectedDayTestId = await firstAvailableCalendarDay.getAttribute('data-testid');
  if (!selectedDayTestId) throw new Error('Calendar day test id missing');
  const selectedDateKey = selectedDayTestId.replace('calendar-day-', '');
  await firstAvailableCalendarDay.click();
  await expect.poll(() => page.url()).toContain('/diary/' + selectedDateKey);
  await page.getByRole('button', { name: 'Napredak', exact: true }).click();
  await expect.poll(() => page.url()).toContain('/progress');
  await expect(page.getByText('Odrađeni treninzi', { exact: true })).toBeVisible();
  await page.goBack();
  await expect.poll(() => page.url()).toContain('/diary/' + selectedDateKey);
  await page.goForward();
  await expect.poll(() => page.url()).toContain('/progress');
  await page.getByTestId('progress-section-weekly').click();
  await expect.poll(() => page.url()).toContain('/progress/weekly');
  await expect(page.getByText('Tjedni pregled', { exact: false }).first()).toBeVisible();
  await page.getByTestId('progress-section-benchmarks').click();
  await expect.poll(() => page.url()).toContain('/progress/benchmarks');
  await expect(page.getByText('Mjesečni Benchmark & Skaliranje Treninga', { exact: false }).first()).toBeVisible();
  await page.getByTestId('progress-section-load').click();
  await expect.poll(() => page.url()).toContain('/progress/load');
  await expect(page.getByText('72h Nadzor Opterećenja & Zglobova', { exact: false }).first()).toBeVisible();
  await page.goBack();
  await expect.poll(() => page.url()).toContain('/progress/benchmarks');
  await page.goForward();
  await expect.poll(() => page.url()).toContain('/progress/load');
  await page.getByRole('button', { name: 'Više', exact: true }).click();
  await expect.poll(() => page.url()).toContain('/more');
  await expect(page.getByTestId('more-section-overview')).toBeVisible();
  await page.getByTestId('more-section-equipment').click();
  await expect.poll(() => page.url()).toContain('/more/equipment');
  await expect(page.getByText('Moja Oprema kod Kuće', { exact: false }).first()).toBeVisible();
  await page.getByTestId('more-section-backup').click();
  await expect.poll(() => page.url()).toContain('/more/backup');
  await expect(page.getByText('Trajna Pohrana & Sigurnosna Kopija', { exact: false }).first()).toBeVisible();
  await page.getByTestId('more-section-guide').click();
  await expect.poll(() => page.url()).toContain('/more/guide');
  await expect(page.getByText('Vodič za Tate & Spondiloartritis', { exact: false }).first()).toBeVisible();
  await page.getByTestId('more-section-account').click();
  await expect.poll(() => page.url()).toContain('/more/account');
  await expect(page.getByText('Profil i sigurnost', { exact: true })).toBeVisible();
  await page.goBack();
  await expect.poll(() => page.url()).toContain('/more/guide');
  await page.goForward();
  await expect.poll(() => page.url()).toContain('/more/account');
  await page.getByTestId('more-section-overview').click();
  await expect.poll(() => page.url()).toContain('/more');
  await page.getByRole('button', { name: 'Danas', exact: true }).click();
  await expect(page).toHaveURL(/\/today$/);

  // 4. Complete the warm-up transition when the generated workout includes a warm-up.
  await expect(page.getByRole('button', { name: /Otvori zagrijavanje|Započni trening|Nastavi trening|Završi & Spremi Trening/ }).first()).toBeVisible();
  const skipWarmup = page.getByRole('button', { name: 'Preskoči zagrijavanje i prikaži vježbe' });
  if (await skipWarmup.isVisible().catch(() => false)) {
    await page.getByTestId('start-resume-workout-btn').click();
    await expect(skipWarmup).toBeVisible();
    await skipWarmup.click();
  }

  // 5. Log a rest day and verify the dedicated daily completion state.
  await page.getByRole('button', { name: 'Pametan Odmor (čuva niz)' }).click();
  const restDayCard = page.getByTestId('daily-rest-day-card');
  await expect(restDayCard).toBeVisible();
  await expect(restDayCard).toContainText('Danas je odabran dan odmora.');

  // 6. Reload must require PIN again (the session token is memory-only), while local activity remains.
  await page.reload();
  await expect(page.getByRole('heading', { name: 'TataFit' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Otključaj PIN-om' })).toBeVisible();
  await signInWithDevelopmentPin(page, false);
  await expect(page.getByTestId('daily-rest-day-card')).toBeVisible();

  // 7. Move the rest-day log to yesterday; today's training slot must become available again.
  await page.getByRole('button', { name: /Prebaci na/ }).click();
  await expect(page.getByTestId('daily-rest-day-card')).toBeHidden();

  // 8. Complete a real workout through the completion modal, explicitly confirming the session.
  const skipWarmupAfterMove = page.getByRole('button', { name: 'Preskoči zagrijavanje i prikaži vježbe' });
  if (await skipWarmupAfterMove.isVisible().catch(() => false)) {
    await skipWarmupAfterMove.click();
  }
  await page.getByRole('button', { name: 'Završi & Spremi Trening' }).click();
  await expect(page.getByRole('dialog', { name: /Trening Odrađen/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: /Trening Odrađen/ })).toBeVisible();
  await page.getByTestId('confirm-whole-session-checkbox').check();
  await page.getByTestId('session-rpe-6').click();
  await page.getByRole('button', { name: 'Taman', exact: true }).click();
  await page.getByRole('button', { name: '1', exact: true }).last().click();
  await page.getByRole('button', { name: 'Spremi Trening & Preuzmi XP' }).click();
  await expect(page.getByTestId('daily-completion-card')).toBeVisible();
  await expect(page.getByTestId('daily-completion-card')).toContainText('Današnja aktivnost je završena');

  // 9. History must render after the completed activity has been persisted.
  await page.getByRole('button', { name: 'Dnevnik' }).click();
  await expect(page.getByText('Dnevnik Treninga & Status Boli Leđa', { exact: false }).first()).toBeVisible();

  expect(pageErrors).toEqual([]);
});


test('responsive navigation and screens stay within mobile and desktop viewports', async ({ page }) => {
  await signInWithDevelopmentPin(page, true);

  const readinessHeading = page.getByRole('heading', { name: 'Procjena Spremnosti' });
  if (await readinessHeading.isVisible().catch(() => false)) {
    await page.getByRole('button', { name: /7\.5h\+/ }).click();
    await page.getByRole('button', { name: 'Dobro i fokusirano' }).click();
    await page.getByRole('button', { name: 'Jača bol / flare' }).click();
    await page.getByRole('button', { name: 'Mišići odmorni' }).click();
    await page.getByRole('button', { name: 'Spremi procjenu' }).click();
    await expect(readinessHeading).toBeHidden();
  }

  const checkNoHorizontalOverflow = async (width: number) => {
    const overflow = await page.evaluate(() => {
      const viewportWidth = document.documentElement.clientWidth;
      return Array.from(document.body.querySelectorAll<HTMLElement>('*'))
        .filter(element => {
          const style = window.getComputedStyle(element);
          if (style.display === 'none' || style.visibility === 'hidden') return false;

          // Horizontal scrolling controls (e.g. badge category chips) may intentionally
          // contain off-screen children; only flag overflow escaping their scroll container.
          let parent = element.parentElement;
          while (parent && parent !== document.body) {
            const parentStyle = window.getComputedStyle(parent);
            if (
              (parentStyle.overflowX === 'auto' || parentStyle.overflowX === 'scroll') &&
              parent.scrollWidth > parent.clientWidth
            ) {
              return false;
            }
            parent = parent.parentElement;
          }

          const rect = element.getBoundingClientRect();
          return rect.width > 0 && (rect.left < -1 || rect.right > viewportWidth + 1);
        })
        .slice(0, 12)
        .map(element => ({
          tag: element.tagName.toLowerCase(),
          className: String(element.className).slice(0, 100),
          left: Math.round(element.getBoundingClientRect().left),
          right: Math.round(element.getBoundingClientRect().right),
          width: Math.round(element.getBoundingClientRect().width),
        }));
    });
    expect(overflow, `Horizontal overflow at viewport width ${width}px`).toEqual([]);
  };

  for (const width of [320, 360, 375, 390, 430]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(page.locator('nav.fixed[aria-label="Glavna navigacija"]')).toBeVisible();

    for (const destination of ['Danas', 'Dnevnik', 'Napredak', 'Nagrade', 'Više']) {
      await page.getByRole('button', { name: destination, exact: true }).click();
      await checkNoHorizontalOverflow(width);
    }
  }

  for (const width of [600, 768, 899]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(page.locator('nav.fixed[aria-label="Glavna navigacija"]')).toBeVisible();
    await expect(page.locator('aside nav[aria-label="Glavna navigacija"]')).toBeHidden();
    await checkNoHorizontalOverflow(width);
  }

  for (const width of [1024, 1280, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(page.locator('aside nav[aria-label="Glavna navigacija"]')).toBeVisible();
    await expect(page.locator('nav.fixed[aria-label="Glavna navigacija"]')).toBeHidden();
    await checkNoHorizontalOverflow(width);
  }
});
