import { z } from "zod";
import { sameSshTarget } from "./connections.mjs";
import { AppError } from "./store.mjs";
import { repositoryKey } from "../shared/repositories.ts";
const text = z.string().max(2000),
  required = z.string().trim().min(1).max(160),
  id = z
    .string()
    .min(1)
    .max(200)
    .regex(/^[A-Za-z0-9_-]+$/);
const port = z
  .string()
  .refine(
    (v) => /^\d+$/.test(v) && +v > 0 && +v <= 65535,
    "端口必须在 1–65535 之间",
  );
const service = z.object({
  id,
  name: required,
  kind: z.enum(["后端服务", "前端应用"]),
  repository: z.string().trim().min(1).max(2000),
  defaultBranch: required,
});
const script = z.object({
  id,
  name: required,
  database: text,
  order: z.number().int().positive(),
  kind: z.enum(["新增", "修改", "沿用"]),
  description: text,
  sql: z.string().max(1000000),
  previousSql: z.string().max(1000000),
});
const config = z.object({
  id,
  name: required,
  path: text,
  format: required,
  content: z.string().max(1000000),
  previousContent: z.string().max(1000000),
});
const binding = z.object({
  serviceId: id,
  serverIds: z.array(id).max(100).default([]),
  job: z.string().trim().max(2000),
  parameters: z.string().max(10000),
  supportsBranch: z.boolean(),
  branchParameter: text,
  branches: z.array(required).max(2000),
  defaultBranch: text,
});
export const branchMode = z.enum(["shared", "project"]);
export const gitBranchName = required.refine(
  (branch) =>
    branch !== "HEAD" &&
    !branch.startsWith("-") &&
    !/[\u0000-\u0020\u007f~^:?*\[\\]/u.test(branch) &&
    !branch.includes("..") &&
    !branch.includes("@{") &&
    !branch.endsWith(".") &&
    branch.split("/").every(
      (part) => part && !part.startsWith(".") && !part.endsWith(".lock"),
    ),
  "请输入合法的 Git 分支名。",
);

export const repositoryBranches = z.array(z.object({
  repository: z.string().trim().min(1).max(2000),
  branchName: gitBranchName,
}).strict()).max(300);

export function validateRepositoryBranches(services, version, previous) {
  const entries = version.repositoryBranches;
  if (!entries) return;
  if (!version.branchName) throw new AppError("请先填写统一分支。");
  unique(entries, (item) => repositoryKey(item.repository), "同一个仓库只能登记一个分支。");
  const selected = new Set(version.serviceIds);
  const addresses = new Set(services.filter((s) => selected.has(s.id)).map((s) => s.repository));
  const active = new Set([...addresses].map(repositoryKey));
  const prior = new Map(previous?.repositoryBranches?.map((row) => [row.repository, row.branchName]));
  const reduced = previous?.serviceIds?.some((id) => !selected.has(id));
  version.repositoryBranches = entries.filter((item) => {
    if (addresses.has(item.repository)) return true;
    // Retain an existing alias while another service still uses this repository.
    if (prior.has(item.repository) && active.has(repositoryKey(item.repository))) return true;
    // A changed service URL must not block unrelated versions or transfer its branch
    // to a different repository. Dropping the service also drops its old setting.
    if (prior.get(item.repository) === item.branchName) return !reduced;
    throw new AppError("分支设置包含未选中的仓库，请核对涉及服务。");
  });
}

function calendarDate(day) {
  const value = `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6)}`;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) &&
    date.toISOString().slice(0, 10) === value
    ? value
    : null;
}

function defaultBranchDate(branch) {
  const match = /^feature\/zy_(\d{8})_.+$/u.exec(branch);
  return match ? calendarDate(match[1]) : null;
}

export function releaseBranchDate(branch) {
  const generatedDate = defaultBranchDate(branch);
  if (generatedDate) return generatedDate;
  const dates = new Set();
  for (const [day] of branch.matchAll(/(?<!\d)\d{8}(?!\d)/g)) {
    const date = calendarDate(day);
    if (date) dates.add(date);
  }
  return dates.size === 1 ? dates.values().next().value : null;
}
const versionResourceKey = (version) =>
  JSON.stringify(
    {
      ...version,
      hidden: undefined,
      serviceIds: version.serviceIds || [],
      status: "",
    },
    (_key, value) =>
      value && typeof value === "object" && !Array.isArray(value)
        ? Object.fromEntries(
            Object.entries(value).sort(([a], [b]) => a.localeCompare(b)),
          )
        : value,
  );
