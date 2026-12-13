import { test, expect, type Page } from '@playwright/test';

async function stubChallenge(page: Page) {
  await page.route('https://challenges.cloudflare.com/**', route => {
    const callback = new URL(route.request().url()).searchParams.get('onload');
    return route.fulfill({ contentType: 'application/javascript', body: `
      window.turnstile = {
        render(container, options) {
          const target = typeof container === 'string' ? document.querySelector(container) : container;
          const button = document.createElement('button');
          button.type = 'button';
          button.textContent = 'Complete security check';
          button.onclick = () => options.callback('browser-test-token');
          target.append(button);
          return 'fixture-widget';
        },
        remove() {}, reset() {}, isExpired() { return false; }, getResponse() { return 'browser-test-token'; }
      };
      window[${JSON.stringify(callback)}]?.();
    ` });
  });
}

test('a different website cannot frame the production login page', async ({ page, request }) => {
  const response = await request.get('/login');
  expect(response.headers()['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(response.headers()['x-frame-options']).toBe('DENY');
  await page.route('http://127.0.0.1:3108/', route => route.fulfill({
    contentType: 'text/html', body: '<iframe src="http://127.0.0.1:3107/login"></iframe>',
  }));
  await page.goto('http://127.0.0.1:3108/', { waitUntil: 'networkidle' });
  const framedHeading = page.frameLocator('iframe').getByRole('heading', { name: 'Navia', exact: true });
  await expect(framedHeading).not.toBeVisible();

  await stubChallenge(page);
  await page.route('http://127.0.0.1:3107/login', async route => {
    const response = await route.fetch();
    const headers = response.headers();
    delete headers['content-security-policy'];
    delete headers['x-frame-options'];
    await route.fulfill({ response, headers });
  });
  await page.reload({ waitUntil: 'networkidle' });
  await expect(framedHeading).toBeVisible();
});

for (const [path, button] of [['/login', 'Request Secure Code'], ['/signup', 'Register Account']]) {
  test(`${path} requires a challenge and passes the token with its OTP request`, async ({ page }) => {
    await stubChallenge(page);
    let submitted: Record<string, unknown> | undefined;
    await page.route('**/api/auth/login', route => {
      submitted = route.request().postDataJSON();
      return route.fulfill({ status: 200, json: { message: 'Sent' } });
    });
    await page.goto(path);
    await page.getByLabel('Email Address').fill('fixture@example.com');
    await expect(page.getByRole('button', { name: button, exact: true })).toBeDisabled();
    await page.getByRole('button', { name: 'Complete security check', exact: true }).click();
    await page.getByRole('button', { name: button, exact: true }).click();
    await expect(page).toHaveURL(/\/verify-otp\?email=fixture%40example.com/);
    expect(submitted).toEqual({ email: 'fixture@example.com', captchaToken: 'browser-test-token' });
  });
}

test('resending requires a fresh challenge and displays provider throttling', async ({ page }) => {
  await page.clock.install();
  await stubChallenge(page);
  let submitted: Record<string, unknown> | undefined;
  await page.route('**/api/auth/login', route => {
    submitted = route.request().postDataJSON();
    return route.fulfill({ status: 429, headers: { 'Retry-After': '90' }, json: { error: 'Too many requests. Please try again later.' } });
  });
  await page.goto('/verify-otp?email=fixture%40example.com');
  await expect(page.getByRole('button', { name: /Resend code in/ })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Resend code in 0:59', exact: true })).toBeVisible();
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 100));
  for (let remaining = 58; remaining >= 0; remaining--) {
    await page.clock.runFor(1000);
    if (remaining > 0) {
      await expect(page.getByRole('button', { name: `Resend code in 0:${String(remaining).padStart(2, '0')}`, exact: true })).toBeVisible();
    } else {
      await expect(page.getByRole('button', { name: 'Resend secure code', exact: true })).toBeDisabled();
    }
  }
  await page.getByRole('button', { name: 'Complete security check', exact: true }).click();
  await page.getByRole('button', { name: 'Resend secure code', exact: true }).click();
  await expect(page.getByText('Too many requests. Please try again later.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Resend code in 1:30' })).toBeDisabled();
  expect(submitted).toEqual({ email: 'fixture@example.com', captchaToken: 'browser-test-token' });
});
