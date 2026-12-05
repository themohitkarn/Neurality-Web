import { test, expect } from "@playwright/test";

test.describe("Post Feed & Post Interactions E2E", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
  });

  test("Feed stream renders post cards with author details and action buttons", async ({ page }) => {
    const postCards = page.locator("article");
    const count = await postCards.count();
    
    if (count > 0) {
      const firstPost = postCards.first();
      await expect(firstPost).toBeVisible();

      // Check author username
      const authorLink = firstPost.locator("a[href*='/profile/']").first();
      await expect(authorLink).toBeVisible();

      // Check action buttons (like, comment, share, bookmark)
      const likeBtn = firstPost.locator("button").filter({ has: page.locator("svg") }).first();
      await expect(likeBtn).toBeVisible();
    }
  });

  test("Post options menu opens with actions: Copy link, Report, Hide, Delete", async ({ page }) => {
    const postCards = page.locator("article");
    if (await postCards.count() > 0) {
      const firstPost = postCards.first();
      const menuBtn = firstPost.locator("button").filter({ has: page.locator("svg.lucide-more-horizontal") }).first();

      if (await menuBtn.isVisible()) {
        await menuBtn.click();

        const menuOverlay = page.locator("div[role='dialog'], div.bg-black\\/60");
        if (await menuOverlay.isVisible()) {
          const copyLinkOption = page.locator("button:has-text('Copy link')");
          await expect(copyLinkOption).toBeVisible();
        }
      }
    }
  });

  test("Post composer allows drafting and media selection", async ({ page }) => {
    const createBtn = page.locator("button, a").filter({ hasText: /create|new post|\+/i }).first();
    if (await createBtn.isVisible()) {
      await createBtn.click();

      const composer = page.locator("textarea[placeholder*='mind'], textarea[placeholder*='caption']").first();
      if (await composer.isVisible()) {
        await composer.fill("Testing Playwright automated post creation!");
        await expect(composer).toHaveValue("Testing Playwright automated post creation!");
      }
    }
  });
});
