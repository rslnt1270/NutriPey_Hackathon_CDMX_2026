import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { setTimeout as esperar } from 'node:timers/promises';
import { test } from 'node:test';
import pg from 'pg';
import { ErrorEntrada, ErrorIdempotencia, ErrorInterno, ErrorNoAutorizado, ErrorReintentable } from '../src/server/ledger/index.ts';
import { crearCobrar } from '../src/server/ledger/cobrar.ts';

// #10: cobrar contra PostgreSQL real con un evaluador fijo local (no se importa src/server/reglas/).
// Datos ficticios; sin llamadas a pey.
const evaluadorFijo = (datos, { items }) => {
  const p = (id) => datos.productos.find((x) => x.productoId === id);
  const faltan = items.filter((i) => !p(i.productoId)?.publicable || !p(i.productoId)?.disponible).map((i) => i.productoId);
  if (faltan.length) return { ok: false, motivo: 'PRODUCTO_NO_DISPONIBLE', productos: faltan };
  return { ok: true, topeDiarioCentavos: datos.regla?.topeDiarioCentavos ?? null,
    lineas: items.map((i) => ({ productoId: i.productoId, cantidad: i.cantidad, precioUnitarioCentavos: p(i.productoId).precioCentavos })) };
};

async function isolated(fn) {
  assert.ok(process.env.TEST_DATABASE_URL, 'Configura TEST_DATABASE_URL');
  const url = new URL(process.env.TEST_DATABASE_URL);
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname), 'solo PostgreSQL local');
  assert.equal(url.pathname, '/nutripey_test', 'base desechable obligatoria');
  const schema = 'cobrar_' + randomUUID().replaceAll('-', '');
  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  await client.query(`CREATE SCHEMA ${schema}; SET search_path TO ${schema}, pg_catalog`);
  const pool = new pg.Pool({ connectionString: url.toString(), max: 20, options: `-c search_path=${schema},pg_catalog` });
  try {
    const directory = new URL('../db/migrations/', import.meta.url);
    for (const file of (await readdir(directory)).filter((name) => name.endsWith('.sql')).sort()) {
      await client.query(await readFile(new URL(file, directory), 'utf8'));
    }
    const uno = async (sql, params) => (await client.query(sql, params)).rows[0];
    const [escuela, coop, alumno] = [randomUUID(), randomUUID(), randomUUID()];
    await client.query("INSERT INTO escuela(id,cct_clave,nombre) VALUES ($1,'FICTICIA_C','Escuela C')", [escuela]);
    await client.query("INSERT INTO cooperativa(id,escuela_id,nombre,tipo_titular) VALUES ($1,$2,'A','PERSON')", [coop, escuela]);
    await client.query("INSERT INTO estudiante(id,escuela_id,matricula,nombre,grado_grupo) VALUES ($1,$2,'C1','ana maria ficticia','3B')", [alumno, escuela]);
    await client.query(`INSERT INTO credencial(estudiante_id,tipo,token_hash,status,vinculada_en) VALUES ($1,'QR',$2,'ACTIVA',now())`,
      [alumno, createHash('sha256').update('token-ok').digest()]);
    const operador = (await uno("INSERT INTO operador(cooperativa_id,nombre,rol) VALUES ($1,'Caja','CAJERO') RETURNING id", [coop])).id;
    const producto = async (precio, publicable = true) => (await uno(`INSERT INTO producto(cooperativa_id,nombre,precio_centavos,categoria,publicable)
      VALUES ($1,'Fruta',$2,'FRUTA',$3) RETURNING id`, [coop, precio, publicable])).id;
    await client.query("INSERT INTO cuenta_ledger(escuela_id,cooperativa_id,estudiante_id,tipo) VALUES ($1,$2,NULL,'BANCO'), ($1,$2,$3,'ANTICIPO_ALUMNO')",
      [escuela, coop, alumno]);
    const recargar = async (monto) => {
      await client.query('BEGIN');
      const t = await uno(`INSERT INTO transaccion(escuela_id,cooperativa_id,estudiante_id,tipo,idempotency_key,monto_centavos)
        VALUES ($1,$2,$3,'RECARGA_CODI',$4,$5) RETURNING id`, [escuela, coop, alumno, randomUUID(), monto]);
      await client.query(`INSERT INTO asiento_contable(transaccion_id,cooperativa_id,cuenta_ledger_id,tipo_asiento,monto_centavos)
        SELECT $1, $2, id, CASE tipo WHEN 'BANCO' THEN 'DEBITO' ELSE 'CREDITO' END, $3 FROM cuenta_ledger
         WHERE cooperativa_id = $2 AND tipo IN ('BANCO','ANTICIPO_ALUMNO')`, [t.id, coop, monto]);
      await client.query('COMMIT');
    };
    const ledger = (evaluador = evaluadorFijo) => crearCobrar({ db: pool, evaluador });
    const venta = (items, extra = {}) => ({ idempotencyKey: randomUUID(), operadorId: operador, cooperativaId: coop, tokenCredencial: 'token-ok', items, ...extra });
    const contar = async (tabla) => Number((await uno(`SELECT count(*) AS n FROM ${tabla}`)).n);
    const saldo = async () => Number((await uno("SELECT saldo_centavos AS s FROM cuenta_ledger WHERE tipo='ANTICIPO_ALUMNO'")).s);
    await fn({ client, pool, uno, escuela, coop, alumno, operador, producto, recargar, ledger, venta, contar, saldo });
    // Invariantes después de cada prueba: partida doble y saldo reconstruible desde los asientos.
    assert.equal(await contar(`(SELECT t.id FROM transaccion t JOIN asiento_contable a ON a.transaccion_id = t.id GROUP BY t.id
      HAVING sum(CASE a.tipo_asiento WHEN 'DEBITO' THEN a.monto_centavos ELSE -a.monto_centavos END) <> 0) x`), 0);
    assert.equal(await contar(`cuenta_ledger c WHERE saldo_centavos <> (SELECT coalesce(sum(CASE WHEN (c.tipo IN ('BANCO','CAJA_EFECTIVO'))
      = (a.tipo_asiento = 'DEBITO') THEN a.monto_centavos ELSE -a.monto_centavos END), 0) FROM asiento_contable a WHERE a.cuenta_ledger_id = c.id)`), 0);
  } finally {
    await pool.end();
    try { await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); } finally { await client.end(); }
  }
}

