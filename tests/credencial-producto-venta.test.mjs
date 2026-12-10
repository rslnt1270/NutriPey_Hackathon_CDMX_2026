import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { test } from 'node:test';
import pg from 'pg';

// #10: credencial, producto y detalle_venta. Datos ficticios.
async function isolated(fn) {
  assert.ok(process.env.TEST_DATABASE_URL, 'Configura TEST_DATABASE_URL');
  const url = new URL(process.env.TEST_DATABASE_URL);
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname), 'solo PostgreSQL local');
  assert.equal(url.pathname, '/nutripey_test', 'base desechable obligatoria');
  const client = new pg.Client({ connectionString: url.toString(), connectionTimeoutMillis: 3000, query_timeout: 10000 });
  const schema = 'venta_' + randomUUID().replaceAll('-', '');
  await client.connect();
  try {
    await client.query(`CREATE SCHEMA ${schema}; SET search_path TO ${schema}, pg_catalog`);
    const directory = new URL('../db/migrations/', import.meta.url);
    for (const file of (await readdir(directory)).filter((name) => name.endsWith('.sql')).sort()) {
      await client.query(await readFile(new URL(file, directory), 'utf8'));
    }
    const [escuela, coop, otraCoop, alumno] = Array.from({ length: 4 }, () => randomUUID());
    await client.query("INSERT INTO escuela(id,cct_clave,nombre) VALUES ($1,'FICTICIA_V','Escuela V')", [escuela]);
    await client.query("INSERT INTO cooperativa(id,escuela_id,nombre,tipo_titular) VALUES ($1,$3,'A','PERSON'),($2,$3,'B','PERSON')",
      [coop, otraCoop, escuela]);
    await client.query("INSERT INTO estudiante(id,escuela_id,matricula,nombre) VALUES ($1,$2,'V1','Alumno Ficticio')", [alumno, escuela]);
    // Conexiones extra sobre el mismo esquema, para pruebas de concurrencia.
    const extras = [];
    const otra = async () => {
      const c = new pg.Client({ connectionString: url.toString(), connectionTimeoutMillis: 3000, query_timeout: 10000 });
      extras.push(c);
      await c.connect();
      await c.query(`SET search_path TO ${schema}, pg_catalog`);
      return c;
    };
    try { await fn({ client, escuela, coop, otraCoop, alumno, otra }); }
    finally { await Promise.all(extras.map((c) => c.end().catch(() => {}))); }
  } finally {
    try { await client.query(`ROLLBACK; DROP SCHEMA IF EXISTS ${schema} CASCADE`); }
    finally { await client.end(); }
  }
}

const codigo = (promesa) => promesa.then(() => 'ok', (error) => error.code);
const uno = async (db, sql, params = []) => (await db.query(sql, params)).rows[0];
const hash = (token) => createHash('sha256').update(token).digest();

test('credencial: hash de 32 bytes único, sin token crudo, inventario sin alumno y sin NTAG 424 todavía', () => isolated(async ({ client, alumno }) => {
  await client.query("INSERT INTO credencial(tipo,token_hash) VALUES ('QR',$1)", [hash('t1')]);
  await client.query("INSERT INTO credencial(estudiante_id,tipo,token_hash,status,vinculada_en) VALUES ($1,'NFC_NTAG21X',$2,'ACTIVA',now())",
    [alumno, hash('t2')]);
  assert.equal(await codigo(client.query("INSERT INTO credencial(tipo,token_hash) VALUES ('QR',$1)", [hash('t1')])), '23505');
  assert.equal(await codigo(client.query("INSERT INTO credencial(tipo,token_hash) VALUES ('QR',$1)", [Buffer.from('corto')])), '23514');
  assert.equal(await codigo(client.query("INSERT INTO credencial(tipo,token_hash) VALUES ('NFC_NTAG424',$1)", [hash('t3')])), '23514');
  assert.equal(await codigo(client.query("INSERT INTO credencial(tipo,token_hash,status) VALUES ('QR',$1,'ACTIVA')", [hash('t4')])), '23514');
  assert.equal(await codigo(client.query("INSERT INTO credencial(estudiante_id,tipo,token_hash) VALUES ($1,'QR',$2)", [alumno, hash('t5')])), '23514');
  assert.equal(await codigo(client.query("INSERT INTO credencial(estudiante_id,tipo,token_hash,status) VALUES ($1,'QR',$2,'SUSPENDIDA')",
    [alumno, hash('t6')])), '55000', 'solo nace en INVENTARIO o ACTIVA');
  assert.equal(await codigo(client.query("INSERT INTO credencial(tipo,token_hash,uid_hash) VALUES ('QR',$1,$1)", [hash('t7')])), '23514',
    'el UID nunca es el token');
  const fechas = await uno(client, `INSERT INTO credencial(tipo,token_hash,vinculada_en,revocada_en,created_at)
    VALUES ('QR',$1,'2000-01-01','2000-01-01','2000-01-01') RETURNING vinculada_en, revocada_en, created_at > '2000-01-02' AS reloj`, [hash('t8')]);
  assert.deepEqual(fechas, { vinculada_en: null, revocada_en: null, reloj: true }, 'las fechas las fija la BD');
}));

