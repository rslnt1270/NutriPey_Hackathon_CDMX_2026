import type { Metadata } from 'next';
import { Caja } from './caja.tsx';

export const metadata: Metadata = { title: 'NutriPey · Caja' };

export default function PaginaCaja() {
  return <Caja />;
}
