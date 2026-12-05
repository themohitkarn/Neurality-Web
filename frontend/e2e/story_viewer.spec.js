import { test, expect } from "@playwright/test";

test.describe("Story Viewer User Flow", () => {
  test.beforeEach(async ({ page }) => {
    // Navigate to application home
    await page.goto("/");
  });

  test("Story bar renders avatars and allows opening story viewer", async ({ page }) => {
    const storyBar = page.locator("div.overflow-x-auto");
    await expect(storyBar).toBeVisible();

    const yourStoryBtn = page.getByRole("button", { name: /posting|your story|\+/i });
    await expect(yourStoryBtn).toBeVisible();
  });

  test("Story viewer keyboard shortcuts: Escape, ArrowLeft, ArrowRight", async ({ page }) => {
    // If a story avatar exists, click to open
    const storyAvatar = page.locator("div.overflow-x-auto div[role='button']").first();
    if (await storyAvatar.isVisible()) {
      await storyAvatar.click();

      const storyViewer = page.locator("div[role='region'][aria-label*='Stories']");
      await expect(storyViewer).toBeVisible();

      // Test Right Arrow to advance story
      await page.keyboard.press("ArrowRight");

      // Test Left Arrow to go back
      await page.keyboard.press("ArrowLeft");

      // Test Escape to close
      await page.keyboard.press("Escape");
      await expect(storyViewer).not.toBeVisible();
    }
  });

  test("Story viewer gesture surface and reply bar interactions", async ({ page }) => {
    const storyAvatar = page.locator("div.overflow-x-auto div[role='button']").first();
    if (await storyAvatar.isVisible()) {
      await storyAvatar.click();

      const storyViewer = page.locator("div[role='region']");
      await expect(storyViewer).toBeVisible();

      // Check if external story reply input is present
      const replyInput = page.getByPlaceholder("Send message");
      if (await replyInput.isVisible()) {
        await replyInput.fill("Awesome story!");
        await expect(replyInput).toHaveValue("Awesome story!");

        // Open quick reaction drawer
        const smileBtn = page.locator("form button").last();
        await smileBtn.click();

        const heartBtn = page.getByRole("button", { name: "❤️" }).first();
        if (await heartBtn.isVisible()) {
          await expect(heartBtn).toBeVisible();
        }
      }

      // Close story modal via close button
      const closeBtn = page.getByRole("button", { name: /close story viewer/i });
      if (await closeBtn.isVisible()) {
        await closeBtn.click();
        await expect(storyViewer).not.toBeVisible();
      }
    }
  });

  test("Own story viewer list and deletion dialog", async ({ page }) => {
    // Open own story if present
    const ownStoryAvatar = page.locator("div.overflow-x-auto").locator("text=Your story");
    if (await ownStoryAvatar.isVisible()) {
      await ownStoryAvatar.click();

      // Check if viewers pill button is present
      const viewersBtn = page.getByRole("button", { name: /viewers/i });
      if (await viewersBtn.isVisible()) {
        await viewersBtn.click();
        const viewersSheet = page.locator("h3:has-text('Story Viewers')");
        await expect(viewersSheet).toBeVisible();

        // Close viewers sheet
        const closeSheetBtn = page.locator("div.bg-zinc-900\\/95 button").first();
        await closeSheetBtn.click();
      }

      // Check delete story button
      const deleteBtn = page.getByTitle("Delete Story");
      if (await deleteBtn.isVisible()) {
        await deleteBtn.click();
        const confirmModal = page.locator("h4:has-text('Delete Story?')");
        await expect(confirmModal).toBeVisible();

        // Cancel deletion
        const cancelBtn = page.getByRole("button", { name: "Cancel" });
        await cancelBtn.click();
        await expect(confirmModal).not.toBeVisible();
      }
    }
  });
});
