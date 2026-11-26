import { createServer } from "node:http";
import { readFile } from "node:fs/promises";

const files = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/index.html", ["index.html", "text/html; charset=utf-8"]],
  ["/style.css", ["style.css", "text/css; charset=utf-8"]],
  ["/race.mp3", ["race.mp3", "audio/mpeg"]],
  ["/persecucion.mp3", ["persecucion.mp3", "audio/mpeg"]],
  ...["app", "race", "track", "circuit"].map(name => [`/${name}.mjs`, [`${name}.mjs`, "text/javascript; charset=utf-8"]])
]);
const port = Number(process.env.SORTEO_PORT || 3000);

createServer(async (request, response) => {
  const file = files.get(request.url.split("?")[0]);
  if (!file) {
    response.writeHead(404).end();
    return;
  }
  try {
    const content = await readFile(new URL(`./dist/${file[0]}`, import.meta.url));
    response.writeHead(200, { "Content-Type": file[1] }).end(content);
  } catch {
    response.writeHead(500).end("No se pudo cargar el archivo.");
  }
}).listen(port, "127.0.0.1", () => console.log(`Pole Position · http://127.0.0.1:${port}`));
