'use client';
import { useEffect, useReducer, useRef } from 'react';
import { Logo } from '@/src/lib/marca/logo.tsx';
import { ALUMNO_DEMO, PRODUCTOS } from '../_datos/fuente.ts';
import { almacenLocal, registrar } from '@/src/lib/demo/movimientos.ts';
import { comprobanteActual, estadoInicial, movimientosDe, mxn, reducir, totalCentavos } from './logica.ts';
import styles from './caja.module.css';

const ESPERA_MS = 700;

export function Caja() {
  const [e, enviar] = useReducer(reducir, ALUMNO_DEMO.saldoCentavos, estadoInicial);
  const total = totalCentavos(e.pedido);
  const lineas = PRODUCTOS.filter((p) => e.pedido[p.id]);
  const ultimo = comprobanteActual(e);
  const cobroRef = useRef<HTMLDivElement>(null);
  const estadoRef = useRef<HTMLDivElement>(null);
  const alertaRef = useRef<HTMLParagraphElement>(null);

  // Un cobro cerrado (aprobado o rechazado) se refleja en el reporte de Escuela, solo en este navegador.
  useEffect(() => {
    const nuevos = movimientosDe(e);
    try { if (nuevos.length) registrar(almacenLocal(), nuevos); } catch { /* demo llena: el cobro ya se mostró; reiniciar en Escuela */ }
  }, [e.fase, e.llave]);

  // El botón enfocado cambia o desaparece al avanzar de fase: el foco pasa al siguiente control, o al estado si no hay.
  const montado = useRef(false);
  useEffect(() => {
    if (!montado.current) { montado.current = true; return; }
    const boton = cobroRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)');
    (boton ?? alertaRef.current ?? estadoRef.current)?.focus();
  }, [e.fase]);

  useEffect(() => {
    if (e.fase !== 'procesando') return;
    const t = setTimeout(() => enviar({ tipo: 'resolver' }), ESPERA_MS);
    return () => clearTimeout(t);
  }, [e.fase]);

  return (
    <main className={styles.caja}>
      <header className={styles.marca}>
        <Logo altura={32} />
        <p role="note">SIMULADO · datos ficticios</p>
      </header>
      <p className={styles.alumno}>{ALUMNO_DEMO.iniciales} · {ALUMNO_DEMO.gradoGrupo} · Saldo <strong>{mxn(e.saldoCentavos)}</strong></p>

      <section aria-labelledby="frecuentes">
        <h2 id="frecuentes">Productos frecuentes</h2>
        <ul className={styles.productos}>
          {PRODUCTOS.map((p) => (
            <li key={p.id}>
              <button type="button" disabled={e.fase !== 'lista' && e.fase !== 'rechazado'} onClick={() => enviar({ tipo: 'agregar', id: p.id })}>
                {p.nombre} <span>{mxn(p.precioCentavos)}</span>
              </button>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="pedido">
        <h2 id="pedido">Pedido</h2>
        {lineas.length === 0 ? <p>Sin productos.</p> : (
          <ul className={styles.pedido}>
            {lineas.map((p) => (
              <li key={p.id} className={e.rechazo?.productoId === p.id ? styles.señalado : undefined}>
                <span>{e.pedido[p.id]} × {p.nombre}{e.rechazo?.productoId === p.id ? ' · no permitido' : ''}</span>
                <span>{mxn(p.precioCentavos * e.pedido[p.id])}</span>
                <button type="button" aria-label={`Retirar ${p.nombre}`} disabled={e.fase !== 'lista' && e.fase !== 'rechazado'} onClick={() => enviar({ tipo: 'quitar', id: p.id })}>Retirar</button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <footer className={styles.cobro}>
        <p className={styles.total}>Total <strong>{mxn(total)}</strong></p>
        <div role="status" aria-live="polite" tabIndex={-1} ref={estadoRef}>
          {e.fase === 'esperando' && <p>Esperando pulsera…</p>}
          {e.fase === 'procesando' && <p>Procesando cobro…</p>}
          {e.fase === 'aprobado' && ultimo && <p className={styles.ok}>✓ Aprobado · cobrado {mxn(ultimo.totalCentavos)} · saldo {mxn(ultimo.saldoFinalCentavos)} · comprobante {ultimo.llave}</p>}
        </div>
        {e.fase === 'rechazado' && (
          <p role="alert" tabIndex={-1} ref={alertaRef} className={styles.no}>
            ✕ Rechazado: {e.rechazo ? 'regla «sin bebidas azucaradas». No se cobró nada. Retira el producto señalado para cobrar de nuevo.' : 'saldo insuficiente o pedido vacío. No se cobró nada. Ajusta el pedido para cobrar de nuevo.'}
          </p>
        )}
        <div ref={cobroRef} className={styles.acciones}>
        {e.fase === 'lista' && <button type="button" className={styles.primario} disabled={total === 0} onClick={() => enviar({ tipo: 'cobrar' })}>Cobrar {mxn(total)}</button>}
        {e.fase === 'esperando' && <button type="button" className={styles.primario} onClick={() => enviar({ tipo: 'pulsera' })}>Acercar pulsera (simulado)</button>}
        {e.fase === 'aprobado' && <button type="button" className={styles.primario} onClick={() => enviar({ tipo: 'nuevo' })}>Nuevo pedido</button>}
        </div>
      </footer>
    </main>
  );
}
