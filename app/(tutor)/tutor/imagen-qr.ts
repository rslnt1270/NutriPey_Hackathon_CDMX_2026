import qrcode from 'qrcode-generator';

// Capacidad máxima de QR versión 40, corrección M, en modo byte.
const MAX_BYTES = 2331;

export function crearImagenQr(contenido: string): string | null {
  if (!contenido.length || contenido.length > MAX_BYTES) return null;
  const bytes = new TextEncoder().encode(contenido);
  if (bytes.length > MAX_BYTES) return null;

  const codigo = qrcode(0, 'M');
  // La biblioteca toma el byte bajo de cada carácter en modo Byte.
  codigo.addData(String.fromCharCode(...bytes), 'Byte');
  codigo.make();
  return codigo.createDataURL(6, 24);
}
