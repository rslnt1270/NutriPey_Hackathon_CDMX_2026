// Ejecutar con Node.js, playwright-core y su Chromium instalados.
const assert = require("node:assert/strict");
const { join } = require("node:path");
const { pathToFileURL } = require("node:url");
const { chromium } = require("playwright-core");

async function probar(browser, width) {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  await page.goto(pathToFileURL(join(__dirname, "index.html")).href);
  const panel = page.locator("section").filter({ has: page.getByRole("heading", { name: /Historial del tutor en la PWA \(simulado\)/ }) });
  const entradas = panel.getByRole("listitem");
  assert(await panel.getByText("Todavía no hay movimientos.").isVisible());
  await page.locator('[data-c="2000"]').click();
  await page.locator("#t-generar").click();
  await page.locator("#t-pagar").click();
  await entradas.filter({ hasText: /Recarga de .* acreditada/ }).waitFor();
  await page.locator('[data-p="yogur"]').click();
  await page.locator("#p-cobrar").click();
  await entradas.filter({ hasText: "Compra bloqueada" }).waitFor();
  await page.locator("#p-vaciar").click();
  await page.locator('[data-p="agua"]').click();
  await page.locator("#p-cobrar").click();
  assert.match(await entradas.first().innerText(), /Saldo bajo/);
  assert.equal(await entradas.count(), 3);
  assert.equal(await entradas.filter({ hasText: "aviso simulado" }).count(), 3);
  assert.doesNotMatch(await panel.innerText(), /telegram|whatsapp|n8n|correo|teléfono/i);
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.locator("#reset").click();
  assert.equal(await entradas.count(), 0);
  assert(await panel.getByText("Todavía no hay movimientos.").isVisible());
  await page.close();
  console.log("Historial verificado a " + width + " px");
}

async function main() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  try {
    for (const width of [1280, 390]) await probar(browser, width);
  } finally {
    await browser.close();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
