// Pagos que la oficina genera al cliente (18-dic-2026, db/035). La lógica es
// COPIA de Web/lib/cobro.mjs (src/web/cobro.mjs); aquí se prueba que la app
// la tiene y que da lo mismo que la web.
import { test } from "node:test";
import assert from "node:assert/strict";
import { estadoDePago, resumenAbonos, pagosParaCliente, mensajePushPago } from "../src/web/cobro.mjs";

test("estadoDePago: vencido con la fecha de Reynosa, abono no es pago", () => {
  const pago = { tipo: "cargo", pago_estado: "pendiente", fecha_limite: "2026-12-17" };
  assert.equal(estadoDePago(pago, "2026-12-18"), "vencido");
  assert.equal(estadoDePago({ ...pago, fecha_limite: "2026-12-18" }, "2026-12-18"), "pendiente");
  assert.equal(estadoDePago({ tipo: "abono", pago_estado: null }, "2026-12-18"), null);
});

test("resumenAbonos: solo lo aplicado de ese pago", () => {
  assert.deepEqual(resumenAbonos({ id: "p", monto: 1160 }, [
    { pago_id: "p", estado: "aplicada", monto: 500 },
    { pago_id: "p", estado: "por-verificar", monto: 660 },
  ]), { abonado: 500, falta: 660 });
});

test("pagosParaCliente: sin cancelados y los vivos primero", () => {
  const r = pagosParaCliente([
    { id: "p1", tipo: "cargo", concepto: "Nov", monto: "900", pago_estado: "pagado", fecha_limite: "2026-11-20" },
    { id: "p2", tipo: "cargo", concepto: "Dic", monto: "1160", pago_estado: "pendiente", fecha_limite: "2026-12-25" },
    { id: "p3", tipo: "cargo", concepto: "X", monto: "1", pago_estado: "cancelado", fecha_limite: "2026-12-25" },
  ], "2026-12-18");
  assert.deepEqual(r.map((p) => p.id), ["p2", "p1"]);
});

test("la notificación de pago abre el pago", () => {
  assert.deepEqual(mensajePushPago({ id: "p", total: 1624, fechaLimite: "2026-12-25" }).datos, { tipo: "pago", id: "p" });
});

import { destinoDeNotificacion } from "../src/push-destino.mjs";
import { readFileSync } from "node:fs";

test("tocar la notificación de un pago abre Saldo con ese pago (solo al cliente)", () => {
  assert.deepEqual(destinoDeNotificacion({ tipo: "pago", id: "p" }, "cliente", 123),
    { pantalla: "TabsCliente", params: { screen: "Saldo", params: { pago: "p", recargar: 123 } } });
  assert.equal(destinoDeNotificacion({ tipo: "pago", id: "p" }, "chofer"), null);
  assert.equal(destinoDeNotificacion({ tipo: "pago", id: "p" }, "admin"), null);
});

test("el Hold de la app ya no dice que no se generan cobros (decisión A, 18-dic-2026)", () => {
  const texto = readFileSync(new URL("../src/estado-sistema.js", import.meta.url), "utf8");
  assert.doesNotMatch(texto, /Todavía no se generan cobros/);
  assert.match(texto, /El cotizador estará disponible muy pronto/);
});
