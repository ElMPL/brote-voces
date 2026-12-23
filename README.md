# Brote Voces

App para cantar encima de una canción y sumar varias voces tuyas, una arriba de la otra, con video o solo audio. El logo y la mascota son Brote (de `dev/brote`). El nombre "Brote Voces" es provisorio.

## Cómo abrirla

**En el celular (o cualquier lado):** https://elmpl.github.io/brote-voces/
- Android (Chrome): menú ⋮ → *Agregar a la pantalla principal* / *Instalar app*.
- iPhone (Safari): botón Compartir → *Agregar a inicio*.
Las grabaciones quedan guardadas solo en el teléfono, nunca se suben.

**En la PC, sin internet:**

doble clic en `abrir.bat` (o `python servidor.py`), y se abre en `http://localhost:8770`.
Hace falta Chrome o Edge. El navegador deja usar el micrófono y la cámara solo en localhost o https, por eso se sirve con ese mini servidor.

## Cómo se usa

Es un estudio al estilo FL Studio, pero cada voz tiene su video.

**La pantalla** es un rectángulo negro repartido en celdas, una por voz. Cada celda se prende con su video solo mientras esa voz se escucha. La principal (★) va en el centro y las demás alrededor: con 9 voces es una grilla de 3×3. En el panel *Pantalla* (sin nada elegido) se cambia el formato, el tamaño de las celdas y si se prenden cuando suena o todo el clip.

**Grabar**: subí la canción (o grabá a capela), elegí 🎥 Video o 🎙️ Audio y tocá ●. Al terminar, el cabezal vuelve a donde empezaste para sumar otra voz encima. **Tono** ♭ ♯ sube o baja la canción sin cambiar la velocidad.

**1 · Playlist**: la línea de tiempo con la canción, una pista por voz y los patrones.
- Herramientas: mover y estirar, dibujar patrones, cortar, deslizar, silenciar, borrar y curva de volumen. 🧲 elige a qué se pegan los clips (Alt lo suelta).
- Cada pista tiene ★ (al centro), M (silenciar) y S (solo). El bucle (L) repite un pedazo.
- Al elegir un clip, a la derecha aparecen volumen, tono, entrada y salida suaves, ajuste fino, armonía en otra pista y *Editar el audio*: dejar solo una parte, borrarla, dividirla o usarla como golpe.

**2 · Ritmo**: secuenciador por pasos con batería, instrumentos, ritmos listos y swing. *Usar como golpe* convierte un pedazo de tu voz en un sonido del ritmo: cada paso lo dispara con su video.

**3 · Piano roll**: notas de cada sonido, con escalas, acordes y fuerza.

**4 · Mezclador**: volumen, paneo, M/S y efectos por pista (corte de graves, ecualizador, saturación, compresor, eco y reverb), con ajustes listos.

**Tempo**: se detecta al subir la canción. Si no cae justo, TAP o el botón ··· (mitad, doble, "compás 1 acá"). **PAT** toca solo el patrón y **SONG** la canción entera.

**Exportar**: video final (en mp4 si el navegador puede) o solo el audio (WAV).

Atajos: Espacio reproduce, R graba, Inicio vuelve al principio, L bucle, 1 a 4 pestañas, E P C S T D A herramientas, Supr borra, Ctrl+Z / Ctrl+Y deshacer y rehacer, Ctrl+B duplica.

No incluye: plugins VST, MIDI, separar voz e instrumentos ni estirar el tiempo de un audio.

## Sin desfase

- El micrófono se graba con un AudioWorklet que sabe el número exacto de muestra del reloj de audio, así cada voz cae justo donde empezó la pista.
- Se descuenta el desfase de ida y vuelta del equipo. En **Ajustes → Desfase del micrófono** se mide:
  - *con parlantes*: la app hace sonar clics y los escucha (automático);
  - *aplaudiendo*: con auriculares (incluso bluetooth), aplaudís en cada pitido.
- El video se alinea con el audio comparando el sonido que grabó la cámara.
- Cada voz tiene un ajuste fino de ±5 ms por si hace falta.
- Usá auriculares: si no, la pista se cuela en el micrófono.

El proyecto se guarda solo en el navegador (IndexedDB). *Empezar un proyecto nuevo*, en Ajustes, lo borra.

## Archivos

- `js/main.js`: une todo (interfaz, guardado, deshacer, panel de la derecha)
- `js/engine.js`: audio, grabación, compensación de desfase, clips, patrones y mezcla final
- `js/capture-worklet.js`, `js/calibrate.js`: captura muestra por muestra y medición del desfase
- `js/stage.js`, `js/layout.js`: la pantalla negra y el reparto de celdas
- `js/playlist.js`, `js/rack.js`, `js/pianoroll.js`, `js/mixer.js`, `js/editor.js`: cada ventana del estudio
- `js/fx.js`, `js/fx-worklet.js`: efectos y compresor sin demora
- `js/sonidos.js`, `js/ritmo.js`: batería, instrumentos, ritmos, escalas y detección de tempo
- `js/pitch-worker.js`: cambio de tono (vocoder de fase)
- `js/export.js`, `js/store.js`, `js/brote.js` (Brote en pixel art, portado de `dev/brote/src/Sprite.cs`)

## Publicar cambios

`git push` actualiza la página de GitHub Pages en uno o dos minutos. Si la app instalada no se actualiza, cerrala y abrila de nuevo.
