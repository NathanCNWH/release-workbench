import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { isAbsolute, posix } from "node:path";
import { pipeline } from "node:stream/promises";
import ssh2 from "ssh2";
import { AppError } from "./store.mjs";

const { NO_SUCH_FILE } = ssh2.utils.sftp.STATUS_CODE;
const call = (sftp, method, ...args) => new Promise((resolve, reject) => {
  sftp[method](...args, (error, result) => error ? reject(error) : resolve(result));
});

export function uploadPaths({ localPath, remotePath, overwrite = false }) {
  if (typeof localPath !== "string" || !isAbsolute(localPath) || localPath.includes("\0"))
    throw new AppError("请提供本机源文件的完整路径");
  if (typeof remotePath !== "string" || !remotePath || remotePath.includes("\0") ||
      remotePath.endsWith("/") || [".", ".."].includes(posix.basename(remotePath)))
    throw new AppError("请提供包含文件名的服务器目标路径");
  if (typeof overwrite !== "boolean") throw new AppError("覆盖选项须为 true 或 false");
  return { localPath, remotePath, overwrite };
}

async function exists(sftp, path) {
  try {
    await call(sftp, "lstat", path);
    return true;
  } catch (error) {
    if (error.code === NO_SUCH_FILE) return false;
    throw error;
  }
}

const conflict = () => new AppError("服务器目标文件已存在。需要替换时请指定覆盖。", 409);

export async function uploadFile(connection, { localPath, remotePath, overwrite }, signal) {
  let sftp, opened = false;
  const directory = posix.dirname(remotePath);
  const temporary = `${directory === "/" ? "" : directory}/.rw-upload-${randomUUID()}`;
  const onAbort = () => sftp?.end();
  try {
    const file = await stat(localPath);
    if (!file.isFile()) throw new AppError("本机源路径须为普通文件");
    signal.throwIfAborted();
    sftp = await new Promise((resolve, reject) => {
      connection.sftp((error, channel) => {
        if (error) reject(new AppError("无法打开 SFTP，请核对服务器的 SFTP 子系统。", 502));
        else resolve(channel);
      });
    });
    sftp.on("error", () => {});
    signal.addEventListener("abort", onAbort, { once: true });
    signal.throwIfAborted();
    if (!overwrite && await exists(sftp, remotePath)) throw conflict();
    const source = createReadStream(localPath);
    const destination = sftp.createWriteStream(temporary, { flags: "wx" });
    destination.once("open", () => { opened = true; });
    await pipeline(source, destination, { signal });
    signal.throwIfAborted();
    try {
      await call(sftp, "rename", temporary, remotePath);
    } catch (error) {
      if (!await exists(sftp, remotePath)) throw error;
      if (!overwrite) throw conflict();
      await call(sftp, "ext_openssh_rename", temporary, remotePath);
    }
    opened = false;
    return { remotePath, bytes: source.bytesRead };
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof AppError) throw error;
    if (error.code === "ENOENT") throw new AppError("本机源文件不存在", 404);
    throw new AppError(`SFTP 上传失败：${error.message}`, 502);
  } finally {
    if (opened && sftp && !signal.aborted)
      await call(sftp, "unlink", temporary).catch(() => {});
    signal.removeEventListener("abort", onAbort);
    sftp?.end();
  }
}
