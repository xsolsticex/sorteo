import {makeTrack} from "./track.mjs";
import {createCircuit, DEFAULT_SETTINGS} from "./circuit.mjs";
import {
  JOIN, ITEMS, readChat, makeRace, makeObstacles, position, collect, activateItem, nextProjectileEvent, nextObstacleCrash,
  impact, isSlowed, isShielded, isBoosted, findWinner, steer
} from "./race.mjs";

const byId = id => document.getElementById(id);
const palette = ["#ff497c", "#ffaf67", "#b092ff", "#6fead8", "#6fbaff", "#e6ee87", "#f27bf1"];
const settingsKey = "pole-position.circuit";
let circuitSettings = readCircuitSettings();
let configuredCircuit = createCircuit(circuitSettings);
let circuit = configuredCircuit;
const track = makeTrack(byId("track"), circuit);
const entries = new Map();
const dialog = byId("twitchDialog");
const form = byId("connectForm");
const courseDialog = byId("courseDialog");
const courseForm = byId("courseForm");
const startSound = byId("startSound");
const raceMusic = byId("raceMusic");
const countdownCues = [[.395, "3"], [1.395, "2"], [2.4, "1"]];
const goCue = 3.4;
const musicVolume = .65;
const musicFadeDistance = 120;
let phase = "waiting", mode = "live", racers = [], ranking = [];
let racersById = new Map(), shots = [], bursts = [], raceTime = 0;
let obstacles = [];
let startAt = 0, frame = 0, lastUpdate = 0, roundChannel = "";
let countdownStartedAt = 0, audioSeconds = 0, lastAudioProgress = 0, useAudioClock = false;
let socket, credentials, retryTimer, retryDelay = 1000, connected = false;
const labels = {waiting:"EN ESPERA", countdown:"SALIDA", running:"EN CARRERA", finished:"FINALIZADA"};
const number = new Intl.NumberFormat("de-DE");
applyCircuit();
showTime(0, 0);

function readCircuitSettings() {
  try {
    const stored = JSON.parse(localStorage.getItem(settingsKey));
    const settings = {...DEFAULT_SETTINGS, ...stored};
    createCircuit(settings);
    return settings;
  } catch {
    return {...DEFAULT_SETTINGS};
  }
}

function applyCircuit() {
  if (circuit !== configuredCircuit) {
    circuit = configuredCircuit;
    track.setCircuit(circuit);
  }
  byId("progress").max = circuit.distance;
  byId("useHelp").hidden = !circuit.boxes.length;
}

function fillCourseForm(settings) {
  for (const name of Object.keys(DEFAULT_SETTINGS)) courseForm.elements[name].value = settings[name];
  byId("courseError").textContent = "";
}

byId("courseSettings").onclick = () => {
  fillCourseForm(circuitSettings);
  courseDialog.showModal();
};
byId("closeCourse").onclick = () => courseDialog.close();
byId("courseDefaults").onclick = () => fillCourseForm(DEFAULT_SETTINGS);
courseForm.oninput = () => { byId("courseError").textContent = ""; };
courseForm.onsubmit = event => {
  event.preventDefault();
  const settings = Object.fromEntries(Object.entries(DEFAULT_SETTINGS).map(([name, initial]) => {
    const field = courseForm.elements[name];
    return [name, typeof initial === "number" ? Number(field.value) : field.value.trim()];
  }));
  try {
    configuredCircuit = createCircuit(settings);
  } catch (error) {
    byId("courseError").textContent = error.message;
    return;
  }
  circuitSettings = settings;
  try { localStorage.setItem(settingsKey, JSON.stringify(settings)); } catch { /* Keep settings for this session. */ }
  if (phase === "waiting") {
    applyCircuit();
    showTime(0, 0);
    redraw();
  }
  courseDialog.close();
};

function playStartSound() {
  byId("soundStatus").textContent = "";
  startSound.currentTime = 0;
  startSound.play().catch(() => {
    if (phase !== "countdown") return;
    useAudioClock = false;
    byId("soundStatus").textContent = "No se pudo reproducir el sonido de salida.";
  });
}

