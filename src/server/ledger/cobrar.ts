// cobrar (docs/contratos/ledger.md §3; orden interno en reglas.md §3). Se exporta desde index.ts
// cuando exista el evaluador real de Campus (#17): sin él, cobrar en producción saltaría las reglas.
import { createHash } from 'node:crypto';
import type pg from 'pg';
import { enTransaccion } from './db.ts';
import {
  ErrorEntrada, ErrorIdempotencia, ErrorInterno, ErrorNoAutorizado, ErrorReintentable, MAX_MONTO_OPERACION_CENTAVOS,
  centavosDeBd, type Centavos,
} from './index.ts';
import type { DatosReglas, EvaluadorReglas, ItemVenta, ResultadoReglas } from './reglas.ts';
import { sqlGastadoHoy } from './saldo.ts';

export type MotivoRechazoCobro = 'CREDENCIAL_INVALIDA' | 'ALUMNO_INACTIVO' | 'PRODUCTO_NO_DISPONIBLE' | 'PRODUCTO_BLOQUEADO'
  | 'TOPE_DIARIO' | 'SALDO_INSUFICIENTE' | 'TOTAL_EXCEDE_LIMITE';
export type AlumnoEnCaja = { iniciales: string; gradoGrupo: string; fotoUrl: string | null };
export type ResultadoCobro =
  | { ok: true; transaccionId: string; totalCentavos: Centavos; saldoCentavos: Centavos; alumno: AlumnoEnCaja; anulableHasta: string }
  | { ok: false; motivo: MotivoRechazoCobro; productosARetirar?: string[]; saldoCentavos?: Centavos; disponibleHoyCentavos?: Centavos };
export type EntradaCobro = { idempotencyKey: string; operadorId: string; cooperativaId: string; tokenCredencial: string; items: ItemVenta[] };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VENTANA_ANULACION_MS = 120_000;
const sha256 = (texto: string) => createHash('sha256').update(texto).digest();

function uuid(valor: unknown, campo: string): string {
  if (typeof valor !== 'string' || !UUID.test(valor)) throw new ErrorEntrada(campo);
  return valor.toLowerCase();
}

/** Formato y cantidades antes de la transacción (ledger.md §1); los precios se leen dentro. */
function validar(input: EntradaCobro) {
  if (!input || typeof input !== 'object') throw new ErrorEntrada('entrada');
  const llave = uuid(input.idempotencyKey, 'idempotencyKey');
  const operadorId = uuid(input.operadorId, 'operadorId');
  const cooperativaId = uuid(input.cooperativaId, 'cooperativaId');
  const token = input.tokenCredencial;
  if (typeof token !== 'string' || token.length < 1 || token.length > 512) throw new ErrorEntrada('tokenCredencial');
  const crudos: unknown = input.items;
  if (!Array.isArray(crudos) || crudos.length < 1 || crudos.length > 20) throw new ErrorEntrada('items');
  const items = crudos.map((i: ItemVenta) => {
    if (!i || typeof i !== 'object' || !Number.isSafeInteger(i.cantidad) || i.cantidad < 1 || i.cantidad > 50) throw new ErrorEntrada('items');
    return { cantidad: i.cantidad, productoId: uuid(i.productoId, 'items') };
  }).sort((a, b) => (a.productoId < b.productoId ? -1 : 1));
  if (new Set(items.map((i) => i.productoId)).size !== items.length) throw new ErrorEntrada('items');
  const tokenHash = sha256(token);
  // Entrada canónica: claves en orden alfabético, sin token crudo ni operador (ledger.md §1).
  const canonica = JSON.stringify({ cooperativaId, items, operacion: 'COBRAR', tokenCredencial: tokenHash.toString('hex') });
  return { llave, operadorId, cooperativaId, tokenHash, items, hashEntrada: sha256(canonica) };
}
type Entrada = ReturnType<typeof validar>;

// Operador activo de la cooperativa. FOR SHARE: una baja simultánea espera o se ve (docs/02 §7).
const SQL_OPERADOR = `
  SELECT co.escuela_id, now() AS instante FROM operador o JOIN cooperativa co ON co.id = o.cooperativa_id
   WHERE o.id = $1 AND o.cooperativa_id = $2 AND o.activo AND o.rol IN ('CAJERO', 'ADMIN') FOR SHARE OF o`;

