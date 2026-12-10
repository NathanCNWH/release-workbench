import { generateKeyPairSync, randomUUID } from "node:crypto";
import ssh2 from "ssh2";

const { OPEN_MODE, STATUS_CODE } = ssh2.utils.sftp;

// Isolated loopback SSH service with a small, stateful test shell. Never invokes OS commands.
export async function terminalFixture() {
  const key = () => generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs1", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  }).privateKey;
  const privateKey = key();
  const publicKey = ssh2.utils.parseKey(privateKey);
  const passwords = { fixture: randomUUID(), environment: randomUUID(), noshell: randomUUID() };
  const clients = new Set();
  const attempts = [];
  const files = new Map();
  let failWrite = false;
  let shells = 0;
  const server = new ssh2.Server({ hostKeys: [key()] }, (client) => {
    clients.add(client);
    client.on("error", () => {});
    client.once("close", () => clients.delete(client));
    let username;
    client.on("authentication", (ctx) => {
      attempts.push([ctx.username, ctx.method]);
      const passwordValid = ctx.method === "password" && passwords[ctx.username] === ctx.password;
      const keyValid = ctx.method === "publickey" && ctx.username === "keyuser" &&
        publicKey.getPublicSSH().equals(ctx.key.data) &&
        (!ctx.signature || publicKey.verify(ctx.blob, ctx.signature, ctx.hashAlgo) === true);
      if (passwordValid || keyValid) {
        username = ctx.username;
        ctx.accept();
      } else ctx.reject(["publickey", "password"]);
    });
    client.on("ready", () => client.on("session", (accept) => {
      const session = accept();
      session.on("sftp", (allow) => {
        const sftp = allow();
        const handles = new Map();
        sftp.on("LSTAT", (id, path) => {
          const file = files.get(path);
          if (file) sftp.attrs(id, { size: file.length, mode: 0o100644 });
          else sftp.status(id, STATUS_CODE.NO_SUCH_FILE);
        });
        sftp.on("OPEN", (id, path, flags) => {
          if ((flags & OPEN_MODE.EXCL) && files.has(path))
            return sftp.status(id, STATUS_CODE.FAILURE);
          const handle = Buffer.from(randomUUID());
          handles.set(handle.toString(), path);
          files.set(path, Buffer.alloc(0));
          sftp.handle(id, handle);
        });
        sftp.on("WRITE", (id, handle, offset, bytes) => {
          if (failWrite) {
            failWrite = false;
            return sftp.status(id, STATUS_CODE.FAILURE);
          }
          const path = handles.get(handle.toString());
          const previous = files.get(path);
          const next = Buffer.alloc(Math.max(previous.length, offset + bytes.length));
          previous.copy(next);
          bytes.copy(next, offset);
          files.set(path, next);
          sftp.status(id, STATUS_CODE.OK);
        });
        sftp.on("CLOSE", (id, handle) => {
          handles.delete(handle.toString());
          sftp.status(id, STATUS_CODE.OK);
        });
        sftp.on("RENAME", (id, oldPath, newPath) => {
          if (files.has(newPath)) return sftp.status(id, STATUS_CODE.FAILURE);
          files.set(newPath, files.get(oldPath));
          files.delete(oldPath);
          sftp.status(id, STATUS_CODE.OK);
        });
        sftp.on("REMOVE", (id, path) => {
          files.delete(path);
          sftp.status(id, STATUS_CODE.OK);
        });
      });
      session.on("pty", (allow) => allow());
      session.on("window-change", (allow) => allow?.());
      session.on("shell", (allow, deny) => {
        if (username === "noshell") return deny();
        const stream = allow();
        shells++;
        const vars = new Map();
        let input = "";
        stream.write("fixture$ ");
        stream.on("data", (bytes) => {
          const text = bytes.toString();
          stream.write(text.replace(/\r/g, "\r\n"));
          const lines = (input + text).split(/\r\n|\r|\n/);
          input = lines.pop();
          for (const line of lines) {
            if (line === "exit") return stream.end();
            const set = /^export (\w+)=(\w+)$/.exec(line);
            const get = /^echo \$(\w+)$/.exec(line);
            if (set) vars.set(set[1], set[2]);
            if (get) stream.write(`VALUE=${vars.get(get[1]) || ""}\r\n`);
            if (line === "whoami") stream.write(`USER=${username}\r\n`);
            stream.write("fixture$ ");
          }
        });
      });
    }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: String(server.address().port), passwords, privateKey, attempts, files,
    failNextWrite() { failWrite = true; },
    get shells() { return shells; },
    async close() {
      for (const client of clients) client.end();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
