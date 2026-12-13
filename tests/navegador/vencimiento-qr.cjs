// Con el servidor en NUTRIPEY_MODO_DEMO=1 y Playwright disponible en Node:
// node tests/navegador/vencimiento-qr.cjs http://127.0.0.1:3000
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { chromium } = require('playwright');

test('al vencer localmente permite otro QR y mantiene la consulta del pago anterior', async () => {
  const origen = new URL(process.argv[2] ?? 'http://127.0.0.1:3000');
  assert.ok(['127.0.0.1', 'localhost'].includes(origen.hostname));
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 720 } });
    const inicio = Date.now();
    await page.clock.setFixedTime(new Date(inicio));
    await page.goto(new URL('/tutor', origen).href);
    await page.getByText('Modo demo: datos y pagos simulados.').waitFor();
    const generar = page.getByRole('button', { name: /Generar QR/ });
    await generar.click();
    const imagen = page.getByAltText('Código QR de demostración');
    await imagen.waitFor();
    assert.equal(await generar.isDisabled(), true);
    // Solo avanza el reloj del navegador. El servidor todavía tiene un QR pendiente.
    await page.clock.setFixedTime(new Date(inicio + 11 * 60_000));
    await page.getByText(/Terminó el plazo para escanear/).waitFor();
    assert.equal(await imagen.count(), 0);
    assert.equal(await page.getByRole('button', { name: /Simular pago/ }).count(), 0);
    assert.equal(await generar.isEnabled(), true);
    await page.waitForResponse(async (r) => r.request().method() === 'POST' &&
      r.ok() && (await r.text()).includes('PENDIENTE'));
    assert.equal(await imagen.count(), 0);
    assert.equal(await generar.isEnabled(), true);
  } finally {
    await browser.close();
  }
});
