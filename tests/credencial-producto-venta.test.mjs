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
    await fn({ client, escuela, coop, otraCoop, alumno });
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

test('detalle_venta: solo de una COMPRA de la misma cooperativa, cuadra con el monto e inmutable', () => isolated(async ({ client, escuela, coop, otraCoop, alumno }) => {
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
}));
