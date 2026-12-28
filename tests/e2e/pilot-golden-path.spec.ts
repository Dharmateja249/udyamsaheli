import { expect, test, type Page } from "@playwright/test";

const CART_STORAGE_KEY = "udyamsaheli_cart_v1";

interface ClerkTokenResponse {
  token: string;
}

interface StoredCart {
  storefrontId: string;
  storefrontSlug: string;
  storefrontName: string;
  items: Array<{ productId: string; title: string; quantity: number }>;
}

interface E2EAuthConfig {
  mode: "clerk_ticket" | "clerk_otp";
  clerkSecretKey?: string;
  customerClerkId?: string;
  sellerClerkId?: string;
  customerPhone?: string;
  sellerPhone?: string;
  testOtp?: string;
}

function resolveE2EAuthConfig(): E2EAuthConfig | null {
  const clerkSecretKey = process.env.CLERK_SECRET_KEY?.trim();
  const customerClerkId = process.env.E2E_CUSTOMER_CLERK_ID?.trim();
  const sellerClerkId = process.env.E2E_SELLER_CLERK_ID?.trim();

  if (clerkSecretKey?.startsWith("sk_test_") && customerClerkId && sellerClerkId && customerClerkId !== sellerClerkId) {
    return {
      mode: "clerk_ticket",
      clerkSecretKey,
      customerClerkId,
      sellerClerkId,
    };
  }

  const customerPhone = process.env.E2E_CUSTOMER_PHONE?.trim();
  const sellerPhone = process.env.E2E_SELLER_PHONE?.trim();
  const testOtp = process.env.E2E_CLERK_TEST_OTP?.trim();

  if (customerPhone && sellerPhone && testOtp) {
    return {
      mode: "clerk_otp",
      customerPhone,
      sellerPhone,
      testOtp,
    };
  }

  return null;
}

async function createClerkTestingToken(secretKey: string): Promise<string> {
  const res = await fetch("https://api.clerk.com/v1/testing_tokens", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${secretKey}`,
      "Content-Type": "application/json",
    },
  });
  if (!res.ok) {
    throw new Error(`Failed to mint Clerk testing token (${res.status})`);
  }
  const data = (await res.json()) as ClerkTokenResponse;
  return data.token;
}

async function createClerkSignInTicket(
  secretKey: string,
  userId: string
): Promise<string> {
  const res = await fetch("https://api.clerk.com/v1/sign_in_tokens", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${secretKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      user_id: userId,
      expires_in_seconds: 600,
    }),
  });
  if (!res.ok) {
    throw new Error(`Failed to mint Clerk sign-in ticket (${res.status})`);
  }
  const data = (await res.json()) as ClerkTokenResponse;
  return data.token;
}

async function signInWithClerk(
  page: Page,
  authConfig: E2EAuthConfig,
  role: "customer" | "seller",
  redirectPath: string
): Promise<void> {
  if (authConfig.mode === "clerk_ticket") {
    const secretKey = authConfig.clerkSecretKey!;
    const userId =
      role === "customer"
        ? authConfig.customerClerkId!
        : authConfig.sellerClerkId!;
    const testingToken = await createClerkTestingToken(secretKey);
    const ticket = await createClerkSignInTicket(secretKey, userId);

    const encodedRedirect = encodeURIComponent(redirectPath);
    await page.goto(
      `/sign-in?redirect_url=${encodedRedirect}&__clerk_testing_token=${encodeURIComponent(testingToken)}#/?__clerk_ticket=${encodeURIComponent(ticket)}`
    );
    await page.waitForURL(
      (url) =>
        url.pathname === redirectPath ||
        !url.pathname.startsWith("/sign-in"),
      { timeout: 30_000 }
    );
    if (new URL(page.url()).pathname !== redirectPath) {
      await page.goto(redirectPath);
    }
    return;
  }

  const phone =
    role === "customer"
      ? authConfig.customerPhone!
      : authConfig.sellerPhone!;
  const otp = authConfig.testOtp!;

  await page.goto(
    `/sign-in?redirect_url=${encodeURIComponent(redirectPath)}`
  );
  const identifierInput = page
    .locator('input[name="identifier"], input[type="tel"]')
    .first();
  await expect(identifierInput).toBeVisible({ timeout: 20_000 });
  await identifierInput.fill(phone);
  await page.getByRole("button", { name: /^continue$/i }).click();

  const otpInput = page
    .locator('input[autocomplete="one-time-code"], input[name="code"]')
    .first();
  await expect(otpInput).toBeVisible({ timeout: 20_000 });
  await otpInput.fill(otp);

  await page.waitForURL((url) => !url.pathname.startsWith("/sign-in"), {
    timeout: 30_000,
  });
  if (new URL(page.url()).pathname !== redirectPath) {
    await page.goto(redirectPath);
  }
}

