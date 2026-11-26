import { DEFAULT_CIRCUIT } from "./circuit.mjs";

const PACE_VARIATION_METERS = 7.2;
const PACE_CYCLE_SECONDS = 9.5;
export const JOIN = "!join";
export const USE = "!use";
export const VISIBLE_CARS = 48;
const OBSTACLE_HIT_WIDTH = 1.56;
export const ITEMS = {
  nitro: { name: "Nitro", color: "#ffbd6e" },
  bomb: { name: "Bomba", color: "#c3a2ff" },
  red: { name: "Caparazón rojo", color: "#ff5876" },
  green: { name: "Caparazón verde", color: "#61f499" },
  shield: { name: "Escudo", color: "#74e8ff" }
};
const ITEM_TYPES = Object.keys(ITEMS);
const PROJECTILE_LIFESPAN = { bomb: 1.05, red: .85, green: 2.5 };
const GREEN_SIDE_SPEED = 9;
const BOMB_RADIUS = 14;
const SHIELD_SECONDS = 5;
const NITRO_SECONDS = 1.75;
const MAX_NITRO_GAIN = .35;
const CHANGE_SECONDS = .8;
const SLOW_SECONDS = 1.25;
const SLOW_FRACTION = .42;
const RECOVERY_SECONDS = 7;
const LASTING_DELAY = .055;
const IMPACT_RANGE = 85;

export function makeObstacles(random = Math.random, circuit = DEFAULT_CIRCUIT) {
  if (!circuit.obstacleZones) return [];
  const spacedSlots = [];
  for (let distance = 252; distance <= circuit.distance - 140; distance += 4) {
    if (!circuit.clearOfLoops(distance, 48) || circuit.boxes.some(box => Math.abs(box - distance) < 28)) continue;
    const last = spacedSlots.at(-1);
    if (!last || distance - last[0] >= 116) spacedSlots.push([distance]);
    else if (distance - last[0] <= 28) last.push(distance);
  }
  const count = Math.min(circuit.obstacleZones, spacedSlots.length);
  return Array.from({ length: count }, (_, zone) => {
    const start = Math.floor(zone * spacedSlots.length / count);
    const end = Math.floor((zone + 1) * spacedSlots.length / count);
    const slot = spacedSlots[start + Math.floor(random() * (end - start))];
    const distance = slot[Math.floor(random() * slot.length)];
    const openLanes = Array.from({ length: circuit.lanes }, (_, lane) => lane);
    const blockedCount = Math.min(circuit.lanes - 2, circuit.blockedLanes || (random() < .25 ? 4 : 3));
    const blocked = Array.from({length: blockedCount},
      () => openLanes.splice(Math.floor(random() * openLanes.length), 1)[0]);
    return [distance, ...blocked];
  });
}

export function readChat(line, channel) {
  const match = /^(?:@([^ ]+) )?:([a-z0-9_]+)![^ ]+ PRIVMSG #([a-z0-9_]+) :(.*)$/i.exec(line);
  if (!match || match[3].toLowerCase() !== channel) return null;
  const command = match[4].trim().toLowerCase();
  if (command !== JOIN && command !== USE) return null;
  const tags = new URLSearchParams();
  for (const field of (match[1] || "").split(";")) {
    const separator = field.indexOf("=");
    if (separator >= 0) tags.set(field.slice(0, separator), field.slice(separator + 1));
  }
  return { id: match[2].toLowerCase(), name: tags.get("display-name") || match[2], command };
}

export function makeRace(entries, circuit = DEFAULT_CIRCUIT) {
  const drivers = entries.map((driver, index) => ({ ...driver, slot: driver.slot ?? index, distance: 0 }));
  const value = new Uint32Array(1);
  for (let i = drivers.length - 1; i > 0; i--) {
    const limit = Math.floor(2 ** 32 / (i + 1)) * (i + 1);
    do crypto.getRandomValues(value); while (value[0] >= limit);
    const j = value[0] % (i + 1);
    [drivers[i], drivers[j]] = [drivers[j], drivers[i]];
  }
  return drivers.map((driver, rank) => ({
    ...driver,
    circuit,
    duration: circuit.distance / circuit.speed + .12 * rank / Math.max(1, drivers.length - 1),
    pacePhase: (rank + 1) * 2.399,
    lane: (driver.slot + 1) % circuit.lanes,
    nextSteer: 1.15 + (driver.slot % circuit.lanes) * .21,
    nextLineChange: 2 + (driver.slot % circuit.lanes) * .28,
    box: 0,
    item: null,
    slows: [],
    boosts: [],
    shieldUntil: 0
  }));
}