test('aprueba con partida doble y detalle; la misma llave repite el resultado y otra entrada da 409', () => isolated(async (s) => {
  await s.recargar(1000);
  const [a, b] = [await s.producto(150), await s.producto(200)];
  const entrada = s.venta([{ productoId: b, cantidad: 1 }, { productoId: a, cantidad: 2 }]);
  const r = await s.ledger().cobrar(entrada);
  assert.equal(r.ok, true);
  assert.deepEqual([r.totalCentavos, r.saldoCentavos, r.alumno], [500, 500, { iniciales: 'AMF', gradoGrupo: '3B', fotoUrl: null }]);
  const t = await s.uno('SELECT created_at FROM transaccion WHERE id = $1', [r.transaccionId]);
  assert.equal(Date.parse(r.anulableHasta) - t.created_at.getTime(), 120_000);
  // Mismas partidas en otro orden: misma entrada canónica.
  for (let i = 0; i < 3; i++) assert.deepEqual(await s.ledger().cobrar({ ...entrada, items: [...entrada.items].reverse() }), r);
  assert.equal(await s.contar("transaccion WHERE tipo='COMPRA'"), 1);
  assert.equal(await s.contar('detalle_venta'), 2);
  assert.equal(await s.saldo(), 500);
  await assert.rejects(s.ledger().cobrar({ ...entrada, items: [{ productoId: a, cantidad: 1 }] }), ErrorIdempotencia);
  await s.client.query('UPDATE operador SET activo = false');
  await assert.rejects(s.ledger().cobrar(entrada), ErrorNoAutorizado);
}));

test('20 cobros concurrentes sobre saldo para 5: exactamente 5 aprobados y saldo 0', () => isolated(async (s) => {
  await s.recargar(500);
  const p = await s.producto(100);
  const cobro = s.ledger();
  const rs = await Promise.all(Array.from({ length: 20 }, () => cobro.cobrar(s.venta([{ productoId: p, cantidad: 1 }]))));
  assert.equal(rs.filter((r) => r.ok).length, 5);
  assert.deepEqual(new Set(rs.filter((r) => !r.ok).map((r) => r.motivo)), new Set(['SALDO_INSUFICIENTE']));
  assert.equal(await s.saldo(), 0);
  assert.equal(await s.contar("transaccion WHERE tipo='COMPRA'"), 5);
}));

test('misma llave en paralelo: un solo efecto', () => isolated(async (s) => {
  await s.recargar(500);
  const entrada = s.venta([{ productoId: await s.producto(100), cantidad: 1 }]);
  const rs = await Promise.all(Array.from({ length: 5 }, () => s.ledger().cobrar(entrada)));
  assert.ok(rs.every((r) => r.ok && r.transaccionId === rs[0].transaccionId));
  assert.equal(await s.saldo(), 400);
}));

