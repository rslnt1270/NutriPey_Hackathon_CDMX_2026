'use client';
import { useMemo, useSyncExternalStore } from 'react';
import { CLAVE, almacenLocal, leer, reiniciar } from '@/src/lib/demo/movimientos.ts';
import { Logo } from '@/src/lib/marca/logo.tsx';
import { BASE_VIVA, CATEGORIAS, PERIODO } from '../_datos/fuente.ts';
import styles from './reporte.module.css';
import { agregar, pesos, porcentaje } from './reporte.ts';

const plural = (n: number, uno: string, varios: string) => `${n} ${n === 1 ? uno : varios}`;

// Reporte simulado para escritorio y proyector (#152). Solo agregados, sin alumnos.
const EVENTO = 'nutripey-demo';

const suscribir = (cb: () => void) => { window.addEventListener('storage', cb); window.addEventListener(EVENTO, cb); return () => { window.removeEventListener('storage', cb); window.removeEventListener(EVENTO, cb); }; };

export function ReporteVivo() {
  const crudo = useSyncExternalStore(suscribir, () => almacenLocal().getItem(CLAVE) ?? '[]', () => '[]');
  const movimientos = useMemo(() => [...BASE_VIVA, ...leer({ getItem: () => crudo, setItem() {}, removeItem() {} })], [crudo]);
  const r = agregar(movimientos, CATEGORIAS);
  const maximo = Math.max(0, ...r.categorias.map((c) => c.centavos));
  return (
    <main className={styles.reporte}>
      <header>
        <Logo altura={48} />
        <h1>Reporte de la cooperativa</h1>
        <p className={styles.periodo}>Periodo: <time dateTime={PERIODO.iso}>{PERIODO.etiqueta}</time> · pesos mexicanos (MXN)</p>
        <p className={styles.sello} role="note">SIMULADO · datos ficticios</p>
      </header>
      <section aria-label="Resultado del periodo" className={styles.cifras}>
        <article className={styles.principal}>
          <h2>Ventas confirmadas</h2>
          <p><strong>{pesos(r.ventasCentavos)}</strong></p>
          <p>{plural(r.ventas, 'venta', 'ventas')}</p>
        </article>
        <article>
          <h2>Pedidos rechazados</h2>
          <p><strong>{pesos(r.rechazadosCentavos)}</strong></p>
          <p>{plural(r.rechazos, 'intento', 'intentos')} · no se cobró nada</p>
        </article>
        <article>
          <h2>Recargas simuladas</h2>
          <p><strong>{pesos(r.recargasCentavos)}</strong></p>
          <p>{plural(r.recargas, 'recarga', 'recargas')} por CoDi</p>
        </article>
      </section>
      <section aria-labelledby="cat" className={styles.categorias}>
        <div>
          <h2 id="cat">Ventas por categoría</h2>
          <ul aria-hidden="true" className={styles.barras}>
            {r.categorias.map((c) => (
              <li key={c.categoria}>
                <span>{c.categoria}</span>
                <svg viewBox="0 0 100 10" preserveAspectRatio="none" focusable="false">
                  <rect width="100" height="10" fill="#FFEDD5" />
                  <rect width={porcentaje(c.centavos, maximo)} height="10" fill="#C2410C" />
                </svg>
                <b>{pesos(c.centavos)}</b>
              </li>
            ))}
          </ul>
        </div>
        <table>
          <caption>Misma información en tabla</caption>
          <thead><tr><th scope="col">Categoría</th><th scope="col">Ventas</th><th scope="col">Monto (MXN)</th></tr></thead>
          <tbody>
            {r.categorias.map((c) => (
              <tr key={c.categoria}><th scope="row">{c.categoria}</th><td>{c.ventas}</td><td>{pesos(c.centavos)}</td></tr>
            ))}
          </tbody>
        </table>
      </section>
      <p>
        <button type="button" className={styles.reinicio} onClick={() => { reiniciar(almacenLocal()); window.dispatchEvent(new Event(EVENTO)); }}>Reiniciar demo</button>
      </p>
    </main>
  );
}