export function laneAt(driver, seconds) {
  const lane = driver.lane;
  if (!driver.maneuver) return lane;
  const t = Math.min(1, Math.max(0, (seconds - driver.maneuver.start) / CHANGE_SECONDS));
  return driver.maneuver.from + (lane - driver.maneuver.from) * (.5 - .5 * Math.cos(Math.PI * t));
}

export function steeringAngle(driver, seconds) {
  if (!driver.maneuver) return 0;
  const t = (seconds - driver.maneuver.start) / CHANGE_SECONDS;
  if (t <= 0 || t >= 1) return 0;
  return .1 * (driver.lane - driver.maneuver.from) * Math.sin(Math.PI * t);
}

export function steer(drivers, seconds, turnDirection, obstacles) {
  if (!drivers.some(driver => seconds >= driver.nextSteer)) return;
  const { lanes, speed } = drivers[0].circuit;
  const traffic = Array.from({ length: lanes }, () => []);
  const forecast = new Map();
  for (const driver of drivers) {
    traffic[driver.lane].push(driver);
    const move = driver.maneuver;
    if (move && seconds - move.start < CHANGE_SECONDS) traffic[move.from].push(driver);
    forecast.set(driver, position(driver, seconds + CHANGE_SECONDS));
  }
  for (const driver of drivers) {
    if (seconds < driver.nextSteer) continue;
    driver.nextSteer = seconds + .24;
    const reactionDistance = (24 + (driver.slot * 17 + driver.box * 19) % 45) * speed / 60;
    const obstacle = obstacles.find(([distance]) => distance > driver.distance && distance - driver.distance <= reactionDistance);
    const blockedLanes = obstacle?.slice(1) || [];
    const needToDodge = blockedLanes.includes(driver.lane);
    const futureGap = rival => forecast.get(rival) - forecast.get(driver);
    const overtaking = traffic[driver.lane].some(rival => {
      const gap = rival.distance - driver.distance;
      return rival !== driver && gap >= 0 && gap < 19 && futureGap(rival) < gap - .2;
    });
    if (!needToDodge && !overtaking && seconds < driver.nextLineChange) continue;
    const direction = turnDirection(driver.distance) || (driver.slot % 2 === 0 ? 1 : -1);
    const target = [driver.lane + direction, driver.lane - direction].find(lane =>
      lane >= 0 && lane < lanes && !blockedLanes.includes(lane) && traffic[lane].every(rival => {
        const gap = rival.distance - driver.distance;
        const future = futureGap(rival);
        return Math.min(gap, future) > 7 || Math.max(gap, future) < -5;
      })
    );
    if (target === undefined) continue;
    driver.maneuver = { from: driver.lane, start: seconds };
    driver.lane = target;
    traffic[target].push(driver);
    driver.nextSteer = seconds + CHANGE_SECONDS + .35;
    driver.nextLineChange = seconds + 3.2 + (driver.slot % 4) * .32;
  }
}

