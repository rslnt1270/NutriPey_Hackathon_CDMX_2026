'use client';
// Pantalla del tutor (#14): saldo del alumno y recarga CoDi QR.
import { useEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { ConsultaRecarga } from '@/src/server/pey/recargas.ts';
import type { AlumnoTutor } from '../_datos/fuente.ts';
import { cargarPanel, consultarEstado, generarRecarga, leerSaldo, simularPago, type Resultado } from './acciones.ts';
import { MONTOS_CENTAVOS, MONTO_INICIAL, errorDefinitivo, sigueVigente } from './decisiones.ts';
import { aplicarConsulta, mxn, sigueAbierta } from './estado.ts';
import { crearImagenQr } from './imagen-qr.ts';
import { actualizarLecturaSaldo, lecturaInicial } from './lectura-saldo.ts';

const CONSULTA_MS = 3_000;

const MENSAJES: Record<string, string> = {
  SIN_SESION: 'Tu sesión terminó. Vuelve a entrar.',
  NO_AUTORIZADO: 'No tienes acceso a este alumno.',
  ENTRADA_INVALIDA: 'Revisa el monto.',
  REINTENTAR: 'El servicio de pagos no respondió. Intenta de nuevo.',
  CODI_NO_DISPONIBLE: 'La cooperativa no puede recibir recargas CoDi por ahora.',
  RED: 'No hay conexión con NutriPey. Intenta de nuevo.',
};
const mensaje = (codigo: string) => MENSAJES[codigo] ?? 'Ocurrió un error. Intenta de nuevo.';

/** Una acción que falla por red se vuelve un resultado, igual que un error del servidor. */
async function seguro<T>(accion: () => Promise<Resultado<T>>): Promise<Resultado<T>> {
  try { return await accion(); } catch { return { ok: false, error: 'RED' }; }
}

function restante(expiraEn: string, ahora: number): string {
  const s = Math.max(0, Math.ceil((Date.parse(expiraEn) - ahora) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function PanelTutor() {
  const [alumnos, setAlumnos] = useState<AlumnoTutor[] | null>(null);
  const [simulada, setSimulada] = useState(false);
  const [alumno, setAlumno] = useState<AlumnoTutor | null>(null);
  const [lectura, actualizarSaldo] = useReducer(actualizarLecturaSaldo, lecturaInicial);
  const siguienteLectura = useRef(0);
  const [monto, setMonto] = useState<number>(MONTO_INICIAL);
  const [qr, setQr] = useState<string | null>(null);
  const imagenQr = useMemo(() => qr && crearImagenQr(qr), [qr]);
  const [recarga, setRecarga] = useState<ConsultaRecarga | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [ahora, setAhora] = useState(() => Date.now());
  // Falla al consultar el estado: detiene el seguimiento sin afirmar que el pago falló.
  const [falla, setFalla] = useState<string | null>(null);
  const [intento, setIntento] = useState(0);
  // Alumno y recarga vigentes: las respuestas que llegan después de cambiar de alumno o de QR se descartan.
  const vigente = useRef<string | null>(null);
  const recargaVigente = useRef<string | null>(null);
  const actual = () => ({ alumno: vigente.current, recarga: recargaVigente.current });

  async function refrescarSaldo(a: AlumnoTutor) {
    const id = ++siguienteLectura.current;
    actualizarSaldo({ tipo: 'inicio', id });
    const r = await seguro(() => leerSaldo({ cooperativaId: a.cooperativaId, estudianteId: a.estudianteId }));
    actualizarSaldo({ tipo: 'fin', id, resultado: r });
  }

  function elegir(a: AlumnoTutor) {
    vigente.current = a.estudianteId; recargaVigente.current = null;
    setAlumno(a); setQr(null); setRecarga(null); setError(null); setFalla(null);
    void refrescarSaldo(a);
  }

  async function cargar() {
    setError(null);
    const r = await seguro(cargarPanel);
    if (!r.ok) { setError(mensaje(r.error)); return; }
    setAlumnos(r.valor.alumnos); setSimulada(r.valor.simulada);
    if (r.valor.alumnos.length > 0) elegir(r.valor.alumnos[0]);
  }
  useEffect(() => { void cargar(); }, []);

  // Consulta periódica en serie (una a la vez) mientras la recarga pueda cambiar sola. EXPIRADA se
  // sigue consultando un rato: un pago hecho a tiempo puede acreditarse después del vencimiento.
  const seguida = recarga && !falla && sigueAbierta(recarga.estado) ? recarga.recargaId : null;
  const expiraEn = recarga?.expiraEn;
  useEffect(() => {
    if (!seguida || !expiraEn) return;
    let vivo = true;
    let espera: ReturnType<typeof setTimeout>;
    const ciclo = async () => {
      const r = await seguro(() => consultarEstado(seguida));
      if (!vivo) return;
      if (!r.ok) { setFalla(r.error); return; } // se detiene: «Reintentar» o un QR nuevo
      setRecarga((previa) => aplicarConsulta(previa, r.valor));
      if (sigueAbierta(r.valor.estado, Date.now() - Date.parse(expiraEn))) espera = setTimeout(ciclo, CONSULTA_MS);
    };
    espera = setTimeout(ciclo, CONSULTA_MS);
    return () => { vivo = false; clearTimeout(espera); };
  }, [seguida, expiraEn, intento]);

  // Reloj del vencimiento, solo mientras el QR está pendiente.
  const pendiente = recarga?.estado === 'PENDIENTE';
  useEffect(() => {
    if (!pendiente) return;
    const reloj = setInterval(() => setAhora(Date.now()), 1_000);
    return () => clearInterval(reloj);
  }, [pendiente]);

  // Al acreditarse, el saldo se vuelve a leer del servidor: nunca se suma en el navegador.
  const pagada = recarga?.estado === 'PAGADA' ? recarga.recargaId : null;
  useEffect(() => { if (pagada && alumno) void refrescarSaldo(alumno); }, [pagada]);

  async function generar() {
    if (!alumno) return;
    const solicitado = alumno.estudianteId;
    recargaVigente.current = null;
    setOcupado(true); setError(null); setQr(null); setRecarga(null); setFalla(null);
    try {
      const r = await seguro(() => generarRecarga({ cooperativaId: alumno.cooperativaId, estudianteId: solicitado }, monto));
      if (vigente.current !== solicitado) return; // el QR acredita al alumno que lo pidió: no mostrarlo bajo otro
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

  async function pagarSimulado() {
    if (!recarga) return;
    const pedido = actual();
    const r = await seguro(() => simularPago(recarga.recargaId));
    if (!sigueVigente(pedido, actual())) return; // el error de A no aparece bajo B
    if (r.ok) setRecarga((previa) => aplicarConsulta(previa, r.valor)); else setError(mensaje(r.error));
  }

  const escaneable = pendiente && ahora < Date.parse(recarga.expiraEn);
  const marco = { maxWidth: 480, margin: '0 auto', padding: 16, fontFamily: 'system-ui, sans-serif' };
  if (!alumnos || !alumno) {
    return (
      <main style={marco}>
        <h1>NutriPey · Tutor</h1>
        {error ? <p role="alert">{error} <button type="button" onClick={cargar}>Reintentar</button></p>
          : alumnos ? <p>No tienes alumnos vinculados.</p> : <p>Cargando…</p>}
      </main>
    );
  }

  return (
    <main style={marco}>
      <h1>NutriPey · Tutor</h1>
      {simulada && <p role="note" style={{ background: '#fff4d6', padding: 8, borderRadius: 8 }}>Modo demo: datos y pagos simulados.</p>}

      <label>Alumno{' '}
        <select value={alumno.estudianteId} onChange={(e) => elegir(alumnos.find((x) => x.estudianteId === e.target.value)!)}>
          {alumnos.map((a) => <option key={a.estudianteId} value={a.estudianteId}>{a.iniciales} · {a.gradoGrupo}</option>)}
        </select>
      </label>

      <section aria-label="Saldo" style={{ margin: '16px 0' }}>
        <h2>Saldo</h2>
        {lectura.estado === 'disponible' ? (
          <>
            <p style={{ fontSize: '2rem', margin: 0 }}><strong data-testid="saldo">{mxn(lectura.saldo.saldoCentavos)}</strong></p>
            <p>Gastado hoy: {mxn(lectura.saldo.gastadoHoyCentavos)}{lectura.saldo.topeDiarioCentavos !== null && <> de {mxn(lectura.saldo.topeDiarioCentavos)} (tope diario)</>}</p>
          </>
        ) : lectura.estado === 'error' ? (
          <p role="alert">{mensaje(lectura.codigo)} <button type="button" onClick={() => refrescarSaldo(alumno)}>Reintentar</button></p>
        ) : <p>Cargando…</p>}
      </section>

      <section aria-label="Recargar">
        <h2>Recargar con CoDi</h2>
        <div role="group" aria-label="Monto" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {MONTOS_CENTAVOS.map((c) => (
            <button key={c} type="button" aria-pressed={c === monto} onClick={() => setMonto(c)}
              style={{ fontWeight: c === monto ? 700 : 400 }}>{mxn(c)}</button>
          ))}
        </div>
        <p><button type="button" onClick={generar} disabled={ocupado || (escaneable && !falla)}>Generar QR de {mxn(monto)}</button></p>
        {error && <p role="alert" style={{ color: '#b3261e' }}>{error}</p>}

        {/* Región viva montada desde el inicio: solo anuncia cambios de estado, nunca el contador. */}
        <p role="status" aria-live="polite">
          {escaneable && (simulada
            ? `QR simulado de ${mxn(recarga.montoCentavos)}: en la demo, completa el pago con «Simular pago».`
            : `Recarga pendiente de ${mxn(recarga.montoCentavos)}.`)}
          {pendiente && !escaneable && 'Terminó el plazo para escanear. Puedes generar otro QR. Si ya pagaste, consulta el estado antes de volver a pagar.'}
          {recarga?.estado === 'PAGADA' && `✅ Recarga de ${mxn(recarga.montoCentavos)} acreditada.`}
          {recarga?.estado === 'EXPIRADA' && 'El QR venció. Si pagaste a tiempo, la recarga aparecerá en unos minutos; si no, genera uno nuevo.'}
          {recarga?.estado === 'REVISION' && 'El pago está en revisión. Esta pantalla se actualizará cuando se confirme.'}
          {recarga && falla && (errorDefinitivo(falla)
            ? ` ${mensaje(falla)} Genera un QR nuevo.`
            : ' No pudimos confirmar el estado del pago. Eso no significa que haya fallado.')}
        </p>
        {recarga && falla && !errorDefinitivo(falla) && (
          <p><button type="button" onClick={() => { setFalla(null); setIntento((n) => n + 1); }}>Reintentar consulta</button></p>
        )}

        {escaneable && qr && (
          <div style={{ border: '1px solid #dfe3de', borderRadius: 8, padding: 12 }}>
            {imagenQr ? (
              <>
                <img src={imagenQr} alt={simulada ? 'Código QR de demostración' : 'Código QR de la recarga CoDi'}
                  style={{ display: 'block', maxWidth: '100%', height: 'auto', imageRendering: 'pixelated' }} />
                <p>{simulada ? 'Este código es de demostración. Usa el botón para simular el pago.'
                  : 'Escanea este código desde la aplicación de tu banco.'}</p>
              </>
            ) : <p role="alert">No se pudo dibujar el código QR de esta recarga.</p>}
            <p>Vence en {restante(recarga.expiraEn, ahora)}.</p>
            {simulada && <button type="button" onClick={pagarSimulado}>Simular pago (demo)</button>}
          </div>
        )}
      </section>
    </main>
  );
}
