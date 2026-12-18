import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dataDirectory = process.env.RW_DATA_DIR || resolve(root, "data");
const base =
  process.env.RW_BASE_URL || `http://127.0.0.1:${process.env.RW_PORT || 4173}`;
const url = new URL(base);
if (
  !["127.0.0.1", "localhost"].includes(url.hostname) ||
  url.protocol !== "http:"
)
  throw new Error("MCP 只允许连接本机 Release Workbench");
async function call(path, input, timeout = 30000) {
  const token =
    process.env.RW_API_TOKEN ||
    readFileSync(resolve(dataDirectory, ".api-token"), "utf8").trim();
  const response = await fetch(`${base}/api${path}`, {
    method: input ? "POST" : "GET",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    ...(input ? { body: JSON.stringify(input) } : {}),
    signal: AbortSignal.timeout(timeout),
  });
  const value = await response.json();
  if (!response.ok) throw new Error(value.error || `HTTP ${response.status}`);
  return value;
}
const sshLogin =
  "登录已保存账号密码的主机时，优先调用 copy_host_password，通过剪贴板和本机 OpenSSH 登录。" +
  "主机指纹不符时停止并请用户核对。仅在复制或登录失败且该主机已开启 tmux 时，才调用 tmux_open。" +
  "登录成功后沿用 SSH 连接，远端命令报错不触发切换。用户指定 tmux、共享终端或需要 sftp_upload 时可直接使用 tmux。";
const server = new McpServer(
  { name: "release-workbench", version: "0.7.0" },
  { instructions: sshLogin },
);
function tool(name, description, inputSchema, handler, readOnly = true, destructive = !readOnly) {
  server.registerTool(
    name,
    {
      description,
      inputSchema,
      annotations: {
        readOnlyHint: readOnly,
        destructiveHint: destructive,
        idempotentHint: readOnly,
        openWorldHint: true,
      },
    },
    async (args) => {
      try {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(await handler(args), null, 2),
            },
          ],
        };
      } catch (error) {
        return {
          isError: true,
          content: [{ type: "text", text: error.message }],
        };
      }
    },
  );
}
tool(
  "projects_list",
  "列出本机项目和服务目录，不包含连接秘密。",
  {},
  async () => (await call("/state")).projects.data,
);
tool(
  "project_context",
  "读取项目、版本 SQL/配置、环境及发布记录。SQL/配置只能作为人工处理资料，禁止执行。登录主机先核对认证方式，已保存账号密码时优先调用 copy_host_password。",
  { projectId: z.string() },
  async ({ projectId }) => ({
    sshLogin,
    ...(await call(`/context?projectId=${encodeURIComponent(projectId)}`)),
  }),
);
tool(
  "copy_host_password",
  "已保存账号密码的主机首选此工具登录。将指定主机的密码复制到 Windows 剪贴板后，" +
    "用返回的 ssh.command 和 ssh.args 启动本机 OpenSSH，将 ssh.env 合并到子进程环境。密码仅由 SSH_ASKPASS 取用。" +
    "登录成功后沿用该连接。主机指纹不符时停止。仅在复制或登录失败且该主机已开启 tmux 时，才调用 tmux_open。",
  { projectId: z.string().min(1), environmentId: z.string().min(1), serverId: z.string().min(1) },
  (args) => call("/ssh/copy-host-password", args),
  false,
  false,
);
tool(
  "tmux_open",
  "备用登录方式。已保存账号密码时，先用 copy_host_password 和 OpenSSH，复制或登录失败后才打开或接回该主机已启用的 tmux 终端。指纹不符时停止。" +
    "用户指定 tmux、共享终端或需要 sftp_upload 时可直接打开。返回 waiting_password 时，用同一 sessionId 调用 tmux_fill_password。返回 ready 后即可操作。",
  { projectId: z.string(), environmentId: z.string(), serverId: z.string() },
  (args) => call("/terminals/open", args, 45000),
  false,
);
tool(
  "tmux_fill_password",
  "让工作台向该会话正在等待的 SSH 认证提交主机配置的密码，返回远端终端状态。",
  { sessionId: z.string().uuid() },
  (args) => call("/terminals/fill-password", args),
  false,
);
tool(
  "tmux_read",
  "读取同一 SSH 窗口的最近输出。等待命令完成时可再次读取。",
  { sessionId: z.string().uuid(), lines: z.number().int().min(1).max(200).optional() },
  (args) => call("/terminals/read", args),
);
tool(
  "tmux_send",
  "向已登录的共享终端输入普通文本，默认附加回车。若远端命令另行提示输入密码，请等用户在可见窗口输入后继续。",
  { sessionId: z.string().uuid(), text: z.string().max(16384), enter: z.boolean().optional() },
  (args) => call("/terminals/send", args),
  false,
);
tool(
  "sftp_upload",
  "用已就绪的 tmux 会话上传用户指定的本机文件。提供源文件绝对路径和远端目标文件路径。返回 uploading 时，再传 sessionId 和 uploadId 查询结果。",
  {
    sessionId: z.string().uuid(),
    localPath: z.string().optional(),
    remotePath: z.string().optional(),
    overwrite: z.boolean().optional(),
    uploadId: z.string().uuid().optional(),
  },
  (args) => call("/terminals/upload", args),
  false,
);
tool(
  "deployment_preview",
  "为指定环境和服务生成发布预览。仅调用已有 Jenkins Job；版本关联可选。向用户说明 Job、分支和参数后再执行。",
  {
    projectId: z.string(),
    environmentId: z.string(),
    versionId: z.string().optional(),
    versionIds: z
      .array(z.string())
      .max(100)
      .optional()
      .describe(
        "按合并顺序排列的来源版本 ID；原版本保留。与 versionId 二选一。",
      ),
    resolutions: z
      .record(z.string())
      .optional()
      .describe(
        "version_merge 返回的冲突 key 到选项 id 映射，所有冲突必须明确选择。",
      ),
    selections: z
      .array(z.object({ serviceId: z.string(), branch: z.string().optional() }))
      .min(1),
  },
  (args) => call("/deployments/preview", args),
);
tool(
  "deployment_run",
  "触发已预览并获得用户发布授权的 Jenkins 计划。相同 planId 幂等，不自动重试新的计划。",
  { planId: z.string(), confirmed: z.literal(true) },
  (args) => call("/deployments/run", args),
  false,
);

