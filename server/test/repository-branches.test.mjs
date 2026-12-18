import assert from "node:assert/strict";
import test from "node:test";
import { versionRepositories } from "../../shared/repositories.ts";
import { Deployments } from "../deployments.mjs";
import { checkVersionBranches } from "../git-branches.mjs";
import { MergeRequests } from "../merge-requests.mjs";
import { recordOperation } from "../records.mjs";
import { Store } from "../store.mjs";
import { editVersion } from "../versions.mjs";
import { save, seed, temporary } from "./helpers.mjs";

const scope = { projectId: "p1", versionId: "v1" };
const web = { repository: "https://git.example.com/team/web.git", branchName: "test_agent" };
const alias = "git@git.example.com:books/ui.git";

async function fixture(t) {
  const temp = await temporary();
  const store = new Store(temp.path);
  t.after(async () => {
    store.close();
    await temp.clean();
  });
  seed(store, "http://127.0.0.1:1");
  const [project] = store.get("projects").data;
  const services = [
    { ...project.services[0], repository: "https://git.example.com/team/api.git" },
    { ...project.services[1], repository: web.repository },
    { ...project.services[1], id: "s3", name: "admin", repository: alias },
    { ...project.services[1], id: "s4", name: "reader", repository: "https://git.example.com/books/ui.git" },
  ];
  save(store, "projects", [{ ...project, services }]);
  const current = () => store.get("releases").data.find((item) => item.id === "v1");
  const revision = () => store.get("releases").revision;
  const update = (data) => recordOperation(store, "update", {
    entity: "version", projectId: "p1", recordId: "v1", revision: revision(), data,
  }).record;
  const edit = (data) => editVersion(store, {
    ...scope, title: current().title, revision: revision(), ...data,
  });
  const rows = () => versionRepositories(services, current());
  update({ serviceIds: ["s1", "s2"] });
  return { store, project, services, current, rows, edit, update };
}

test("legacy versions inherit a single default; edits preserve overrides across shared renames", async (t) => {
  const { store, project, services, current, rows, edit } = await fixture(t);
  const version = current();
  assert.deepEqual(rows().map((row) => row.branchName), [version.branchName, version.branchName]);
  save(store, "projects", [{ ...project, services }, { ...project, services, id: "p2", key: "other" }]);
  save(store, "releases", [version, {
    ...version, projectId: "p2", id: "v2", repositoryBranches: [web],
  }]);
  edit({ repositoryBranches: [{ ...web, branchName: version.branchName }] });
  assert.throws(() => edit({ branchName: "test" }), /请确认同步/);
  edit({ branchName: "test", confirmed: true });
  assert.deepEqual(rows().map((row) => row.branchName), ["test", version.branchName]);
  const other = store.get("releases").data.find((v) => v.id === "v2");
  assert.deepEqual(versionRepositories(services, other).map((r) => r.branchName), ["test", "test_agent"]);
  edit({ repositoryBranches: null });
  assert.equal(current().repositoryBranches, undefined);
  assert.deepEqual(rows().map((row) => row.branchName), ["test", "test"]);
});

test("service scope retains active repository settings and drops the last removed reference", async (t) => {
  const { current, update, rows, edit } = await fixture(t);
  const custom = { repository: alias, branchName: "release/reader" };
  update({ serviceIds: ["s1", "s3", "s4"], repositoryBranches: [custom] });
  assert.deepEqual(rows().map((r) => r.services), [["api"], ["admin", "reader"]]);
  update({ serviceIds: ["s1", "s2", "s4"] });
  assert.deepEqual(rows().map((r) => r.branchName), [current().branchName, current().branchName, "release/reader"]);
  update({ serviceIds: ["s1", "s2"] });
  assert.deepEqual(current().repositoryBranches, []);
  update({ serviceIds: ["s3"] });
  assert.equal(rows()[0].branchName, current().branchName);
  assert.throws(() => edit({ repositoryBranches: [web] }), /未选中/);
  assert.throws(() => update({ repositoryBranches: [custom, custom] }), /同一个仓库/);
  assert.throws(() => update({ repositoryBranches: [{ ...custom, branchName: "bad..ref" }] }), /Git 分支名/);
  update({ status: "已发布" });
  assert.throws(() => update({ repositoryBranches: [custom] }), /已发布/);
  assert.throws(() => edit({ repositoryBranches: null }), /只读/);
});

