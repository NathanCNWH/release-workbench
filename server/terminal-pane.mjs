// Runs as the foreground program of one tmux pane. SSH credentials stay in the workbench.
import { createConnection } from "node:net";

const pipeId = process.argv[2];
if (!/^[0-9a-f-]{36}$/.test(pipeId) || !process.stdin.isTTY || !process.stdout.isTTY)
  process.exit(1);

const socket = createConnection(`\\\\.\\pipe\\rw-terminal-${pipeId}`);
function resize() {
  socket.write(JSON.stringify({ cols: process.stdout.columns, rows: process.stdout.rows }) + "\n");
}
socket.once("connect", () => {
  process.stdin.setRawMode(true);
  resize();
  process.stdout.on("resize", resize);
  socket.pipe(process.stdout, { end: false });
  process.stdin.on("data", (bytes) => {
    if (!socket.write(JSON.stringify({ input: bytes.toString("base64") }) + "\n"))
      process.stdin.pause();
  });
  socket.on("drain", () => process.stdin.resume());
  process.stdin.once("end", () => socket.end());
});
socket.on("error", () => socket.destroy());
socket.once("close", () => {
  process.stdin.setRawMode(false);
  process.exit();
});
