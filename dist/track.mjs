import {
  ITEMS, VISIBLE_CARS, isSlowed, isShielded, isBoosted,
  laneAt, steeringAngle, projectilePoint
} from "./race.mjs";
import {DEFAULT_CIRCUIT} from "./circuit.mjs";

const ROAD = 10;
const STEP = 4;
const LOOP_EXIT_SHIFT = 24;
const LOOP_EXIT_ADVANCE = 6;
const gridSpacing = 5;
const roadStart = -Math.ceil((VISIBLE_CARS / 2 * gridSpacing + 16) / STEP) * STEP;

export function startingGrid(slot) {
  return {
    lateral: slot % 2 ? 3.6 : -3.6,
    distance: -2.6 - Math.floor(slot / 2) * gridSpacing - (slot % 2) * 2.3
  };
}

const add = (a, b) => a.map((value, i) => value + b[i]);
const sub = (a, b) => a.map((value, i) => value - b[i]);
const scale = (a, factor) => a.map(value => value * factor);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
const unit = vector => scale(vector, 1 / Math.hypot(...vector));
const smooth = value => {
  const t = Math.max(0, Math.min(1, value));
  return t * t * (3 - 2 * t);
};
const mix = (a, b, t) => add(scale(a, 1 - t), scale(b, t));
const worldUp = [0, 1, 0];

export function createGeometry(circuit = DEFAULT_CIRCUIT) {
  let shift = 0;
  const loops = circuit.loops.map((loop, index) => {
    const worldZ = loop.start - shift;
    shift += loop.length - LOOP_EXIT_ADVANCE;
    return {...loop, worldZ, worldX: index * LOOP_EXIT_SHIFT};
  });
  const loopAt = distance => loops.find(loop => distance > loop.start && distance < loop.end);

  function base(z) {
    const x = 24 * Math.sin(z / 63) + 16 * Math.sin(z / 30);
    const y = 7 * Math.sin(z / 28) + 5 * Math.sin(z / 53);
    let blend = smooth((z - 22) / 65);
    for (const loop of loops) {
      blend *= smooth((Math.abs(z - loop.worldZ) - 20) / 65);
    }
    return [x * blend * circuit.curves / 100, y * blend * circuit.hills / 100, z];
  }

  function completedLoops(distance) {
    let completed = 0;
    let advance = 0;
    for (const loop of loops) {
      if (distance < loop.end) break;
      completed++;
      advance += loop.length - LOOP_EXIT_ADVANCE;
    }
    return {x: completed * LOOP_EXIT_SHIFT, z: distance - advance};
  }

  function center(distance) {
    const loop = loopAt(distance);
    if (loop) {
      const t = (distance - loop.start) / loop.length;
      const angle = 2 * Math.PI * t;
      return [
        loop.worldX + LOOP_EXIT_SHIFT * smooth(t),
        loop.radius * (1 - Math.cos(angle)),
        loop.worldZ + LOOP_EXIT_ADVANCE * smooth(t) + loop.radius * Math.sin(angle)
      ];
    }
    const {x,z} = completedLoops(distance);
    return add(base(z), [x, 0, 0]);
  }

  function heading(distance) {
    const loop = loopAt(distance);
    const z = loop?.worldZ ?? completedLoops(distance).z;
    const tangent = sub(base(z + .1), base(z - .1));
    return unit([tangent[0], 0, tangent[2]]);
  }

  function trackFrame(distance) {
    const origin = center(distance);
    const forward = unit(sub(center(distance + .04), center(distance - .04)));
    const reference = cross(worldUp, heading(distance));
    const up = unit(cross(forward, reference));
    return {origin, forward, right: cross(up, forward), up};
  }

  function turnDirection(distance) {
    const current = trackFrame(distance);
    const bend = dot(trackFrame(distance + 22).forward, current.right);
    return Math.abs(bend) > .035 ? Math.sign(bend) : 0;
  }

  return {loops, loopAt, center, heading, trackFrame, turnDirection};
}

function offset(frame, lateral, vertical, longitudinal = 0) {
  return add(add(add(frame.origin, scale(frame.right, lateral)), scale(frame.up, vertical)), scale(frame.forward, longitudinal));
}

