import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { connectSsh, sameSshTarget } from "./connections.mjs";
import { uploadFile, uploadPaths } from "./ssh-upload.mjs";
import { AppError } from "./store.mjs";
import { TmuxWindow } from "./tmux.mjs";

export class Terminals {
  constructor(store, createWindow = (id) => new TmuxWindow(id)) {
    this.store = store;
    this.createWindow = createWindow;
    this.sessions = new Map();
  }

  target({ projectId, environmentId, serverId }) {
    const environment = this.store.get("environments").data.find(
      (item) => item.id === environmentId && item.projectId === projectId,
    );
    const host = environment?.servers.find((item) => item.id === serverId);
    if (!host) throw new AppError("指定项目和环境中找不到这台主机", 404);
    if (!host.tmuxEnabled) throw new AppError("请先在主机设置中开启 tmux 登录并保存环境配置", 403);
    return { environment, host };
  }

  close(session, reason = new AppError("SSH 会话已结束，请重新打开终端", 410)) {
    if (!this.sessions.delete(session.id)) return;
    session.controller.abort(reason);
  }

  reconcile() {
    for (const session of this.sessions.values()) {
      try {
        if (sameSshTarget(session.host, this.target(session).host)) continue;
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
      }
      this.close(session);
    }
  }

  stop() {
    for (const session of this.sessions.values()) this.close(session);
  }

  credentialChanged(environmentId, serverId) {
    for (const session of this.sessions.values())
      if (session.environmentId === environmentId && session.serverId === serverId &&
          session.host.authentication !== "environment") this.close(session);
  }

  async show(session) {
    const { signal } = session.controller;
    session.showing ??= session.window.show(signal).finally(() => {
      session.showing = undefined;
    });
    await session.showing;
    signal.throwIfAborted();
  }

  async start(session, environment) {
    const { signal } = session.controller;
    let timeout;
    const deadline = (ms, message) => {
      clearTimeout(timeout);
      timeout = setTimeout(() => this.close(session, new AppError(message, 504)), ms);
    };
    const disconnected = () => this.close(session);
    deadline(25000, "打开 tmux 或初始化 SSH 连接超时");
    try {
      await session.window.start(signal, disconnected);
      session.window.message("正在连接 SSH…");
      await this.show(session);
      const { connection } = await connectSsh(this.store, environment, session.serverId, {
        signal,
        requestPassword: (proceed) => {
          signal.throwIfAborted();
          session.submitPassword = () => {
            session.submitPassword = undefined;
            session.status = "authenticating";
            deadline(15000, "SSH 认证或远端终端启动超时");
            proceed();
          };
          session.status = "waiting_password";
          deadline(90000, "等待工作台填入密码超时，请重新打开终端");
          session.window.message("等待工作台填入 SSH 登录密码…");
          session.challenge.resolve();
        },
      });
      signal.throwIfAborted();
      session.connection = connection;
      connection.once("close", disconnected);
      const channel = await new Promise((resolve, reject) => {
        const onAbort = () => reject(signal.reason);
        signal.addEventListener("abort", onAbort, { once: true });
        connection.shell({ term: "xterm-256color", cols: 120, rows: 30 }, (error, stream) => {
          signal.removeEventListener("abort", onAbort);
          if (error) reject(new AppError(`无法打开远端交互终端：${error.message}`, 502));
          else resolve(stream);
        });
      });
      signal.throwIfAborted();
      channel.once("end", disconnected);
      channel.once("close", disconnected);
      channel.on("error", disconnected);
      session.channel = channel;
      session.window.connect(channel);
      session.status = "ready";
    } finally {
      clearTimeout(timeout);
    }
  }

