// Imagen escaneable del QR de la recarga CoDi (#164). La geometría vive en qr-ruta.ts.
import { rutaDelQr } from './qr-ruta.ts';

export function QrImagen({ texto }: { texto: string }) {
  const qr = rutaDelQr(texto);
  if (!qr) return <p role="alert">No se pudo dibujar el QR. Usa el código de texto de abajo.</p>;
  return (
    <svg role="img" aria-label="Código QR de la recarga CoDi. Escanéalo desde la app de tu banco."
      viewBox={`0 0 ${qr.lado} ${qr.lado}`} width="256" height="256" shapeRendering="crispEdges"
      style={{ display: 'block', maxWidth: '100%', height: 'auto', background: '#fff' }}>
      <rect width={qr.lado} height={qr.lado} fill="#fff" />
      <path d={qr.ruta} fill="#000" />
    </svg>
  );
}