const altaCredencial = async (db, alumno, token, status = alumno ? 'ACTIVA' : 'INVENTARIO') =>
  (await uno(db, 'INSERT INTO credencial(estudiante_id,tipo,token_hash,status,uid_hash) VALUES ($1,$2,$3,$4,$5) RETURNING id',
    [alumno, 'NFC_NTAG21X', hash(token), status, hash('uid-' + token)])).id;

test('credencial: transiciones permitidas, BAJA terminal con revocada_en de la BD', () => isolated(async ({ client, alumno }) => {
  const status = (id, nuevo) => codigo(client.query('UPDATE credencial SET status=$2 WHERE id=$1', [id, nuevo]));
  const fila = (id) => uno(client, 'SELECT status, estudiante_id, vinculada_en, revocada_en FROM credencial WHERE id=$1', [id]);
  const a = await altaCredencial(client, alumno, 'a');
  assert.equal(await status(a, 'INVENTARIO'), '55000', 'ACTIVA→INVENTARIO');
  assert.equal(await status(a, 'SUSPENDIDA'), 'ok');
  assert.equal(await status(a, 'INVENTARIO'), '55000', 'SUSPENDIDA→INVENTARIO');
  assert.equal(await status(a, 'ACTIVA'), 'ok');
  assert.equal(await status(a, 'ACTIVA'), 'ok', 'sin cambio');
  assert.equal(await status(a, 'BAJA'), 'ok');
  const baja = await fila(a);
  assert.equal(baja.estudiante_id, alumno);
  assert.ok(baja.revocada_en instanceof Date && baja.vinculada_en instanceof Date);
  for (const nuevo of ['ACTIVA', 'SUSPENDIDA', 'INVENTARIO', 'BAJA']) assert.equal(await status(a, nuevo), '55000', `BAJA→${nuevo}`);
  assert.equal(await codigo(client.query("UPDATE credencial SET revocada_en=NULL WHERE id=$1", [a])), '55000');

  // M3: una pulsera de inventario sin alumno se da de baja.
  const inv = await altaCredencial(client, null, 'inv');
  assert.equal(await status(inv, 'SUSPENDIDA'), '55000', 'INVENTARIO→SUSPENDIDA');
  assert.equal(await status(inv, 'BAJA'), 'ok');
  assert.equal((await fila(inv)).estudiante_id, null);
  // Vincular inventario fija estudiante_id y vinculada_en; después ya no cambia.
  const v = await altaCredencial(client, null, 'v');
  assert.equal(await codigo(client.query("UPDATE credencial SET estudiante_id=$2, status='ACTIVA' WHERE id=$1", [v, alumno])), 'ok');
  assert.ok((await fila(v)).vinculada_en instanceof Date);
  assert.equal(await status(v, 'SUSPENDIDA'), 'ok');
  assert.equal(await status(v, 'BAJA'), 'ok');
  // El chip de una credencial dada de baja puede volver a darse de alta con token nuevo.
  await client.query("INSERT INTO credencial(tipo,token_hash,uid_hash) VALUES ('NFC_NTAG21X',$1,$2)", [hash('v2'), hash('uid-v')]);
  assert.equal(await codigo(client.query("INSERT INTO credencial(tipo,token_hash,uid_hash) VALUES ('NFC_NTAG21X',$1,$2)",
    [hash('v3'), hash('uid-v')])), '23505', 'un chip en dos credenciales vivas');
  assert.equal(await codigo(client.query('DELETE FROM credencial')), '55000');
}));

