'use client';
import styles from './panel.module.css';
import { Logo } from '@/src/lib/marca/logo.tsx';
// Pantalla del tutor (#14): saldo del alumno y recarga CoDi QR.
import { useEffect, useReducer, useRef, useState, type FormEvent } from 'react';
import type { ConsultaRecarga } from '@/src/server/pey/recargas.ts';
import type { AlumnoTutor } from '../_datos/fuente.ts';
import { activarModoReal, cargarPanel, consultarEstado, generarRecarga, leerSaldo, salirModoReal, simularPago } from './acciones.ts';
import { MONTOS_CENTAVOS, MONTO_INICIAL, MONTO_REAL_CENTAVOS, consultarPaso, enExclusiva, errorDefinitivo, mostrarRecuadroQr, sigueVigente, type ResultadoCliente } from './decisiones.ts';
import { aplicarConsulta, mxn, sigueAbierta } from './estado.ts';
import { actualizarLecturaSaldo, lecturaInicial } from './lectura-saldo.ts';
import { QrImagen } from './qr-imagen.tsx';

const CONSULTA_MS = 3_000;

const MENSAJES: Record<string, string> = {
  SIN_SESION: 'Tu sesión terminó. Vuelve a entrar.',
  NO_AUTORIZADO: 'No tienes acceso a este alumno.',
  CREDENCIAL: 'La credencial de prueba no es correcta.',
  ENTRADA_INVALIDA: 'Revisa el monto.',
  REINTENTAR: 'El servicio de pagos no respondió. Intenta de nuevo.',
  CODI_NO_DISPONIBLE: 'La cooperativa no puede recibir recargas CoDi por ahora.',
  RED: 'No hay conexión con NutriPey. Intenta de nuevo.',
};
const mensaje = (codigo: string) => MENSAJES[codigo] ?? 'Ocurrió un error. Intenta de nuevo.';

/** Una acción que falla por red se vuelve un resultado, igual que un error del servidor. */
async function seguro<T>(accion: () => Promise<ResultadoCliente<T>>): Promise<ResultadoCliente<T>> {
  try { return await accion(); } catch { return { ok: false, error: 'RED' }; }
}