function makeGeometryRenderer() {
  const surface = document.createElement("canvas");
  const gl = surface.getContext("webgl", {alpha: true, depth: true, antialias: true});
  if (!gl) return null;

  const program = gl.createProgram();
  const shaders = [
    [gl.VERTEX_SHADER, `
      attribute vec3 position;
      attribute vec3 color;
      uniform vec2 zoom;
      varying vec3 tint;
      void main() {
        float depth = position.z;
        gl_Position = vec4(position.x * zoom.x, position.y * zoom.y + 0.06 * depth, depth - 2.0, depth);
        tint = color;
      }`],
    [gl.FRAGMENT_SHADER, `
      precision mediump float;
      varying vec3 tint;
      void main() { gl_FragColor = vec4(tint, 1.0); }`]
  ];
  for (const [type, source] of shaders) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;

  const buffer = gl.createBuffer();
  const zoom = gl.getUniformLocation(program, "zoom");
  const position = gl.getAttribLocation(program, "position");
  const color = gl.getAttribLocation(program, "color");
  const colors = new Map();
  const vertices = [];
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.enableVertexAttribArray(position);
  gl.vertexAttribPointer(position, 3, gl.FLOAT, false, 24, 0);
  gl.enableVertexAttribArray(color);
  gl.vertexAttribPointer(color, 3, gl.FLOAT, false, 24, 12);
  gl.enable(gl.DEPTH_TEST);

  return function render(faces, width, height, focal) {
    if (gl.isContextLost()) return null;
    if (surface.width !== width) surface.width = width;
    if (surface.height !== height) surface.height = height;
    gl.viewport(0, 0, width, height);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.uniform2f(zoom, 2 * focal / width, 2 * focal / height);
    vertices.length = 0;
    for (const face of faces) {
      if (!face.cameraPoints) continue;
      if (!colors.has(face.color)) {
        const rgb = Number.parseInt(face.color.slice(1), 16);
        colors.set(face.color, [rgb >> 16, (rgb >> 8) & 255, rgb & 255].map(value => value / 255));
      }
      const tint = colors.get(face.color);
      const points = face.cameraPoints;
      for (let i = 1; i < points.length - 1; i++) {
        vertices.push(...points[0], ...tint, ...points[i], ...tint, ...points[i + 1], ...tint);
      }
    }
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(vertices), gl.STREAM_DRAW);
    gl.drawArrays(gl.TRIANGLES, 0, vertices.length / 6);
    return surface;
  };
}