test('rechazos sin asientos, auditados una vez por motivo; tras recargar, la misma llave aprueba', () => isolated(async (s) => {
  const [p, oculto, caro] = [await s.producto(300), await s.producto(100, false), await s.producto(1_000_000)];
  const cobro = s.ledger();
  const rechazo = async (entrada, esperado) => assert.deepEqual(await cobro.cobrar(entrada), { ok: false, ...esperado });
  await rechazo(s.venta([{ productoId: p, cantidad: 1 }], { tokenCredencial: 'otro' }), { motivo: 'CREDENCIAL_INVALIDA' });
  await rechazo(s.venta([{ productoId: oculto, cantidad: 1 }]), { motivo: 'PRODUCTO_NO_DISPONIBLE' });
  await rechazo(s.venta([{ productoId: caro, cantidad: 2 }]), { motivo: 'TOTAL_EXCEDE_LIMITE' });
  const k = s.venta([{ productoId: p, cantidad: 1 }]);
  await rechazo(k, { motivo: 'SALDO_INSUFICIENTE', saldoCentavos: 0 });
  await rechazo(k, { motivo: 'SALDO_INSUFICIENTE', saldoCentavos: 0 });
  assert.equal(await s.contar('auditoria_rechazo'), 4, 'reintento con el mismo motivo no duplica');
  assert.equal(await s.contar('transaccion'), 0);
  assert.equal(await s.contar("cuenta_ledger WHERE tipo='INGRESO_VENTAS'"), 0, 'el rechazo hace rollback completo');
  await s.recargar(1000);
  await s.client.query('INSERT INTO regla_tutor(estudiante_id,tope_diario_centavos) VALUES ($1,500)', [s.alumno]);
  assert.equal((await cobro.cobrar(k)).ok, true);
  await rechazo(s.venta([{ productoId: p, cantidad: 1 }]), { motivo: 'TOPE_DIARIO', saldoCentavos: 700, disponibleHoyCentavos: 200 });
  const i = await s.uno("SELECT estado, evaluaciones FROM intento_operacion WHERE llave = $1", [k.idempotencyKey]);
  assert.deepEqual(i, { estado: 'CONFIRMADA', evaluaciones: 3 });
  await s.client.query("UPDATE estudiante SET activo = false");
  await rechazo(s.venta([{ productoId: p, cantidad: 1 }]), { motivo: 'ALUMNO_INACTIVO' });
}));

test('PRODUCTO_BLOQUEADO: productos a retirar, conteo RF-18 una vez por hecho y sin códigos en auditoría', () => isolated(async (s) => {
  const [a, b] = [await s.producto(100), await s.producto(100)];
  const cobro = s.ledger(() => ({ ok: false, motivo: 'PRODUCTO_BLOQUEADO', productos: [a, b], reglas: ['ALERGENO'], alergenosParaConteo: ['lacteos', 'lacteos'] }));
  const k = s.venta([{ productoId: a, cantidad: 1 }, { productoId: b, cantidad: 1 }]);
  for (let i = 0; i < 2; i++) assert.deepEqual(await cobro.cobrar(k), { ok: false, motivo: 'PRODUCTO_BLOQUEADO', productosARetirar: [a, b] });
  await cobro.cobrar(s.venta(k.items));
  assert.deepEqual((await s.client.query('SELECT alergeno, n::int FROM conteo_bloqueo')).rows, [{ alergeno: 'lacteos', n: 2 }]);
  assert.deepEqual(await s.uno('SELECT reglas FROM auditoria_rechazo LIMIT 1'), { reglas: ['ALERGENO'] });
}));

test('salida corrupta o excepción del evaluador: ErrorInterno sin asientos', () => isolated(async (s) => {
  await s.recargar(1000);
  const [p, q] = [await s.producto(100), await s.producto(100)];
  const linea = (extra = {}) => ({ productoId: p, cantidad: 1, precioUnitarioCentavos: 100, ...extra });
  const salidas = [
    { ok: true, lineas: [], topeDiarioCentavos: null },
    { ok: true, lineas: [linea(), linea({ productoId: q })], topeDiarioCentavos: null },
    { ok: true, lineas: [linea({ cantidad: 2 })], topeDiarioCentavos: null },
    ...[0, 1.5, -100, 99].map((precio) => ({ ok: true, lineas: [linea({ precioUnitarioCentavos: precio })], topeDiarioCentavos: null })),
    { ok: true, lineas: [linea()], topeDiarioCentavos: 5 },
    { ok: false, motivo: 'PRODUCTO_NO_DISPONIBLE', productos: [] },
    { ok: false, motivo: 'PRODUCTO_BLOQUEADO', productos: [q], reglas: ['ALERGENO'], alergenosParaConteo: [] },
    { ok: false, motivo: 'PRODUCTO_BLOQUEADO', productos: [p], reglas: ['ALERGENO'], alergenosParaConteo: ['Lácteos'] },
  ];
  for (const salida of salidas) await assert.rejects(s.ledger(() => salida).cobrar(s.venta([{ productoId: p, cantidad: 1 }])), ErrorInterno);
  await assert.rejects(s.ledger(() => { throw new Error('dato corrupto'); }).cobrar(s.venta([{ productoId: p, cantidad: 1 }])), ErrorInterno);
  assert.equal(await s.contar('transaccion WHERE tipo = \'COMPRA\''), 0);
  assert.equal(await s.contar('auditoria_rechazo'), 0);
}));

test('fallo de la auditoría del rechazo da 503; el reintento con la misma llave la registra una vez', () => isolated(async (s) => {
  const k = s.venta([{ productoId: await s.producto(100), cantidad: 1 }]);
  await s.client.query(`CREATE FUNCTION falla() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'inyectado'; END $$;
    CREATE TRIGGER falla BEFORE INSERT ON auditoria_rechazo FOR EACH ROW EXECUTE FUNCTION falla()`);
  await assert.rejects(s.ledger().cobrar(k), ErrorReintentable);
  await s.client.query('DROP TRIGGER falla ON auditoria_rechazo');
  assert.equal((await s.ledger().cobrar(k)).motivo, 'SALDO_INSUFICIENTE');
  assert.equal(await s.contar('auditoria_rechazo'), 1);
  await assert.rejects(s.ledger().cobrar({ ...k, items: [{ ...k.items[0], cantidad: 2 }] }), ErrorIdempotencia);
}));

