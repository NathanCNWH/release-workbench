import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { AppError } from "./store.mjs";

const execute = promisify(execFile);
export async function copyToClipboard(value) {
  if (process.platform !== "win32") throw new AppError("复制主机密码需要本机 Windows 剪贴板", 503);
  // Pipe the value into the clipboard process to keep it out of command-line arguments and responses.
  const script = "$ErrorActionPreference = 'Stop'; Add-Type -AssemblyName System.Windows.Forms; " +
    "[Console]::InputEncoding = [Text.UTF8Encoding]::new($false); " +
    "[System.Windows.Forms.Clipboard]::SetText([Console]::In.ReadToEnd())";
  const copy = execute("powershell.exe", ["-NoProfile", "-NonInteractive", "-STA", "-Command", script],
    { windowsHide: true, timeout: 7000 });
  copy.child.stdin.on("error", () => {});
  copy.child.stdin.end(value, "utf8");
  try {
    await copy;
  } catch {
    throw new AppError("未能写入 Windows 剪贴板，请重试", 502);
  }
}
