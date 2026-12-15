// Geometría del QR de la recarga CoDi (#164), sin React para poder probarla con Node.
// Dibujada en el dispositivo con qrcode-generator (#97): el contenido del QR no sale del navegador.
import qrcode from 'qrcode-generator';

const ZONA_SILENCIOSA = 4;

/** Ruta SVG con un cuadrado por módulo oscuro, o null si el texto no cabe en un QR. */
export function rutaDelQr(texto: string): { ruta: string; lado: number } | null {
  try {
    const qr = qrcode(0, 'M');
    qr.addData(texto);
    qr.make();
    const n = qr.getModuleCount();
    let ruta = '';
    for (let f = 0; f < n; f++) for (let c = 0; c < n; c++) if (qr.isDark(f, c)) ruta += `M${c + ZONA_SILENCIOSA} ${f + ZONA_SILENCIOSA}h1v1h-1z`;
    return { ruta, lado: n + 2 * ZONA_SILENCIOSA };
  } catch {
    return null;
  }
}