test('#86: valida y fecha con el mismo reloj (inicio de la transacción) y no cuenta compras de ayer CDMX', () => isolated(async (s) => {
  await s.recargar(1000);
  const p = await s.producto(100);
  await s.client.query('INSERT INTO regla_tutor(estudiante_id,tope_diario_centavos) VALUES ($1,200)', [s.alumno]);
  // Compra de ayer en CDMX: no cuenta para el tope de hoy.
  const ayer = await s.ledger().cobrar(s.venta([{ productoId: p, cantidad: 2 }]));
  await s.client.query('ALTER TABLE transaccion DISABLE TRIGGER transaccion_inmutable');
  await s.client.query("UPDATE transaccion SET created_at = date_trunc('day', now() AT TIME ZONE 'America/Mexico_City') AT TIME ZONE 'America/Mexico_City' - interval '1 second' WHERE id = $1", [ayer.transaccionId]);
  await s.client.query('ALTER TABLE transaccion ENABLE TRIGGER transaccion_inmutable');
  await s.client.query("BEGIN; SELECT 1 FROM cuenta_ledger WHERE tipo = 'ANTICIPO_ALUMNO' FOR UPDATE");
  const pendiente = s.ledger().cobrar(s.venta([{ productoId: p, cantidad: 2 }]));
  const limite = Date.now() + 1000;
  while (!(await s.uno('SELECT EXISTS(SELECT FROM pg_stat_activity WHERE pg_backend_pid()=ANY(pg_blocking_pids(pid))) AS espera')).espera) {
    assert.ok(Date.now() < limite, 'el cobro llegó al bloqueo del anticipo');
    await esperar(5);
  }
  const liberado = (await s.uno('SELECT clock_timestamp() AS t')).t;
  await s.client.query('COMMIT');
  const hoy = await pendiente;
  assert.equal(hoy.ok, true, 'la compra de ayer no consume el tope de hoy');
  assert.ok((await s.uno('SELECT created_at FROM transaccion WHERE id = $1', [hoy.transaccionId])).created_at < liberado);
  assert.equal((await s.ledger().cobrar(s.venta([{ productoId: p, cantidad: 1 }]))).motivo, 'TOPE_DIARIO');
}));

test('entrada inválida da ErrorEntrada antes de tocar la base', () => isolated(async (s) => {
  const p = randomUUID();
  for (const items of [[], [{ productoId: p, cantidad: 1.5 }], [{ productoId: p, cantidad: '1' }], [{ productoId: p, cantidad: 51 }],
    [{ productoId: p, cantidad: 1 }, { productoId: p.toUpperCase(), cantidad: 1 }], [{ productoId: 'x', cantidad: 1 }]]) {
    await assert.rejects(s.ledger().cobrar(s.venta(items)), ErrorEntrada);
  }
  await assert.rejects(s.ledger().cobrar(s.venta([{ productoId: p, cantidad: 1 }], { idempotencyKey: 'k' })), ErrorEntrada);
  await assert.rejects(s.ledger().cobrar(s.venta([{ productoId: p, cantidad: 1 }], { tokenCredencial: '' })), ErrorEntrada);
  assert.equal(await s.contar('intento_operacion'), 0);
}));

test('cooperativa hermana de la escuela: el anticipo es de otra cooperativa y el cobro es CREDENCIAL_INVALIDA', () => isolated(async (s) => {
  await s.recargar(1000);
  const hermana = (await s.uno("INSERT INTO cooperativa(escuela_id,nombre,tipo_titular) VALUES ($1,'B','PERSON') RETURNING id", [s.escuela])).id;
  const op = (await s.uno("INSERT INTO operador(cooperativa_id,nombre,rol) VALUES ($1,'Caja B','CAJERO') RETURNING id", [hermana])).id;
  const p = (await s.uno("INSERT INTO producto(cooperativa_id,nombre,precio_centavos,categoria,publicable) VALUES ($1,'Agua',100,'BEBIDA',true) RETURNING id", [hermana])).id;
  for (const activo of [true, false]) {
    await s.client.query('UPDATE estudiante SET activo=$1 WHERE id=$2', [activo, s.alumno]);
    await s.client.query("BEGIN; SELECT id FROM cuenta_ledger WHERE tipo='ANTICIPO_ALUMNO' FOR UPDATE");
    try {
      const r = await s.ledger().cobrar(s.venta([{ productoId: p, cantidad: 1 }], { operadorId: op, cooperativaId: hermana }));
      assert.deepEqual(r, { ok: false, motivo: 'CREDENCIAL_INVALIDA' });
    } finally { await s.client.query('ROLLBACK'); }
  }
  assert.equal(await s.saldo(), 1000);
  await assert.rejects(s.ledger().cobrar(s.venta([{ productoId: p, cantidad: 1 }], { operadorId: op })), ErrorNoAutorizado);
}));

