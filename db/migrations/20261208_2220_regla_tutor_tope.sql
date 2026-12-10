-- #79: primera parte de REGLA_TUTOR (docs/02_modelo_de_datos.md): solo el tope diario.
-- Campus agrega en su migración alergenos_prohibidos_cifrado, categorias_bloqueadas y updated_at.
-- Sin fila o tope NULL significa sin tope; 0 bloquea toda compra.
BEGIN;
CREATE TABLE regla_tutor (
    estudiante_id uuid PRIMARY KEY REFERENCES estudiante(id),
    tope_diario_centavos bigint CHECK (tope_diario_centavos BETWEEN 0 AND 9007199254740991)
);
COMMIT;