/**
 * Un rechazo de negocio sale de la transacción como excepción para que enTransaccion haga ROLLBACK
 * (ledger.md §4.1). Hereda de ErrorInterno solo para ese camino; cobrar la atrapa y nunca la propaga.
 */
class RechazoCobro extends ErrorInterno {
  readonly rechazo: Rechazo;
  constructor(rechazo: Rechazo) {
    super('Rechazo de negocio');
    this.rechazo = rechazo;
  }
}

type Rechazo = {
  tipo: 'RECHAZO'; respuesta: Extract<ResultadoCobro, { ok: false }>; escuelaId: string; estudianteId: string | null;
  instante: Date; reglas: string[]; productos: string[]; alergenos: string[];
};

/** Integridad de la salida del evaluador (reglas.md §3, paso 6). No repite reglas de negocio. */
function verificar(r: ResultadoReglas, items: Entrada['items'], datos: DatosReglas): void {
  const roto = (que: string): never => { throw new ErrorInterno(`Salida del evaluador inválida: ${que}`); };
  const pedidos = new Map(items.map((i) => [i.productoId, i.cantidad]));
  if (!r || typeof r !== 'object') roto('forma');
  if (r.ok === true) {
    if (!Array.isArray(r.lineas) || r.lineas.length !== items.length) roto('lineas');
    const vistos = new Set<string>();
    for (const l of r.lineas) {
      if (!l || typeof l !== 'object') roto('partida');
      const precio = datos.productos.find((p) => p.productoId === l?.productoId)?.precioCentavos;
      if (vistos.has(l.productoId) || pedidos.get(l.productoId) !== l.cantidad) roto('partida');
      if (!Number.isSafeInteger(l.precioUnitarioCentavos) || l.precioUnitarioCentavos <= 0 || l.precioUnitarioCentavos !== precio) roto('precio');
      vistos.add(l.productoId);
    }
    if (r.topeDiarioCentavos !== (datos.regla?.topeDiarioCentavos ?? null)) roto('tope');
    return;
  }
  if (r.ok !== false || !Array.isArray(r.productos) || r.productos.length === 0
    || r.productos.some((p) => !pedidos.has(p)) || new Set(r.productos).size !== r.productos.length) roto('productos');
  if (r.motivo === 'PRODUCTO_NO_DISPONIBLE') return;
  if (r.motivo !== 'PRODUCTO_BLOQUEADO' || !Array.isArray(r.reglas) || r.reglas.length === 0
    || r.reglas.some((x) => x !== 'ALERGENO' && x !== 'CATEGORIA') || !Array.isArray(r.alergenosParaConteo)
    || r.alergenosParaConteo.some((a) => typeof a !== 'string' || !/^[a-z_]{1,40}$/.test(a))) roto('bloqueo');
}

/**
 * Copia profunda congelada para el evaluador: aunque intente cambiar precios o el tope, la
 * verificación compara contra los datos leídos de la BD, que nunca ve (B1 de la auditoría).
 */
function congelada<T>(valor: T): T {
  const copia = structuredClone(valor);
  const congelar = (v: unknown): void => {
    if (v && typeof v === 'object' && !ArrayBuffer.isView(v)) Object.values(Object.freeze(v)).forEach(congelar);
  };
  congelar(copia);
  return copia;
}

// reglas.md §4. Toda la transacción: 1500 ms, incluida la espera por bloqueos (el servidor termina
// la sesión al vencer). Por sentencia: 200 ms en la lectura única y en cada escritura.
const LIMITE_TRANSACCION = "SET LOCAL transaction_timeout = '1500ms'";
const LIMITE_SENTENCIA = "SET LOCAL statement_timeout = '200ms'";

function iniciales(nombre: string): string {
  return nombre.trim().split(/\s+/).slice(0, 3).map((p) => p[0].toUpperCase()).join('');
}

