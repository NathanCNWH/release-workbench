import { createHash } from "node:crypto";
import { posix } from "node:path";
import { z } from "zod";
import { AppError } from "./store.mjs";
import {
  branchMode, gitBranchName, parse, repositoryBranches, validateRepositoryBranches,
} from "./validation.mjs";

const normalize = (text) => text.replace(/\r\n/g, "\n").trim();
const hash = (text) => createHash("sha256").update(text).digest("hex");
const versionEdit = z.object({
  projectId: z.string(),
  versionId: z.string(),
  revision: z.number().int().nonnegative(),
  title: z.string().trim().min(1).max(160),
  branchName: gitBranchName.optional(),
  branchMode: branchMode.optional(),
  repositoryBranches: repositoryBranches.nullable().optional(),
  confirmed: z.boolean().optional(),
});

export function editVersion(store, input) {
  const edit = parse(versionEdit, input);
  const { data, revision } = store.get("releases");
  if (revision !== edit.revision)
    throw new AppError(
      "版本资料已在其他窗口更新，请重新打开编辑后再保存。",
      409,
    );
  const target = data.find(
    (item) => item.id === edit.versionId && item.projectId === edit.projectId,
  );
  if (!target || target.hidden)
    throw new AppError("当前项目的版本不存在。", 404);
  if (target.status === "已发布")
    throw new AppError("已发布版本资料只读，请先调整版本状态。");

  const mode = edit.branchMode ?? target.branchMode ?? "shared";
  const shared = data.filter(
    (item) => item.name === target.name && item.branchMode !== "project",
  );
  const registered = shared.find((item) => item.branchName)?.branchName;
  const wasIndependent = target.branchMode === "project";
  let branchName = edit.branchName;
  let sync = false;
  if (mode === "project") {
    if (wasIndependent) branchName ??= target.branchName;
    if (!branchName) throw new AppError("请填写本项目的分支名。");
  } else {
    branchName ??= registered;
    if (wasIndependent && !branchName) throw new AppError("请填写统一分支名。");
    if (wasIndependent && registered && branchName !== registered)
      throw new AppError("切回统一分支时请沿用已登记的分支名。");
    const others = shared.filter((item) => item.id !== target.id);
    sync = !!branchName && branchName !== registered && others.length > 0;
    if (sync && others.some((item) => item.status === "已发布"))
      throw new AppError("统一分支关联了已发布版本，无法同步改名。可选择「本项目单独设置」。");
    if (sync && edit.confirmed !== true)
      throw new AppError("请确认同步其他项目的统一分支名。");
  }

  const next = { ...target, title: edit.title, branchMode: mode, branchName };
  if (edit.repositoryBranches === null) delete next.repositoryBranches;
  else if (edit.repositoryBranches !== undefined) next.repositoryBranches = edit.repositoryBranches;
  if (next.repositoryBranches) {
    const project = store.get("projects").data.find((item) => item.id === target.projectId);
    validateRepositoryBranches(project.services, next, target);
  }
  const updated = data.map((item) => {
    if (item.id === target.id) return next;
    if (sync && item.name === target.name && item.branchMode !== "project")
      return { ...item, branchName };
    return item;
  });
  const saved = store.save("releases", updated, edit.revision);
  return { versionId: target.id, revision: saved.revision };
}

