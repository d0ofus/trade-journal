import { expect, test, type Locator, type Page } from "@playwright/test";
import { defaultPreferences } from "../../src/lib/workstation/types";
import { showTakeaways } from "./review-helpers";
import { readFile } from "node:fs/promises";

const preferenceKey = "execution-lab:workstation:preferences:demo:v1";
async function open(page: Page, count = 3) {
  const errors: string[] = [], requests: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/api/**", route => { requests.push(route.request().url()); return route.abort(); });
  await page.addInitScript(({ preferences, count, key }) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ ...preferences, panels: ["5m", "1h", "1d", "1wk"].slice(0, count).map((interval, i) => ({ id: `chart-${i + 1}`, interval, session: i % 2 ? "extended" : "regular" })) }));
  }, { preferences: defaultPreferences(), count, key: preferenceKey });
  await page.goto("/preview/trades?groupKey=demo-nvda");
  await expect(page.locator(".ws-chart")).toHaveCount(count);
  for (const chart of await page.locator(".ws-chart").all()) await expect(chart).toHaveAttribute("data-visible-from", /\d+/);
  return { errors, requests };
}
async function settings(page: Page) {
  await page.getByRole("button", { name: "Chart settings", exact: true }).click();
  return page.getByRole("dialog", { name: "Chart settings", exact: true });
}
async function colorPixels(chart: Locator, color: number[]) {
  return chart.locator(".ws-chart-canvas canvas").evaluateAll((canvases, rgb) => canvases.reduce((sum, element) => {
    const canvas = element as HTMLCanvasElement;
    const pixels = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data;
    for (let i = 0; i < pixels.length; i += 4) if (Math.abs(pixels[i] - rgb[0]) < 3 && Math.abs(pixels[i + 1] - rgb[1]) < 3 && Math.abs(pixels[i + 2] - rgb[2]) < 3 && pixels[i + 3] > 200) sum++;
    return sum;
  }, 0), color);
}

test("four explicit SMA fields validate, persist, render all colours and keep attribution in Help", async ({ page }, info) => {
  const { errors, requests } = await open(page, 1);
  const dialog = await settings(page);
  for (let i = 1; i <= 4; i++) await expect(dialog.getByLabel(`Moving average ${i} period`, { exact: true })).toHaveValue(i === 1 ? "20" : i === 2 ? "50" : "");
  await dialog.getByLabel("Moving average 3 period").fill("20");
  await dialog.getByLabel("Moving average 3 period").press("Tab");
  await expect(dialog.getByRole("alert")).toContainText("different period");
  await dialog.getByLabel("Moving average 3 period").fill("501");
  await dialog.getByLabel("Moving average 3 period").press("Tab");
  await expect(dialog.getByRole("alert")).toContainText("1 to 500");
  for (const [slot, value] of [[1, "5"], [2, "10"], [3, "20"], [4, "50"]] as const) {
    await dialog.getByLabel(`Moving average ${slot} period`).fill(value);
    await dialog.getByLabel(`Moving average ${slot} period`).press("Tab");
  }
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Close dialog" }).click();
  await expect(page.locator(".ws-indicator-legend")).toHaveText("SMA 5SMA 10SMA 20SMA 50");
  const chart = page.locator(".ws-chart");
  for (const color of [[196, 163, 108], [138, 138, 200], [96, 159, 206], [186, 121, 151]]) await expect.poll(() => colorPixels(chart, color)).toBeGreaterThan(0);
  const visibleDates = [await chart.getAttribute("data-visible-from"), await chart.getAttribute("data-visible-to")];
  await page.reload();
  await expect(page.locator(".ws-indicator-legend")).toHaveText("SMA 5SMA 10SMA 20SMA 50");
  for (const color of [[196, 163, 108], [138, 138, 200], [96, 159, 206], [186, 121, 151]]) await expect.poll(() => colorPixels(chart, color)).toBeGreaterThan(0);
  expect([await chart.getAttribute("data-visible-from"), await chart.getAttribute("data-visible-to")]).toEqual(visibleDates);
  await chart.getByRole("button", { name: "Export chart-1", exact: true }).click();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Active chart PNG", exact: true }).click();
  await (await download).saveAs(info.outputPath("four-moving-averages.png"));
  const encoded = (await readFile(info.outputPath("four-moving-averages.png"))).toString("base64");
  const capturedColors = await page.evaluate(async data => {
    const image = new Image(); image.src = `data:image/png;base64,${data}`; await image.decode();
    const canvas = document.createElement("canvas"); canvas.width = image.width; canvas.height = image.height;
    const context = canvas.getContext("2d")!; context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    return [[196, 163, 108], [138, 138, 200], [96, 159, 206], [186, 121, 151]].map(rgb => {
      let count = 0;
      for (let i = 0; i < pixels.length; i += 4) if (pixels[i] === rgb[0] && pixels[i + 1] === rgb[1] && pixels[i + 2] === rgb[2]) count++;
      return count;
    });
  }, encoded);
  expect(capturedColors.every(count => count > 0)).toBe(true);
  await page.getByRole("dialog").getByRole("button", { name: "Close dialog" }).click();
  await expect(page.getByRole("link", { name: "TradingView", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Focus chart-1", exact: true }).click();
  await expect(page.locator(".ws-fullscreen-credit")).toHaveCount(0);
  await page.keyboard.press("Escape");
  // Fullscreen can retain the journal; Escape closes that nested surface first.
  if (await page.locator(".ws-fullscreen-journal").count() === 0) await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Help & shortcuts", exact: true }).click();
  await expect(page.getByRole("dialog").getByRole("link", { name: "TradingView Lightweight Charts", exact: true })).toHaveAttribute("href", "https://www.tradingview.com/");
  await page.getByRole("dialog").getByRole("button", { name: "Close dialog" }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await settings(page);
  await expect(dialog.getByLabel("Moving average 4 period")).toBeVisible();
  await dialog.getByLabel("Moving average 4 period").scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: info.outputPath("four-moving-average-settings-mobile.png"), fullPage: true });
  expect(errors).toEqual([]); expect(requests).toEqual([]);
});

for (const count of [1, 2, 3, 4]) test(`${count} charts retain independent sessions and explicitly apply to all`, async ({ page }) => {
  const { errors, requests } = await open(page, count);
  for (let i = 0; i < count; i++) await expect(page.getByLabel(`Chart session chart-${i + 1}`, { exact: true })).toHaveValue(i % 2 ? "extended" : "regular");
  await page.getByLabel("Chart session chart-1", { exact: true }).selectOption("auto");
  if (count > 1) await expect(page.getByLabel("Chart session chart-2", { exact: true })).toHaveValue("extended");
  await expect.poll(() => page.evaluate(() => localStorage.getItem("execution-lab:workstation:demo:v1:view:demo-nvda"))).toContain('"session":"auto"');
  await page.reload();
  await expect(page.getByLabel("Chart session chart-1", { exact: true })).toHaveValue("auto");
  if (count > 1) await expect(page.getByLabel("Chart session chart-2", { exact: true })).toHaveValue("extended");
  await page.getByLabel("Chart session chart-1", { exact: true }).selectOption("regular");
  await page.getByRole("button", { name: "Apply active chart’s session to all charts", exact: true }).click();
  for (let i = 0; i < count; i++) await expect(page.getByLabel(`Chart session chart-${i + 1}`, { exact: true })).toHaveValue("regular");
  expect(errors).toEqual([]); expect(requests).toEqual([]);
});

// The first canvas on the price axis contains the tick labels, without the hover crosshair.
const priceAxis = (chart: Locator) => chart.locator(".ws-chart-canvas tr:first-child td:last-child canvas").first();
const axisImage = (chart: Locator) => priceAxis(chart).evaluate(node => (node as HTMLCanvasElement).toDataURL());
const timeWindow = (chart: Locator) => chart.evaluate(node => [node.dataset.visibleFrom, node.dataset.visibleTo, node.dataset.visibleBars]);

async function stretchPriceScale(page: Page, chart: Locator) {
  const axis = priceAxis(chart);
  await expect(axis).toBeVisible();
  const original = await axisImage(chart);
  const box = (await axis.boundingBox())!;
  await page.mouse.move(box.x + 20, box.y + box.height * .55);
  await page.mouse.down();
  await page.mouse.move(box.x + 20, box.y + box.height * .23, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => (await axisImage(chart)) !== original).toBe(true);
  return original;
}

test("Alt+R restores only the focused price scale without fitting the trade or moving replay", async ({ page }) => {
  const { errors, requests } = await open(page, 2);
  const first = page.locator('[data-chart-id="chart-1"]'), second = page.locator('[data-chart-id="chart-2"]');
  await stretchPriceScale(page, second);
  const secondScale = await axisImage(second);
  const initial = await timeWindow(first);
  await first.locator(".ws-plot").hover();
  await page.mouse.wheel(0, -240);
  await expect.poll(() => timeWindow(first)).not.toEqual(initial);
  const zoomed = await timeWindow(first);
  const original = await stretchPriceScale(page, first);
  const stretched = await axisImage(first);
  const plot = (await first.locator(".ws-plot").boundingBox())!;
  await page.mouse.move(plot.x + 90, plot.y + 100);
  await page.mouse.down();
  await page.mouse.move(plot.x + 90, plot.y + 175, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => (await axisImage(first)) !== stretched).toBe(true);
  await expect(first).toBeFocused();
  await page.keyboard.press("Alt+r");
  await expect.poll(async () => (await axisImage(first)) === original).toBe(true);
  expect(await timeWindow(first)).toEqual(zoomed);
  expect(await axisImage(second) === secondScale).toBe(true);

  await page.getByRole("button", { name: "Replay trade", exact: true }).click();
  const replay = page.getByLabel("Replay time", { exact: true });
  const cursor = await replay.inputValue();
  await first.focus(); await page.keyboard.press("f");
  await expect(first).toHaveClass(/ws-chart-fullscreen/);
  await expect(first.locator(".ws-chart-state")).toHaveCount(0);
  await priceAxis(first).waitFor();
  const fullscreen = await stretchPriceScale(page, first);
  const replayWindow = await timeWindow(first);
  await page.keyboard.press("Alt+r");
  await expect.poll(async () => (await axisImage(first)) === fullscreen).toBe(true);
  expect(await timeWindow(first)).toEqual(replayWindow);
  await expect(first).toHaveClass(/ws-chart-fullscreen/);
  expect(await replay.inputValue()).toBe(cursor);
  expect(errors).toEqual([]); expect(requests).toEqual([]);
});

test("Reset price scale accepts independent key and mouse bindings and respects editing and disabled shortcuts", async ({ page }) => {
  const { errors } = await open(page, 1);
  const chart = page.locator(".ws-chart");
  const editor = page.getByRole("dialog", { name: "Keyboard shortcuts", exact: true });
  const key = editor.getByRole("button", { name: "Set shortcut for Reset price scale", exact: true });
  const mouse = editor.getByRole("button", { name: "Set mouse shortcut for Reset price scale", exact: true });
  const close = () => editor.getByRole("button", { name: "Close dialog" }).click();
  await chart.focus(); await page.keyboard.press("?");
  await expect(key).toContainText("Alt + R");
  await key.click(); await key.press("Alt+y");
  await mouse.click(); await mouse.click({ button: "middle" });
  await close();
  await page.reload();
  await expect(chart).toHaveAttribute("data-visible-from", /\d+/);
  await chart.focus(); await page.keyboard.press("?");
  await expect(key).toContainText("Alt + Y");
  await expect(mouse).toContainText("Middle Click");
  await close();
  await showTakeaways(page);
  const original = await stretchPriceScale(page, chart);
  await page.keyboard.press("Alt+r");
  await page.getByRole("textbox", { name: "Takeaways", exact: true }).press("Alt+y");
  expect(await axisImage(chart) !== original).toBe(true);
  await chart.focus(); await page.keyboard.press("Alt+y");
  await expect.poll(async () => (await axisImage(chart)) === original).toBe(true);
  await stretchPriceScale(page, chart);
  await chart.locator(".ws-plot").click({ button: "middle" });
  await expect.poll(async () => (await axisImage(chart)) === original).toBe(true);
  await page.keyboard.press("?");
  await editor.getByLabel("Enable keyboard shortcuts", { exact: true }).uncheck();
  await close();
  await stretchPriceScale(page, chart);
  await page.keyboard.press("Alt+y");
  await chart.locator(".ws-plot").click({ button: "middle" });
  expect(await axisImage(chart) !== original).toBe(true);
  expect(errors).toEqual([]);
});

test("chart actions use focused shortcuts, preserve Before entry guards, and ignore typing", async ({ page }) => {
  const { errors } = await open(page);
  const chart = page.locator('[data-chart-id="chart-2"]'), first = page.locator('[data-chart-id="chart-1"]');
  await chart.focus(); await page.keyboard.press("Shift+B");
  await expect(chart.getByRole("button", { name: "Before entry chart-2", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(first.getByRole("button", { name: "Before entry chart-1", exact: true })).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("Shift+T");
  await expect(chart.getByRole("button", { name: "Before entry chart-2", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Shift+B"); await page.keyboard.press("Shift+E");
  await expect(chart.getByLabel("Chart session chart-2", { exact: true })).toHaveValue("regular");
  await chart.getByLabel("Chart session chart-2", { exact: true }).selectOption("auto");
  const session = await chart.getAttribute("data-session");
  await chart.focus(); await page.keyboard.press("Shift+E");
  await expect(chart.getByLabel("Chart session chart-2", { exact: true })).toHaveValue(session === "regular" ? "extended" : "regular");
  await showTakeaways(page);
  const note = page.getByRole("textbox", { name: "Takeaways", exact: true });
  await note.fill(""); await note.press("Shift+B"); await note.press("Shift+E"); await note.press("Shift+T");
  await expect(note).toHaveText("BET");
  await expect(chart.getByRole("button", { name: "Before entry chart-2", exact: true })).toHaveAttribute("aria-pressed", "false");
  const dialog = await settings(page);
  await dialog.getByRole("button", { name: /Keyboard shortcuts/ }).click();
  const shortcuts = page.getByRole("dialog", { name: "Keyboard shortcuts", exact: true });
  for (const [label, key] of [["Before Trade", "B"], ["Fit Trade", "T"], ["Toggle trading hours", "E"]]) await expect(shortcuts.getByRole("button", { name: `Set shortcut for ${label}`, exact: true })).toContainText(`Shift + ${key}`);
  const binding = shortcuts.getByRole("button", { name: "Set shortcut for Before Trade", exact: true });
  await binding.click(); await binding.press("Shift+Y");
  await shortcuts.getByRole("button", { name: "Close dialog" }).click();
  await expect(chart.getByRole("button", { name: "Before entry chart-2", exact: true })).toHaveAttribute("title", /Shift \+ Y/);
  await chart.focus(); await page.keyboard.press("Shift+Y");
  await expect(chart.getByRole("button", { name: "Before entry chart-2", exact: true })).toHaveAttribute("aria-pressed", "true");
  expect(errors).toEqual([]);
});

test("volume SMA and grid settings render, persist, and export in both themes", async ({ page }, info) => {
  const { errors, requests } = await open(page, 1);
  const chart = page.locator(".ws-chart");
  await expect.poll(() => colorPixels(chart, [212, 180, 119])).toBeGreaterThan(5);
  const gridPixels = await colorPixels(chart, [27, 34, 48]);
  const dialog = await settings(page);
  await dialog.getByLabel("Volume average", { exact: true }).uncheck();
  await dialog.getByLabel("Horizontal gridlines", { exact: true }).uncheck();
  await dialog.getByLabel("Vertical gridlines", { exact: true }).uncheck();
  await dialog.getByRole("button", { name: "Close dialog" }).click();
  await expect.poll(() => colorPixels(chart, [212, 180, 119])).toBe(0);
  // Antialiased text/candles can share a few grid-coloured pixels.
  await expect.poll(() => colorPixels(chart, [27, 34, 48])).toBeLessThan(gridPixels / 10);
  await settings(page);
  await dialog.getByLabel("Horizontal gridlines", { exact: true }).check();
  await dialog.getByRole("button", { name: "Close dialog" }).click();
  await expect.poll(() => colorPixels(chart, [27, 34, 48])).toBeGreaterThan(50);
  await settings(page);
  await dialog.getByLabel("Horizontal gridlines", { exact: true }).uncheck();
  await dialog.getByLabel("Volume average", { exact: true }).check();
  await dialog.getByLabel("Volume average period (bars)", { exact: true }).fill("5");
  await dialog.getByRole("button", { name: "Close dialog" }).click();
  await page.reload();
  await expect.poll(() => colorPixels(chart, [212, 180, 119])).toBeGreaterThan(5);
  await settings(page);
  await expect(dialog.getByLabel("Volume average period (bars)", { exact: true })).toHaveValue("5");
  await expect(dialog.getByLabel("Horizontal gridlines", { exact: true })).not.toBeChecked();
  await expect(dialog.getByLabel("Vertical gridlines", { exact: true })).not.toBeChecked();
  await dialog.getByLabel("Volume", { exact: true }).uncheck();
  await dialog.getByRole("button", { name: "Close dialog" }).click();
  await expect.poll(() => colorPixels(chart, [212, 180, 119])).toBe(0);
  await settings(page); await dialog.getByLabel("Volume", { exact: true }).check();
  await dialog.getByRole("button", { name: "Close dialog" }).click();
  await page.getByTitle("Appearance", { exact: true }).click();
  await expect.poll(() => colorPixels(chart, [150, 105, 30])).toBeGreaterThan(5);
  await chart.focus(); await page.keyboard.press("Shift+B"); await page.keyboard.press("f");
  // This short pre-entry fixture has only two SMA segments after warm-up.
  await expect.poll(() => colorPixels(chart, [150, 105, 30])).toBeGreaterThan(0);
  await page.screenshot({ path: info.outputPath("volume-average-light-fullscreen.png"), fullPage: true });
  await page.keyboard.press("Escape");
  await chart.getByRole("button", { name: "Export chart-1", exact: true }).click();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Active chart PNG", exact: true }).click();
  const png = await download; await png.saveAs(info.outputPath("volume-average-export.png"));
  expect((await png.failure())).toBeNull();
  const encoded = (await readFile(info.outputPath("volume-average-export.png"))).toString("base64");
  const exportPixels = await page.evaluate(async data => {
    const img = new Image(); img.src = `data:image/png;base64,${data}`; await img.decode();
    const canvas = document.createElement("canvas"); canvas.width = img.width; canvas.height = img.height;
    const ctx = canvas.getContext("2d")!; ctx.drawImage(img, 0, 0);
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let average = 0, grid = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i] === 150 && pixels[i + 1] === 105 && pixels[i + 2] === 30) average++;
      if (pixels[i] === 237 && pixels[i + 1] === 240 && pixels[i + 2] === 245) grid++;
    }
    return { average, grid };
  }, encoded);
  expect(exportPixels.average).toBeGreaterThan(0);
  expect(exportPixels.grid).toBeLessThan(100);
  expect(errors).toEqual([]); expect(requests).toEqual([]);
});

test("Before Trade shortcut respects unresolved execution times", async ({ page }) => {
  await page.route("**/api/**", route => route.abort());
  await page.goto("/preview/trades?scenario=execution-timing&interpretation=original");
  const chart = page.locator('[data-chart-id="chart-1"]');
  const before = chart.getByRole("button", { name: "Before entry chart-1", exact: true });
  await expect(before).toBeDisabled();
  await chart.focus(); await page.keyboard.press("Shift+B");
  await expect(before).toHaveAttribute("aria-pressed", "false");
});

test("workspace presets keep mixed sessions and newly added charts start in Auto", async ({ page }) => {
  await open(page, 2);
  await page.getByRole("button", { name: /My workspace/ }).click();
  await page.getByLabel("Workspace name").fill("Mixed sessions");
  await page.getByRole("button", { name: "Save preset", exact: true }).click();
  await page.getByRole("button", { name: "Close dialog" }).click();
  await page.getByLabel("Number of charts").selectOption("3");
  await expect(page.getByLabel("Chart session chart-3", { exact: true })).toHaveValue("auto");
  await page.getByLabel("Chart session chart-1", { exact: true }).selectOption("extended");
  await page.getByRole("button", { name: /My workspace/ }).click();
  await page.getByRole("button", { name: "Mixed sessions", exact: true }).click();
  await page.getByRole("button", { name: "Close dialog" }).click();
  await expect(page.locator(".ws-chart")).toHaveCount(2);
  await expect(page.getByLabel("Chart session chart-1", { exact: true })).toHaveValue("regular");
  await expect(page.getByLabel("Chart session chart-2", { exact: true })).toHaveValue("extended");
});

test("new chart controls fit laptop and mobile headers", async ({ page }, info) => {
  await open(page, 4);
  for (const width of [1366, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(page.getByLabel("Chart session chart-1", { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    for (const heading of await page.locator(".ws-chart-heading").all()) expect(await heading.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath(`chart-controls-${width}.png`), fullPage: true });
  }
});
