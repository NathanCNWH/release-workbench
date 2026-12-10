import { AppError } from "./store.mjs";
export const sameSshTarget = (a, b) =>
  !!a && !!b && a.host === b.host && a.port === b.port &&
  a.username === b.username && a.authentication === b.authentication;
export const sshHostPinId = (environmentId, server) =>
  `hostkey:${environmentId}:${server.id}:${server.host}:${server.port}`;

export async function checkMysql(store, environment) {
  if (!environment.dbHost || !environment.database || !environment.dbUser)
    throw new AppError("请先填写数据库地址、库名和账号");
  const { createConnection } = await import("mysql2/promise");
  let connection;
  try {
    connection = await createConnection({
      host: environment.dbHost,
      port: +environment.dbPort,
      user: environment.dbUser,
      password: store.secret(`db:${environment.id}`),
      database: environment.database,
      connectTimeout: 10000,
      multipleStatements: false,
    });
    const [rows] = await connection.query({
      sql: "SELECT VERSION() AS version",
      timeout: 10000,
    });
    return {
      ok: true,
      version: rows[0].version,
      checkedAt: new Date().toISOString(),
    };
  } catch (error) {
    throw new AppError(
      store.redact(`MySQL 连接失败：${error.code || error.message}`),
      502,
    );
  } finally {
    if (connection) connection.destroy();
  }
}
export async function connectSsh(store, environment, serverId, { signal, requestPassword } = {}) {
  const server = environment.servers.find((s) => s.id === serverId);
  if (!server) throw new AppError("服务器不存在", 404);
  const { Client } = (await import("ssh2")).default;
  const secretId = `ssh:${environment.id}:${server.id}`;
  const password =
    server.authentication === "environment"
      ? process.env.SSH_PWD
      : store.secret(secretId);
  const username =
    server.authentication === "environment"
      ? process.env.SSH_NAME
      : server.username;
  if (!username || !password)
    throw new AppError(
      server.authentication === "environment"
        ? "启动进程未配置 SSH_NAME / SSH_PWD 环境变量"
        : "请先保存服务器密码或私钥",
    );
  const authentication = server.authentication === "key" ? "publickey" : "password";
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const connection = new Client();
    let fingerprint = "",
      changed = false,
      authenticated = false;
    const pinId = sshHostPinId(environment.id, server);
    const pin = store.secret(pinId);
    const abort = () => {
      reject(signal.reason);
      connection.destroy();
    };
    signal?.addEventListener("abort", abort, { once: true });
    connection.once("close", () => {
      signal?.removeEventListener("abort", abort);
      reject(new AppError("SSH 连接已关闭", 502));
    });
    connection.once("ready", () => {
      if (signal?.aborted) return;
      const currentPin = store.secret(pinId);
      if (currentPin && currentPin !== fingerprint) {
        reject(new AppError("SSH 主机指纹已改变，请核对服务器。", 502));
        connection.destroy();
        return;
      }
      if (!currentPin) store.setSecret(pinId, fingerprint);
      authenticated = true;
      resolve({ connection, fingerprint });
    });
    const fail = (error) => {
      if (!authenticated) {
        reject(new AppError(changed
          ? "SSH 主机指纹已改变，已拒绝连接；请核对服务器。"
          : store.redact(`SSH 连接失败：${error.message}`), 502));
      }
      connection.destroy();
    };
    connection.on("error", fail);
    const options = {
      host: server.host,
      port: +server.port,
      username,
      authHandler: requestPassword && authentication === "password"
        ? (methods, _partial, proceed) => {
            if (methods !== null) return false;
            requestPassword(() => {
              const savedPin = store.secret(pinId);
              changed = !!savedPin && savedPin !== fingerprint;
              proceed(changed ? false : "password");
            });
          }
        : [authentication],
      ...(server.authentication === "key"
        ? { privateKey: password }
        : { password }),
      readyTimeout: requestPassword && authentication === "password" ? 120000 : 12000,
      keepaliveInterval: 15000,
      hostHash: "sha256",
      hostVerifier: (hash) => {
        fingerprint = hash;
        changed = !!pin && pin !== hash;
        return !changed;
      },
    };
    try {
      connection.connect(options);
    } catch (error) {
      signal?.removeEventListener("abort", abort);
      fail(error);
    }
  });
}

export async function checkSsh(store, environment, serverId) {
  const { connection, fingerprint } = await connectSsh(store, environment, serverId);
  connection.end();
  return { ok: true, fingerprint, checkedAt: new Date().toISOString() };
}