function restante(expiraEn: string, ahora: number): string {
  const s = Math.max(0, Math.ceil((Date.parse(expiraEn) - ahora) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function PanelTutor() {
  const [alumnos, setAlumnos] = useState<AlumnoTutor[] | null>(null);
  const [simulada, setSimulada] = useState(false);
  const [montos, setMontos] = useState<number[]>([...MONTOS_CENTAVOS]);
  const [accesoReal, setAccesoReal] = useState(false);
  const [credencial, setCredencial] = useState('');
  const [errorAcceso, setErrorAcceso] = useState<string | null>(null);
  const [alumno, setAlumno] = useState<AlumnoTutor | null>(null);
  const [lectura, actualizarSaldo] = useReducer(actualizarLecturaSaldo, lecturaInicial);
  const siguienteLectura = useRef(0);
  const [reintentoSaldo, setReintentoSaldo] = useState(false);
  const [monto, setMonto] = useState<number>(MONTO_INICIAL);
  const [qr, setQr] = useState<string | null>(null);
  const [recarga, setRecarga] = useState<ConsultaRecarga | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [ahora, setAhora] = useState(() => Date.now());
  const [falla, setFalla] = useState<string | null>(null); // consulta fallida: detiene el seguimiento sin afirmar que el pago falló
  const botonSaldo = useRef<HTMLButtonElement>(null), regionSaldo = useRef<HTMLDivElement>(null);
  const [intento, setIntento] = useState(0);
  // Selección, alumno y recarga vigentes: las respuestas que llegan después de cambiar de alumno o de QR se descartan.
  const seleccion = useRef(0);
  const vigente = useRef<AlumnoTutor | null>(null);
  const recargaVigente = useRef<string | null>(null);
  const actual = () => ({ seleccion: seleccion.current, alumno: vigente.current?.estudianteId ?? null, recarga: recargaVigente.current });

  async function refrescarSaldo(a: AlumnoTutor) {
    const id = ++siguienteLectura.current;
    actualizarSaldo({ tipo: 'inicio', id });
    const r = await seguro(() => leerSaldo({ cooperativaId: a.cooperativaId, estudianteId: a.estudianteId }));
    actualizarSaldo({ tipo: 'fin', id, resultado: r });
    if (r.ok && id === siguienteLectura.current && document.activeElement === botonSaldo.current) regionSaldo.current?.focus(); // solo la lectura vigente
  }

  function elegir(a: AlumnoTutor) {
    seleccion.current++; vigente.current = a; recargaVigente.current = null;
    setAlumno(a); setQr(null); setRecarga(null); setError(null); setFalla(null); setReintentoSaldo(false);
    void refrescarSaldo(a);
  }

  // PAGADA invalida el saldo en la MISMA actualización (refrescarSaldo despacha «cargando» antes de su
  // await): nunca se pinta «acreditada» junto al saldo anterior. El saldo se relee, nunca se suma aquí.
  function aplicar(consulta: ConsultaRecarga, releerSaldo: boolean) {
    setRecarga((previa) => aplicarConsulta(previa, consulta));
    if (releerSaldo) { setFalla(null); setError(null); if (vigente.current) void refrescarSaldo(vigente.current); } // PAGADA cierra fallos previos
  }

  async function cargar() {
    setError(null);
    const r = await enExclusiva('nutripey-sesion-demo', () => seguro(cargarPanel));
    if (!r.ok) { setError(mensaje(r.error)); return; }
    setAlumnos(r.valor.alumnos); setSimulada(r.valor.simulada);
    setMontos(r.valor.montosCentavos); setMonto(r.valor.simulada ? MONTO_INICIAL : r.valor.montosCentavos[0]);
    setAccesoReal(r.valor.accesoRealDisponible);
    if (r.valor.alumnos.length > 0) elegir(r.valor.alumnos[0]);
  }
  useEffect(() => { void cargar(); }, []);

  // Consulta periódica en serie (una a la vez) mientras la recarga pueda cambiar sola. EXPIRADA se
  // sigue consultando un rato: un pago hecho a tiempo puede acreditarse después del vencimiento.
  const seguida = recarga && !falla && sigueAbierta(recarga.estado, ahora - Date.parse(recarga.expiraEn)) ? recarga.recargaId : null;
  useEffect(() => {
    if (!seguida) return;
    let vivo = true;
    let espera: ReturnType<typeof setTimeout>;
    const pedido = actual();
    const ciclo = async () => {
      const paso = await consultarPaso(() => seguro(() => consultarEstado(seguida)), pedido, actual, Date.now);
      if (!vivo || paso.tipo === 'descartar') return;
      if (paso.tipo === 'falla') { setFalla(paso.codigo); return; } // se detiene: «Reintentar» o un QR nuevo
      aplicar(paso.consulta, paso.releerSaldo);
      if (paso.seguir) espera = setTimeout(ciclo, CONSULTA_MS);
    };
    espera = setTimeout(ciclo, CONSULTA_MS);
    return () => { vivo = false; clearTimeout(espera); };
  }, [seguida, intento]);

  const pendiente = recarga?.estado === 'PENDIENTE'; // el reloj del vencimiento corre solo mientras tanto
  useEffect(() => {
    if (!pendiente) return;
    const reloj = setInterval(() => setAhora(Date.now()), 1_000);
    return () => clearInterval(reloj);
  }, [pendiente]);

  async function generar() {
    if (!alumno) return;
    recargaVigente.current = null;
    const pedido = actual();
    setOcupado(true); setError(null); setQr(null); setRecarga(null); setFalla(null);
    try {
      const r = await seguro(() => generarRecarga({ cooperativaId: alumno.cooperativaId, estudianteId: alumno.estudianteId }, monto));
      if (!sigueVigente(pedido, actual())) return; // el QR acredita al alumno que lo pidió: no mostrarlo bajo otro
      if (!r.ok) setError(mensaje(r.error));
      else if (!r.valor.ok) setError(mensaje(r.valor.motivo));
      else {
        recargaVigente.current = r.valor.recargaId;
        setQr(r.valor.qrString);
        setAhora(Date.now());
        setRecarga({ recargaId: r.valor.recargaId, estado: 'PENDIENTE', montoCentavos: monto, expiraEn: r.valor.expiraEn, pagadaEn: null });
      }
    } finally {
      setOcupado(false);
    }
  }

  async function entrarReal(e: FormEvent) {
    e.preventDefault();
    setErrorAcceso(null);
    const r = await seguro(() => activarModoReal(credencial));
    if (!r.ok) { setErrorAcceso(r.error === 'NO_AUTORIZADO' ? mensaje('CREDENCIAL') : r.error === 'REINTENTAR' ? 'Demasiados intentos fallidos. Espera unos minutos.' : mensaje(r.error)); return; }
    setCredencial('');
    await cargarDeNuevo();
  }

  async function volverASimulada() {
    await seguro(salirModoReal);
    await cargarDeNuevo();
  }

  // Cambia de fuente (simulada ↔ real): se descarta el estado de la anterior.
  async function cargarDeNuevo() {
    seleccion.current++; vigente.current = null; recargaVigente.current = null;
    setAlumno(null); setQr(null); setRecarga(null); setFalla(null); setError(null);
    await cargar();
  }

  async function pagarSimulado() {
    if (!recarga) return;
    const paso = await consultarPaso(() => seguro(() => simularPago(recarga.recargaId)), actual(), actual, Date.now);
    if (paso.tipo === 'falla') setError(mensaje(paso.codigo)); // el error de A no aparece bajo B: 'descartar'
    else if (paso.tipo === 'aplicar') aplicar(paso.consulta, paso.releerSaldo);
  }

  if (!alumnos && !error) {
    return (
      <main className={styles.panel}>
        <div className={styles.carga} role="status">
          <Logo altura={64} />
          <span className={styles.pulso} aria-hidden="true" />
          <span>Cargando el portal del tutor…</span>
        </div>
      </main>
    );
  }

  if (!alumnos || !alumno) {
    return (
      <main className={styles.panel}>
        <h1 className={styles.marca}><Logo altura={46} /><span>Portal del tutor</span></h1>
        {error ? <p role="alert">{error} <button type="button" onClick={cargar}>Reintentar</button></p>
          : <p>No tienes alumnos vinculados.</p>}
      </main>
    );
  }

  return (
    <main className={styles.panel}>
      <h1 className={styles.marca}><Logo altura={46} /><span>Portal del tutor</span></h1>
      {simulada && <p role="note">Modo demo: datos y pagos simulados.</p>}
      {!simulada && (
        <p role="note" style={{ border: '2px solid #c2410c', borderRadius: 8, padding: 8, fontWeight: 700 }}>
          Modo real de prueba: la recarga es un pago CoDi verdadero de {mxn(MONTO_REAL_CENTAVOS)} a la cooperativa de prueba.{' '}
          <button type="button" onClick={volverASimulada}>Volver a la demo simulada</button>
        </p>
      )}

      <label>Alumno{' '}
        <select value={alumno.estudianteId} onChange={(e) => elegir(alumnos.find((x) => x.estudianteId === e.target.value)!)}>
          {alumnos.map((a) => <option key={a.estudianteId} value={a.estudianteId}>{a.iniciales} · {a.gradoGrupo}</option>)}
        </select>
      </label>

      <section aria-label="Saldo" className={styles.saldo}>
        <h2>Saldo disponible</h2>
        <div role="status" aria-live="polite" ref={regionSaldo} tabIndex={-1}>
          {lectura.estado === 'disponible' ? (
            <>
              <p><strong data-testid="saldo">{mxn(lectura.saldo.saldoCentavos)}</strong></p>
              <p>Gastado hoy: {mxn(lectura.saldo.gastadoHoyCentavos)}{lectura.saldo.topeDiarioCentavos !== null && <> de {mxn(lectura.saldo.topeDiarioCentavos)} (tope diario)</>}</p>
            </>
          ) : <p>{lectura.estado === 'error' ? mensaje(lectura.codigo) : 'Cargando saldo…'}</p>}
        </div>
        {/* Región viva persistente; el botón sigue montado al reintentar para no perder el foco. */}
        {(lectura.estado === 'error' || (lectura.estado === 'cargando' && reintentoSaldo)) && (
          <button type="button" ref={botonSaldo} aria-disabled={lectura.estado === 'cargando'}
            onClick={() => { if (lectura.estado === 'error') { setReintentoSaldo(true); void refrescarSaldo(alumno); } }}>Reintentar</button>
        )}
      </section>

      <section aria-label="Recargar" className={styles.recarga}>
        <h2>Recargar con CoDi</h2>
        <div role="group" aria-label="Monto">
          {montos.map((c) => (
            <button key={c} type="button" aria-pressed={c === monto} onClick={() => setMonto(c)}
              >{mxn(c)}</button>
          ))}
        </div>
        <p><button type="button" onClick={generar} disabled={ocupado || (pendiente && !falla)}>Generar QR de {mxn(monto)}</button></p>
        {error && <p role="alert" style={{ color: '#9b2c1f', fontWeight: 700 }}>{error}</p>}

        {/* Región viva montada desde el inicio: solo anuncia cambios de estado, nunca el contador. */}
        <p role="status" aria-live="polite">
          {recarga?.estado === 'PENDIENTE' && (simulada
            ? `QR simulado de ${mxn(recarga.montoCentavos)}: en la demo, completa el pago con «Simular pago».`
            : `Escanea el QR desde la app de tu banco para pagar ${mxn(recarga.montoCentavos)}.`)}
          {recarga?.estado === 'PAGADA' && `✅ Recarga de ${mxn(recarga.montoCentavos)} acreditada.`}
          {recarga?.estado === 'EXPIRADA' && 'El QR venció. Si pagaste a tiempo, la recarga aparecerá en unos minutos; si no, genera uno nuevo.'}
          {recarga?.estado === 'REVISION' && 'El pago está en revisión. Esta pantalla se actualizará cuando se confirme.'}
          {recarga && falla && recarga.estado !== 'PAGADA' && (errorDefinitivo(falla)
            ? ` ${mensaje(falla)} Genera un QR nuevo.`
            : ' No pudimos confirmar el estado del pago. Eso no significa que haya fallado.')}
        </p>
        {recarga && falla && recarga.estado !== 'PAGADA' && !errorDefinitivo(falla) && (
          <p><button type="button" onClick={() => { setFalla(null); setIntento((n) => n + 1); }}>Reintentar consulta</button></p>
        )}

        {recarga && qr && mostrarRecuadroQr(recarga.estado, qr) && (
          <div style={{ border: '1px solid #dfe3de', borderRadius: 8, padding: 12 }}>
            {!simulada && <QrImagen texto={qr} />}
            <p>{simulada ? 'Código del QR simulado (en la demo no se escanea):'
              : 'Código del QR en texto, por si tu app no lo escanea:'}</p>
            <pre style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all', background: '#f6f7f4', padding: 8 }}>{qr}</pre>
            <p>Vence en {restante(recarga.expiraEn, ahora)}.</p>
            {simulada && <button type="button" onClick={pagarSimulado}>Simular pago (demo)</button>}
          </div>
        )}
      </section>

      {accesoReal && (
        <section aria-label="Acceso de prueba" className={styles.recarga}>
          <h2>Pago real de prueba</h2>
          <p>Para jurado: con la credencial de prueba de las instrucciones de entrega, la recarga es un pago CoDi real de {mxn(MONTO_REAL_CENTAVOS)}.</p>
          <form onSubmit={entrarReal}>
            <label>Credencial de prueba{' '}
              <input type="password" value={credencial} onChange={(e) => setCredencial(e.target.value)} autoComplete="off" required maxLength={200} />
            </label>{' '}
            <button type="submit">Entrar al modo real</button>
          </form>
          {errorAcceso && <p role="alert" style={{ color: '#9b2c1f', fontWeight: 700 }}>{errorAcceso}</p>}
        </section>
      )}
    </main>
  );
}