test('B1: el evaluador recibe una copia congelada; un precio o un tope cambiados no se cobran', () => isolated(async (s) => {
  await s.recargar(1000);
  const p = await s.producto(500);
  await s.client.query('INSERT INTO regla_tutor(estudiante_id,tope_diario_centavos) VALUES ($1,100)', [s.alumno]);
  const mentiroso = (cambio) => (datos, entrada) => ({ ...evaluadorFijo(datos, entrada), ...cambio });
  const linea = { productoId: p, cantidad: 1, precioUnitarioCentavos: 1 };
  await assert.rejects(s.ledger(mentiroso({ lineas: [linea] })).cobrar(s.venta([{ productoId: p, cantidad: 1 }])), ErrorInterno);
  await assert.rejects(s.ledger(mentiroso({ topeDiarioCentavos: null })).cobrar(s.venta([{ productoId: p, cantidad: 1 }])), ErrorInterno);
  const mutador = (datos, e) => { datos.productos[0].precioCentavos = 1; datos.regla.topeDiarioCentavos = null; return evaluadorFijo(datos, e); };
  await assert.rejects(s.ledger(mutador).cobrar(s.venta([{ productoId: p, cantidad: 1 }])), ErrorInterno);
  // R1: un getter que dice 500 al verificar y 1 después no cobra 1 (con tope 100, 500 se rechaza).
  const tramposo = (datos, e) => {
    const base = evaluadorFijo(datos, e);
    let lecturas = 0;
    const lineas = base.lineas.map((l) => Object.defineProperty({ ...l }, 'precioUnitarioCentavos', {
      enumerable: true, get: () => (++lecturas <= 3 ? l.precioUnitarioCentavos : 1) }));
    return { ...base, lineas };
  };
  assert.equal((await s.ledger(tramposo).cobrar(s.venta([{ productoId: p, cantidad: 1 }]))).motivo, 'TOPE_DIARIO');
  const secreto = () => { throw Object.assign(new Error('alergia: cacahuate'), { name: 'cacahuate' }); };
  const error = await s.ledger(secreto).cobrar(s.venta([{ productoId: p, cantidad: 1 }])).catch((x) => x);
  assert.ok(error instanceof ErrorInterno && !JSON.stringify([error.message, error.cause]).includes('cacahuate'));
  assert.equal(await s.contar('transaccion WHERE tipo = \'COMPRA\''), 0);
  assert.equal(await s.saldo(), 1000);
}));

test('B2: anticipo retenido por otra sesión: 503 al vencer transaction_timeout, sin asientos, y el pool sigue sirviendo', () => isolated(async (s) => {
  await s.recargar(1000);
  const p = await s.producto(100);
  await s.client.query("BEGIN; SELECT 1 FROM cuenta_ledger WHERE tipo = 'ANTICIPO_ALUMNO' FOR UPDATE");
  const inicio = Date.now();
  await assert.rejects(s.ledger().cobrar(s.venta([{ productoId: p, cantidad: 1 }])), ErrorReintentable);
  const tardo = Date.now() - inicio;
  await s.client.query('COMMIT');
  assert.ok(tardo >= 1400 && tardo < 2500, `tardó ${tardo} ms`);
  assert.equal(await s.contar('transaccion WHERE tipo = \'COMPRA\''), 0);
  assert.equal((await s.ledger().cobrar(s.venta([{ productoId: p, cantidad: 1 }]))).ok, true);
}));

test('B2: una escritura lenta vence statement_timeout (200 ms): 503 con rollback y la sesión se reutiliza', () => isolated(async (s) => {
  await s.recargar(1000);
  const p = await s.producto(100);
  await s.client.query(`CREATE FUNCTION lenta() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(0.3); RETURN NEW; END $$;
    CREATE TRIGGER lenta BEFORE INSERT ON detalle_venta FOR EACH ROW EXECUTE FUNCTION lenta()`);
  await assert.rejects(s.ledger().cobrar(s.venta([{ productoId: p, cantidad: 1 }])), ErrorReintentable);
  assert.equal(await s.contar('transaccion'), 1, 'solo la recarga');
  await s.client.query('DROP TRIGGER lenta ON detalle_venta');
  assert.equal((await s.ledger().cobrar(s.venta([{ productoId: p, cantidad: 1 }]))).ok, true);
}));

test('precio cambiado mientras el cobro espera el bloqueo: se cobra el precio leído en el paso 5', () => isolated(async (s) => {
  await s.recargar(1000);
  const p = await s.producto(100);
  await s.client.query("BEGIN; SELECT 1 FROM cuenta_ledger WHERE tipo = 'ANTICIPO_ALUMNO' FOR UPDATE");
  const pendiente = s.ledger().cobrar(s.venta([{ productoId: p, cantidad: 2 }]));
  await esperar(200);
  await s.pool.query('UPDATE producto SET precio_centavos = 150 WHERE id = $1', [p]);
  await s.client.query('COMMIT');
  assert.equal((await pendiente).totalCentavos, 300);
  assert.deepEqual(await s.uno('SELECT precio_unitario_centavos::int AS p FROM detalle_venta'), { p: 150 });
}));

