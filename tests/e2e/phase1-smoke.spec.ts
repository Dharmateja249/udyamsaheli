import { expect, test } from "@playwright/test";

test("public pages render on mobile and keep protected endpoints closed", async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  for (const path of ["/", "/privacy", "/terms"]) {
    const response = await page.goto(path, { waitUntil: "domcontentloaded" });
    expect(response?.status()).toBe(200);
    expect(new URL(page.url()).pathname).toBe(path);
    await expect(page.getByRole("main")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  const me = await request.get("/api/v1/me", { maxRedirects: 0 });
  expect([301, 302, 303, 307, 308, 401, 403, 404]).toContain(me.status());
  if (me.status() < 400) {
    const login = new URL(me.headers().location, me.url());
    expect(login.pathname).toMatch(/^\/sign-in(?:\/|$)/);
  }
  const sweep = await request.post("/api/v1/internal/sweep");
  expect(sweep.status()).toBe(401);
});

test("customers can discover shops without signing in and switch to seller login", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Explore local shops" })).toBeVisible();
  await expect(page.getByRole("link", { name: "My orders", exact: true })).toHaveAttribute("href", "/orders");
  const term = "fixture-" + crypto.randomUUID();
  await page.getByRole("searchbox").fill(term);
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByRole("heading", { name: "No shops found" })).toBeVisible();
  await page.getByRole("link", { name: "Show all shops" }).click();
  await expect(page.getByRole("searchbox")).toHaveValue("");
  await page.getByRole("link", { name: "Sign in", exact: true }).click();
  const customer = page.getByRole("link", { name: "Customer", exact: true });
  const seller = page.getByRole("link", { name: "Seller", exact: true });
  await expect(customer).toHaveAttribute("aria-current", "page");
  await seller.click();
  await expect(seller).toHaveAttribute("aria-current", "page");
  await expect(page.locator('a[href*="/sign-up"]').first()).toHaveAttribute("href", /role=seller/);
  await customer.click();
  await expect(customer).toHaveAttribute("aria-current", "page");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("both Clerk pages allow verification without allowing other sites to embed the app", async ({ page }) => {
  for (const path of ["/sign-in", "/sign-up"]) {
    const response = await page.goto(path, { waitUntil: "domcontentloaded" });
    expect(response?.status()).toBe(200);
    const policy = response!.headers()["content-security-policy"];
    expect(policy).toBeTruthy();
    const directives = new Map(policy.split(";").map((entry) => {
      const [name, ...sources] = entry.trim().split(/\s+/);
      return [name, sources] as const;
    }));
    const protection = "https://*.protect.clerk.com";
    const challenges = "https://challenges.cloudflare.com";
    expect(directives.get("script-src")).toEqual(expect.arrayContaining([protection, challenges]));
    expect(directives.get("connect-src")).toContain(`${protection}:*`);
    expect(directives.get("frame-src")).toEqual(expect.arrayContaining([challenges, protection]));
    expect(directives.get("worker-src")).toEqual(expect.arrayContaining(["'self'", "blob:"]));
    expect(directives.get("frame-ancestors")).toEqual(["'none'"]);
  }
});

test("signed-out checkout asks for login before pickup details", async ({ page }) => {
  const slug = process.env.E2E_STORE_SLUG;
  test.skip(!slug, "Requires a shop with an available product");
  const path = "/store/" + encodeURIComponent(slug ?? "");
  await page.goto(path, { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Add to Cart", exact: true }).first().click();
  const login = page.getByRole("link", { name: "Sign in to continue checkout" });
  if (!await page.getByRole("heading", { name: "Your Pickup Cart" }).isVisible()) {
    await page.getByRole("button", { name: "View Cart & Checkout" }).click();
  }
  await expect(login).toBeVisible({ timeout: 15000 });
  await expect(page.locator("#cart-pickup-phone")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Place Pickup Order/ })).toHaveCount(0);
  await login.click();
  await expect(page).toHaveURL(/\/sign-in\?/);
  expect(new URL(page.url()).searchParams.get("redirect_url")).toBe(path + "#checkout");
});

test("staging database health", async ({ request, baseURL }) => {
  test.skip(!process.env.E2E_STAGING_ORIGIN, "Requires explicitly configured staging origin");
  expect(new URL(baseURL!).origin).toBe(process.env.E2E_STAGING_ORIGIN);
  const result = await request.get("/api/v1/health", { maxRedirects: 0 });
  expect(result.status()).toBe(200);
  expect(await result.json()).toMatchObject({ ok: true, db: "ok" });
});
