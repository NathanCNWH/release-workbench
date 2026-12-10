import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createApp } from "../index.mjs";
import { save, seed, temporary } from "./helpers.mjs";

test("MCP copies only the selected host password and authorizes matching OpenSSH use once", async () => {
  const temp = await temporary();
  let clipboard;
  const app = await createApp({
    directory: temp.path, port: 0, serveFiles: false,
    async writeClipboard(value) { clipboard = value; },
    async prepareSsh(_directory, { host, port, username }) {
      return { command: "test-ssh.exe", args: ["-p", String(port), "-l", username, host], helper: "test-askpass.exe" };
    },
  });
  const mcp = new Client({ name: "clipboard-test", version: "1" });
  const password = "fixture ssh 密码";
  const scope = { projectId: "p1", environmentId: "e1", serverId: "host1" };
  const base = `http://127.0.0.1:${app.port}`;
  const call = (ids = scope) => mcp.callTool({ name: "copy_host_password", arguments: ids });
  const copy = async () => {
    const result = await call();
    const content = result.content[0].text;
    assert.equal(result.isError, undefined, content);
    assert.equal(content.includes(password), false);
    return JSON.parse(content);
  };
  async function authorize(launch, { args = launch.ssh.args, value = clipboard, origin } = {}) {
    const local = launch.ssh.env;
    const ticket = local.RW_SSH_ASKPASS_TICKET;
    const proof = createHmac("sha256", ticket).update(args.join("\0") + "\0\0" + value).digest("hex");
    return fetch(local.RW_SSH_ASKPASS_URL, {
      method: "POST",
      headers: { Authorization: "Bearer " + ticket, ...(origin && { Origin: origin }) },
      body: JSON.stringify({ proof }),
    });
  }
  try {
    seed(app.store, "http://127.0.0.1:1");
    const auth = (await readFile(join(temp.path, ".api-token"), "utf8")).trim();
    await mcp.connect(new StdioClientTransport({
      command: process.execPath,
      args: [fileURLToPath(new URL("../mcp.mjs", import.meta.url))],
      env: { ...process.env, RW_BASE_URL: base, RW_API_TOKEN: auth },
      stderr: "pipe",
    }));
    assert.equal((await call()).isError, true);
    assert.equal(clipboard, undefined);
    app.store.setSecret("ssh:e1:host1", password);
    assert.equal((await call({ ...scope, projectId: "wrong-project" })).isError, true);
    assert.equal(clipboard, undefined);
    const launch = await copy();
    assert.equal(clipboard, password);
    assert.equal(launch.ok, true);
    assert.equal(launch.ssh.env.SSH_ASKPASS_REQUIRE, "force");
    assert.deepEqual(launch.ssh.args, ["-p", "22", "-l", "tester", "192.0.2.10"]);
    assert.equal((await authorize(launch, { value: "unrelated clipboard contents" })).status, 409);
    assert.equal((await authorize(launch, { args: ["-p", "2022", "-l", "tester", "192.0.2.10"] })).status, 409);
    assert.equal((await authorize(launch, { origin: base })).status, 403);
    const granted = await authorize(launch);
    assert.equal(granted.status, 200);
    assert.deepEqual(await granted.json(), { ok: true });
    assert.equal((await authorize(launch)).status, 403);
    const former = await copy();
    const latest = await copy();
    assert.equal((await authorize(former)).status, 403);
    app.store.setSecret("ssh:e1:host1", "updated fixture password");
    assert.equal((await authorize(latest)).status, 409);
    const env = app.store.get("environments").data[0];
    save(app.store, "environments", [{ ...env, servers: [{ ...env.servers[0], authentication: "key" }] }]);
    assert.equal((await call()).isError, true);
  } finally {
    await mcp.close();
    await app.stop();
    await temp.clean();
  }
});
