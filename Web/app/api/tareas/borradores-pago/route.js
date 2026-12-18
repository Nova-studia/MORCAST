/**
 * PAGOS AUTOMÁTICOS EN BORRADOR (db/036, 18-dic-2026).
 *
 * La llama una tarea programada de Vercel cada mañana (`Web/vercel.json`,
 * 12:00 UTC = 6 am de Reynosa). Arma los borradores de los periodos que ya
 * terminaron y avisa a la oficina; el cliente no se entera hasta que se
 * aprueban. Todo el trabajo está en `lib/borradores-servidor.mjs`.
 *
 * Mismo candado que `purgar-empleo`: sin CRON_SECRET puesto, la ruta queda
 * cerrada (no abierta).
 */
import { supabaseServidor, haySupabase } from "@/lib/supabase";
import { registrar } from "@/lib/bitacora";
import { hayResend, correoBorradoresListos } from "@/lib/correo";
import { enviarPush, tokensDeUsuarios, usuariosOficina } from "@/lib/push.mjs";
import { armarBorradoresCon } from "@/lib/borradores-servidor.mjs";

export async function GET(peticion) {
  const autorizacion = peticion.headers.get("authorization");
  if (!process.env.CRON_SECRET || autorizacion !== `Bearer ${process.env.CRON_SECRET}`) {
    return Response.json({ ok: false }, { status: 401 });
  }
  if (!haySupabase()) return Response.json({ ok: true, demo: true });

  const r = await armarBorradoresCon({
    sb: supabaseServidor(),
    anotar: registrar,
    deps: { hayResend, correoBorradoresListos, enviarPush, tokensDeUsuarios, usuariosOficina },
  });
  console.log("[borradores] tarea:", JSON.stringify({
    ok: r.ok, creados: r.creados.length, omitidos: r.omitidos, descartadosSolos: r.descartadosSolos, errores: r.errores,
  }));
  return Response.json({ ok: r.ok, creados: r.creados.length, omitidos: r.omitidos, errores: r.errores.length },
    { status: r.ok ? 200 : 500 });
}