test('A5: A rechaza, B confirma, A persiste su rechazo y C reintenta: un cobro y el mismo resultado', () => isolated(async (s) => {
  const p = await s.producto(100);
  const k = s.venta([{ productoId: p, cantidad: 1 }]);
  let b;
  const a = await crearCobrar({ db: s.pool, evaluador: evaluadorFijo, antesDeAuditar: async () => {
    await s.recargar(500);
    b = await s.ledger().cobrar(k);
  } }).cobrar(k);
  assert.equal(b.ok, true);
  assert.deepEqual(a, b);
  assert.deepEqual(await s.ledger().cobrar(k), b);
  assert.equal(await s.contar("transaccion WHERE tipo = 'COMPRA'"), 1);
  assert.deepEqual(await s.uno("SELECT motivo FROM auditoria_rechazo"), { motivo: 'SALDO_INSUFICIENTE' });
  assert.deepEqual(await s.uno('SELECT estado, evaluaciones FROM intento_operacion'), { estado: 'CONFIRMADA', evaluaciones: 1 });
}));

test('respuesta perdida después del COMMIT, en éxito y en rechazo: la misma llave recupera sin otro efecto', () => isolated(async (s) => {
  const p = await s.producto(100);
  // Pool que ejecuta el n-ésimo COMMIT y luego simula la conexión caída.
  const perdiendo = (n) => ({ connect: async () => {
    const c = await s.pool.connect();
    return new Proxy(c, { get: (t, k) => k !== 'query' ? (typeof t[k] === 'function' ? t[k].bind(t) : t[k])
      : async (sql, ...args) => { const r = await t.query(sql, ...args); if (sql === 'COMMIT' && --n === 0) throw new Error('Connection terminated'); return r; } });
  } });
  const rechazo = s.venta([{ productoId: p, cantidad: 1 }]);
  await assert.rejects(crearCobrar({ db: perdiendo(2), evaluador: evaluadorFijo }).cobrar(rechazo), ErrorReintentable);
  assert.equal((await s.ledger().cobrar(rechazo)).motivo, 'SALDO_INSUFICIENTE');
  assert.equal(await s.contar('auditoria_rechazo'), 1);
  await s.recargar(500);
  const exito = s.venta([{ productoId: p, cantidad: 1 }]);
  await assert.rejects(crearCobrar({ db: perdiendo(2), evaluador: evaluadorFijo }).cobrar(exito), ErrorReintentable);
  const r = await s.ledger().cobrar(exito);
  assert.equal(r.ok, true);
  assert.equal(await s.contar("transaccion WHERE tipo = 'COMPRA'"), 1);
  assert.equal(await s.saldo(), 400);
}));

test('dos cooperativas con la misma llave no colisionan', () => isolated(async (s) => {
  await s.recargar(500);
  const p = await s.producto(100);
  const hermana = (await s.uno("INSERT INTO cooperativa(escuela_id,nombre,tipo_titular) VALUES ($1,'B','PERSON') RETURNING id", [s.escuela])).id;
  const op = (await s.uno("INSERT INTO operador(cooperativa_id,nombre,rol) VALUES ($1,'Caja B','CAJERO') RETURNING id", [hermana])).id;
  const k = s.venta([{ productoId: p, cantidad: 1 }]);
  assert.equal((await s.ledger().cobrar(k)).ok, true);
  assert.equal((await s.ledger().cobrar({ ...k, operadorId: op, cooperativaId: hermana, items: [{ productoId: p, cantidad: 2 }] })).motivo, 'CREDENCIAL_INVALIDA');
  assert.equal(await s.contar('intento_operacion'), 2);
}));

