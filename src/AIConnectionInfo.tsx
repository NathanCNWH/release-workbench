import { useEffect, useState } from "react";
import { api } from "./api";
import { Button, Note, downloadText } from "./ui";

type ConnectionInfo = {
  mcp: { command: string; args: string[]; env: Record<string, string> };
};

export default function AIConnectionInfo() {
  const [info, setInfo] = useState<ConnectionInfo | null>(null),
    [error, setError] = useState("");
  useEffect(() => {
    void api<ConnectionInfo>("/info")
      .then(setInfo)
      .catch((e) => setError(e.message));
  }, []);
  const configuration = info
    ? JSON.stringify({ mcpServers: { "release-workbench": info.mcp } }, null, 2)
    : "";
  return (
    <section className="panel mcp-settings">
      <h2>连接外部 AI 工具</h2>
      <p>在支持 MCP 的客户端添加下方配置，并在连接时保持本机工作台运行。</p>
      {error && <div className="error-message" role="alert">{error}</div>}
      {!info && !error && <p role="status">正在加载 MCP 配置…</p>}
      {configuration && <pre aria-label="工作台 MCP 配置">{configuration}</pre>}
      <div className="actions">
        {configuration && (
          <Button onClick={() => downloadText("release-workbench-mcp.json", configuration, "application/json")}>
            下载 MCP 配置示例
          </Button>
        )}
        <a className="button button-secondary" href="/api/skill/download" download="SKILL.md">
          下载 Skill 说明
        </a>
      </div>
      <Note>
        提供项目、服务、环境、版本及
        SQL/配置资料的增删改查，以及版本合并、发布预览、Jenkins
        触发和日志查询。SQL 与配置可编辑为资料，执行与更新仍由人工处理。
      </Note>
      <h3>使用工作台能力</h3>
      <p>
        在 AI 客户端按任务指定项目、环境或版本。主机已保存账号密码时，AI 优先将密码复制到剪贴板并通过 OpenSSH 登录。复制或登录失败后，才改用该主机已开启的 tmux。你也可以指定用 tmux 共享终端或上传文件。
      </p>
      <p className="muted small">
        工具参数和使用顺序见 Skill 说明。
      </p>
    </section>
  );
}
