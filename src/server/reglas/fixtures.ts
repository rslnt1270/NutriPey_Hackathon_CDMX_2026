// Solo para pruebas de Pagos (#10, #12): reglas.md §6. Nunca se importa fuera de tests/ ni desde
// src/server/ledger/index.ts; se inyecta con crearCobrar({ evaluador }).
import type { DatosReglas, EntradaReglas, EvaluadorReglas, ResultadoReglas } from './tipos.ts';

/**
 * Evaluador determinista: devuelve las respuestas en orden, una por llamada. Cada respuesta puede
 * ser un resultado fijo o una función de los datos (p. ej. para devolver los precios leídos).
 * Si se agotan, lanza: una prueba que llama más veces de las previstas falla de forma visible.
 */
export function evaluadorFijo(
  respuestas: (ResultadoReglas | ((datos: DatosReglas, entrada: EntradaReglas) => ResultadoReglas))[],
): EvaluadorReglas & { llamadas: { datos: DatosReglas; entrada: EntradaReglas }[] } {
  const pendientes = [...respuestas];
  const llamadas: { datos: DatosReglas; entrada: EntradaReglas }[] = [];
  const evaluador = (datos: DatosReglas, entrada: EntradaReglas): ResultadoReglas => {
    llamadas.push({ datos, entrada });
    const r = pendientes.shift();
    if (r === undefined) throw new Error('evaluadorFijo: sin respuestas restantes');
    return typeof r === 'function' ? r(datos, entrada) : r;
  };
  return Object.assign(evaluador, { llamadas });
}
