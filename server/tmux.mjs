import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { AppError } from "./store.mjs";

const execute = promisify(execFile);
const paneScript = fileURLToPath(new URL("./terminal-pane.mjs", import.meta.url));
const bundled = join(process.env.LOCALAPPDATA || "", "psmux", "tmux.exe");
const tmuxExe = existsSync(bundled) ? bundled : "tmux.exe";
const consoleHost = join(process.env.SystemRoot || "C:\\Windows", "System32", "conhost.exe");
const powerShellLiteral = (value) => "'" + value.replaceAll("'", "''") + "'";

function terminalEnvironment() {
  const env = { ...process.env };
  delete env.SSH_NAME;
  delete env.SSH_PWD;
  delete env.RW_API_TOKEN;
  return env;
}

async function tmux(args, signal) {
  try {
    const { stdout } = await execute(tmuxExe, args, {
      env: terminalEnvironment(), windowsHide: true, signal, timeout: 5000,
    });
    return stdout;
  } catch (error) {
    signal?.throwIfAborted();
    throw new AppError(error.code === "ENOENT"
      ? "本机未找到 tmux.exe，请安装 Windows 版 tmux（psmux）。"
      : `tmux ${args[0]} 失败：${error.stderr?.trim() || error.code || "命令超时"}`, 502);
  }
}

export class TmuxWindow {
  constructor(id) {
    this.name = `rw-${id}`;
  }

  async start(signal, onDisconnect) {
    if (process.platform !== "win32") throw new AppError("本机桌面终端需要 Windows 版 tmux", 503);
    signal.throwIfAborted();
    const pipeId = randomUUID();
    const listener = createServer();
    const close = () => {
      listener.close();
      this.peer?.destroy();
      if (this.created) void tmux(["kill-session", "-t", this.name]).catch(() => {});
    };
    signal.addEventListener("abort", close, { once: true });
    try {
      const listening = once(listener, "listening", { signal });
      listener.listen(`\\\\.\\pipe\\rw-terminal-${pipeId}`);
      await listening;
      // The only command in this pane is the relay. No host, password or agent input enters a shell command.
      const launch = `& ${powerShellLiteral(process.execPath)} ${powerShellLiteral(paneScript)} '${pipeId}'; exit $LASTEXITCODE`;
      const command = "powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand " +
        Buffer.from(launch, "utf16le").toString("base64");
      const connected = once(listener, "connection", { signal }).then(([socket]) => {
        this.peer = socket;
        socket.on("error", () => socket.destroy());
        socket.once("close", onDisconnect);
        listener.close();
      });
      const create = tmux(["new-session", "-d", "-s", this.name, "-n", "ssh", command]).then(() => {
        this.created = true;
        if (signal.aborted) close();
      });
      await Promise.all([connected, create]);
      signal.throwIfAborted();
      // Output is raw terminal data. Input frames distinguish keystrokes from terminal resize events.
      const frames = createInterface({ input: this.peer, crlfDelay: Infinity });
      frames.on("line", (line) => {
        try {
          const { input, rows, cols } = JSON.parse(line);
          if (typeof input === "string") {
            this.channel?.write(Buffer.from(input, "base64"));
          } else if (Number.isInteger(rows) && rows > 0 && Number.isInteger(cols) && cols > 0) {
            this.size = [rows, cols, 0, 0];
            this.channel?.setWindow(...this.size);
          }
        } catch {
          this.peer.destroy();
        }
      });
      const location = (await tmux(["display-message", "-p", "-t", this.name,
        "#{window_index}.#{pane_index} #{pane_id}"], signal)).trim();
      if (!/^\d+\.\d+ %\d+$/.test(location)) throw new AppError("无法定位工作台的 tmux 窗格", 502);
      const [index, paneId] = location.split(" ");
      this.target = `${this.name}:${index}`;
      this.paneId = paneId;
    } catch (error) {
      close();
      throw error;
    }
  }

  message(text) {
    this.peer?.write(text + "\r\n");
  }

  connect(channel) {
    this.channel = channel;
    if (this.size) channel.setWindow(...this.size);
    channel.pipe(this.peer, { end: false });
    channel.stderr.pipe(this.peer, { end: false });
  }

  async show(signal) {
    const attached = async () => Number((await tmux(["display-message", "-p", "-t", this.name,
      "#{session_attached}"], signal)).trim()) > 0;
    if (await attached()) return;
    const args = ['"' + tmuxExe + '"', "attach-session", "-t", this.name]
      .map(powerShellLiteral).join(", ");
    const script = "Start-Process -FilePath " + powerShellLiteral(consoleHost) +
      " -WindowStyle Normal -ErrorAction Stop -ArgumentList @(" + args + ")";
    const encoded = Buffer.from(script, "utf16le").toString("base64");
    try {
      await execute("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
        { env: terminalEnvironment(), windowsHide: true, signal, timeout: 5000 });
    } catch {
      signal.throwIfAborted();
      throw new AppError("无法打开 Windows 终端窗口", 502);
    }
    const deadline = Date.now() + 5000;
    do {
      if (await attached()) return;
      await delay(100, undefined, { signal });
    } while (Date.now() < deadline);
    throw new AppError("Windows 终端窗口未能接入 tmux", 502);
  }

  async read(lines, signal) {
    const pane = (await tmux(["display-message", "-p", "-t", this.target, "#{pane_id}"], signal)).trim();
    if (pane !== this.paneId) throw new AppError("原 SSH 窗格已移动或关闭，请重新打开终端", 410);
    const text = await tmux(["capture-pane", "-p", "-t", this.target, "-S", String(-lines)], signal);
    return text.trimEnd().split(/\r?\n/).slice(-lines).join("\n").slice(-65536);
  }
}
