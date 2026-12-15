// Imagen escaneable del QR de la recarga CoDi (#164). La geometría vive en qr-ruta.ts.
// El QR CoDi real ronda 470 caracteres (≈81 módulos con la zona silenciosa): a 360 px quedan
// ≈4.4 px por módulo en una pantalla 1x; a 256 px (≈3 px) un lector no lo decodificaba.
import { rutaDelQr } from './qr-ruta.ts';

export function QrImagen({ texto }: { texto: string }) {
  const qr = rutaDelQr(texto);
  if (!qr) return <p role="alert">No se pudo dibujar el QR. Usa el código de texto de abajo.</p>;
  return (
    <svg role="img" aria-label="Código QR de la recarga CoDi. Escanéalo desde la app de tu banco."
      viewBox={`0 0 ${qr.lado} ${qr.lado}`} width="360" height="360" shapeRendering="crispEdges"
      style={{ display: 'block', width: '100%', maxWidth: 360, height: 'auto', margin: '0 auto', background: '#fff' }}>
      <rect width={qr.lado} height={qr.lado} fill="#fff" />
      <path d={qr.ruta} fill="#000" />
    </svg>
  );
}
