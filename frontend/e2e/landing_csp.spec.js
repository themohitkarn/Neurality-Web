import { test, expect } from "@playwright/test";

test("landing page loads self-hosted fonts without CSP violations", async ({ page }) => {
  const securityErrors = [];
  const externalFontRequests = [];

  page.on("console", (message) => {
    if (message.type() === "error" && /content security policy|blocked-by-csp|camera is not defined/i.test(message.text())) {
      securityErrors.push(message.text());
    }
  });
  page.on("pageerror", (error) => {
    if (/camera is not defined/i.test(error.message)) securityErrors.push(error.message);
  });
  page.on("request", (request) => {
    if (/fonts\.googleapis\.com|fonts\.gstatic\.com/i.test(request.url())) externalFontRequests.push(request.url());
  });
  page.on("requestfailed", (request) => {
    if (/blocked_by_csp/i.test(request.failure()?.errorText || "")) securityErrors.push(request.url());
  });

  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: "Make room for the things that connect us." })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.fonts.check("16px Inter"))).toBe(true);
  expect(externalFontRequests).toEqual([]);
  expect(securityErrors).toEqual([]);
});
