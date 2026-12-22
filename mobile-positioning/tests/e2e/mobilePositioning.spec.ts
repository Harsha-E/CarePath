import { expect, test } from "@playwright/test";

test("CarePath mobile positioning end-to-end UI flow (simulated mock data)", async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));

  // 1. Initial screen & capabilities/permissions.
  await page.goto("/");
  await expect(page.getByText("CarePath Mobile Positioning")).toBeVisible();
  await expect(page.getByText("Phase 1 — Sensor Initialization")).toBeVisible();
  await expect(page.getByText("Permission Status")).toBeVisible();
  await expect(page.getByText("Browser Capabilities")).toBeVisible();

  // 2. Live screen: blank manual-start defaults & exact warning banner.
  await page.getByRole("button", { name: "Live" }).click();
  await expect(page.getByText("MANUAL START — NOT QR VERIFIED")).toBeVisible();
  await expect(
    page.getByText("PDR DIAGNOSTIC COORDINATE PLANE — NOT A HOSPITAL MAP")
  ).toBeVisible();
  await expect(page.getByPlaceholder("e.g. fac_...")).toHaveValue("");

  // Load explicit demo fixture values and manually initialize.
  await page.getByRole("button", { name: "Load Demo Values" }).click();
  await expect(page.getByPlaceholder("e.g. fac_...")).toHaveValue("fac_citygen_01");
  await page.getByRole("button", { name: "Initialize Manual Start" }).click();
  await expect(page.getByText("manual_pin", { exact: true })).toBeVisible();

  // 3. QR screen: mock fixture scan qra_001 -> cross-floor qra_003.
  await page.getByRole("button", { name: "QR" }).click();
  await expect(
    page.getByText(/SIMULATED MOCK QR SCAN — MOCK FIXTURE DATA/i)
  ).toBeVisible();
  await page.getByRole("button", { name: /qra_001 \(MB-G-ENT\)/i }).click();
  await expect(page.getByText("accepted", { exact: true })).toBeVisible();
  await expect(page.getByText(/MB-G-ENT \(qra_001\)/)).toBeVisible();

  await page.getByRole("button", { name: /qra_003 \(MB-L1-ELEVA\)/i }).click();
  await expect(page.getByText(/flr_main_00 → 1 \(flr_main_01\)/).first()).toBeVisible();

  // Confirm Live tab reflects QR anchor reference & cleared 1-point trajectory.
  await page.getByRole("button", { name: "Live" }).click();
  await expect(page.getByText(/QR ANCHOR REFERENCE \(qra_003\)/)).toBeVisible();
  await expect(page.getByText(/In-memory ring buffer: 1 \/ 60 points/)).toBeVisible();

  // 4. Diagnostics screen: Compass Health, Magnetic Field Validation, Step & Sensor cards.
  await page.getByRole("button", { name: "Diagnostics" }).click();
  await expect(page.getByText("Heading Estimator (Phase 3)")).toBeVisible();
  await expect(page.getByText("Compass Health")).toBeVisible();
  await expect(page.getByText("Magnetic Field Validation")).toBeVisible();
  await expect(page.getByText("Step Detection & Stride (Phase 2)")).toBeVisible();
  await expect(page.getByText("Accelerometer")).toBeVisible();
  await expect(page.getByText("Gyroscope (Rotation Rate)")).toBeVisible();

  expect(pageErrors).toEqual([]);
});
