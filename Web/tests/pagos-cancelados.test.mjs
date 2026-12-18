import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

/**
 * Revisión final (18-dic-2026): con la decisión A los montos ya se ven aunque
 * siga el Hold, y un pago CANCELADO salía en "Últimos movimientos" como
 * "−$1,160" aunque el saldo ya no lo cuenta. Cada lectura del estado de
 * cuenta trae pago_estado y pasa por sinPagosCancelados (lib/cobro.mjs, que
 * tiene su propia prueba). Estos módulos importan cosas de Next/Expo y no se
 * pueden cargar en Node: se revisa su código.
 */
const LECTORES = [
  ["Web/lib/datos-panel.js", "resumen del portal"],
  ["Web/lib/apps-servidor.js", "ficha del cliente en el panel"],
  ["App IOS/src/datos-remoto.js", "misMovimientos iOS"],
  ["App Android/src/datos-remoto.js", "misMovimientos Android"],
];

for (const [ruta, que] of LECTORES) {
  test(`${que}: no enseña los pagos cancelados`, () => {
    const fuente = readFileSync(new URL(`../../${ruta}`, import.meta.url), "utf8");
    assert.match(fuente, /sinPagosCancelados\(/, `${ruta} debe filtrar con sinPagosCancelados`);
    assert.match(fuente, /select\("[^"]*concepto[^"]*pago_estado|select\("[^"]*pago_estado[^"]*concepto/, `${ruta} debe pedir pago_estado`);
  });
}
