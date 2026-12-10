import { useState } from "react";
import { ArrowDownToLine, ChevronDown, Copy, FileText, ShieldCheck } from "lucide-react";
import type { Environment, Project, Release } from "./types";
import { Button, Field, downloadText } from "./ui";

type ExportFormat = "Markdown" | "JSON";
type ExportOptions = {
  format: ExportFormat;
  includeSql: boolean;
  includeConfigs: boolean;
  includeEnvironment: boolean;
};

function formatContext(
  project: Project,
  release: Release | undefined,
  environment: Environment | undefined,
  { format, includeSql, includeConfigs, includeEnvironment }: ExportOptions,
) {
  const services = project.services.filter((service) =>
    release?.serviceIds?.includes(service.id),
  );
  const data = {
    notice:
      "本机项目资料，不导出连接密码、私钥或 Token。SQL 和配置文本保留原样。",
    project: {
      name: project.name,
      key: project.key,
      services: project.services,
    },
    release: release
      ? {
          name: release.name,
          title: release.title,
          status: release.status,
          services,
        }
      : null,
    allowedActions: [
      "项目、服务、环境、版本及 SQL/配置资料的增删改查",
      "选择环境、服务及支持的分支，触发已绑定 Jenkins Job",
    ],
    manualActions: ["SQL 由人工执行", "配置文件由人工更新"],
    ...(includeSql ? { sqlScripts: release?.scripts || [] } : {}),
    ...(includeConfigs ? { configurations: release?.configs || [] } : {}),
    ...(includeEnvironment
      ? {
          environment: environment
            ? {
                name: environment.name,
                servers: environment.servers.map((s) => ({
                  id: s.id,
                  name: s.name,
                  host: s.host,
                })),
                deployPath: environment.deployPath,
                database: environment.database,
                jobs: environment.bindings,
                credentials: "只引用本地凭据，不导出秘密",
              }
            : null,
        }
      : {}),
  };
  if (format === "JSON") return JSON.stringify(data, null, 2);

  const projectServices = project.services.map((service) =>
    `- ${service.name}（${service.kind}）：${service.repository}，默认分支 ${service.defaultBranch}`,
  );
  const releaseServices = services.map((service) =>
    `- ${service.name}（${service.kind}）：${service.repository}`,
  );
  const sections = [
    `# ${project.name} · ${release?.name || "项目资料"}`,
    "> 本机项目资料；不包含已保存的连接凭据。",
    "## 可调用范围\n\n选择环境和服务，仅触发 Jenkins Job。支持分支参数的任务可指定分支。SQL 和配置由人工处理。",
    ["## 项目服务", "", ...projectServices].join("\n"),
    ["## 版本资料", "", release?.title || "暂无版本",
      ...(release ? (releaseServices.length ? releaseServices : ["尚未登记涉及服务"]) : []),
    ].join("\n"),
  ];

  if (includeEnvironment && environment) {
    const jobs = environment.bindings.map((binding) => {
      const service = project.services.find((item) => item.id === binding.serviceId);
      const hosts = (binding.serverIds || []).map((id) =>
        environment.servers.find((host) => host.id === id)?.host || id,
      );
      const branch = binding.supportsBranch
        ? `分支参数 ${binding.branchParameter}，可选 ${binding.branches.join(" / ")}`
        : "使用 Job 自身配置";
      return [
        `- ${service?.name || binding.serviceId}：${binding.job || "未绑定"}`,
        `主机 ${hosts.join("、") || "未关联"}`,
        branch,
        `固定参数 ${binding.parameters || "无"}`,
      ].join("；");
    });
    sections.push([
      "## 目标环境与任务",
      "",
      `${environment.name} · ${environment.servers.map((host) => host.host).join("、")}`,
      `共用路径：${environment.deployPath}`,
      `数据库：${environment.database}`,
      ...jobs,
    ].join("\n"));
  }
  if (includeSql) {
    const scripts = release?.scripts.map((script) => `### ${script.name}\n\n${script.sql}`);
    sections.push(`## SQL（人工执行）\n\n${scripts?.join("\n\n") || "暂无脚本"}`);
  }
  if (includeConfigs) {
    const configs = release?.configs.map((config) => `### ${config.name} · ${config.path}\n\n${config.content}`);
    sections.push(`## 配置文件（人工更新）\n\n${configs?.join("\n\n") || "暂无配置文件"}`);
  }
  return sections.join("\n\n");
}