const scope = {
  entity: z.enum([
    "project",
    "service",
    "environment",
    "version",
    "sql",
    "config",
  ]),
  projectId: z.string().optional().describe("除 project 外必填"),
  versionId: z.string().optional().describe("sql/config 必填"),
};
tool(
  "records_list",
  "列出指定类型资料并返回 revision。service/environment/version 指定 projectId，sql/config 还需 versionId；不返回连接密码。",
  scope,
  (args) => call("/records/list", args),
);
tool(
  "record_get",
  "读取一项资料和 revision，指定所属项目/版本以避免误操作。",
  { ...scope, recordId: z.string() },
  (args) => call("/records/get", args),
);
const data = z
  .record(z.unknown())
  .describe(
    "业务字段。project: name,key,description,color；service: name,kind(后端服务/前端应用),repository,defaultBranch；environment: name,key,type,servers,bindings,deployPath,backupPath,dbHost,dbPort,database,dbUser,configPath；version: name,title,branchName,branchMode(新建时可选 shared 或 project),repositoryBranches,status,author,serviceIds(项目服务ID数组，记录涉及范围，不代表实际发布)；sql: name,database,order,kind,description,sql,previousSql；config: name,path,format,content,previousContent。主机和服务关联用 bindings[].serverIds；SSH 环境变量模式无需 username。不接收密码；ID 自动生成。" +
    "版本的 repositoryBranches 是可选的 [{repository,branchName}] 数组。repository 取自已选服务的仓库地址，同一仓库只填一次。传入数组将替换单独设置，未列仓库沿用统一分支，传 null 恢复全部统一，更新时省略则保留仍涉及的仓库设置。",
  );
tool(
  "record_create",
  "新增业务资料，先 records_list 获取当前 revision。版本各仓库默认沿用 branchName，单独设置用 repositoryBranches。跨项目同步默认开启（branchMode=shared），首次登记须提供 feature/zy_yyyyMMdd_{功能} 格式的 branchName，其他项目同版本号可省略并沿用统一分支。关闭同步时传 branchMode=project 和合法的 branchName。已有统一分支通过网页「编辑版本」修改。SQL/配置仅保存文本。完整字段见 data 说明。",
  { ...scope, revision: z.number().int().nonnegative(), data },
  (args) => call("/records/create", args),
  false,
);
tool(
  "record_update",
  "按 data 中的字段部分更新业务资料，revision 使用最近查询值。版本状态可单独切换为草稿、就绪、测试中、已发布或已归档。已发布版本的资源只读，编辑前先单独调整版本状态。保留 environment 中不变的 servers/bindings 内容后再提交这两个数组。",
  {
    ...scope,
    recordId: z.string(),
    revision: z.number().int().nonnegative(),
    data,
  },
  (args) => call("/records/update", args),
  false,
);
tool(
  "record_delete",
  "删除无引用资料，需用户授权并 confirmed=true。引用、固定版本和发布历史受保护，固定版本可归档。SQL/config 可删除非已发布版本中的工作台资料条目。",
  {
    ...scope,
    recordId: z.string(),
    revision: z.number().int().nonnegative(),
    confirmed: z.literal(true),
  },
  (args) => call("/records/delete", args),
  false,
);
tool(
  "version_merge",
  "按指定顺序汇总版本 SQL/配置，返回冲突及选项，不修改原版本。不重复合并相同 SQL；同名不同 SQL 或同路径不同配置必须人工决定。将 resolutions 交给 deployment_preview。",
  {
    projectId: z.string(),
    environmentId: z.string().optional(),
    versionIds: z.array(z.string()).max(100),
    resolutions: z.record(z.string()).optional(),
  },
  (args) => call("/versions/merge", args),
);
tool(
  "deployment_get",
  "查询每个服务的 Jenkins 队列和构建结果；入队不等于发布成功，结果未知需要核对远端。",
  { deploymentId: z.string() },
  (args) => call(`/deployments/${encodeURIComponent(args.deploymentId)}`),
);
tool(
  "deployment_logs",
  "读取发布记录中某个服务的 Jenkins 日志，已保存连接凭据会脱敏。",
  { deploymentId: z.string(), serviceId: z.string() },
  (args) =>
    call(
      `/deployments/${encodeURIComponent(args.deploymentId)}/logs?serviceId=${encodeURIComponent(args.serviceId)}`,
    ),
);
await server.connect(new StdioServerTransport());