const schemas = {
  projectNotes: z
    .array(
      z.object({
        id,
        projectId: id,
        title: required,
        content: z.string().max(1000000),
        createdAt: z.string().datetime().optional(),
        updatedAt: z.string().datetime().optional(),
      }),
    )
    .max(5000),
  projects: z
    .array(
      z.object({
        id,
        name: required,
        key: required.regex(/^[a-zA-Z0-9_-]+$/),
        description: text,
        color: text,
        updated: text,
        services: z.array(service).max(300),
      }),
    )
    .max(300),
  releases: z
    .array(
      z.object({
        id,
        projectId: id,
        name: required,
        title: required,
        branchName: gitBranchName.optional(),
        branchMode: branchMode.optional(),
        repositoryBranches: repositoryBranches.optional(),
        status: z.enum(["草稿", "就绪", "测试中", "已发布", "已归档"]),
        hidden: z.boolean().optional(),
        created: text,
        author: text,
        serviceIds: z.array(id).max(300).default([]),
        scripts: z.array(script).max(500),
        configs: z.array(config).max(500),
        components: z.array(z.any()).max(300).default([]),
      }),
    )
    .max(5000),
  environments: z
    .array(
      z.object({
        id,
        projectId: id,
        name: required,
        key: required.regex(/^[a-zA-Z0-9_-]+$/),
        type: required,
        servers: z
          .array(
            z
              .object({
                id,
                name: required,
                host: required,
                port,
                username: text.default(""),
                authentication: z.enum(["password", "environment", "key"]),
                tmuxEnabled: z.boolean().optional(),
              })
              .superRefine((server, ctx) => {
                if (
                  server.authentication !== "environment" &&
                  !server.username.trim()
                )
                  ctx.addIssue({
                    code: "custom",
                    path: ["username"],
                    message: "密码或私钥认证需要登录账号",
                  });
              }),
          )
          .max(100),
        bindings: z.array(binding).max(300),
        deployPath: text,
        backupPath: text,
        dbHost: text,
        dbPort: port,
        database: text,
        dbUser: text,
        configPath: text,
        checkedAt: text,
      }),
    )
    .max(500),
  jenkinsProfiles: z
    .array(
      z.object({
        id: z.enum(["frontend", "backend"]),
        name: required,
        url: z.string().trim().max(2000),
        username: z.string().trim().max(200),
        credentialConfigured: z.boolean().optional(),
      }),
    )
    .length(2),
};
export function parse(schema, value) {
  const r = schema.safeParse(value);
  if (!r.success)
    throw new AppError(
      r.error.issues
        .map((i) => `${i.path.join(".")}: ${i.message}`)
        .join("；")
        .slice(0, 800),
    );
  return r.data;
}
export function unique(items, key, message = "标识不能重复") {
  if (new Set(items.map(key)).size !== items.length)
    throw new AppError(message);
}
export function parameters(binding, branch) {
  const params = Object.create(null);
  for (const line of binding.parameters
    .split(/\r?\n/)
    .filter((v) => v.trim())) {
    const match = line.match(/^([A-Za-z_][A-Za-z0-9_.-]*)=(.*)$/);
    if (!match) throw new AppError("固定参数须每行填写 NAME=value");
    if (Object.hasOwn(params, match[1]))
      throw new AppError(`参数 ${match[1]} 重复`);
    params[match[1]] = match[2];
  }
  if (binding.supportsBranch) {
    if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(binding.branchParameter))
      throw new AppError("分支参数名无效");
    if (!binding.branches.includes(branch))
      throw new AppError("所选分支不在当前任务的可选范围内");
    if (Object.hasOwn(params, binding.branchParameter))
      throw new AppError("分支参数与固定参数重复，请保留一处");
    params[binding.branchParameter] = branch;
  } else if (branch) throw new AppError("此任务不支持选择分支");
  return params;
}
export function validJenkinsUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new AppError("Jenkins 地址无效");
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new AppError(
      "Jenkins 地址须为不含账号、参数或片段的 HTTP/HTTPS 地址",
    );
  return url.href.replace(/\/$/, "");
}
export function validateCollection(store, name, input, { allowTmuxSettings = true } = {}) {
  if (!schemas[name]) throw new AppError("未知资料类型", 404);
  const data = parse(schemas[name], input);
  unique(data, (i) => i.id);
  const projects = name === "projects" ? data : store.get("projects").data;
  if (name === "projects") {
    unique(data, (p) => p.key, "项目标识不能重复");
    for (const p of data) {
      unique(p.services, (s) => s.id);
      unique(p.services, (s) => s.name, "同一项目服务名称不能重复");
      for (const s of p.services)
        if (/^https?:\/\//i.test(s.repository)) {
          let url;
          try {
            url = new URL(s.repository);
          } catch {
            throw new AppError("Git HTTP 地址无效");
          }
          if (url.password || url.username)
            throw new AppError(
              "Git 地址不能包含密码或 Token，请使用 Git 客户端凭据管理",
            );
        }
    }
    const refs = [
      ...store.get("environments").data,
      ...store.get("releases").data,
      ...store.get("projectNotes").data,
      ...store.list("deployments"),
      ...store.list("backups").filter((backup) => backup.projectId),
    ];
    if (refs.some((r) => !data.some((p) => p.id === r.projectId)))
      throw new AppError("有历史资料引用的项目不能删除");
    for (const e of store.get("environments").data)
      if (
        e.bindings.some(
          (b) =>
            !projects
              .find((p) => p.id === e.projectId)
              .services.some((s) => s.id === b.serviceId),
        )
      )
        throw new AppError("已绑定任务的服务不能删除");
    const previousProjects = store.get("projects").data;
    for (const version of store.get("releases").data)
      if (
        (version.serviceIds || []).some(
          (serviceId) =>
            !projects
              .find((p) => p.id === version.projectId)
              ?.services.some((s) => s.id === serviceId),
        )
      )
        throw new AppError("存在版本引用的服务不能删除");
    for (const record of store.list("deployments"))
      if (
        record.services.some(
          (service) =>
            previousProjects
              .find((p) => p.id === record.projectId)
              ?.services.some((s) => s.id === service.serviceId) &&
            !projects
              .find((p) => p.id === record.projectId)
              ?.services.some((s) => s.id === service.serviceId),
        )
      )
        throw new AppError("存在发布历史引用的服务不能删除");
  }
  if (name === "projectNotes") {
    const before = store.get(name).data;
    const now = new Date().toISOString();
    for (const item of data) {
      if (!projects.some((p) => p.id === item.projectId))
        throw new AppError("所属项目不存在");
      const old = before.find((note) => note.id === item.id);
      if (old && old.projectId !== item.projectId)
        throw new AppError("笔记不能移动到其他项目");
      item.createdAt = old?.createdAt || now;
      item.updatedAt =
        old && old.title === item.title && old.content === item.content
          ? old.updatedAt
          : now;
    }
  }
  if (["releases", "environments"].includes(name)) {
    if (data.some((item) => !projects.some((p) => p.id === item.projectId)))
      throw new AppError("所属项目不存在");
    unique(
      data,
      (i) => `${i.projectId}:${name === "releases" ? i.name : i.key}`,
      "同一项目内名称或标识重复",
    );
    const before = store.get(name).data;
    for (const old of before.filter(
      (old) => !data.some((i) => i.id === old.id),
    )) {
      const referenced = store
        .list("deployments")
        .some((d) =>
          name === "releases"
            ? (d.versionIds || [d.versionId]).includes(old.id)
            : d.environmentId === old.id,
        );
      const backedUp =
        name === "environments" &&
        store.list("backups").some((b) => b.environmentId === old.id);
      if (
        referenced ||
        backedUp ||
        (name === "releases" && old.status !== "草稿")
      )
        throw new AppError(
          "存在历史引用或已固定的资料不能删除；版本可改为已归档",
        );
    }
    if (
      data.some((item) =>
        before.some(
          (old) => old.id === item.id && old.projectId !== item.projectId,
        ),
      )
    )
      throw new AppError("资料不能移动到其他项目");
  }
  if (name === "releases") {
    const savedVersions = store.get(name).data;
    const savedById = new Map(savedVersions.map((item) => [item.id, item]));
    const savedBranchesByName = new Map(
      savedVersions
        .filter((item) => item.branchMode !== "project" && item.branchName)
        .map((item) => [item.name, item.branchName]),
    );
    const branchesByName = new Map(savedBranchesByName);
    for (const item of data) {
      if (item.branchMode === "project" || !item.branchName) continue;
      const registeredBranch = branchesByName.get(item.name);
      if (registeredBranch && item.branchName !== registeredBranch)
        throw new AppError(
          `版本「${item.name}」的统一分支为「${registeredBranch}」。如需使用其他分支，请选择「本项目单独设置」。`,
        );
      branchesByName.set(item.name, item.branchName);
    }
    for (const item of data) {
      const old = savedById.get(item.id);
      if (old) {
        if (
          old.branchName !== item.branchName ||
          (old.branchMode ?? "shared") !== (item.branchMode ?? "shared")
        )
          throw new AppError(`请通过「编辑版本」修改版本「${item.name}」的分支设置。`);
      } else if (item.branchMode === "project") {
        if (!item.branchName)
          throw new AppError(`请填写版本「${item.name}」的项目分支名。`);
      } else {
        item.branchName ??= branchesByName.get(item.name);
        if (
          !item.branchName ||
          (!savedBranchesByName.has(item.name) && !defaultBranchDate(item.branchName))
        )
          throw new AppError(
            `首次登记版本「${item.name}」的统一分支时，须使用 feature/zy_yyyyMMdd_{功能} 分支名。`,
          );
      }
      item.components = []; // Actual service scope belongs exclusively to deployment snapshots.
      unique(item.serviceIds, (value) => value, "版本涉及服务不能重复");
      if (
        item.serviceIds.some(
          (serviceId) =>
            !projects
              .find((p) => p.id === item.projectId)
              .services.some((s) => s.id === serviceId),
        )
      )
        throw new AppError("版本涉及服务不属于当前项目或不存在");
      if (item.repositoryBranches)
        validateRepositoryBranches(
          projects.find((project) => project.id === item.projectId).services, item, old,
        );
      unique(item.scripts, (s) => s.id);
      unique(item.configs, (c) => c.id);
      if (
        old &&
        old.status === "已发布" &&
        versionResourceKey(old) !== versionResourceKey(item)
      )
        throw new AppError(
          "已发布版本不能修改资源。请先单独调整版本状态。",
        );
    }
  }
  if (name === "environments") {
    const previous = store.get("environments").data;
    for (const e of data) {
      const former = previous.find((item) => item.id === e.id);
      for (const host of e.servers) {
        const old = former?.servers.find((item) => item.id === host.id);
        const wasEnabled = old?.tmuxEnabled === true;
        if (!allowTmuxSettings && host.tmuxEnabled !== undefined && host.tmuxEnabled !== wasEnabled)
          throw new AppError("tmux 登录开关只能在工作台主机设置中修改", 403);
        if (!allowTmuxSettings || host.tmuxEnabled === undefined)
          host.tmuxEnabled = wasEnabled && sameSshTarget(old, host);
      }
      unique(e.servers, (s) => s.id);
      unique(e.bindings, (b) => b.serviceId);
      for (const b of e.bindings) {
        unique(b.serverIds, (value) => value, "同一服务的主机不能重复");
        if (
          b.serverIds.some(
            (serverId) => !e.servers.some((server) => server.id === serverId),
          )
        )
          throw new AppError("服务关联的主机不属于当前环境或不存在");
        if (
          !projects
            .find((p) => p.id === e.projectId)
            .services.some((s) => s.id === b.serviceId)
        )
          throw new AppError("任务绑定包含其他项目或不存在的服务");
        if (b.job) {
          if (
            b.job.split("/").some((v) => !v || v === "." || v === "..") ||
            /[?#\\]/.test(b.job)
          )
            throw new AppError("Job 路径无效，请填写 folder/job，不填写 URL");
          parameters(b, b.supportsBranch ? b.defaultBranch : "");
        }
      }
    }
  }
  if (name === "jenkinsProfiles") {
    if (
      !data.some((p) => p.id === "frontend") ||
      !data.some((p) => p.id === "backend")
    )
      throw new AppError("必须保留前端和后端 Jenkins 配置");
    for (const p of data) {
      if (p.url) p.url = validJenkinsUrl(p.url);
      delete p.credentialConfigured;
    }
  }
  return data;
}
