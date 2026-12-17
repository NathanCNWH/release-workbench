import test from "node:test";
import assert from "node:assert/strict";
import { Store } from "../store.mjs";
import { editVersion } from "../versions.mjs";
import { temporary, seed, save } from "./helpers.mjs";

async function fixture(t) {
  const temp = await temporary();
  const store = new Store(temp.path);
  t.after(async () => {
    store.close();
    await temp.clean();
  });
  seed(store, "http://127.0.0.1:1");
  const project = store.get("projects").data[0];
  save(store, "projects", [
    project,
    ...["p2", "p3"].map((id) => ({ ...project, id, key: id, services: [] })),
  ]);
  const versions = () => store.get("releases").data;
  const [legacy] = versions();
  function add(number, values = {}) {
    const release = {
      ...legacy, id: `v${number}`, projectId: `p${number}`, branchName: undefined, ...values,
    };
    return save(store, "releases", [release, ...versions()]).data[0];
  }
  function edit(number, values) {
    return editVersion(store, {
      versionId: `v${number}`,
      projectId: `p${number}`,
      revision: store.get("releases").revision,
      title: legacy.title,
      ...values,
    });
  }
  const branches = () => Object.fromEntries(versions().map((v) => [v.id, v.branchName]));
  return { store, versions, legacy, add, edit, branches };
}

test("a new project inherits only shared branches, regardless of record order", async (t) => {
  const { store, versions, legacy, add, branches } = await fixture(t);
  assert.equal(legacy.branchMode, undefined);
  assert.throws(() => add(2, { branchName: "release/own" }), /统一分支/);
  assert.throws(() => add(2, { branchMode: "project" }), /项目分支名/);
  assert.throws(() => add(2, { branchMode: "project", branchName: "bad..ref" }), /Git 分支名/);
  assert.throws(() => add(2, { name: "other", branchName: "not-generated" }), /feature\/zy/);
  add(2, { branchMode: "project", branchName: "release/own" });
  assert.equal(add(3).branchName, legacy.branchName);
  const update = (change) =>
    save(store, "releases", versions().map((v) => v.id === "v2" ? { ...v, ...change } : v));
  assert.throws(() => update({ branchName: "bypass" }), /编辑版本/);
  assert.throws(() => update({ branchMode: "shared", branchName: legacy.branchName }), /编辑版本/);
  update({ title: "仅修改描述", status: "就绪" });
  assert.deepEqual(branches(), { v1: legacy.branchName, v2: "release/own", v3: legacy.branchName });
});

test("independence survives a matching name and confirmed renames, and rejoining never renames peers", async (t) => {
  const { legacy, versions, add, edit, branches } = await fixture(t);
  add(2);
  add(3);
  edit(2, { branchMode: "project", branchName: legacy.branchName });
  const before = versions();
  assert.throws(() => edit(1, { branchName: "release/one" }), /请确认/);
  assert.throws(() => edit(1, { branchName: "release/one", revision: 0 }), /重新打开/);
  assert.deepEqual(versions(), before);
  edit(1, { branchName: "release/one", confirmed: true });
  assert.deepEqual(branches(), { v1: "release/one", v2: legacy.branchName, v3: "release/one" });
  edit(2, { branchName: "release/two" });
  edit(2, { title: "说明" });
  assert.equal(branches().v2, "release/two");
  assert.throws(() =>
    edit(2, { branchMode: "shared", branchName: "release/two", confirmed: true }), /沿用/);
  edit(2, { branchMode: "shared" });
  assert.equal(branches().v2, "release/one");
  edit(3, { branchName: "release/three", confirmed: true });
  assert.ok(versions().every((v) => v.branchName === "release/three"));
});

test("independent branches never establish a shared default or prevent a project from leaving", async (t) => {
  const { legacy, add, edit, branches } = await fixture(t);
  edit(1, { branchMode: "project", branchName: "release/only" });
  assert.throws(() => add(2), /首次登记/);
  add(2, { branchName: legacy.branchName });
  edit(2, { branchName: "release/default" });
  assert.deepEqual(branches(), { v1: "release/only", v2: "release/default" });
  edit(2, { branchMode: "project", branchName: "release/other" });
  assert.throws(() => edit(1, { branchMode: "shared" }), /填写统一分支名/);
  edit(1, { branchMode: "shared", branchName: "release/new" });
  assert.equal(add(3).branchName, "release/new");
});

test("published versions stay read-only during cross-project edits", async (t) => {
  const { legacy, add, edit, branches } = await fixture(t);
  add(2, { status: "已发布" });
  assert.throws(() => edit(2, { branchMode: "project", branchName: "release/own" }), /只读/);
  assert.throws(() => edit(1, { branchName: "release/changed", confirmed: true }), /已发布/);
  edit(1, { branchMode: "project", branchName: "release/own" });
  assert.deepEqual(branches(), { v1: "release/own", v2: legacy.branchName });
  edit(1, { branchMode: "shared" });
  assert.equal(branches().v1, legacy.branchName);
});