  async open({ projectId, environmentId, serverId }) {
    const { environment, host } = this.target({ projectId, environmentId, serverId });
    let session = Array.from(this.sessions.values()).find(
      (item) => item.environmentId === environmentId && item.serverId === serverId,
    );
    if (session && !sameSshTarget(session.host, host)) {
      this.close(session);
      session = undefined;
    }
    if (!session) {
      const id = randomUUID();
      session = {
        id, projectId, environmentId, serverId, host,
        controller: new AbortController(),
        window: this.createWindow(id),
        challenge: Promise.withResolvers(),
        uploads: new Map(),
        status: "opening",
      };
      this.sessions.set(id, session);
      session.finished = this.start(session, environment);
      void session.finished.catch((error) => this.close(session, error));
    }
    await Promise.race([session.challenge.promise, session.finished]);
    if (session.status === "authenticating") await session.finished;
    await this.show(session);
    return this.describe(session);
  }

  describe({ id: sessionId, projectId, environmentId, serverId, status }) {
    return { sessionId, projectId, environmentId, serverId, status };
  }

  async fillPassword({ sessionId }) {
    const session = this.active(sessionId, false);
    if (session.status === "waiting_password") session.submitPassword();
    if (session.status === "opening") throw new AppError("SSH 连接还未进入认证步骤", 409);
    await session.finished;
    session.controller.signal.throwIfAborted();
    return this.describe(session);
  }

  active(sessionId, requireReady = true) {
    const session = this.sessions.get(sessionId);
    if (!session) throw new AppError("会话已结束，请重新打开终端", 410);
    if (requireReady && session.status !== "ready")
      throw new AppError("请先完成当前会话的 SSH 认证", 409);
    return session;
  }

  async read({ sessionId, lines = 80 }) {
    if (!Number.isInteger(lines) || lines < 1 || lines > 200) throw new AppError("读取行数须为 1 到 200");
    const session = this.active(sessionId, false);
    const text = await session.window.read(lines, session.controller.signal);
    session.controller.signal.throwIfAborted();
    const password = session.host.authentication === "environment" && process.env.SSH_PWD;
    return { sessionId, text: this.store.redact(password ? text.replaceAll(password, "[REDACTED]") : text) };
  }

  async send({ sessionId, text, enter = true }) {
    if (typeof text !== "string" || text.length > 16384 || typeof enter !== "boolean")
      throw new AppError("请输入有效的终端文本（最多 16384 个字符）");
    const session = this.active(sessionId);
    // The desktop relay and MCP write to the exact same remote PTY, including its working directory.
    await new Promise((resolve, reject) => session.channel.write(text + (enter ? "\r" : ""),
      (error) => error ? reject(new AppError("SSH 终端写入失败，请重新打开终端", 502)) : resolve()));
    return { sessionId, sent: true };
  }

  async upload(input) {
    const session = this.active(input.sessionId);
    const { uploads } = session;
    let job;
    if (input.uploadId) {
      job = uploads.get(input.uploadId);
      if (!job) throw new AppError("当前会话找不到该上传记录", 404);
    } else {
      const paths = uploadPaths(input);
      job = [...uploads.values()].find((item) =>
        item.pending && item.paths.remotePath === paths.remotePath,
      );
      if (job && (job.paths.localPath !== paths.localPath || job.paths.overwrite !== paths.overwrite))
        throw new AppError("同一会话正在上传到这个目标路径", 409);
      if (!job) {
        for (const [id, old] of uploads) {
          if (uploads.size < 50) break;
          if (!old.pending) uploads.delete(id);
        }
        const id = randomUUID();
        job = { id, paths, pending: true };
        uploads.set(id, job);
        job.finished = uploadFile(session.connection, paths, session.controller.signal)
          .then((result) => ({ uploadId: id, status: "complete", ...result }))
          .finally(() => { job.pending = false; });
        void job.finished.catch(() => {});
      }
    }
    if (!job.pending) return job.finished;
    const wait = new AbortController();
    try {
      return await Promise.race([job.finished, delay(8000, {
        uploadId: job.id, status: "uploading", remotePath: job.paths.remotePath,
      }, { signal: wait.signal })]);
    } finally {
      wait.abort();
    }
  }
}