/** `antesDeAuditar` solo existe para pruebas: intercala otra solicitud entre el rechazo y su auditoría (A5). */
export function crearCobrar({ db, evaluador, antesDeAuditar }: { db: pg.Pool; evaluador: EvaluadorReglas; antesDeAuditar?: () => Promise<void> }) {
  if (typeof evaluador !== 'function') throw new ErrorInterno('cobrar requiere un evaluador de reglas');

  /** Pasos 1 a 10 de reglas.md §3 en una sola transacción. Un rechazo lanza RechazoCobro: ROLLBACK. */
  async function operar(c: pg.PoolClient, e: Entrada, intentoId: string): Promise<ResultadoCobro> {
    await c.query(LIMITE_TRANSACCION);
    const op = (await c.query<{ escuela_id: string; instante: Date }>(SQL_OPERADOR, [e.operadorId, e.cooperativaId])).rows[0];
    if (!op) throw new ErrorNoAutorizado();
    const intento = (await c.query('SELECT estado, resultado FROM intento_operacion WHERE id = $1 FOR UPDATE', [intentoId])).rows[0];
    if (intento.estado === 'CONFIRMADA') return intento.resultado;

    let estudianteId: string | null = null;
    const rechazo = (respuesta: Rechazo['respuesta'], extra: Partial<Rechazo> = {}): never => {
      throw new RechazoCobro({ tipo: 'RECHAZO', respuesta, escuelaId: op.escuela_id, estudianteId, instante: op.instante,
        reglas: [], productos: [], alergenos: [], ...extra });
    };

    // 2-3. Credencial activa de un alumno de la escuela de la cooperativa.
    const al = (await c.query(`SELECT cr.status, e.id, e.activo, e.nombre, e.grado_grupo FROM credencial cr
      JOIN estudiante e ON e.id = cr.estudiante_id WHERE cr.token_hash = $1 AND e.escuela_id = $2
        AND NOT EXISTS (SELECT FROM cuenta_ledger WHERE tipo = 'ANTICIPO_ALUMNO' AND estudiante_id=e.id
                        AND cooperativa_id <> $3)`, [e.tokenHash, op.escuela_id, e.cooperativaId])).rows[0];
    if (!al || al.status !== 'ACTIVA') return rechazo({ ok: false, motivo: 'CREDENCIAL_INVALIDA' });
    estudianteId = al.id;
    if (!al.activo) return rechazo({ ok: false, motivo: 'ALUMNO_INACTIVO' });

    // 4. Anticipo e ingreso bloqueados en orden ascendente de id. El ingreso nace en cero si falta.
    await c.query(LIMITE_SENTENCIA);
    await c.query(`INSERT INTO cuenta_ledger(escuela_id,cooperativa_id,tipo) VALUES ($1,$2,'INGRESO_VENTAS') ON CONFLICT DO NOTHING`,
      [op.escuela_id, e.cooperativaId]);
    await c.query("SET LOCAL statement_timeout = 0"); // La espera del bloqueo usa el límite de transacción.
    const cuentas = (await c.query<{ id: string; tipo: string; cooperativa_id: string; saldo_centavos: string }>(
      `SELECT id, tipo, cooperativa_id, saldo_centavos FROM cuenta_ledger
        WHERE cooperativa_id = $2 AND ((tipo = 'ANTICIPO_ALUMNO' AND estudiante_id = $1) OR tipo = 'INGRESO_VENTAS')
        ORDER BY id FOR UPDATE`, [estudianteId, e.cooperativaId])).rows;
    const anticipo = cuentas.find((x) => x.tipo === 'ANTICIPO_ALUMNO');
    const ingreso = cuentas.find((x) => x.tipo === 'INGRESO_VENTAS');
    if (!ingreso) throw new ErrorInterno('Cuenta de ingresos inexistente');
    const saldo = anticipo ? centavosDeBd(anticipo.saldo_centavos) : 0;
    // Con los bloqueos tomados, cada sentencia restante (lectura única y escrituras) tiene 200 ms.
    await c.query(LIMITE_SENTENCIA);

    // 5. Lectura única: catálogo, regla y gasto del día en la misma foto. El gasto usa now(), el
    // mismo instante que fechará la compra en transaccion.created_at (#86).
    const f = (await c.query(`SELECT
        (SELECT coalesce(json_agg(json_build_object('productoId', p.id, 'precioCentavos', p.precio_centavos, 'publicable',
          p.publicable, 'disponible', p.disponible, 'categoria', p.categoria, 'alergenos', p.alergenos)), '[]')
           FROM producto p WHERE p.cooperativa_id = $2 AND p.id = ANY($3::uuid[])) AS productos,
        (SELECT json_build_object('tope', rt.tope_diario_centavos::text) FROM regla_tutor rt WHERE rt.estudiante_id = $1) AS regla,
        (${sqlGastadoHoy('now()')}) AS gastado`, [estudianteId, e.cooperativaId, e.items.map((i) => i.productoId)])).rows[0];
    // Alérgenos, categorías y consentimiento aún no existen en la BD (Campus, #17): se entregan vacíos.
    const datos: DatosReglas = {
      productos: f.productos.map((p: DatosReglas['productos'][number]) => ({ ...p, precioCentavos: centavosDeBd(p.precioCentavos) })),
      regla: f.regla && { alergenosProhibidosCifrado: null, categoriasBloqueadas: [],
        topeDiarioCentavos: f.regla.tope === null ? null : centavosDeBd(f.regla.tope) },
      consentimientoSaludVigente: false,
    };
    const gastado = centavosDeBd(f.gastado);

    // 6. Evaluador de Campus, puro y síncrono. Si lanza o devuelve algo corrupto: rollback y ErrorInterno.
    let r: ResultadoReglas;
    try {
      // Copia de la salida: un getter o Proxy no puede dar un valor a verificar y otro al cobrar.
      r = structuredClone(evaluador(congelada(datos), congelada({ items: e.items })));
    } catch {
      throw new ErrorInterno('El evaluador de reglas falló');
    }
    verificar(r, e.items, datos);
    if (!r.ok) {
      return r.motivo === 'PRODUCTO_NO_DISPONIBLE' ? rechazo({ ok: false, motivo: r.motivo })
        : rechazo({ ok: false, motivo: r.motivo, productosARetirar: r.productos },
          { reglas: [...new Set(r.reglas)], productos: r.productos, alergenos: [...new Set(r.alergenosParaConteo)] });
    }

    // 7-9. Total con enteros, tope diario y saldo.
    let total = 0;
    for (const l of r.lineas) {
      total += l.cantidad * l.precioUnitarioCentavos;
      if (!Number.isSafeInteger(total)) throw new ErrorInterno('Total fuera del rango seguro');
    }
    if (total > MAX_MONTO_OPERACION_CENTAVOS) return rechazo({ ok: false, motivo: 'TOTAL_EXCEDE_LIMITE' });
    const tope = r.topeDiarioCentavos;
    if (tope !== null && gastado + total > tope) {
      return rechazo({ ok: false, motivo: 'TOPE_DIARIO', saldoCentavos: saldo, disponibleHoyCentavos: Math.max(0, tope - gastado) });
    }
    if (!anticipo || total > saldo) return rechazo({ ok: false, motivo: 'SALDO_INSUFICIENTE', saldoCentavos: saldo });

    // 10. Compra, partida doble, detalle con los precios del evaluador y confirmación de la intención.
    const t = (await c.query<{ id: string; created_at: Date }>(
      `INSERT INTO transaccion(escuela_id,cooperativa_id,estudiante_id,tipo,idempotency_key,monto_centavos)
       VALUES ($1,$2,$3,'COMPRA',$4,$5) RETURNING id, created_at`, [op.escuela_id, e.cooperativaId, estudianteId, e.llave, total])).rows[0];
    await c.query(`INSERT INTO asiento_contable(transaccion_id,cooperativa_id,cuenta_ledger_id,tipo_asiento,monto_centavos)
      VALUES ($1,$2,$3,'DEBITO',$5), ($1,$2,$4,'CREDITO',$5)`, [t.id, e.cooperativaId, anticipo.id, ingreso.id, total]);
    await c.query(`INSERT INTO detalle_venta(transaccion_id,cooperativa_id,producto_id,cantidad,precio_unitario_centavos)
      SELECT $1, $2, * FROM unnest($3::uuid[], $4::int[], $5::bigint[])`,
      [t.id, e.cooperativaId, r.lineas.map((l) => l.productoId), r.lineas.map((l) => l.cantidad), r.lineas.map((l) => l.precioUnitarioCentavos)]);
    const saldoFinal = centavosDeBd((await c.query('SELECT saldo_centavos FROM cuenta_ledger WHERE id = $1', [anticipo.id])).rows[0].saldo_centavos);
    const resultado: ResultadoCobro = {
      ok: true, transaccionId: t.id, totalCentavos: total, saldoCentavos: saldoFinal,
      // Sin tabla de consentimiento FOTO todavía, la foto no se muestra.
      alumno: { iniciales: iniciales(al.nombre), gradoGrupo: al.grado_grupo ?? '', fotoUrl: null },
      anulableHasta: new Date(t.created_at.getTime() + VENTANA_ANULACION_MS).toISOString(),
    };
    await c.query(`UPDATE intento_operacion SET estado = 'CONFIRMADA', resultado = $2, transaccion_id = $3,
      evaluaciones = evaluaciones + 1 WHERE id = $1`, [intentoId, resultado, t.id]);
    return resultado;
  }

  /** ledger.md §1 paso 4 y §4: otra transacción; CONFIRMADA es absorbente. */
  async function registrarRechazo(c: pg.PoolClient, e: Entrada, intentoId: string, r: Rechazo): Promise<ResultadoCobro | null> {
    await c.query(LIMITE_TRANSACCION);
    const autorizado = (await c.query(SQL_OPERADOR, [e.operadorId, e.cooperativaId])).rowCount === 1;
    const intento = (await c.query('SELECT estado, resultado FROM intento_operacion WHERE id = $1 FOR UPDATE', [intentoId])).rows[0];
    await c.query(LIMITE_SENTENCIA);
    const nuevo = await c.query(`INSERT INTO auditoria_rechazo(intento_id,cooperativa_id,escuela_id,estudiante_id,motivo,reglas,productos,ocurrido_en)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (intento_id, motivo) DO NOTHING RETURNING id`,
      [intentoId, e.cooperativaId, r.escuelaId, r.estudianteId, r.respuesta.motivo, r.reglas, r.productos, r.instante]);
    // RF-18: un incremento por código distinto, solo la primera vez que se registra el hecho.
    if (nuevo.rowCount === 1 && r.alergenos.length > 0) {
      await c.query(`INSERT INTO conteo_bloqueo(cooperativa_id,fecha_cdmx,alergeno)
        SELECT $1, ($2::timestamptz AT TIME ZONE 'America/Mexico_City')::date, a FROM unnest($3::text[]) a
        ON CONFLICT (cooperativa_id, fecha_cdmx, alergeno) DO UPDATE SET n = conteo_bloqueo.n + 1`,
      [e.cooperativaId, r.instante, r.alergenos]);
    }
    if (intento.estado === 'CONFIRMADA') return autorizado ? intento.resultado : null;
    await c.query(`UPDATE intento_operacion SET estado = 'RECHAZADA', evaluaciones = evaluaciones + 1, ultimo_motivo = $2
      WHERE id = $1`, [intentoId, r.respuesta.motivo]);
    return autorizado ? r.respuesta : null;
  }

  async function cobrar(input: EntradaCobro): Promise<ResultadoCobro> {
    const e = validar(input);
    // 1. Alta de la intención en su propia transacción corta: sobrevive a cualquier rollback posterior.
    const intentoId = await enTransaccion(db, async (c) => {
      await c.query(LIMITE_TRANSACCION);
      if ((await c.query(SQL_OPERADOR, [e.operadorId, e.cooperativaId])).rowCount !== 1) throw new ErrorNoAutorizado();
      await c.query(LIMITE_SENTENCIA);
      await c.query(`INSERT INTO intento_operacion(cooperativa_id,operacion,llave,hash_entrada) VALUES ($1,'COBRAR',$2,$3)
        ON CONFLICT DO NOTHING`, [e.cooperativaId, e.llave, e.hashEntrada]);
      const i = (await c.query<{ id: string; hash_entrada: Buffer }>(`SELECT id, hash_entrada FROM intento_operacion
        WHERE cooperativa_id = $1 AND operacion = 'COBRAR' AND llave = $2`, [e.cooperativaId, e.llave])).rows[0];
      if (!i.hash_entrada.equals(e.hashEntrada)) throw new ErrorIdempotencia();
      return i.id;
    });
    let r: Rechazo;
    try {
      return await enTransaccion(db, (c) => operar(c, e, intentoId));
    } catch (error) {
      if (!(error instanceof RechazoCobro)) throw error;
      r = error.rechazo;
    }
    let resultado: ResultadoCobro | null;
    try {
      await antesDeAuditar?.();
      resultado = await enTransaccion(db, (c) => registrarRechazo(c, e, intentoId, r));
    } catch {
      // La auditoría alimenta RF-18 y el historial: sin ella el rechazo no se confirma (ledger.md §4.5).
      throw new ErrorReintentable();
    }
    if (resultado === null) throw new ErrorNoAutorizado();
    return resultado;
  }
  return { cobrar };
}
