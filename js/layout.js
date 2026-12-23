// La pantalla se reparte en celdas fijas, una por voz: la principal en el
// centro y las demás alrededor. Con 9 voces cada una es 1/9 de la pantalla.

/** Orden de encendido: primero el centro, después lo más cercano, en sentido horario desde arriba. */
function ordenar(rects, W, H) {
  const k = (r) => {
    const x = (r.x + r.w / 2) / W - 0.5, y = (r.y + r.h / 2) / H - 0.5;
    const ang = Math.atan2(x, -y);
    return [Math.round(Math.hypot(x, y) * 1000), ang < -1e-6 ? ang + Math.PI * 2 : ang];
  };
  return rects.map((r) => ({ r, k: k(r) })).sort((a, b) => a.k[0] - b.k[0] || a.k[1] - b.k[1]).map((o) => o.r);
}

/** Filas de celdas que tapan toda la pantalla (o columnas, si `giro`). */
function filas(cuentas, W, H, giro) {
  const out = [], R = cuentas.length;
  cuentas.forEach((m, r) => {
    for (let c = 0; c < m; c++) {
      out.push(giro
        ? { x: (r * W) / R, y: (c * H) / m, w: W / R, h: H / m }
        : { x: (c * W) / m, y: (r * H) / R, w: W / m, h: H / R });
    }
  });
  return out;
}

function puntaje(rects, sobra) {
  const areas = rects.map((r) => r.w * r.h);
  const media = areas.reduce((a, b) => a + b, 0) / areas.length;
  const desvio = Math.sqrt(areas.reduce((s, a) => s + (a - media) ** 2, 0) / areas.length) / media;
  // una cara entra bien en celdas casi cuadradas o un poco verticales
  const forma = rects.reduce((s, r) => s + Math.abs(Math.log(r.w / r.h / 0.9)), 0) / rects.length;
  return forma + desvio * 0.6 + sobra * 0.35;
}

const memo = new Map();

/**
 * Celdas para n voces en W×H; la primera es la principal.
 * igual = todas del mismo tamaño (con algunas cantidades no hay un centro exacto).
 */
export function celdas(n, W, H, igual = false) {
  if (n <= 0) return [];
  if (n === 1) return [{ x: 0, y: 0, w: W, h: H }];
  const clave = [n, W, H, igual].join();
  if (memo.has(clave)) return memo.get(clave);
  let mejor = null;
  const probar = (rects, sobra = 0, extra = 0) => {
    const p = puntaje(rects, sobra) + extra;
    if (!mejor || p < mejor.p - 1e-9) mejor = { p, rects };
  };
  // 9 (3×3), 15 y 25 llenan justo una grilla con centro: todas iguales y la principal en el medio
  const justa = { 9: [3, 3], 15: H > W ? [3, 5] : [5, 3], 25: [5, 5] }[n];
  if (justa) {
    probar(filas(new Array(justa[1]).fill(justa[0]), W, H, false));
  } else if (!igual && n > 2) {
    for (const giro of [false, true]) {
      for (let R = 1; R <= 7; R += 2) {
        for (let m = 1; m <= n; m += 2) {
          const resto = n - m;
          if (R === 1 ? resto : resto < R - 1) continue;
          const cuentas = new Array(R).fill(0), medio = (R - 1) / 2;
          cuentas[medio] = m;
          // las demás se reparten de afuera hacia adentro, abajo primero
          const orden = [];
          for (let i = 0; i < medio; i++) orden.push(R - 1 - i, i);
          for (let i = 0; i < resto; i++) cuentas[orden[i % orden.length]]++;
          const rects = filas(cuentas, W, H, giro);
          const max = Math.max(...rects.map((r) => r.w * r.h));
          const ppal = ordenar(rects, W, H)[0];
          probar(rects, 0, (1 - (ppal.w * ppal.h) / max) * 2.4); // que la principal no sea la más chica
        }
      }
    }
  } else {
    for (let c = 1; c <= n; c++) {
      const f = Math.ceil(n / c), sobra = c * f - n;
      probar(filas(new Array(f).fill(c), W, H, false), sobra);
    }
  }
  const rects = ordenar(mejor.rects, W, H).slice(0, n).map((r) => {
    const x = Math.round(r.x), y = Math.round(r.y);
    return { x, y, w: Math.round(r.x + r.w) - x, h: Math.round(r.y + r.h) - y };
  });
  if (memo.size > 80) memo.clear();
  memo.set(clave, rects);
  return rects;
}
