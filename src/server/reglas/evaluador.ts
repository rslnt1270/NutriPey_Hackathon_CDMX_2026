// Evaluador de reglas del cobro (#84, parte de #17). docs/contratos/reglas.md §2, §4 y §5.
// Función pura y síncrona: no recibe ni importa pg, pool, SQL ni módulos de valor del ledger.
// Pagos la llama dentro de la transacción de `cobrar` (#10) con los datos ya leídos.
// Si los datos están corruptos o exceden los tamaños, lanza: Pagos hace rollback y ErrorInterno.
// Ningún mensaje de error contiene códigos de alérgeno, categorías ni reglas del alumno.
import { MAX_ALERGENOS, claveDeEntorno, descifrarAlergenos } from './cifrado.ts';
import type { DatosReglas, EntradaReglas, EvaluadorReglas, ReglaBloqueo, ResultadoReglas } from './tipos.ts';

/** Límites del contrato (ledger.md §1) y del catálogo de una cooperativa (reglas.md §4). */
export const MAX_PARTIDAS = 20;
export const MAX_CANTIDAD = 50;
export const MAX_PRODUCTOS = 500;

export class ErrorDatosReglas extends Error {
  constructor(mensaje = 'Datos de reglas inválidos') {
    super(mensaje);
    this.name = 'ErrorDatosReglas';
  }
}

const texto = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 64;
const enteroEn = (v: unknown, min: number, max = Number.MAX_SAFE_INTEGER): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;

function listaDeTextos(v: unknown, max: number): string[] {
  if (!Array.isArray(v) || v.length > max || !v.every(texto)) throw new ErrorDatosReglas();
  return v;
}

function validarEntrada(entrada: EntradaReglas) {
  const items = entrada?.items;
  if (!Array.isArray(items) || items.length < 1 || items.length > MAX_PARTIDAS) throw new ErrorDatosReglas('Partidas inválidas');
  const vistos = new Set<string>();
  for (const it of items) {
    if (!texto(it?.productoId) || !enteroEn(it.cantidad, 1, MAX_CANTIDAD) || vistos.has(it.productoId)) {
      throw new ErrorDatosReglas('Partidas inválidas');
    }
    vistos.add(it.productoId);
  }
  return items;
}

function validarDatos(datos: DatosReglas) {
  if (!Array.isArray(datos?.productos) || datos.productos.length > MAX_PRODUCTOS) throw new ErrorDatosReglas();
  if (typeof datos.consentimientoSaludVigente !== 'boolean') throw new ErrorDatosReglas();
  const productos = new Map<string, DatosReglas['productos'][number]>();
  for (const p of datos.productos) {
    // El precio 0 no está permitido en el MVP (reglas.md §3, paso 6).
    if (!texto(p?.productoId) || productos.has(p.productoId) || !enteroEn(p.precioCentavos, 1)
      || typeof p.publicable !== 'boolean' || typeof p.disponible !== 'boolean' || !texto(p.categoria)) {
      throw new ErrorDatosReglas();
    }
    listaDeTextos(p.alergenos, MAX_ALERGENOS);
    productos.set(p.productoId, p);
  }
  const r = datos.regla;
  if (r !== null) {
    if (typeof r !== 'object' || !(r.alergenosProhibidosCifrado === null || r.alergenosProhibidosCifrado instanceof Uint8Array)
      || !(r.topeDiarioCentavos === null || enteroEn(r.topeDiarioCentavos, 0))) {
      throw new ErrorDatosReglas();
    }
    // Sin tope propio: el contrato no limita categorías; un límite aquí bloquearía todos sus cobros.
    listaDeTextos(r.categoriasBloqueadas, Number.MAX_SAFE_INTEGER);
  }
  return productos;
}

/** Evaluador con el descifrado inyectado (para pruebas). En producción se usa `evaluarReglas`. */
export function crearEvaluador(descifrar: (cifrado: Uint8Array) => string[]): EvaluadorReglas {
  return (datos, entrada): ResultadoReglas => {
    const items = validarEntrada(entrada);
    const productos = validarDatos(datos);

    // 1. Disponibilidad, antes que las reglas del tutor (§5).
    const noDisponibles = items.filter((it) => {
      const p = productos.get(it.productoId);
      return !p || !p.publicable || !p.disponible;
    }).map((it) => it.productoId);
    if (noDisponibles.length > 0) return { ok: false, motivo: 'PRODUCTO_NO_DISPONIBLE', productos: noDisponibles };

    const regla = datos.regla;
    if (regla) {
      // 2. Alérgenos solo con consentimiento DATOS_SALUD vigente; sin él ni se descifran.
      const prohibidos = datos.consentimientoSaludVigente && regla.alergenosProhibidosCifrado
        ? new Set(descifrar(regla.alergenosProhibidosCifrado)) : new Set<string>();
      const categorias = new Set(regla.categoriasBloqueadas);
      const bloqueados: string[] = [];
      const reglas = new Set<ReglaBloqueo>();
      const conteo = new Set<string>();
      for (const it of items) {
        const p = productos.get(it.productoId)!;
        const alergenos = p.alergenos.filter((a) => prohibidos.has(a));
        const porCategoria = categorias.has(p.categoria);
        if (alergenos.length > 0) { reglas.add('ALERGENO'); alergenos.forEach((a) => conteo.add(a)); }
        if (porCategoria) reglas.add('CATEGORIA');
        if (alergenos.length > 0 || porCategoria) bloqueados.push(it.productoId);
      }
      // 3. Todos los bloqueos en una sola respuesta.
      if (bloqueados.length > 0) {
        return { ok: false, motivo: 'PRODUCTO_BLOQUEADO', productos: bloqueados,
          reglas: (['ALERGENO', 'CATEGORIA'] as const).filter((r) => reglas.has(r)), alergenosParaConteo: [...conteo].sort() };
      }
    }

    // 4. Precios siempre del servidor; el tope lo aplica Pagos con el gasto del día.
    return {
      ok: true,
      lineas: items.map((it) => ({ productoId: it.productoId, cantidad: it.cantidad, precioUnitarioCentavos: productos.get(it.productoId)!.precioCentavos })),
      topeDiarioCentavos: regla?.topeDiarioCentavos ?? null,
    };
  };
}

/** Evaluador real: descifra con NUTRIPEY_CLAVE_ALERGENOS. Lo inyecta `cobrar` (#10). */
export const evaluarReglas: EvaluadorReglas = (datos, entrada) =>
  crearEvaluador((cifrado) => descifrarAlergenos(cifrado, claveDeEntorno()))(datos, entrada);