export function makeTrack(canvas, initialCircuit = DEFAULT_CIRCUIT) {
  const ctx = canvas.getContext("2d");
  const renderGeometry = makeGeometryRenderer();
  const frames = new Map();
  let circuit, geometry;
  let width, height, focal, eye, right, up, forward;
  const queue = [];
  const trackFrame = distance => geometry.trackFrame(distance);
  const center = distance => geometry.center(distance);
  const lateralOffset = index => (index - (circuit.lanes - 1) / 2) * circuit.laneWidth;

  function setCircuit(next) {
    circuit = next;
    geometry = createGeometry(circuit);
    frames.clear();
    for (let distance = roadStart; distance <= circuit.distance + 164; distance += STEP) {
      frames.set(distance, trackFrame(distance));
    }
  }
  setCircuit(initialCircuit);

  function view(point) {
    const delta = sub(point, eye);
    return [dot(delta, right), dot(delta, up), dot(delta, forward)];
  }

  function project([x, y, depth]) {
    return [width / 2 + x * focal / depth, height * .47 - y * focal / depth];
  }

  function polygon(points, color) {
    ctx.fillStyle = color;
    ctx.beginPath();
    points.forEach(([x, y], index) => index ? ctx.lineTo(x, y) : ctx.moveTo(x, y));
    ctx.closePath();
    ctx.fill();
  }

  function face(world, color, groupDepth) {
    const points = world.map(view);
    const clipped = [];
    const near = 1;
    for (let i = 0; i < points.length; i++) {
      const a = points[i];
      const b = points[(i + 1) % points.length];
      if (a[2] >= near) clipped.push(a);
      if ((a[2] >= near) !== (b[2] >= near)) {
        clipped.push(mix(a, b, (near - a[2]) / (b[2] - a[2])));
      }
    }
    if (clipped.length < 3) return;
    const depth = groupDepth ?? points.reduce((sum, point) => sum + point[2], 0) / points.length;
    queue.push({depth, cameraPoints: clipped, color});
  }

  function roadBand(a, b, left, rightEdge, color, depth, elevation = 0) {
    face([offset(a,left,elevation), offset(a,rightEdge,elevation), offset(b,rightEdge,elevation), offset(b,left,elevation)], color, depth);
  }

  function background() {
    const sky = ctx.createLinearGradient(0, 0, 0, height * .52);
    sky.addColorStop(0, "#18152e");
    sky.addColorStop(.62, "#713659");
    sky.addColorStop(1, "#ff875d");
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, width, height);
    const sx = width * .66, sy = height * .34, radius = height * .145;
    const sun = ctx.createLinearGradient(0, sy - radius, 0, sy + radius);
    sun.addColorStop(0, "#ffe0a0");
    sun.addColorStop(1, "#ff648e");
    ctx.save();
    ctx.shadowColor = "#fe7385";
    ctx.shadowBlur = height * .13;
    ctx.fillStyle = sun;
    ctx.beginPath();
    ctx.arc(sx, sy, radius, 0, 2 * Math.PI);
    ctx.fill();
    ctx.restore();
    for (let layer = 0; layer < 3; layer++) {
      const mountains = [[0, height * .51]];
      for (let i = 0; i <= 32; i++) {
        const relief = Math.abs(Math.sin(i * (1.92 + layer * .11)) * Math.sin(i * .38 + layer * 2));
        mountains.push([width * i / 32, height * (.37 + layer * .035 - relief * (.16 - layer * .028))]);
      }
      mountains.push([width, height * .51]);
      polygon(mountains, ["#523451", "#362742", "#251d36"][layer]);
    }
    ctx.fillStyle = "#201829";
    ctx.fillRect(0, height * .405, width, height);
  }

  function setCamera(lead, drivers, gridDepth, gridView) {
    const distances = drivers.map(driver => driver.distance).sort((a, b) => b - a);
    const packTail = distances[Math.min(3, distances.length - 1)] ?? lead;
    const spread = Math.min(66, Math.max(0, lead - packTail));
    const focusDistance = lead - spread * .42;
    const heading = geometry.heading(focusDistance);
    const focus = mix(center(lead), center(lead - spread), .42);
    const chase = add(add(focus, scale(heading, -25 - spread * .5)), [0, 11 + spread * .28, 0]);
    const loop = geometry.loops.find(({start,end}) => lead > start - 78 && lead < end + 66);
    const loopView = loop ? smooth((lead - loop.start + 78) / 60) * smooth((loop.end + 66 - lead) / 59) : 0;
    const gridEye = [0, 10 + gridDepth * .28, lead - 18 - gridDepth * 1.27];
    const loopEye = loop ? [loop.worldX - 59 * Math.max(1, loop.radius / 18), loop.radius + 5, loop.worldZ - 31] : chase;
    const loopTarget = loop ? [loop.worldX + 11, loop.radius - 3, loop.worldZ + 4] : focus;
    eye = mix(mix(chase, loopEye, loopView), gridEye, gridView);
    const raceTarget = mix(add(add(focus, scale(heading, 17)), [0, -2, 0]), loopTarget, loopView);
    const target = mix(raceTarget, [0, -1, lead + 12 - gridDepth * .44], gridView);
    forward = unit(sub(target, eye));
    right = unit(cross(worldUp, forward));
    up = cross(forward, right);
  }

  function box(frame, x, y, z, w, h, length, colors, depth) {
    const corner = (side, top, far) => offset(frame, x + side * w / 2, y + top * h, z + far * length);
    const a = corner(-1,0,0), b = corner(1,0,0), c = corner(1,1,0), d = corner(-1,1,0);
    const e = corner(-1,0,1), f = corner(1,0,1), g = corner(1,1,1), h1 = corner(-1,1,1);
    const faceColors = [[a,b,c,d,0],[e,h1,g,f,0],[a,d,h1,e,2],[b,f,g,c,2],[d,c,g,h1,1],[a,e,f,b,2]];
    const eyeOffset = sub(eye, offset(frame, x, y + h / 2, z + length / 2));
    const normals = [scale(frame.forward,-1), frame.forward, scale(frame.right,-1), frame.right, frame.up, scale(frame.up,-1)];
    faceColors.forEach(([p,q,r,s,color], index) => {
      if (dot(eyeOffset, normals[index]) > 0) face([p,q,r,s], colors[color], depth);
    });
  }

  function car(driver, lateral, distance, seconds) {
    const frame = trackFrame(distance);
    frame.origin = offset(frame, lateral, 0);
    const angle = steeringAngle(driver, seconds);
    const originalForward = frame.forward;
    frame.forward = add(scale(originalForward, Math.cos(angle)), scale(frame.right, Math.sin(angle)));
    frame.right = cross(frame.up, frame.forward);
    const depth = view(offset(frame, 0, .5))[2];
    if (depth < 2 || depth > 215) return;
    const rubber = ["#100e19", "#24202d", "#13111d"];
    for (const side of [-1, 1]) {
      box(frame, side * .82, .04, .59, .36, .46, .63, rubber, depth);
      box(frame, side * .82, .04, -1.36, .36, .46, .68, rubber, depth);
    }
    box(frame, 0, .25, -1.5, 1.62, .43, 3.12, [driver.color, driver.color, "#61456b"], depth);
    box(frame, 0, .67, -.68, 1.22, .37, 1.25, ["#242038", "#8e7ca5", "#39334c"], depth);
    box(frame, 0, .69, -1.55, 1.75, .13, .31, ["#26182f", driver.color, "#382a43"], depth);
    for (const side of [-1, 1]) {
      box(frame, side * .56, .43, -1.53, .35, .105, .05, ["#fff0d1", "#ff7186", "#ff7186"], depth);
    }
    if (driver.item || isSlowed(driver, seconds)) {
      const color = ITEMS[driver.item]?.color || "#ffc07b";
      box(frame, 0, 1.27, -.12, .26, .26, .26, [color, "#fff4ec", color], depth - .01);
    }
    if (isBoosted(driver, seconds)) {
      for (const side of [-1, 1]) {
        const tail = offset(frame, side * .45, .35, -3.8 - .35 * Math.sin(seconds * 30));
        face([offset(frame, side * .45 - .18, .45, -1.55),
          offset(frame, side * .45 + .18, .45, -1.55), tail], "#ffbd6e", depth);
        face([offset(frame, side * .45, .62, -1.55),
          offset(frame, side * .45, .27, -1.55), tail], "#fff0a6", depth);
      }
    }
    if (isShielded(driver, seconds)) {
      for (let i = 0; i < 12; i++) {
        const from = Math.PI * i / 6;
        const to = Math.PI * (i + 1) / 6;
        const ring = (angle, y) => offset(frame, 1.27 * Math.cos(angle), y, 2.04 * Math.sin(angle));
        face([ring(from,.72),ring(to,.72),ring(to,.84),ring(from,.84)], ITEMS.shield.color, depth - .01);
      }
    }
    if (driver.name) {
      const location = view(add(offset(frame, 0, .7), [0, 1.65, 0]));
      queue.push({depth:depth - .01, label:driver.name, points:[project(location)]});
    }
  }

  function drawTerrain(lead) {
    const [nearX,,nearZ] = center(lead);
    const start = Math.floor(nearZ / 40) * 40 - 200;
    const left = Math.floor(nearX / 40) * 40 - 240;
    const ground = -Math.max(14, 2 + 12 * circuit.hills / 100);
    for (let z = start; z < start + 480; z += 40) {
      for (let x = left; x < left + 480; x += 40) {
        const stripe = Math.abs(x / 40 + z / 40) % 2;
        face([[x,ground,z],[x+40,ground,z],[x+40,ground,z+40],[x,ground,z+40]], stripe ? "#2c2037" : "#292035");
      }
    }
  }

  function drawRoad(lead) {
    const start = Math.max(roadStart, Math.floor((lead - 155) / STEP) * STEP);
    const end = Math.min(circuit.distance + 160, lead + 285);
    const ground = -Math.max(14, 2 + 12 * circuit.hills / 100);
    for (let distance = start; distance < end; distance += STEP) {
      const a = frames.get(distance);
      const b = frames.get(distance + STEP);
      if (!b) break;
      const depth = (view(a.origin)[2] + view(b.origin)[2]) / 2;
      const stripe = Math.abs(distance / STEP) % 2;
      const inLoop = Boolean(geometry.loopAt(distance + STEP / 2));
      const edge = inLoop ? (stripe ? "#ac82ff" : "#ff9fce") : (stripe ? "#ff718d" : "#ede0ed");
      const surface = stripe ? "#363348" : "#333044";
      for (const side of [-1, 1]) {
        const border = side * ROAD;
        face([offset(a,border,0),offset(b,border,0),offset(b,border,-.8),offset(a,border,-.8)], "#53415e", depth);
      }
      roadBand(a,b,-ROAD+.62,ROAD-.62,surface,depth);
      roadBand(a,b,-ROAD,-ROAD+.62,edge,depth);
      roadBand(a,b,ROAD-.62,ROAD,edge,depth);
      if (stripe) {
        for (let index = 1; index < circuit.lanes; index++) {
          const line = lateralOffset(index - .5);
          roadBand(a,b,line-.045,line+.045,"#a28fa9",depth,.045);
        }
      }
      if (distance % 24 === 0 && !inLoop) {
        const [x,y,z] = a.origin;
        face([[x-1.1,ground,z],[x+1.1,ground,z],[x+1.1,y-.6,z],[x-1.1,y-.6,z]], "#513950", depth + .02);
        for (const side of [-1,1]) {
          box(a,side*9.3,0,0,.20,1.15,.20,["#614765","#917098","#54385c"],depth-.03);
          box(a,side*9.3,1.15,0,.46,.19,.37,["#ffab91","#fff0aa","#ff7683"],depth-.04);
        }
      }
      const line = distance === 0 ? 0 : circuit.distance;
      if (line >= distance && line < distance + STEP) {
        const lineStart = trackFrame(line);
        const middle = trackFrame(line + .75);
        const endLine = trackFrame(line + 1.5);
        for (let col = 0; col < 20; col++) {
          const x = col - ROAD;
          roadBand(lineStart,middle,x,x+1,col%2 ? "#181526" : "#f8e9f2",depth-.01,.08);
          roadBand(middle,endLine,x,x+1,col%2 ? "#f8e9f2" : "#181526",depth-.01,.08);
        }
      }
    }
  }

  function drawObstacles(lead, obstacles) {
    for (const [distance, ...lanes] of obstacles) {
      if (distance < lead - 75 || distance > lead + 205) continue;
      const frame = trackFrame(distance);
      for (const lane of lanes) {
        const x = lateralOffset(lane);
        const depth = view(offset(frame, x, .5))[2];
        box(frame, x, .02, -.63, 1.76, .22, 1.26, ["#583544", "#7f4952", "#4a303a"], depth);
        box(frame, x, .22, -.44, 1.55, 1.03, .88, ["#503130", "#ffb653", "#a75d43"], depth);
        for (const z of [-.45, .45]) {
          for (const stripe of [-.46, .19]) {
            face([offset(frame,x+stripe,.29,z),offset(frame,x+stripe+.25,.29,z),
              offset(frame,x+stripe+.50,1.17,z),offset(frame,x+stripe+.25,1.17,z)], "#ffd16a", depth - .01);
          }
        }
        box(frame, x, 1.25, -.15, .28, .16, .3, ["#ff6948", "#fff1a3", "#dc483d"], depth - .02);
      }
    }
  }

  function drawItems(lead, shots, bursts, seconds) {
    for (const distance of circuit.boxes) {
      if (distance < lead - 60 || distance > lead + 205) continue;
      const frame = trackFrame(distance);
      for (let index = 0; index < circuit.lanes; index++) {
        const x = lateralOffset(index);
        const depth = view(offset(frame, x, 1))[2];
        box(frame, x, .45, -.55, 1.1, 1.1, 1.1, ["#5599ff", "#a4f8ff", "#7557e7"], depth);
        box(frame, x, .82, -.57, .39, .39, 1.14, ["#d7ffff", "#bdfaff", "#78cfff"], depth - .01);
      }
    }
    for (const shot of shots) {
      const {distance, lane, height} = projectilePoint(shot, seconds);
      if (Math.abs(distance - lead) > 200) continue;
      const frame = trackFrame(distance);
      const x = lateralOffset(lane);
      const depth = view(offset(frame, x, height))[2];
      const tint = ITEMS[shot.type].color;
      if (shot.type === "bomb") {
        box(frame,x,height,-.46,.92,.8,.92,["#41326a",tint,"#654389"],depth);
        box(frame,x,height+.8,-.1,.2,.25,.2,["#ffae6e","#fff09f","#ed7151"],depth);
      } else {
        for (let i = 0; i < 6; i++) {
          const corner = index => {
            const angle = index * Math.PI / 3;
            return offset(frame, x + .66 * Math.cos(angle), height, .73 * Math.sin(angle));
          };
          face([corner(i),corner(i + 1),offset(frame,x,height+.55,0)], i % 2 ? tint : "#ebfff3", depth);
          face([corner(i),offset(frame,x,height-.15,0),corner(i + 1)], tint, depth);
        }
      }
    }
    for (const {shot, time} of bursts) {
      const {distance, lane} = projectilePoint(shot, time);
      const frame = trackFrame(distance);
      const growth = (seconds - time) / .3;
      const radius = 1 + 9 * growth;
      for (let i = 0; i < 12; i++) {
        const ring = (index, r) => {
          const angle = index * Math.PI / 6;
          return offset(frame, lateralOffset(lane) + Math.cos(angle) * r, .24, Math.sin(angle) * r);
        };
        face([ring(i,radius),ring(i+1,radius),ring(i+1,radius+.5),ring(i,radius+.5)], "#ffba8a");
      }
    }
  }

  function draw(drivers, lead, waiting, {obstacles = [], shots = [], seconds = 0, bursts = []} = {}) {
    const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    width = Math.round(canvas.clientWidth * pixelRatio);
    height = Math.round(canvas.clientHeight * pixelRatio);
    if (!width || !height) return;
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    focal = height * 1.03;
    const grid = (drivers.length ? drivers : [
      {color:"#ff497c",slot:0},{color:"#ffad68",slot:1},{color:"#b092ff",slot:2},{color:"#6fead8",slot:3}
    ]).slice(0, VISIBLE_CARS).sort((a, b) => a.slot - b.slot);
    const gridDepth = -startingGrid(grid.length - 1).distance;
    const gridView = waiting ? 1 : 1 - smooth(seconds / 2.4);
    setCamera(lead, waiting ? [] : grid, gridDepth, gridView);
    background();
    queue.length = 0;
    drawTerrain(lead);
    for (const item of queue) polygon(item.cameraPoints.map(project), item.color);
    queue.length = 0;
    drawRoad(lead);
    drawObstacles(lead, obstacles);
    drawItems(lead, shots, bursts, seconds);
    grid.forEach((driver, index) => {
      const slot = driver.slot ?? index;
      const placement = startingGrid(index);
      if (waiting) {
        car(driver, placement.lateral, placement.distance, seconds);
        return;
      }
      const sway = Math.sin(driver.distance / 48 + slot) * .14;
      const spreadTime = 2.4 - placement.distance / 34;
      const distance = driver.distance + placement.distance * (1 - smooth(seconds / spreadTime));
      const lane = lateralOffset(laneAt(driver, seconds)) + sway;
      const lateral = lane + (placement.lateral - lane) * gridView;
      car(driver, lateral, distance, seconds);
    });
    const geometry = renderGeometry?.(queue, width, height, focal);
    if (geometry) ctx.drawImage(geometry, 0, 0);
    queue.sort((a,b) => b.depth - a.depth);
    for (const item of queue) {
      if (!item.label) {
        if (!geometry) polygon(item.cameraPoints.map(project), item.color);
        continue;
      }
      const [[x,y]] = item.points;
      ctx.font = `700 ${Math.max(10, height * .028)}px system-ui`;
      ctx.textAlign = "center";
      ctx.lineWidth = 4;
      ctx.strokeStyle = "#161020";
      ctx.strokeText(item.label,x,y,width*.25);
      ctx.fillStyle = "#fff";
      ctx.fillText(item.label,x,y,width*.25);
    }
  }
  return {draw, setCircuit, turnDirection: distance => geometry.turnDirection(distance)};
}