export function mergeVersions(store, input) {
  if (
    !input ||
    !store.get("projects").data.some((p) => p.id === input.projectId)
  )
    throw new AppError("项目不存在");
  const ids = input.versionIds ?? (input.versionId ? [input.versionId] : []);
  if (
    !Array.isArray(ids) ||
    ids.length > 100 ||
    ids.some((id) => typeof id !== "string") ||
    new Set(ids).size !== ids.length
  )
    throw new AppError("请选择不重复的版本，最多 100 个");
  if (
    input.versionId &&
    input.versionIds &&
    (ids.length !== 1 || ids[0] !== input.versionId)
  )
    throw new AppError("单版本与多版本关联参数不一致");
  const versions = ids.map((id) => {
    const version = store
      .get("releases")
      .data.find((r) => r.id === id && r.projectId === input.projectId);
    if (!version) throw new AppError("关联版本不属于当前项目或已删除");
    return version;
  });
  const resolutions = input.resolutions ?? {};
  if (
    !resolutions ||
    typeof resolutions !== "object" ||
    Array.isArray(resolutions) ||
    Object.entries(resolutions).some(
      ([k, v]) => k.length > 100 || typeof v !== "string",
    )
  )
    throw new AppError("合并冲突选择格式无效");
  const environment = input.environmentId
    ? store
        .get("environments")
        .data.find(
          (e) =>
            e.id === input.environmentId && e.projectId === input.projectId,
        )
    : undefined;
  if (input.environmentId && !environment)
    throw new AppError("目标环境不属于当前项目");
  const conflicts = [],
    scripts = [],
    configs = [],
    validKeys = new Set();
  for (const kind of ["sql", "config"]) {
    const groups = new Map();
    for (const version of versions) {
      const items =
        kind === "sql"
          ? [...version.scripts].sort((a, b) => a.order - b.order)
          : version.configs;
      for (const item of items) {
        const resolvedPath =
          kind === "config"
            ? posix.normalize(
                (item.path || item.name)
                  .replaceAll(
                    "${CONFIG_PATH}",
                    environment?.configPath || "${CONFIG_PATH}",
                  )
                  .replaceAll(
                    "${DEPLOY_PATH}",
                    environment?.deployPath || "${DEPLOY_PATH}",
                  ),
              )
            : "";
        const label =
          kind === "sql" ? `${item.database} / ${item.name}` : resolvedPath;
        const identity =
          kind === "sql"
            ? JSON.stringify([item.database, item.name])
            : resolvedPath;
        const key = `${kind}-${hash(identity)}`;
        const group = groups.get(key) || { key, kind, label, choices: [] };
        const content = kind === "sql" ? normalize(item.sql) : item.content;
        const origin = {
          versionId: version.id,
          versionName: version.name,
          resourceId: item.id,
        };
        const identical = group.choices.find(
          (choice) => choice.normalized === content,
        );
        if (identical) identical.origins.push(origin);
        else
          group.choices.push({
            id: `${version.id}:${item.id}`,
            item: { ...item, ...(kind === "config" ? { resolvedPath } : {}) },
            normalized: content,
            origins: [origin],
          });
        groups.set(key, group);
      }
    }
    const sqlContents = new Map();
    for (const group of groups.values()) {
      let chosen = group.choices[0];
      if (group.choices.length > 1) {
        validKeys.add(group.key);
        const selectedId = resolutions[group.key] || "";
        chosen = group.choices.find((choice) => choice.id === selectedId);
        if (selectedId && !chosen)
          throw new AppError("冲突选项已变化，请重新选择");
        conflicts.push({
          ...group,
          selectedId,
          choices: group.choices.map(({ normalized, ...choice }) => choice),
        });
      }
      if (!chosen) continue;
      const value = { ...chosen.item, origins: chosen.origins };
      if (kind === "sql") {
        const identity = JSON.stringify([
          value.database,
          chosen.normalized || `${group.key}:${chosen.id}`,
        ]);
        const prior = sqlContents.get(identity);
        if (prior) prior.origins.push(...value.origins);
        else {
          sqlContents.set(identity, value);
          scripts.push(value);
        }
      } else configs.push(value);
    }
  }
  if (Object.keys(resolutions).some((key) => !validKeys.has(key)))
    throw new AppError("版本或配置已变化，原冲突选择已失效，请重新合并");
  return {
    versions,
    serviceScopes: versions.map((version) => ({
      versionId: version.id,
      serviceIds: version.serviceIds || [],
      services: store
        .get("projects")
        .data.find((p) => p.id === input.projectId)
        .services.filter((service) =>
          (version.serviceIds || []).includes(service.id),
        ),
    })),
    scripts: scripts.map((script, index) => ({ ...script, order: index + 1 })),
    configs,
    conflicts,
    resolutions,
    unresolved: conflicts.filter((conflict) => !conflict.selectedId).length,
  };
}
