import { execFile } from "node:child_process";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { isIP } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { domainToASCII, fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { sameSshTarget, sshHostPinId } from "./connections.mjs";
import { AppError } from "./store.mjs";

const run = promisify(execFile);
const askpassSource = fileURLToPath(new URL("./ssh-askpass.cs", import.meta.url));
const ticketLifetime = 120000;

export function savedHostPassword(store, { projectId, environmentId, serverId }) {
  const environment = store.get("environments").data.find((item) =>
    item.id === environmentId && (projectId === undefined || item.projectId === projectId),
  );
  const host = environment?.servers.find((item) => item.id === serverId);
  if (!host) throw new AppError("主机不存在", 404);
  if (host.authentication !== "password")
    throw new AppError("该主机的认证方式未使用已保存密码", 409);
  const password = store.secret(`ssh:${environment.id}:${host.id}`);
  if (!password) throw new AppError("这台主机尚未保存登录密码", 404);
  return { host, password };
}

function resolvedTarget(server) {
  const address = server.host.replace(/^\[([^\]]+)\]$/, "$1");
  const host = isIP(address) ? address :
    /[\s/\\@?#:%[\]]/.test(address) ? "" : domainToASCII(address);
  if (!isIP(host) && !/^[a-z0-9_][a-z0-9._-]*$/i.test(host))
    throw new AppError("请为主机保存有效的 IP 或域名");
  const port = Number(server.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new AppError("请为主机保存有效的 SSH 端口");
  if (!server.username || /[\r\n\0]/.test(server.username))
    throw new AppError("请为主机保存有效的 SSH 登录账号");
  return { host, port, username: server.username };
}

async function prepareHelper(directory) {
  const version = createHash("sha256").update(await readFile(askpassSource)).digest("hex").slice(0, 16);
  const helper = join(directory, `SshAskPass-${version}.exe`);
  if (!existsSync(helper)) {
    const temporary = join(directory, `.ssh-askpass-${randomBytes(8).toString("hex")}.exe`);
    const literal = (value) => "'" + value.replaceAll("'", "''") + "'";
    const script = "$ErrorActionPreference = 'Stop'; Add-Type -Path " + literal(askpassSource) +
      " -ReferencedAssemblies 'System.Windows.Forms','System.Management'" +
      " -OutputType WindowsApplication -OutputAssembly " + literal(temporary);
    try {
      await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand",
        Buffer.from(script, "utf16le").toString("base64")], { windowsHide: true, timeout: 15000 });
      await rename(temporary, helper);
    } catch {
      throw new AppError("无法准备 Windows OpenSSH 密码回调", 502);
    } finally {
      await rm(temporary, { force: true }).catch(() => {});
    }
  }
  return helper;
}

async function pinnedKnownHosts(directory, sshDirectory, { host, port }, fingerprint) {
  let listing;
  try {
    const result = await run(join(sshDirectory, "ssh-keyscan.exe"), ["-T", "5", "-p", String(port), host],
      { windowsHide: true, timeout: 7500 });
    listing = result.stdout;
  } catch {
    throw new AppError("无法读取主机公钥，请检查 SSH 地址、端口和连通性", 502);
  }
  const key = listing.split(/\r?\n/).filter((line) => line && !line.startsWith("#"))
    .map((line) => line.trim().split(/\s+/))
    .find(([, type, keyData]) => /^[a-z0-9@._+-]+$/i.test(type ?? "") && keyData &&
      createHash("sha256").update(Buffer.from(keyData, "base64")).digest("hex") === fingerprint);
  if (!key) throw new AppError("SSH 主机指纹与工作台保存的指纹不一致", 409);
  const label = port === 22 ? host : `[${host}]:${port}`;
  const id = createHash("sha256").update(label + " " + fingerprint).digest("hex");
  const knownHosts = join(directory, `known-${id}.hosts`);
  await writeFile(knownHosts, `${label} ${key[1]} ${key[2]}\n`, { mode: 0o600 });
  return [knownHosts];
}

