export async function insertarDetalleCompra(db, compraId, cooperativaId, monto) {
  await db.query(`WITH producto_prueba AS (
    INSERT INTO producto(cooperativa_id,nombre,precio_centavos,categoria,publicable)
    VALUES ($2,'Fruta de prueba',$3,'FRUTA',true) RETURNING id)
    INSERT INTO detalle_venta(transaccion_id,cooperativa_id,producto_id,cantidad,precio_unitario_centavos)
    SELECT $1,$2,id,1,$3 FROM producto_prueba`, [compraId, cooperativaId, monto]);
}