export function position(driver, seconds) {
  let lost = 0;
  for (const start of driver.slows) {
    const elapsed = seconds - start;
    if (elapsed <= 0) continue;
    if (elapsed <= SLOW_SECONDS) {
      lost += elapsed * SLOW_FRACTION;
    } else {
      const recovery = Math.min(1, (elapsed - SLOW_SECONDS) / RECOVERY_SECONDS);
      const remaining = .5 + .5 * Math.cos(Math.PI * recovery);
      lost += LASTING_DELAY + (SLOW_SECONDS * SLOW_FRACTION - LASTING_DELAY) * remaining;
    }
  }
  let gained = 0;
  for (const start of driver.boosts) {
    const time = seconds - start;
    if (time <= 0) continue;
    const active = Math.min(1, time / NITRO_SECONDS);
    const recovery = Math.min(1, Math.max(0, (time - NITRO_SECONDS) / RECOVERY_SECONDS));
    gained += MAX_NITRO_GAIN * active - (MAX_NITRO_GAIN - .07) * (.5 - .5 * Math.cos(Math.PI * recovery));
  }
  const elapsed = Math.min(driver.duration, seconds - lost + gained);
  const t = elapsed / driver.duration;
  const envelope = Math.sin(Math.PI / 2 * Math.min(1, t * 6, (1 - t) * 8)) ** 2;
  const finish = driver.circuit.distance;
  const variation = Math.min(PACE_VARIATION_METERS, finish * .01);
  const surge = variation * envelope * Math.sin(2 * Math.PI * elapsed / PACE_CYCLE_SECONDS + driver.pacePhase);
  return finish * t + surge;
}

export function collect(driver, seconds) {
  while (driver.distance >= driver.circuit.boxes[driver.box]) {
    driver.box++;
    if (driver.item) continue;
    driver.item = ITEM_TYPES[Math.floor(Math.random() * ITEM_TYPES.length)];
    driver.demoUseAt = seconds + .35 + (driver.slot % 6) * .18;
  }
}

function redTarget(driver, drivers, seconds) {
  let ahead, behind;
  for (const rival of drivers) {
    if (rival === driver) continue;
    const gap = rival.distance - driver.distance;
    if (Math.abs(gap) > IMPACT_RANGE || isSlowed(rival, seconds)) continue;
    if (gap >= 0 && (!ahead || rival.distance < ahead.distance)) ahead = rival;
    if (gap < 0 && (!behind || rival.distance > behind.distance)) behind = rival;
  }
  return ahead || behind;
}

export function activateItem(driver, drivers, seconds) {
  const type = driver?.item;
  if (!type) return null;
  const target = type === "red" ? redTarget(driver, drivers, seconds) : null;
  if (type === "red" && !target) return null;
  driver.item = null;
  if (type === "shield") driver.shieldUntil = seconds + SHIELD_SECONDS;
  if (type === "nitro") driver.boosts.push(seconds);
  if (!PROJECTILE_LIFESPAN[type]) return { type, driver };
  const shot = {
    type, driver, target,
    origin: driver.distance + (type === "green" ? 1.5 : 0),
    originLane: laneAt(driver, seconds),
    start: seconds,
    arrives: seconds + PROJECTILE_LIFESPAN[type]
  };
  return { type, driver, shot };
}

export function projectilePoint(shot, seconds) {
  const elapsed = Math.max(0, Math.min(shot.arrives, seconds) - shot.start);
  const t = elapsed / (shot.arrives - shot.start);
  if (shot.type === "green") {
    const { lanes, speed } = shot.driver.circuit;
    const edge = lanes - .3;
    const period = 2 * edge;
    const direction = shot.originLane < (lanes - 1) / 2 ? 1 : -1;
    const sideSpeed = GREEN_SIDE_SPEED * lanes / 8;
    const phase = ((shot.originLane + .35 + direction * elapsed * sideSpeed) % period + period) % period;
    return { distance: shot.origin + elapsed * (speed + 48), lane: Math.min(phase, period - phase) - .35, height: .38 };
  }
  if (shot.type === "bomb") {
    return { distance: shot.origin + shot.driver.circuit.speed * 68 / 60 * t, lane: shot.originLane, height: .42 + 3 * Math.sin(t * Math.PI) };
  }
  const distance = position(shot.target, seconds);
  const lane = laneAt(shot.target, seconds);
  return {
    distance: shot.origin + (distance - shot.origin) * t,
    lane: shot.originLane + (lane - shot.originLane) * t,
    height: .48 + Math.sin(t * Math.PI) * .9
  };
}