export default function AIProjectExport({
  projects, releases, environments, copy, notify,
}: {
  projects: Project[];
  releases: Release[];
  environments: Environment[];
  copy: (value: string) => Promise<void>;
  notify: (message: string) => void;
}) {
  const [projectId, setProjectId] = useState("");
  const [releaseId, setReleaseId] = useState("");
  const [environmentId, setEnvironmentId] = useState("");
  const [format, setFormat] = useState<ExportFormat>("Markdown");
  const [includeSql, setIncludeSql] = useState(true);
  const [includeConfigs, setIncludeConfigs] = useState(true);
  const [includeEnvironment, setIncludeEnvironment] = useState(true);
  const project = projects.find((item) => item.id === projectId);
  const projectReleases = releases.filter((item) => item.projectId === project?.id);
  const projectEnvironments = environments.filter((item) => item.projectId === project?.id);
  const release = projectReleases.find((item) => item.id === releaseId) ?? projectReleases[0];
  const environment = projectEnvironments.find((item) => item.id === environmentId) ?? projectEnvironments[0];
  const context = project
    ? formatContext(project, release, environment, { format, includeSql, includeConfigs, includeEnvironment })
    : "";

  function selectProject(id: string) {
    setProjectId(id);
    setReleaseId("");
    setEnvironmentId("");
  }

  return (
    <details className="ai-project-export">
      <summary className="panel">
        <FileText size={17} />
        <span>导出项目资料</span>
        <ChevronDown size={17} />
      </summary>
      <div className="ai-layout">
        <aside className="panel context-settings">
          <Field label="项目">
            <select
              value={project?.id ?? ""}
              disabled={!projects.length}
              onChange={(event) => selectProject(event.target.value)}
            >
              <option value="">{projects.length ? "请选择项目" : "暂无项目"}</option>
              {projects.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </Field>
          {project && (
            <>
              <Field label="版本">
                <select
                  value={release?.id ?? ""}
                  disabled={!projectReleases.length}
                  onChange={(event) => setReleaseId(event.target.value)}
                >
                  {!projectReleases.length && <option value="">暂无版本</option>}
                  {projectReleases.map((item) => (
                    <option key={item.id} value={item.id}>{item.name} · {item.title}</option>
                  ))}
                </select>
              </Field>
              <Field label="目标环境">
                <select
                  value={environment?.id ?? ""}
                  disabled={!projectEnvironments.length}
                  onChange={(event) => setEnvironmentId(event.target.value)}
                >
                  {!projectEnvironments.length && <option value="">暂无环境</option>}
                  {projectEnvironments.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select>
              </Field>
              <div className="info-divider" />
              <span className="field-label">包含内容</span>
              <label className="checkbox">
                <input type="checkbox" checked={includeSql} onChange={(event) => setIncludeSql(event.target.checked)} />
                <span>本版本 SQL 脚本</span>
              </label>
              <label className="checkbox">
                <input type="checkbox" checked={includeConfigs} onChange={(event) => setIncludeConfigs(event.target.checked)} />
                <span>配置文件与目标路径</span>
              </label>
              <label className="checkbox">
                <input type="checkbox" checked={includeEnvironment} onChange={(event) => setIncludeEnvironment(event.target.checked)} />
                <span>环境与部署信息</span>
              </label>
              <div className="secret-exclusion">
                <ShieldCheck size={16} />
                <span>已保存的账号密码、私钥和 Token 不进入资料。</span>
              </div>
              <Button variant="primary" className="full-width" onClick={() => void copy(context)}>
                <Copy size={15} />
                复制资料
              </Button>
              <Button
                className="full-width"
                onClick={() => {
                  downloadText(
                    `${project.key}-${release?.name || "project"}-context.${format === "JSON" ? "json" : "md"}`,
                    context,
                  );
                  notify("已导出当前选择的项目资料。");
                }}
              >
                <ArrowDownToLine size={15} />
                导出资料文件
              </Button>
            </>
          )}
        </aside>
        {project && (
          <section className="panel context-preview">
            <div className="code-toolbar">
              <span><FileText size={16} /><strong>资料预览</strong></span>
              <div className="segmented" aria-label="资料格式">
                {(["Markdown", "JSON"] as const).map((item) => (
                  <button
                    key={item}
                    type="button"
                    className={format === item ? "active" : ""}
                    aria-pressed={format === item}
                    onClick={() => setFormat(item)}
                  >
                    {item}
                  </button>
                ))}
              </div>
            </div>
            <pre aria-label="外部 AI 资料预览">{context}</pre>
            <div className="code-footer">
              <span>{context.length.toLocaleString()} 字符</span>
            </div>
          </section>
        )}
      </div>
    </details>
  );
}