function playRaceMusic() {
  raceMusic.currentTime = 0;
  raceMusic.volume = musicVolume;
  raceMusic.play().catch(() => {
    if (phase === "running") byId("soundStatus").textContent = "No se pudo reproducir la música de carrera.";
  });
}

function countdownTime(now) {
  if (useAudioClock) {
    if (startSound.currentTime > audioSeconds) {
      audioSeconds = startSound.currentTime;
      lastAudioProgress = now;
    }
    if (now - lastAudioProgress < 800) return audioSeconds;
    useAudioClock = false;
    countdownStartedAt = lastAudioProgress - audioSeconds * 1000;
    startSound.pause();
  }
  return (now - countdownStartedAt) / 1000;
}

function setStatus(label, live = false) {
  byId("status").textContent = label;
  byId("status").dataset.live = live;
  byId("settings").textContent = live ? "Configurar Twitch ↗" : "Conectar Twitch ↗";
}

function renderList(list) {
  const fragment = document.createDocumentFragment();
  list.forEach((driver, index) => {
    const row = document.createElement("li");
    const rank = document.createElement("span");
    const dot = document.createElement("i");
    rank.textContent = index + 1;
    dot.style.background = driver.color;
    row.append(rank, dot, document.createTextNode(driver.name));
    const badgeType = driver.item ||
      (isShielded(driver, raceTime) ? "shield" : isBoosted(driver, raceTime) ? "nitro" : isSlowed(driver, raceTime) ? "slowed" : null);
    if (phase === "running" && badgeType) {
      const badge = document.createElement("span");
      badge.className = "item-badge";
      badge.style.color = ITEMS[badgeType]?.color || "#ffc07b";
      badge.textContent = ITEMS[badgeType]?.name || "Frenado";
      if (driver.item) badge.title = "Escribe !use en el chat para usarlo";
      row.append(badge);
    }
    fragment.append(row);
  });
  byId("drivers").replaceChildren(fragment);
}

function refresh() {
  byId("phase").textContent = (mode === "demo" ? "DEMO · " : "") + labels[phase];
  byId("count").textContent = entries.size;
  byId("empty").hidden = entries.size > 0;
  byId("start").disabled = phase !== "waiting" || !entries.size;
  byId("demo").disabled = phase !== "waiting" || entries.size > 0;
  byId("reset").disabled = phase === "running" || phase === "countdown" || !entries.size;
  byId("listTitle").textContent = phase === "running" || phase === "finished" ? "Clasificación" : "Participantes";
  renderList(phase === "running" || phase === "finished" ? ranking : Array.from(entries.values()));
}

function redraw() {
  const beforeRace = phase === "waiting" || phase === "countdown";
  const visible = beforeRace ? Array.from(entries.values()) : racers;
  track.draw(visible, beforeRace ? 0 : ranking[0]?.distance || 0, beforeRace,
    {obstacles, shots, bursts, seconds: raceTime});
}

function addEntry(id, name) {
  if (phase !== "waiting" || entries.has(id)) return;
  entries.set(id, {id, name, slot: entries.size, color: palette[entries.size % palette.length]});
  refresh();
  redraw();
}

function overlay(title, subtitle) {
  const element = byId("overlay");
  const caption = document.createElement("small");
  caption.textContent = subtitle;
  element.replaceChildren(caption, document.createTextNode(title));
  element.hidden = false;
}

function showTime(seconds, lead) {
  const whole = Math.floor(seconds);
  const pad = value => String(value).padStart(2, "0");
  byId("time").textContent = `${pad(Math.floor(whole / 60))}:${pad(whole % 60)}.${Math.floor(seconds * 10) % 10}`;
  byId("distance").textContent = `${number.format(Math.floor(lead))} / ${number.format(circuit.distance)} m`;
  byId("progress").value = lead;
}

function useItem(driver) {
  const action = activateItem(driver, racers, raceTime);
  if (!action) return;
  const {type, shot} = action;
  if (shot) shots.push(shot);
  if (type === "red") {
    byId("itemEvent").textContent = `El caparazón rojo de ${driver.name} persigue a ${shot.target.name}.`;
  } else {
    const verb = shot ? "lanzó" : "activó";
    byId("itemEvent").textContent = `${driver.name} ${verb} ${ITEMS[type].name.toLowerCase()}.`;
  }
}