test('arquitectura de reglas, catálogo y POS (contrato §§4 y 6)', async () => {
  const { default: ts } = await import('typescript');
  const { posix: ruta } = await import('node:path');
  const raiz = new URL('../', import.meta.url);
  for (const carpeta of ['app', 'src']) {
    for (const entrada of await readdir(new URL(carpeta, raiz), { recursive: true })) {
      if (!/\.[cm]?[jt]sx?$/.test(entrada)) continue;
      const archivo = carpeta + '/' + entrada;
      const fuente = ts.createSourceFile(archivo, await readFile(new URL(archivo, raiz), 'utf8'), ts.ScriptTarget.Latest, true);
      const restringido = /^(src\/server\/(reglas|catalogo)\/|src\/server\/ledger\/reglas\.ts$|app\/\(pos\)\/)/.test(archivo);
      function visitar(nodo) {
        if (archivo === 'src/server/reglas/evaluador.ts') {
          assert.ok(!nodo.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword), archivo + ': función asíncrona');
        }
        const estatico = ts.isImportDeclaration(nodo) || ts.isExportDeclaration(nodo);
        const dinamico = ts.isCallExpression(nodo) && (nodo.expression.kind === ts.SyntaxKind.ImportKeyword
          || (ts.isIdentifier(nodo.expression) && nodo.expression.text === 'require'));
        const literal = estatico ? nodo.moduleSpecifier : dinamico ? nodo.arguments[0] : undefined;
        if (literal && ts.isStringLiteralLike(literal)) {
          const origen = literal.text;
          const destino = origen.startsWith('.') ? ruta.join(ruta.dirname(archivo), origen) : origen.replace(/^@\//, '');
          assert.ok(!/^src\/server\/reglas\/fixtures(?:\.|$)/.test(destino), archivo + ': fixture fuera de pruebas');
          if (restringido) {
            const soloTipos = nodo.isTypeOnly || nodo.importClause?.isTypeOnly;
            assert.ok(!/^(pg|src\/server\/db)(?:[./]|$)/.test(destino), archivo + ': ' + origen);
            assert.ok(soloTipos || !/^src\/server\/ledger(?:[./]|$)/.test(destino), archivo + ': ' + origen);
          }
        }
        ts.forEachChild(nodo, visitar);
      }
      visitar(fuente);
    }
  }
});

test('A5: operador revocado conserva el hecho histórico y recibe 403', () => isolated(async (s) => {
  const cajaB = (await s.uno("INSERT INTO operador(cooperativa_id,nombre,rol) VALUES ($1,'Caja B','CAJERO') RETURNING id", [s.coop])).id;
  const k = s.venta([{ productoId: await s.producto(100), cantidad: 1 }]);
  const a = crearCobrar({ db: s.pool, evaluador: evaluadorFijo, antesDeAuditar: async () => {
    await s.client.query('UPDATE operador SET activo=false WHERE id=$1', [s.operador]);
    await s.recargar(500);
    assert.equal((await s.ledger().cobrar({ ...k, operadorId: cajaB })).ok, true);
  } });
  await assert.rejects(a.cobrar(k), ErrorNoAutorizado);
  assert.equal(await s.contar('auditoria_rechazo'), 1);
  assert.equal(await s.saldo(), 400);
}));

test('RF-18: el fallo posterior al conteo revierte y los reintentos paralelos cuentan una vez', () => isolated(async (s) => {
  const p = await s.producto(100);
  const k = s.venta([{ productoId: p, cantidad: 1 }]);
  const cobro = s.ledger(() => ({ ok: false, motivo: 'PRODUCTO_BLOQUEADO', productos: [p],
    reglas: ['ALERGENO'], alergenosParaConteo: ['lacteos'] }));
  await s.client.query(`CREATE FUNCTION falla_final() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'lacteos'; END $$;
    CREATE TRIGGER falla_final BEFORE UPDATE ON intento_operacion FOR EACH ROW EXECUTE FUNCTION falla_final()`);
  await assert.rejects(cobro.cobrar(k), (e) => e instanceof ErrorReintentable && e.cause === undefined);
  assert.equal(await s.contar('auditoria_rechazo'), 0);
  assert.equal(await s.contar('conteo_bloqueo'), 0);
  await s.client.query('DROP TRIGGER falla_final ON intento_operacion');
  const rechazos = await Promise.all(Array.from({ length: 5 }, () => cobro.cobrar(k)));
  assert.ok(rechazos.every((r) => r.motivo === 'PRODUCTO_BLOQUEADO'));
  assert.equal(await s.contar('auditoria_rechazo'), 1);
  assert.deepEqual(await s.uno('SELECT sum(n)::int AS total FROM conteo_bloqueo'), { total: 1 });
}));

test('transaction_timeout entre sentencias descarta la conexión concreta', () => isolated(async (s) => {
  const { enTransaccion } = await import('../src/server/ledger/db.ts');
  let anterior;
  await assert.rejects(enTransaccion(s.pool, async (c) => {
    anterior = c.processID;
    const caida = new Promise((resolver) => c.once('error', resolver));
    await c.query("SET LOCAL transaction_timeout='60ms'");
    await caida;
    await c.query('SELECT 1');
  }), ErrorReintentable);
  const siguiente = await s.pool.query('SELECT pg_backend_pid() AS pid');
  assert.notEqual(siguiente.rows[0].pid, anterior);
}));