async function readOrdersCompletedCount(page: Page): Promise<number> {
  const badge = page.getByText(/^\d+\s+Orders Completed$/).first();
  if ((await badge.count()) === 0) {
    return 0;
  }
  const text = (await badge.innerText()).trim();
  const match = /^(\d+)\s+Orders Completed$/.exec(text);
  return match ? Number(match[1]) : 0;
}

async function readStoredCart(page: Page): Promise<StoredCart | null> {
  return page.evaluate((storageKey) => {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as StoredCart;
    } catch {
      return null;
    }
  }, CART_STORAGE_KEY);
}

test.describe("UdyamSaheli Phase 2 Pilot Golden Path", () => {
  test.setTimeout(180_000);

  test("storefront cart survives /sign-in redirect, PENDING hides private details, seller Accept/Ready/Complete reveals & increments Orders Completed", async ({
    browser,
  }) => {
    const storeSlug = process.env.E2E_STORE_SLUG?.trim();
    const authConfig = resolveE2EAuthConfig();

    test.skip(
      process.env.E2E_ALLOW_TEST_ORDERS !== "true" || !storeSlug || !authConfig,
      "Requires an isolated test store, test identities and E2E_ALLOW_TEST_ORDERS=true."
    );

    expect(process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY).toMatch(/^pk_test_/);
    expect(process.env.E2E_PRODUCT_TITLE).toBeTruthy();
    expect(process.env.E2E_EXPECTED_ADDRESS).toBeTruthy();
    expect(process.env.E2E_EXPECTED_UPI_ID).toBeTruthy();
    if (authConfig?.mode === "clerk_ticket") {
      expect(process.env.CLERK_SECRET_KEY).toMatch(/^sk_test_/);
    }
    const base = new URL(process.env.PLAYWRIGHT_BASE_URL || "http://localhost:3000");
    if (!["localhost", "127.0.0.1"].includes(base.hostname)) {
      expect(base.protocol).toBe("https:");
      expect(base.origin).toBe(process.env.E2E_STAGING_ORIGIN);
    }
    const activeStoreSlug = storeSlug!;
    const activeAuth = authConfig!;
    const productTitle = process.env.E2E_PRODUCT_TITLE?.trim();
    const expectedAddress = process.env.E2E_EXPECTED_ADDRESS?.trim();
    const expectedUpiId = process.env.E2E_EXPECTED_UPI_ID?.trim();

    const customerContext = await browser.newContext({ baseURL: base.origin });
    const sellerContext = await browser.newContext({ baseURL: base.origin });

    try {
      const customerPage = await customerContext.newPage();
      const sellerPage = await sellerContext.newPage();

      // 1. Visit public HOME_BASED storefront and record baseline Orders Completed count
      await customerPage.goto(`/store/${activeStoreSlug}`);
      await expect(customerPage.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(
        customerPage.getByText(
          "Home-based seller • Exact pickup address is shared once your order is accepted."
        )
      ).toBeVisible();

      const initialCompletedCount = await readOrdersCompletedCount(customerPage);

      // 2. Add item to cart and verify localStorage key udyamsaheli_cart_v1
      const targetArticle = productTitle
        ? customerPage
            .locator("article")
            .filter({ hasText: productTitle })
            .first()
        : customerPage
            .locator("article")
            .filter({
              has: customerPage.getByRole("button", { name: "Add to Cart" }),
            })
            .first();

      await expect(targetArticle).toBeVisible();
      await targetArticle.getByRole("button", { name: "Add to Cart" }).click();

      const viewCartButton = customerPage.getByRole("button", {
        name: "View Cart & Checkout",
      });
      await expect(viewCartButton).toBeVisible();

      const cartBeforeAuth = await readStoredCart(customerPage);
      expect(cartBeforeAuth).not.toBeNull();
      expect(cartBeforeAuth?.storefrontSlug).toBe(activeStoreSlug);
      expect(cartBeforeAuth?.items.length).toBeGreaterThanOrEqual(1);

      // 3. Sign in before entering pickup details -> /sign-in redirect preserves cart
      await viewCartButton.click();
      await expect(
        customerPage.getByRole("heading", { name: "Your Pickup Cart" })
      ).toBeVisible();
      const pickupNumber = "+919876543210";
      const pickupField = customerPage.locator("#cart-pickup-phone");
      await expect(pickupField).toHaveCount(0);
      await customerPage.getByRole("link", { name: "Sign in to continue checkout" }).click();
      await customerPage.waitForURL(/\/sign-in/, { timeout: 20_000 });
      const cartOnSignIn = await readStoredCart(customerPage);
      expect(cartOnSignIn).not.toBeNull();
      expect(cartOnSignIn?.storefrontSlug).toBe(activeStoreSlug);
      expect(cartOnSignIn?.items).toEqual(cartBeforeAuth?.items);

      // 4. Customer signs in & returns to storefront with restored cart
      await signInWithClerk(
        customerPage,
        activeAuth,
        "customer",
        `/store/${activeStoreSlug}`
      );
      await expect(viewCartButton).toBeVisible({ timeout: 20_000 });

      // 5. Complete checkout and verify PENDING order hides private address, UPI, and WhatsApp
      await viewCartButton.click();
      await expect(pickupField).toBeVisible();
      const buyer = await customerPage.request.get("/api/v1/me");
      expect(buyer.status()).toBe(200);
      expect((await buyer.json()).user.loginPhone).toBeNull();
      await pickupField.fill("12345");
      await customerPage.getByRole("button", { name: /Place Pickup Order/ }).click();
      await expect(customerPage.getByText(/Enter a 10-digit mobile number/)).toBeVisible();
      await pickupField.fill("98765 43210");
      await customerPage.locator("#cart-pickup-time").fill("Tomorrow 5 PM");
      await customerPage
        .locator("#cart-order-notes")
        .fill("Pilot E2E golden path");
      await expect(
        customerPage.getByText("By ordering, you agree to share this pickup number with the seller.")
      ).toBeVisible();
      await customerPage
        .getByRole("button", { name: /Place Pickup Order/ })
        .click();

      await customerPage.waitForURL(/\/orders\/[^/]+$/, { timeout: 25_000 });
      const orderUrl = new URL(customerPage.url());
      const orderId = orderUrl.pathname.split("/").pop() ?? "";
      expect(orderId.length).toBeGreaterThan(0);

      const accountAfter = await customerPage.request.get("/api/v1/me");
      expect((await accountAfter.json()).user.loginPhone).toBeNull();
      const storedAttempt = await customerPage.evaluate(() => JSON.stringify(sessionStorage));
      expect(storedAttempt).not.toContain(pickupNumber);
      const orderHeading = customerPage.getByRole("heading", {
        name: /Order #\d{4}/,
      });
      await expect(orderHeading).toBeVisible({ timeout: 20_000 });
      const headingText = await orderHeading.innerText();
      const orderNumberMatch = /Order (#\d{4})/.exec(headingText);
      expect(orderNumberMatch).not.toBeNull();
      const formattedOrderNumber = orderNumberMatch![1];

      await expect(customerPage.getByText("PENDING").first()).toBeVisible();
      await expect(
        customerPage.getByText(
          "Home-based seller • Exact pickup address and landmark unlock once the seller accepts your order."
        )
      ).toBeVisible();
      await expect(customerPage.getByText("Full Pickup Address")).toHaveCount(0);
      await expect(
        customerPage.locator('a[href^="https://wa.me/"]:not([href^="https://wa.me/?"])')
      ).toHaveCount(0);
      await expect(
        customerPage.locator('a[href^="upi://pay?"]')
      ).toHaveCount(0);
      await expect(
        customerPage.locator('img[alt^="UPI Payment QR Code"]')
      ).toHaveCount(0);
      await expect(
        customerPage.getByText("Pay Upfront directly to Seller UPI")
      ).toHaveCount(0);

      if (expectedAddress) {
        await expect(customerPage.locator("body")).not.toContainText(
          expectedAddress
        );
      }
      if (expectedUpiId) {
        await expect(customerPage.locator("body")).not.toContainText(
          expectedUpiId
        );
      }

      // 6. Seller signs in, views /seller/orders, opens order, and accepts it
      await signInWithClerk(
        sellerPage,
        activeAuth,
        "seller",
        "/seller/orders"
      );
      await expect(
        sellerPage.getByRole("heading", { name: "Shop Orders" })
      ).toBeVisible({ timeout: 20_000 });

      const orderCard = sellerPage
        .locator("article, div")
        .filter({ hasText: formattedOrderNumber })
        .first();
      await expect(orderCard).toBeVisible({ timeout: 20_000 });
      await sellerPage
        .locator(`a[href="/seller/orders/${orderId}"]`)
        .first()
        .click();

      await sellerPage.waitForURL(
        new RegExp(`/seller/orders/${orderId}$`),
        { timeout: 20_000 }
      );
      await expect(
        sellerPage.getByRole("link", { name: "Message customer on WhatsApp" })
      ).toHaveAttribute("href", /^https:\/\/wa\.me\/919876543210\?/);
      await expect(sellerPage.getByText(pickupNumber, { exact: false }).first()).toBeVisible();

      await sellerPage.getByRole("button", { name: "Accept Order" }).click();
      await expect(sellerPage.getByRole("button", { name: "Mark Paid", exact: true }))
        .toBeVisible({ timeout: 20_000 });
      await expect(sellerPage.getByRole("button", { name: "Mark Ready for Pickup" }))
        .toHaveCount(0);

      // 7. Customer refreshes order page -> address, UPI QR/deep link, and WhatsApp link are revealed
      await customerPage.reload();
      await expect(customerPage.getByText("ACCEPTED").first()).toBeVisible({
        timeout: 20_000,
      });
      await expect(customerPage.getByText("Full Pickup Address")).toBeVisible();
      if (expectedAddress) {
        await expect(customerPage.locator("body")).toContainText(
          expectedAddress
        );
      }

      const sellerWhatsappLink = customerPage.getByRole("link", {
        name: "Chat with Seller on WhatsApp",
      });
      await expect(sellerWhatsappLink).toBeVisible();
      await expect(sellerWhatsappLink).toHaveAttribute(
        "href",
        /^https:\/\/wa\.me\/91\d{10}/
      );

      await expect(
        customerPage.getByText("Pay Upfront directly to Seller UPI")
      ).toBeVisible();
      if (expectedUpiId) {
        await expect(customerPage.locator("body")).toContainText(expectedUpiId);
      }
      const qrImage = customerPage.locator('img[alt^="UPI Payment QR Code"]');
      await expect(qrImage).toBeVisible();
      await expect(qrImage).toHaveAttribute(
        "src",
        /^data:image\/png;base64,/
      );
      await expect(
        customerPage.locator('a[href^="upi://pay?"]')
      ).toBeVisible();

      // The fixture uses simulated payment only. No UPI transfer is initiated.
      sellerPage.once("dialog", (dialog) => dialog.accept());
      await sellerPage.getByRole("button", { name: "Mark Paid", exact: true }).click();
      await expect(sellerPage.getByRole("button", { name: "Mark Paid", exact: true })).toHaveCount(0);
      await expect(sellerPage.getByRole("button", { name: "Mark Ready for Pickup" }))
        .toBeVisible({ timeout: 20_000 });
      await customerPage.reload();
      await expect(customerPage.locator('a[href^="upi://pay?"]')).toHaveCount(0);

      // 8. Seller marks Ready -> marks Completed
      await sellerPage
        .getByRole("button", { name: "Mark Ready for Pickup" })
        .click();
      const markCompletedButton = sellerPage.getByRole("button", {
        name: "Mark Completed",
      });
      await expect(markCompletedButton).toBeVisible({ timeout: 20_000 });
      await markCompletedButton.click();
      await expect(
        sellerPage.getByText("Order marked as completed!")
      ).toBeVisible({ timeout: 20_000 });

      // 9. Customer sees COMPLETED order and updated Orders Completed badge on storefront
      await customerPage.reload();
      await expect(customerPage.getByText("COMPLETED").first()).toBeVisible({
        timeout: 20_000,
      });

      await customerPage.goto(`/store/${activeStoreSlug}`, {
        waitUntil: "networkidle",
      });
      await expect(
        customerPage.getByText(
          `${initialCompletedCount + 1} Orders Completed`
        )
      ).toBeVisible({ timeout: 20_000 });
    } finally {
      await customerContext.close();
      await sellerContext.close();
    }
  });
});