function advanceRace(seconds) {
  let from = raceTime;
  while (true) {
    const crash = nextObstacleCrash(racers, from, seconds, obstacles);
    const projectile = nextProjectileEvent(shots, racers, from, seconds);
    const event = crash && (!projectile || crash.time <= projectile.time) ? crash : projectile;
    if (!event) return findWinner(racers, seconds);
    const {shot, obstacle, targets, time} = event;
    const winner = findWinner(racers, time);
    if (winner) return winner;
    from = time;
    if (shot) {
      shots.splice(shots.indexOf(shot), 1);
      if (shot.type === "bomb") bursts.push({shot, time});
    }
    const messages = [];
    for (const target of targets) {
      const result = impact(target, time);
      if (result === "blocked") messages.push(`El escudo de ${target.name} bloqueó el impacto.`);
      if (result === "hit") messages.push(obstacle ?
        `${target.name} chocó con una barrera.` : `${target.name} perdió velocidad.`);
    }
    if (messages.length) byId("itemEvent").textContent = messages.join(" ");
    else if (shot?.type === "bomb") byId("itemEvent").textContent = "La bomba explotó.";
  }
}

function tick(now) {
  const seconds = phase === "countdown" ? countdownTime(now) - goCue : (now - startAt) / 1000;
  if (seconds < 0) {
    const elapsed = seconds + goCue;
    const count = countdownCues.findLast(([cue]) => elapsed >= cue)?.[1] || "";
    if (byId("overlay").textContent !== `PREPARADOS${count}`) overlay(count, "PREPARADOS");
  } else {
    if (phase === "countdown") {
      startAt = now - seconds * 1000;
      phase = "running";
      overlay("¡YA!", "SALIDA");
      playRaceMusic();
      refresh();
    }
    const winner = advanceRace(seconds);
    raceTime = winner?.time ?? seconds;
    if (raceTime >= .55) byId("overlay").hidden = true;
    bursts = bursts.filter(burst => raceTime - burst.time < .3);
    for (const driver of racers) {
      driver.distance = position(driver, raceTime);
      if (!winner) collect(driver, raceTime);
    }
    if (!winner) steer(racers, raceTime, track.turnDirection, obstacles);
    ranking = [...racers].sort((a, b) => b.distance - a.distance);
    if (winner) raceMusic.pause();
    else raceMusic.volume = musicVolume * Math.max(0, Math.min(1, (circuit.distance - ranking[0].distance) / musicFadeDistance));
    if (winner || now - lastUpdate > 150) {
      showTime(raceTime, ranking[0].distance);
      renderList(ranking);
      lastUpdate = now;
    }
    if (mode === "demo" && !winner) {
      for (const driver of racers) {
        if (driver.item && driver.demoUseAt <= raceTime) useItem(driver);
      }
    }
    redraw();
    if (winner) {
      phase = "finished";
      overlay(winner.driver.name, mode === "demo" ? "GANADOR DE LA DEMO" : "GANADOR DEL SORTEO");
      refresh();
      return;
    }
  }
  frame = requestAnimationFrame(tick);
}

byId("start").onclick = () => {
  if (phase !== "waiting" || !entries.size) return;
  applyCircuit();
  racers = makeRace([...entries.values()], circuit);
  obstacles = makeObstacles(Math.random, circuit);
  racersById = new Map(racers.map(driver => [driver.id, driver]));
  ranking = [...racers];
  phase = "countdown";
  lastUpdate = 0;
  countdownStartedAt = performance.now();
  lastAudioProgress = countdownStartedAt;
  audioSeconds = 0;
  useAudioClock = true;
  overlay("", "PREPARADOS");
  playStartSound();
  refresh();
  redraw();
  frame = requestAnimationFrame(tick);
};

byId("demo").onclick = () => {
  if (phase !== "waiting" || entries.size) return;
  mode = "demo";
  for (const name of ["TurboLuna", "NeonRafa", "NinaDrift", "PixelGT", "VegaRush", "KiraVolt"]) addEntry(name, name);
  byId("start").click();
};

