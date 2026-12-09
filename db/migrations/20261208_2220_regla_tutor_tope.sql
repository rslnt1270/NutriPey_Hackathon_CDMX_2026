-- #79: primer campo de la regla del tutor, según docs/02_modelo_de_datos.md.
BEGIN;
CREATE TABLE regla_tutor (
    estudiante_id uuid PRIMARY KEY REFERENCES estudiante(id),
    tope_diario_centavos bigint CHECK (tope_diario_centavos BETWEEN 0 AND 9007199254740991)
);
COMMIT;
