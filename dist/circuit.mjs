export const DEFAULT_SETTINGS = {
  distance: 5400,
  speed: 60,
  lanes: 8,
  curves: 100,
  hills: 100,
  loopPositions: "536",
  loopRadius: 18,
  boxSpacing: 360,
  boxPositions: "",
  obstacleZones: 15,
  blockedLanes: 0
};

function integer(value, min, max, label) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${label} debe estar entre ${min} y ${max}.`);
  }
  return value;
}

function positions(text, label) {
  if (!String(text).trim()) return [];
  const values = String(text).trim().split(/[,;\s]+/);
  if (values.some(value => !/^\d+$/.test(value))) {
    throw new Error(`Introduce las posiciones de ${label} en metros enteros, separadas por comas.`);
  }
  return values.map(Number).sort((a, b) => a - b);
}

export function createCircuit(settings = DEFAULT_SETTINGS) {
  const distance = integer(settings.distance, 800, 16000, "La distancia");
  const speed = integer(settings.speed, 30, 85, "La velocidad");
  const lanes = integer(settings.lanes, 4, 8, "El número de carriles");
  const curves = integer(settings.curves, 0, 130, "Las curvas");
  const hills = integer(settings.hills, 0, 130, "Los desniveles");
  const radius = integer(settings.loopRadius, 12, 28, "El radio del looping");
  const length = Math.round((112 / 18 * radius) / 4) * 4;
  const loopStarts = positions(settings.loopPositions, "los loopings");
  if (loopStarts.length > 12) throw new Error("Puedes añadir hasta 12 loopings.");
  const loops = loopStarts.map((start, index) => {
    if (start < 180 || start + length > distance - 80) {
      throw new Error(`El looping de ${start} m debe empezar a partir de 180 m y acabar a 80 m o más de la meta.`);
    }
    if (index && start - loopStarts[index - 1] < length + 160) {
      throw new Error("Deja al menos 160 m entre la salida de un looping y la entrada del siguiente.");
    }
    return {start, end: start + length, length, radius};
  });
  const clearOfLoops = (meters, padding) => loops.every(loop => meters < loop.start - padding || meters > loop.end + padding);
  const boxSpacing = integer(settings.boxSpacing, 0, 1200, "La separación de las cajas");
  if (boxSpacing !== 0 && boxSpacing < 80) throw new Error("Separa las cajas al menos 80 m o usa 0 para desactivarlas.");
  const manualBoxes = positions(settings.boxPositions, "las cajas");
  const boxes = [];
  if (manualBoxes.length) {
    for (const meters of manualBoxes) {
      if (meters < 80 || meters > distance - 35 || !clearOfLoops(meters, 12)) {
        throw new Error(`La caja de ${meters} m debe quedar entre 80 m y 35 m antes de meta, fuera de los loopings.`);
      }
      if (boxes.length && meters - boxes.at(-1) < 40) throw new Error("Deja al menos 40 m entre las cajas manuales.");
      boxes.push(meters);
    }
  } else if (boxSpacing) {
    if (boxSpacing === DEFAULT_SETTINGS.boxSpacing) {
      boxes.push(...[220, 420, 790, 1110, 1470, 1830, 2160].filter(meters => meters <= distance - 80));
    }
    const first = boxSpacing === DEFAULT_SETTINGS.boxSpacing ? 2520 : Math.max(120, Math.round(boxSpacing * .6));
    for (let meters = first; meters <= distance - 80; meters += boxSpacing) boxes.push(meters);
  }

  const obstacleZones = integer(settings.obstacleZones, 0, 45, "El máximo de zonas de barreras");
  const blockedLanes = integer(settings.blockedLanes, 0, 4, "El número de carriles bloqueados");
  return {
    distance, speed, lanes, laneWidth: 19.2 / lanes, curves, hills, loops,
    boxes: boxes.filter(meters => clearOfLoops(meters, 12)),
    obstacleZones, blockedLanes, clearOfLoops
  };
}

export const DEFAULT_CIRCUIT = createCircuit();
