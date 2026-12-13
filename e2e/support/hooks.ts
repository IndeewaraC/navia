import { BeforeAll, AfterAll, Before, After, setDefaultTimeout } from '@cucumber/cucumber';
import { chromium, Browser, BrowserContext, Page } from '@playwright/test';

setDefaultTimeout(60 * 1000);

let browser: Browser;

declare module '@cucumber/cucumber' {
  interface World {
    context: BrowserContext;
    page: Page;
    liveOtp?: string;
  }
}

BeforeAll(async function () {
  browser = await chromium.launch({ headless: false });
});

Before(async function () {
  this.context = await browser.newContext();
  
  await this.context.tracing.start({ screenshots: true, snapshots: true, sources: true });
  
  this.page = await this.context.newPage();
});

After(async function ({ pickle, result }) {
  if (result?.status === 'FAILED') {
    const traceName = pickle.name.replace(/[^a-zA-Z0-9]/g, '_');
    await this.context.tracing.stop({ path: `traces/${traceName}-trace.zip` });
  } else {
    await this.context.tracing.stop();
  }

  await this.page?.close();
  await this.context?.close();
});

AfterAll(async function () {
  await browser?.close();
});