function greenCollision(shot, drivers, from, until) {
  const end = Math.min(until, shot.arrives);
  const start = Math.max(from, shot.start);
  if (end < start) return null;
  let collision = null;
  const projectileDistance = seconds => shot.origin + (seconds - shot.start) * (shot.driver.circuit.speed + 48);
  for (const target of drivers) {
    if (target === shot.driver || projectileDistance(start) > position(target, start) ||
      projectileDistance(end) < position(target, end)) continue;
    let low = start, high = end;
    for (let i = 0; i < 14; i++) {
      const mid = (low + high) / 2;
      if (projectileDistance(mid) < position(target, mid)) low = mid;
      else high = mid;
    }
    const lane = projectilePoint(shot, high).lane;
    if (Math.abs(lane - laneAt(target, high)) * target.circuit.laneWidth <= 1.32 && (!collision || high < collision.time)) {
      collision = { shot, targets: [target], time: high };
    }
  }
  return collision;
}

export function nextProjectileEvent(shots, drivers, from, until) {
  let next = null;
  for (const shot of shots) {
    let event = shot.type === "green" ? greenCollision(shot, drivers, from, until) : null;
    if (!event && shot.arrives <= until) {
      let targets = shot.target ? [shot.target] : [];
      if (shot.type === "bomb") {
        const blast = projectilePoint(shot, shot.arrives);
        targets = drivers.filter(driver => driver !== shot.driver && Math.hypot(
          position(driver, shot.arrives) - blast.distance,
          (laneAt(driver, shot.arrives) - blast.lane) * driver.circuit.laneWidth
        ) <= BOMB_RADIUS);
      }
      event = { shot, targets, time: shot.arrives };
    }
    if (event && (!next || event.time < next.time)) next = event;
  }
  return next;
}

export function nextObstacleCrash(drivers, from, until, obstacles) {
  if (!obstacles.length || !drivers.length) return null;
  const hitWidth = OBSTACLE_HIT_WIDTH / drivers[0].circuit.laneWidth;
  let next = null;
  for (const driver of drivers) {
    const start = position(driver, from);
    const end = position(driver, until);
    const fromLane = laneAt(driver, from);
    const toLane = laneAt(driver, until);
    for (const [distance, ...lanes] of obstacles) {
      if (distance <= start) continue;
      if (distance > end) break;
      if (!lanes.some(lane => lane >= Math.min(fromLane, toLane) - hitWidth &&
        lane <= Math.max(fromLane, toLane) + hitWidth)) continue;
      let low = from, high = until;
      for (let i = 0; i < 16; i++) {
        const mid = (low + high) / 2;
        if (position(driver, mid) < distance) low = mid;
        else high = mid;
      }
      if (!lanes.some(lane => Math.abs(lane - laneAt(driver, high)) <= hitWidth)) continue;
      if (!next || high < next.time) next = { obstacle: true, targets: [driver], time: high };
      else if (high === next.time) next.targets.push(driver);
      break;
    }
  }
  return next;
}

export function isSlowed(driver, seconds) {
  return seconds < (driver.slows?.at(-1) ?? -Infinity) + SLOW_SECONDS;
}

export function isShielded(driver, seconds) {
  return seconds < driver.shieldUntil;
}

export function isBoosted(driver, seconds) {
  return seconds < (driver.boosts?.at(-1) ?? -Infinity) + NITRO_SECONDS;
}

export function impact(target, seconds) {
  if (isShielded(target, seconds)) return "blocked";
  if (isSlowed(target, seconds)) return null;
  target.slows.push(seconds);
  return "hit";
}

export function findWinner(drivers, seconds) {
  if (!drivers.length) return null;
  const { distance, speed, boxes } = drivers[0].circuit;
  if (seconds < distance / speed - MAX_NITRO_GAIN * boxes.length) return null;
  let winner = null;
  for (const driver of drivers) {
    if (position(driver, seconds) < distance) continue;
    let low = driver.duration - MAX_NITRO_GAIN * driver.boosts.length;
    let high = seconds;
    for (let i = 0; i < 28; i++) {
      const mid = (low + high) / 2;
      if (position(driver, mid) >= distance) high = mid;
      else low = mid;
    }
    if (!winner || high < winner.time) winner = { driver, time: high };
  }
  return winner;
}