async function prepareWindowsSsh(dataDirectory, target, fingerprint) {
  if (process.platform !== "win32") throw new AppError("普通 SSH 自动填密需要本机 Windows", 503);
  const sshDirectory = join(process.env.SystemRoot || "C:\\Windows", "System32", "OpenSSH");
  const command = join(sshDirectory, "ssh.exe");
  if (!existsSync(command)) throw new AppError("未找到 Windows 自带的 OpenSSH 客户端", 503);
  const directory = join(dataDirectory, "ssh-askpass");
  await mkdir(directory, { recursive: true });
  const [helper, knownHosts] = await Promise.all([
    prepareHelper(directory),
    fingerprint ? pinnedKnownHosts(directory, sshDirectory, target, fingerprint) : [
      join(directory, "known_hosts"), join(homedir(), ".ssh", "known_hosts"),
      join(homedir(), ".ssh", "known_hosts2"),
    ],
  ]);
  const paths = knownHosts.map((path) => '"' + path.replaceAll("\\", "/").replaceAll("%", "%%") + '"');
  const args = [
    "-F", "none", "-p", String(target.port), "-l", target.username,
    "-o", "BatchMode=no", "-o", "PreferredAuthentications=password",
    "-o", "PubkeyAuthentication=no", "-o", "KbdInteractiveAuthentication=no",
    "-o", "NumberOfPasswordPrompts=1",
    "-o", `StrictHostKeyChecking=${fingerprint ? "yes" : "accept-new"}`,
    "-o", "UserKnownHostsFile=" + paths.join(" "),
    ...(fingerprint ? ["-o", "GlobalKnownHostsFile=none"] : []), "--", target.host,
  ];
  return { command, args, helper };
}

const clipboardProof = (ticket, args, password) => createHmac("sha256", ticket)
  .update(args.join("\0") + "\0\0" + password).digest("hex");

export class SshClipboard {
  constructor(store, writeClipboard, prepareSsh = prepareWindowsSsh) {
    this.store = store;
    this.writeClipboard = writeClipboard;
    this.prepareSsh = prepareSsh;
    this.queue = Promise.resolve();
  }

  copy(scope, base) {
    const queued = this.queue.then(() => this.copyForLogin(scope, base));
    this.queue = queued.catch(() => {});
    return queued;
  }

  async copyForLogin(scope, base) {
    if (!scope || ![scope.projectId, scope.environmentId, scope.serverId]
      .every((id) => typeof id === "string" && id.length))
      throw new AppError("请指定项目、环境和主机");
    const { host, password } = savedHostPassword(this.store, scope);
    if (/[\r\n\0]/.test(password))
      throw new AppError("保存的密码包含普通 SSH 密码回调无法传输的字符");
    const target = resolvedTarget(host);
    const fingerprint = this.store.secret(sshHostPinId(scope.environmentId, host));
    const { command, args, helper } = await this.prepareSsh(this.store.directory, target, fingerprint);
    const current = savedHostPassword(this.store, scope);
    if (!sameSshTarget(host, current.host) || current.password !== password)
      throw new AppError("主机配置或密码已变化，请重新复制", 409);
    const ticket = randomBytes(32).toString("hex");
    const proof = clipboardProof(ticket, args, password);
    await this.writeClipboard(password);
    const expiresAt = Date.now() + ticketLifetime;
    this.pending = { ticket, scope, host, fingerprint, args, proof, expiresAt };
    return {
      ok: true, target, expiresAt: new Date(expiresAt).toISOString(),
      ssh: { command, args, env: {
        SSH_ASKPASS: helper,
        SSH_ASKPASS_REQUIRE: "force",
        RW_SSH_ASKPASS_URL: base + "/api/ssh/askpass",
        RW_SSH_ASKPASS_TICKET: ticket,
        RW_SSH_ASKPASS_ARGC: String(args.length),
      } },
    };
  }

  authorize(ticket, proof) {
    const pending = this.pending;
    if (!pending || ticket !== pending.ticket || Date.now() >= pending.expiresAt)
      throw new AppError("本次填密凭证无效、已使用或已过期，请重新复制密码", 403);
    const { host, password } = savedHostPassword(this.store, pending.scope);
    const fingerprint = this.store.secret(sshHostPinId(pending.scope.environmentId, host));
    if (!sameSshTarget(host, pending.host) || fingerprint !== pending.fingerprint ||
        clipboardProof(ticket, pending.args, password) !== pending.proof) {
      this.pending = undefined;
      throw new AppError("主机配置或密码已变化，请重新复制", 409);
    }
    if (typeof proof !== "string" || !/^[0-9a-f]{64}$/.test(proof) ||
        !timingSafeEqual(Buffer.from(proof, "hex"), Buffer.from(pending.proof, "hex")))
      throw new AppError("剪贴板内容或 SSH 启动参数已变化，请重新复制密码", 409);
    this.pending = undefined;
    return { ok: true };
  }
}