test('credencial: alumno, tipo, token y UID inmutables; reasignar es baja y alta', () => isolated(async ({ client, escuela, alumno }) => {
  const otro = randomUUID();
  await client.query("INSERT INTO estudiante(id,escuela_id,matricula,nombre) VALUES ($1,$2,'V2','Alumno Ficticio Dos')", [otro, escuela]);
  const id = await altaCredencial(client, alumno, 'fija');
  const inv = await altaCredencial(client, null, 'inv-fija');
  for (const [sql, params] of [
    ['UPDATE credencial SET estudiante_id=$2 WHERE id=$1', [id, otro]],
    ["UPDATE credencial SET estudiante_id=NULL, status='INVENTARIO' WHERE id=$1", [id]],
    ["UPDATE credencial SET tipo='QR' WHERE id=$1", [id]],
    ['UPDATE credencial SET token_hash=$2 WHERE id=$1', [id, hash('nuevo')]],
    ['UPDATE credencial SET uid_hash=$2 WHERE id=$1', [id, hash('uid-nuevo')]],
    ['UPDATE credencial SET token_hash=$2 WHERE id=$1', [inv, hash('nuevo2')]],
    ['UPDATE credencial SET estudiante_id=$2 WHERE id=$1', [inv, otro]],
  ]) assert.equal(await codigo(client.query(sql, params)), '55000', sql);
  await client.query("UPDATE credencial SET status='BAJA' WHERE id=$1", [id]);
  await altaCredencial(client, otro, 'fija-2');
  assert.equal((await uno(client, "SELECT count(*)::int AS n FROM credencial WHERE status='ACTIVA'")).n, 1);
}));

test('credencial: una sola ACTIVA por alumno, también con altas concurrentes', () => isolated(async ({ client, alumno, otra }) => {
  const s = await altaCredencial(client, alumno, 'previa');
  await client.query("UPDATE credencial SET status='SUSPENDIDA' WHERE id=$1", [s]);
  const [c1, c2] = [await otra(), await otra()];
  await c1.query('BEGIN');
  await c2.query('BEGIN');
  await altaCredencial(c1, alumno, 'c1');
  const segunda = codigo(altaCredencial(c2, alumno, 'c2'));
  await c1.query('COMMIT');
  assert.equal(await segunda, '23505');
  await c2.query('ROLLBACK');
  assert.equal(await codigo(client.query("UPDATE credencial SET status='ACTIVA' WHERE id=$1", [s])), '23505', 'reactivar con otra ACTIVA');
  assert.equal((await uno(client, "SELECT count(*)::int AS n FROM credencial WHERE status='ACTIVA' AND estudiante_id=$1", [alumno])).n, 1);
}));

test('producto: precio entero positivo acotado, catálogo cerrado y sin publicar con sellos', () => isolated(async ({ client, coop }) => {
  const alta = (extra = {}) => {
    const p = { precio: 1500, sellos: '{}', alergenos: '{lacteos}', categoria: 'BEBIDA', publicable: true, ...extra };
    return client.query(`INSERT INTO producto(cooperativa_id,nombre,precio_centavos,sellos,alergenos,categoria,publicable)
      VALUES ($1,'Agua',$2,$3,$4,$5,$6)`, [coop, p.precio, p.sellos, p.alergenos, p.categoria, p.publicable]);
  };
  assert.equal(await codigo(alta()), 'ok');
  assert.equal(await codigo(alta({ precio: 0 })), '23514');
  assert.equal(await codigo(alta({ precio: 1_000_001 })), '23514');
  assert.equal(await codigo(alta({ precio: 1.5 })), '22P02');
  assert.equal(await codigo(alta({ categoria: 'DULCE' })), '23514');
  assert.equal(await codigo(alta({ alergenos: '{mariscos}' })), '23514');
  assert.equal(await codigo(alta({ sellos: '{exceso_azucares}' })), '23514');
  assert.equal(await codigo(alta({ sellos: '{exceso_azucares}', publicable: false })), 'ok');
}));

