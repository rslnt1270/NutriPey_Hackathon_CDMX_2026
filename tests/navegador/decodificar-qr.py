"""Ejecutar con Python, OpenCV y Pillow desde el worktree del PR de QR."""
from base64 import b64decode
from io import BytesIO
from pathlib import Path
from subprocess import check_output

import cv2
import numpy as np
from PIL import Image

raiz = Path(__file__).resolve().parents[2]
texto = 'Recarga simulada · piñata 🍊'
programa = """
import { crearImagenQr } from './app/(tutor)/tutor/imagen-qr.ts';
process.stdout.write(crearImagenQr(process.argv[1]));
"""
uri = check_output(['node', '--input-type=module', '-e', programa, texto], cwd=raiz)
imagen = Image.open(BytesIO(b64decode(uri.split(b',', 1)[1]))).convert('L')
contenido, puntos, _ = cv2.QRCodeDetector().detectAndDecode(np.asarray(imagen))
assert puntos is not None and contenido.encode('utf-8') == texto.encode('utf-8')