test("replacing a service repository does not transfer its branch or block unrelated edits", async (t) => {
  const { store, services, project, update } = await fixture(t);
  update({ repositoryBranches: [web] });
  const changed = services.map((service) => service.id === "s2"
    ? { ...service, repository: "https://git.example.com/team/new.git" }
    : service);
  save(store, "projects", [{ ...project, services: changed }]);
  const version = update({ title: "new description" });
  assert.equal(versionRepositories(changed, version)[1].branchName, version.branchName);
  assert.throws(() => update({ repositoryBranches: [{ ...web, branchName: "wrong" }] }), /未选中/);
});

test("branch checks use each source and its own Beijing date, once per repository", async (t) => {
  const { store, current } = await fixture(t);
  const version = {
    ...current(), serviceIds: ["s1", "s2", "s3", "s4"],
    repositoryBranches: [web, { repository: alias, branchName: "release/20261101" }],
  };
  const checked = await checkVersionBranches(store, version, new AbortController().signal,
    (row, branchName, cutoff) => ({ ...row, branchName, cutoff }));
  assert.deepEqual(checked.results.map((row) => [row.branchName, row.cutoff]), [
    [version.branchName, Date.parse("2026-10-20T00:00:00+08:00") / 1000],
    ["test_agent", null],
    ["release/20261101", Date.parse("2026-11-01T00:00:00+08:00") / 1000],
  ]);
});

test("MR preview, submission, reuse and stale checks use the selected repository's source", async (t) => {
  const { store, edit } = await fixture(t);
  edit({ branchName: "test", repositoryBranches: [web] });
  const writes = [], lookups = [];
  const member = { id: 42, username: "reviewer" };
  const merge = new MergeRequests(store, async (target) => {
    const id = target.repository === web.repository ? 2 : 1;
    const projectPath = "/projects/" + id;
    const mrPath = projectPath + "/merge_requests";
    const requests = () => writes.filter((row) => row.source_project_id === id);
    return {
      project: { id }, projectPath, mrPath,
      client: {
        list: async (path) => path === mrPath ? requests() : [member],
        async get(path) {
          if (path.startsWith(mrPath)) return requests()[0];
          const name = decodeURIComponent(path.split("/").at(-1));
          lookups.push([id, name]);
          return { name };
        },
        async post(path, body) {
          assert.equal(path, mrPath);
          const mr = {
            ...body, iid: id, assignee: member, state: "opened", source_project_id: id, target_project_id: id,
          };
          writes.push(mr);
          return mr;
        },
      },
    };
  });
  const preview = await merge.preview(scope);
  assert.deepEqual(preview.rows.map((row) => row.sourceBranch), ["test", "test_agent"]);
  assert.deepEqual(lookups, [[1, "test"], [2, "test_agent"]]);
  const selections = preview.rows.map((row) => ({
    repositoryKey: row.repositoryKey, sourceBranch: row.sourceBranch, targetBranch: "master",
    assigneeId: member.id, remember: false, apiAddress: row.defaultApiAddress, gitLabProjectId: row.gitLabProjectId,
  }));
  const input = { ...scope, confirmed: true, selections };
  await assert.rejects(() => merge.submit({
    ...input, selections: [selections[0], { ...selections[1], targetBranch: "test_agent" }],
  }), /源分支和目标分支必须不同/);
  edit({ repositoryBranches: null });
  await assert.rejects(() => merge.submit(input), /重新预览/);
  assert.equal(writes.length, 0);
  edit({ repositoryBranches: [web] });
  assert.deepEqual((await merge.submit(input)).results.map((r) => r.status), ["created", "created"]);
  assert.deepEqual(writes.map((mr) => mr.source_branch), ["test", "test_agent"]);
  assert.deepEqual((await merge.submit(input)).results.map((r) => r.status), ["reused", "reused"]);
  assert.equal(writes.length, 2);
});

test("version overrides persist in snapshots without changing Jenkins selections", async (t) => {
  const { store, edit } = await fixture(t);
  edit({ repositoryBranches: [web] });
  const plan = new Deployments(store).preview({
    projectId: "p1", environmentId: "e1", versionIds: ["v1"],
    selections: [{ serviceId: "s1", branch: "test" }, { serviceId: "s2" }],
  });
  assert.deepEqual(plan.services.map((s) => s.branch), ["test", ""]);
  assert.deepEqual(plan.versionSnapshot.versions[0].repositoryBranches, [web]);
  assert.equal(store.list("deployments").length, 0);
});