test('detalle_venta: solo de una COMPRA de la misma cooperativa, cuadra con el monto, inmutable y serializado', () => isolated(async ({ client, escuela, coop, otraCoop, alumno, otra }) => {
  const producto = async (cooperativa) => (await uno(client, `INSERT INTO producto(cooperativa_id,nombre,precio_centavos,categoria,publicable)
    VALUES ($1,'Fruta',500,'FRUTA',true) RETURNING id`, [cooperativa])).id;
  const [p, ajeno] = [await producto(coop), await producto(otraCoop)];
  await client.query(`INSERT INTO cuenta_ledger(escuela_id,cooperativa_id,estudiante_id,tipo) VALUES ($1,$2,$3,'ANTICIPO_ALUMNO'),
    ($1,$2,NULL,'BANCO'), ($1,$2,NULL,'INGRESO_VENTAS')`, [escuela, coop, alumno]);
  const cuenta = async (tipo) => (await uno(client, 'SELECT id FROM cuenta_ledger WHERE cooperativa_id=$1 AND tipo=$2', [coop, tipo])).id;
  const [anticipo, banco, ingreso] = [await cuenta('ANTICIPO_ALUMNO'), await cuenta('BANCO'), await cuenta('INGRESO_VENTAS')];
  const mover = async (tipo, monto, debito, credito, detalle) => {
    await client.query('BEGIN');
    try {
      const { id } = await uno(client, `INSERT INTO transaccion(escuela_id,cooperativa_id,estudiante_id,tipo,idempotency_key,monto_centavos)
        VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [escuela, coop, alumno, tipo, randomUUID(), monto]);
      await client.query(`INSERT INTO asiento_contable(transaccion_id,cooperativa_id,cuenta_ledger_id,tipo_asiento,monto_centavos)
        VALUES ($1,$2,$3,'DEBITO',$5), ($1,$2,$4,'CREDITO',$5)`, [id, coop, debito, credito, monto]);
      for (const [producto, cantidad, precio] of detalle) {
        await client.query(`INSERT INTO detalle_venta(transaccion_id,cooperativa_id,producto_id,cantidad,precio_unitario_centavos)
          VALUES ($1,$2,$3,$4,$5)`, [id, coop, producto, cantidad, precio]);
      }
      await client.query('COMMIT');
      return id;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
  };
  await mover('RECARGA_CODI', 5000, banco, anticipo, []);
  const compra = await mover('COMPRA', 1000, anticipo, ingreso, [[p, 2, 500]]);
  assert.equal(await codigo(mover('COMPRA', 1000, anticipo, ingreso, [[p, 1, 500]])), '23514', 'no cuadra');
  assert.equal(await codigo(mover('COMPRA', 500, anticipo, ingreso, [[ajeno, 1, 500]])), '23503', 'producto de otra cooperativa');
  assert.equal(await codigo(mover('RECARGA_CODI', 500, banco, anticipo, [[p, 1, 500]])), '23514', 'solo COMPRA');
  assert.equal(await codigo(mover('COMPRA', 1000, anticipo, ingreso, [[p, 1, 500], [p, 1, 500]])), '23505', 'producto repetido');
  assert.equal(await codigo(mover('COMPRA', 500, anticipo, ingreso, [[p, 51, 500]])), '23514', 'cantidad fuera de rango');
  assert.equal(await codigo(client.query('UPDATE detalle_venta SET cantidad=1 WHERE transaccion_id=$1', [compra])), '55000');
  assert.equal(await codigo(client.query('DELETE FROM detalle_venta')), '55000');
  assert.equal((await uno(client, 'SELECT count(*)::int AS n FROM detalle_venta')).n, 1);

  // Concurrencia: dos transacciones agregan detalle a la misma COMPRA sin detalle. Sin el bloqueo de la
  // transacción ambas verían solo su partida (500 = 500) y la compra quedaría con detalle doble.
  const sola = await mover('COMPRA', 500, anticipo, ingreso, []);
  const otroProducto = await producto(coop);
  const [c1, c2] = [await otra(), await otra()];
  const detalle = async (c, prod) => {
    await c.query('BEGIN');
    await c.query(`INSERT INTO detalle_venta(transaccion_id,cooperativa_id,producto_id,cantidad,precio_unitario_centavos)
      VALUES ($1,$2,$3,1,500)`, [sola, coop, prod]);
    await c.query('SET CONSTRAINTS ALL IMMEDIATE');
  };
  await detalle(c1, p);
  const segunda = codigo(detalle(c2, otroProducto));
  const espera = await Promise.race([segunda.then(() => 'terminó'), new Promise((r) => setTimeout(() => r('esperando'), 300))]);
  assert.equal(espera, 'esperando', 'la segunda espera el bloqueo de la primera');
  await c1.query('COMMIT');
  assert.equal(await segunda, '23514', 'la segunda ve la partida de la primera y no cuadra');
  await c2.query('ROLLBACK');
  assert.equal((await uno(client, 'SELECT count(*)::int AS n FROM detalle_venta WHERE transaccion_id=$1', [sola])).n, 1);
}));
