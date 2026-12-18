/**
 * Supabase falso con tablas en memoria. Entiende los filtros que usa
 * pagos-servidor y borradores-servidor (eq, neq, in, gte, lte, lt, is/not is
 * null), deja inyectar errores por "tabla:op" y simula llaves únicas
 * (`unicos: { tabla: [columnas] }`).
 */
export function falso(tablas = {}, errores = {}, { unicos = {}, tope = Infinity } = {}) {
  const db = Object.fromEntries(Object.entries(tablas).map(([t, filas]) => [t, filas.map((f) => ({ ...f }))]));
  const ops = [];
  let n = 0;
  const cadena = (tabla, op, valor) => {
    const filtros = [];
    const q = {
      eq(c, v) { filtros.push((f) => f[c] === v); return this; },
      neq(c, v) { filtros.push((f) => f[c] !== v); return this; },
      in(c, v) { filtros.push((f) => v.includes(f[c])); return this; },
      gte(c, v) { filtros.push((f) => f[c] >= v); return this; },
      lte(c, v) { filtros.push((f) => f[c] <= v); return this; },
      lt(c, v) { filtros.push((f) => f[c] < v); return this; },
      is(c, v) { filtros.push((f) => (f[c] ?? null) === v); return this; },
      not(c, o, v) { filtros.push((f) => (f[c] ?? null) !== v); return this; },
      order() { return this; },
      range(desde, hasta) { this._rango = [desde, hasta]; return this; },
      limit() { return this; },
      select() { this._devolver = true; return this; },
      maybeSingle() { this._uno = true; return this; },
      single() { this._uno = true; this._estricto = true; return this; },
      then(ok, mal) {
        ops.push(`${tabla}:${op}`);
        const err = errores[`${tabla}:${op}`];
        if (err) return Promise.resolve({ data: null, error: { message: err } }).then(ok, mal);
        db[tabla] ||= [];
        const pasa = (f) => filtros.every((fn) => fn(f));
        let filas;
        if (op === "select") {
          filas = db[tabla].filter(pasa);
          // Supabase entrega `tope` filas como máximo si no se pide un rango.
          filas = this._rango ? filas.slice(this._rango[0], this._rango[1] + 1) : filas.slice(0, tope);
        }
        else if (op === "insert") {
          const nuevas = (Array.isArray(valor) ? valor : [valor]).map((v) => ({ id: `nuevo-${++n}`, creado: "2026-12-18T18:00:00Z", ...v }));
          const llave = unicos[tabla];
          const choca = (nv) => llave.every((c) => nv[c] != null) && db[tabla].some((f) => llave.every((c) => f[c] === nv[c]));
          if (llave && nuevas.some(choca)) {
            const nombre = `${tabla}_${llave.join("_")}_key`;
            return Promise.resolve({ data: null, error: { message: `duplicate key value violates unique constraint "${nombre}"` } }).then(ok, mal);
          }
          db[tabla].push(...nuevas);
          filas = nuevas;
        } else if (op === "update") {
          filas = db[tabla].filter(pasa);
          for (const f of filas) Object.assign(f, valor);
        }
        const data = this._uno ? (filas[0] ?? null) : filas;
        const error = this._estricto && !filas.length ? { message: "no rows" } : null;
        return Promise.resolve({ data, error }).then(ok, mal);
      },
    };
    return q;
  };
  return {
    db, ops,
    from: (t) => ({
      select: () => cadena(t, "select"),
      update: (v) => cadena(t, "update", v),
      insert: (v) => cadena(t, "insert", v),
    }),
  };
}