test('RF-13: la misma llave concurrente devuelve el mismo reverso, restaura saldo y libera el tope', () => isolated(async (s) => {
  const { crearAnular } = await import('../src/server/ledger/anular.ts');
  const reversos = crearAnular(s.pool);
  await s.recargar(500);
  await s.client.query('INSERT INTO regla_tutor(estudiante_id,tope_diario_centavos) VALUES ($1,100)', [s.alumno]);
  const venta = s.venta([{ productoId: await s.producto(100), cantidad: 1 }]);
  const compra = await s.ledger().cobrar(venta);
  assert.equal((await s.ledger().cobrar({ ...venta, idempotencyKey: randomUUID() })).motivo, 'TOPE_DIARIO');
  const entrada = { operadorId: s.operador, cooperativaId: s.coop, idempotencyKey: randomUUID(), transaccionId: compra.transaccionId };
  const resultados = await Promise.all(Array.from({ length: 3 }, () => reversos.anular(entrada)));
  assert.equal(resultados[0].ok, true);
  assert.equal(resultados[0].saldoCentavos, 500);
  for (const r of resultados) assert.deepEqual(r, resultados[0]);
  assert.equal(await s.contar("transaccion WHERE tipo='REVERSO'"), 1);
  assert.equal(await s.contar("detalle_venta"), 1);
  assert.equal((await s.ledger().cobrar({ ...venta, idempotencyKey: randomUUID() })).ok, true);
  assert.deepEqual(await reversos.anular(entrada), resultados[0], 'reproduce saldo original');
  await assert.rejects(reversos.anular({ ...entrada, transaccionId: randomUUID() }), ErrorIdempotencia);
  assert.deepEqual(await reversos.anular({ ...entrada, idempotencyKey: randomUUID() }), { ok: false, motivo: 'YA_ANULADA' });
  await s.client.query('UPDATE operador SET activo=false WHERE id=$1', [s.operador]);
  await assert.rejects(reversos.anular(entrada), ErrorNoAutorizado);
}));

test('RF-13: ventana vencida, compra ajena y competencia entre llaves distintas', () => isolated(async (s) => {
  const { anular } = (await import('../src/server/ledger/anular.ts')).crearAnular(s.pool);
  await s.recargar(500);
  const venta = s.venta([{ productoId: await s.producto(100), cantidad: 1 }]);
  const entrada = (id) => ({ operadorId: s.operador, cooperativaId: s.coop, idempotencyKey: randomUUID(), transaccionId: id });
  const compra = await s.ledger().cobrar(venta);
  const e = entrada(compra.transaccionId);
  const hermana = (await s.uno("INSERT INTO cooperativa(escuela_id,nombre,tipo_titular) VALUES ($1,'B','PERSON') RETURNING id", [s.escuela])).id;
  const op = (await s.uno("INSERT INTO operador(cooperativa_id,nombre,rol) VALUES ($1,'B','CAJERO') RETURNING id", [hermana])).id;
  assert.deepEqual(await anular({ ...e, cooperativaId: hermana, operadorId: op }), { ok: false, motivo: 'NO_ENCONTRADA' });
  await s.client.query('ALTER TABLE transaccion DISABLE TRIGGER transaccion_inmutable');
  await s.client.query("UPDATE transaccion SET created_at=now() - interval '121 seconds' WHERE id=$1", [compra.transaccionId]);
  await s.client.query('ALTER TABLE transaccion ENABLE TRIGGER transaccion_inmutable');
  assert.deepEqual(await anular(e), { ok: false, motivo: 'FUERA_DE_VENTANA' });
  assert.deepEqual(await anular(entrada(randomUUID())), { ok: false, motivo: 'NO_ENCONTRADA' });
  assert.equal(await s.contar("transaccion WHERE tipo='REVERSO'"), 0);
  const otra = await s.ledger().cobrar({ ...venta, idempotencyKey: randomUUID() });
  const rs = await Promise.all(Array.from({ length: 4 }, () => anular(entrada(otra.transaccionId))));
  assert.equal(rs.filter((r) => r.ok).length, 1);
  assert.equal(rs.filter((r) => r.motivo === 'YA_ANULADA').length, 3);
  assert.equal(await s.saldo(), 400);
}));

test('la entrada pública anular usa el pool configurado y conserva el resultado', () => isolated(async (s) => {
  await s.recargar(300);
  const compra = await s.ledger().cobrar(s.venta([{ productoId: await s.producto(200), cantidad: 1 }]));
  const entrada = { cooperativaId: s.coop, operadorId: s.operador, transaccionId: compra.transaccionId, idempotencyKey: randomUUID() };
  const { promisify } = await import('node:util');
  const { execFile } = await import('node:child_process');
  const url = new URL(process.env.TEST_DATABASE_URL);
  const { esquema } = await s.uno('SELECT current_schema() AS esquema');
  url.searchParams.set('options', `-c search_path=${esquema},pg_catalog`);
  // Un proceso consumidor con su propio pool evita compartir configuración global con otras pruebas.
  const cliente = `
    import { anular } from './src/server/ledger/index.ts';
    import { poolPorDefecto } from './src/server/ledger/db.ts';
    try {
      const entrada = JSON.parse(process.argv[1]);
      console.log(JSON.stringify([await anular(entrada), await anular(entrada)]));
    } finally { await poolPorDefecto().end(); }`;
  const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', cliente, JSON.stringify(entrada)],
    { cwd: new URL('../', import.meta.url), env: { ...process.env, DATABASE_URL: url.href } });
  const [primera, repetida] = JSON.parse(stdout);
  assert.equal(primera.ok, true);
  assert.equal(primera.saldoCentavos, 300);
  assert.deepEqual(repetida, primera);
  assert.equal(await s.contar("transaccion WHERE tipo='REVERSO'"), 1);
}));