byId("reset").onclick = () => {
  cancelAnimationFrame(frame);
  startSound.pause();
  raceMusic.pause();
  byId("soundStatus").textContent = "";
  entries.clear();
  racers = [];
  racersById.clear();
  shots = [];
  bursts = [];
  obstacles = [];
  raceTime = 0;
  byId("itemEvent").textContent = "";
  ranking = [];
  roundChannel = "";
  phase = "waiting";
  mode = "live";
  applyCircuit();
  byId("overlay").hidden = true;
  showTime(0, 0);
  refresh();
  redraw();
};

function closeSocket() {
  clearTimeout(retryTimer);
  connected = false;
  const old = socket;
  socket = null;
  old?.close();
}

function connect() {
  closeSocket();
  const {channel, user, token} = credentials;
  setStatus(`Conectando a #${channel}`);
  const current = new WebSocket("wss://irc-ws.chat.twitch.tv:443");
  socket = current;
  const timeout = setTimeout(() => current.close(), 12000);
  current.onopen = () => {
    if (current !== socket) return;
    current.send("CAP REQ :twitch.tv/tags twitch.tv/commands");
    current.send(`PASS oauth:${token}`);
    current.send(`NICK ${user}`);
    current.send(`JOIN #${channel}`);
  };
  current.onmessage = ({data}) => {
    if (current !== socket) return;
    for (const line of data.split(/\r?\n/)) {
      if (line.startsWith("PING ")) current.send(`PONG ${line.slice(5)}`);
      if (/^:\S+ RECONNECT(?: |$)/.test(line)) current.close();
      if (/Login authentication failed|Improperly formatted auth|Invalid NICK|msg_banned|msg_channel_suspended/i.test(line) && line.includes(" NOTICE ")) {
        closeSocket();
        credentials = null;
        setStatus("Twitch rechazó la conexión. Revisa el canal, usuario y token.");
        return;
      }
      if (line.includes(` 366 ${user} #${channel} `) || line.startsWith(`:${user}!`) && line.endsWith(` JOIN #${channel}`)) {
        clearTimeout(timeout);
        connected = true;
        retryDelay = 1000;
        setStatus(`Conectado · #${channel}`, true);
      }
      if (connected && mode === "live") {
        const entry = readChat(line, channel);
        if (!entry) continue;
        if (entry.command === JOIN && phase === "waiting") {
          roundChannel = channel;
          addEntry(entry.id, entry.name);
        }
        if (entry.command !== JOIN && phase === "running" && roundChannel === channel) {
          useItem(racersById.get(entry.id));
        }
      }
    }
  };
  current.onclose = () => {
    clearTimeout(timeout);
    if (current !== socket) return;
    connected = false;
    setStatus(`Reconectando a #${channel}`);
    retryTimer = setTimeout(connect, retryDelay);
    retryDelay = Math.min(retryDelay * 2, 30000);
  };
}

byId("settings").onclick = () => dialog.showModal();
byId("cancel").onclick = () => dialog.close();
form.elements.channel.oninput = () => form.elements.channel.setCustomValidity("");
form.elements.token.oninput = () => form.elements.token.setCustomValidity("");
byId("disconnect").onclick = () => {
  credentials = null;
  closeSocket();
  form.elements.token.value = "";
  setStatus("Twitch desconectado");
  dialog.close();
};
form.onsubmit = event => {
  event.preventDefault();
  const channel = form.elements.channel.value.trim().replace(/^#/, "").toLowerCase();
  const user = form.elements.user.value.trim().toLowerCase();
  const token = form.elements.token.value.trim().replace(/^oauth:/i, "");
  if (roundChannel && roundChannel !== channel) {
    form.elements.channel.setCustomValidity("Inicia una nueva ronda antes de cambiar de canal.");
    form.reportValidity();
    return;
  }
  if (!/^[a-z0-9_-]+$/i.test(token)) {
    form.elements.token.setCustomValidity("Introduce un token de acceso válido.");
    form.reportValidity();
    return;
  }
  credentials = {channel, user, token};
  form.elements.token.value = "";
  retryDelay = 1000;
  dialog.close();
  connect();
};
new ResizeObserver(redraw).observe(byId("track"));
refresh();
