-- #75: conservar evidencia incompleta y ofrecer una bandeja operativa de revisión.
BEGIN;
SELECT set_config('search_path', format('%I, pg_catalog, pg_temp', current_schema()), true);

ALTER TABLE incidencia_pago
    ADD COLUMN webhook_id text UNIQUE REFERENCES webhook_evento(webhook_id),
    ALTER COLUMN pey_transaction_id DROP NOT NULL,
    DROP CONSTRAINT incidencia_pago_check,
    ADD CONSTRAINT incidencia_pago_identidad CHECK (pey_transaction_id IS NOT NULL OR webhook_id IS NOT NULL),
    ADD CONSTRAINT incidencia_pago_origen CHECK (
        (webhook_id IS NULL AND ((motivo = 'RECARGA_NO_ENCONTRADA') = (recarga_id IS NULL)))
        OR (webhook_id IS NOT NULL AND fuente = 'WEBHOOK' AND motivo = 'REVISION_MANUAL' AND recarga_id IS NULL)
    );

-- El ledger ya creó una incidencia si el rechazo tenía evidencia utilizable.
-- Si no hay transactionId válido, el identificador del evento firmado conserva
-- la trazabilidad sin inventar un identificador de pago.
CREATE FUNCTION registrar_incidencia_webhook(e webhook_evento) RETURNS void
LANGUAGE sql SET search_path FROM CURRENT AS $$
    INSERT INTO incidencia_pago (pey_transaction_id, webhook_id, fuente, motivo, bank_account_id, created_at)
    SELECT CASE WHEN jsonb_typeof(e.payload->'transactionId') = 'string'
                     AND length(e.payload->>'transactionId') BETWEEN 1 AND 200 THEN e.payload->>'transactionId' END,
           e.webhook_id, 'WEBHOOK', 'REVISION_MANUAL',
           CASE WHEN jsonb_typeof(e.payload->'bankAccountId') = 'string'
                     AND length(e.payload->>'bankAccountId') BETWEEN 1 AND 200 THEN e.payload->>'bankAccountId' END,
           e.recibido_en
    WHERE e.resultado = 'INCIDENCIA' AND e.tipo IN ('codi.qr.payment_received', 'codi.pn.payment_received')
    ON CONFLICT DO NOTHING
$$;
REVOKE ALL ON FUNCTION registrar_incidencia_webhook(webhook_evento) FROM PUBLIC;

-- La app solo tiene UPDATE acotado de webhook_evento. El trigger puede insertar
-- la referencia nueva sin concederle escritura directa sobre esa referencia.
CREATE FUNCTION completar_incidencia_webhook() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path FROM CURRENT AS $$
BEGIN
    PERFORM registrar_incidencia_webhook(NEW);
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION completar_incidencia_webhook() FROM PUBLIC;
CREATE TRIGGER webhook_incidencia AFTER UPDATE ON webhook_evento
    FOR EACH ROW WHEN (NEW.resultado = 'INCIDENCIA') EXECUTE FUNCTION completar_incidencia_webhook();

SELECT registrar_incidencia_webhook(e) FROM webhook_evento e
WHERE resultado = 'INCIDENCIA' AND tipo IN ('codi.qr.payment_received', 'codi.pn.payment_received')
ORDER BY recibido_en, webhook_id;

-- La confirmación de la acreditación retira el pago de la bandeja de forma
-- atómica, incluso si una entrega concurrente inserta la incidencia después.
-- La fila histórica inmutable conserva el motivo y la fecha originales.
CREATE VIEW incidencia_pago_pendiente WITH (security_invoker = true) AS
SELECT i.* FROM incidencia_pago i
WHERE NOT (
    (i.motivo = 'RECARGA_NO_ENCONTRADA' OR i.webhook_id IS NOT NULL)
    AND EXISTS (SELECT FROM acreditacion_recarga a WHERE a.pey_transaction_id = i.pey_transaction_id)
);
COMMIT;
