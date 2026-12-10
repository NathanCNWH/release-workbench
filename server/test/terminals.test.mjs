import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { createApp } from "../index.mjs";
import { seed, temporary, until } from "./helpers.mjs";
import { terminalFixture } from "./terminal-fixture.mjs";

test("terminal grants, configured SSH authentication, readiness, sharing and revocation", async () => {
  const temp = await temporary();
  const ssh = await terminalFixture();
  const windows = new Map();
  let copied;
  const app = await createApp({
    directory: temp.path, port: 0, serveFiles: false,
    async writeClipboard(value) { copied = value; },
    createTerminalWindow(id) {
      const window = {
        output: "",
        async start(signal) { this.signal = signal; },
        message(text) { this.output += text + "\n"; },
        connect(channel) {
          this.channel = channel;
          channel.on("data", (bytes) => { this.output += bytes.toString(); });
        },
        async show() {},
        async read() { return this.output; },
      };
      windows.set(id, window);
      return window;
    },
  });
  const base = `http://127.0.0.1:${app.port}`;
  const token = (await readFile(join(temp.path, ".api-token"), "utf8")).trim();
  const env = { SSH_NAME: process.env.SSH_NAME, SSH_PWD: process.env.SSH_PWD };
  async function request(path, input, { ui = false, method = "POST", status = 200 } = {}) {
    const response = await fetch(base + "/api" + path, {
      method,
      headers: ui
        ? { Origin: base, "X-Workbench-Client": "local", "Sec-Fetch-Site": "same-origin" }
        : { Authorization: "Bearer " + token },
      body: JSON.stringify(input),
    });
    const result = await response.json();
    assert.equal(response.status, status, result.error);
    return result;
  }
  const scope = { projectId: "p1", environmentId: "e1", serverId: "host1" };
  const open = (serverId, status = 200) =>
    request("/terminals/open", { ...scope, serverId }, { status });
  const saveHosts = (servers, options) => {
    const { revision, data } = app.store.get("environments");
    return request("/state/environments", { revision, data: [{ ...data[0], servers }] },
      { method: "PUT", ui: true, ...options });
  };
  const send = (sessionId, text) => request("/terminals/send", { sessionId, text });
  const fill = (sessionId, status = 200) => request("/terminals/fill-password", { sessionId }, { status });
  const read = (sessionId, status = 200) => request("/terminals/read", { sessionId }, { status });
  try {
    seed(app.store, "http://127.0.0.1:1");
    process.env.SSH_NAME = "environment";
    process.env.SSH_PWD = ssh.passwords.environment;
    const host = { id: "host1", name: "SSH fixture", host: "127.0.0.1", port: ssh.port,
      authentication: "password", username: "fixture" };
    await saveHosts([host]);
    await open("host1", 403);
    const enabled = { ...host, tmuxEnabled: true };
    await saveHosts([enabled], { ui: false, status: 403 });
    await request("/records/update", { projectId: "p1", entity: "environment", recordId: "e1",
      revision: app.store.get("environments").revision, data: { servers: [enabled] } }, { status: 403 });
    const hosts = [enabled, { ...enabled, id: "env", authentication: "environment", username: "" },
      { ...enabled, id: "key", authentication: "key", username: "keyuser" },
      { ...enabled, id: "rejected", username: "noshell" }];
    await saveHosts(hosts);
    await open("host1", 400);
    app.store.setSecret("ssh:e1:host1", "incorrect-fixture-password");
    const wrong = await open("host1");
    assert.equal(wrong.status, "waiting_password");
    assert.deepEqual(ssh.attempts, []);
    await fill(wrong.sessionId, 502);
    assert.deepEqual(ssh.attempts, [["fixture", "password"]]);
    app.store.setSecret("ssh:e1:host1", ssh.passwords.fixture);
    app.store.setSecret("ssh:e1:key", ssh.privateKey);
    app.store.setSecret("ssh:e1:rejected", ssh.passwords.noshell);
    await fill((await open("rejected")).sessionId, 502);
    await request("/terminals/open", { ...scope, projectId: "other" }, { status: 404 });
    const [first, duplicate] = await Promise.all([open("host1"), open("host1")]);
    assert.deepEqual(first, duplicate);
    assert.equal(first.status, "waiting_password");
    const id = first.sessionId;
    assert.match((await read(id)).text, /等待工作台填入/);
    await request("/terminals/send", { sessionId: id, text: "whoami" }, { status: 409 });
    const [ready, replay] = await Promise.all([fill(id), fill(id)]);
    assert.deepEqual(ready, replay);
    assert.equal(ready.status, "ready");
    assert.equal(ssh.shells, 1);
    assert.equal(ssh.attempts.filter(([username]) => username === "fixture").length, 2);
    assert.equal((await read(id)).text.includes(ssh.passwords.fixture), false);
    await send(id, "export PROBE=agent");
    windows.get(id).channel.write("echo $PROBE\r");
    await until(async () => (await read(id)).text.includes("VALUE=agent"));
    windows.get(id).channel.write("export PROBE=human\r");
    await send(id, "echo $PROBE");
    await until(async () => (await read(id)).text.includes("VALUE=human"));
    for (const [hostId, username] of [["env", "environment"], ["key", "keyuser"]]) {
      const { sessionId, status } = await open(hostId);
      if (status === "waiting_password") await fill(sessionId);
      await send(sessionId, "whoami");
      await until(async () => (await read(sessionId)).text.includes(`USER=${username}`));
      assert.notEqual(id, sessionId);
    }
    const attemptCount = ssh.attempts.length;
    const filePath = join(temp.path, "fixture 二进制.bin");
    const bytes = Buffer.from([0, 1, 255, 64, 9, 123, 35, 10]);
    await writeFile(filePath, bytes);
    const upload = { sessionId: id, localPath: filePath, remotePath: "/fixture.bin" };
    const completed = await request("/terminals/upload", upload);
    assert.equal(completed.status, "complete");
    assert.equal(completed.bytes, bytes.length);
    assert.deepEqual(ssh.files.get(upload.remotePath), bytes);
    assert.equal(ssh.attempts.length, attemptCount);
    await request("/terminals/upload", upload, { status: 409 });
    ssh.failNextWrite();
    await request("/terminals/upload", { ...upload, remotePath: "/failed.bin" }, { status: 502 });
    assert.deepEqual([...ssh.files.keys()], ["/fixture.bin"]);
    const copyPath = "/environments/e1/copy-ssh-password";
    await request(copyPath, { serverId: "host1" }, { status: 403 });
    assert.equal(copied, undefined);
    await request(copyPath, { serverId: "key" }, { ui: true, status: 409 });
    assert.deepEqual(await request(copyPath, { serverId: "host1" }, { ui: true }), { ok: true });
    assert.equal(copied, ssh.passwords.fixture);
    await send(id, "exit");
    await until(() => windows.get(id).signal.aborted);
    await read(id, 410);
    const reopened = await open("host1");
    assert.notEqual(id, reopened.sessionId);
    await saveHosts([{ ...enabled, tmuxEnabled: false }, ...hosts.slice(1)]);
    await fill(reopened.sessionId, 410);
    await read(reopened.sessionId, 410);
    await open("host1", 403);
    await saveHosts(hosts);
    const moved = await open("host1");
    await saveHosts([{ ...enabled, port: "1" }, ...hosts.slice(1)], { ui: false });
    await read(moved.sessionId, 410);
    await open("host1", 403);
  } finally {
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await app.stop();
    await ssh.close();
    await temp.clean();
  }
});
