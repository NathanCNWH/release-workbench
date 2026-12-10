---
name: release-workbench
description: 通过项目 MCP 管理本机 Release Workbench 的项目、服务、环境、版本与 SQL/配置资料，合并版本发布清单，并按用户授权触发 Jenkins。适用于已配置此 MCP 的外部 AI 客户端。
---

# Release Workbench

本工具可增删改查业务资料和调用已有 Jenkins。SQL/配置内容可编辑保存为版本资料；执行 SQL、更新服务器配置仍由人工完成，不通过 SSH 部署。

## 管理资料

使用 `records_list` / `record_get` 获取最新 `revision`，再调用 `record_create`、`record_update`、`record_delete`。`entity` 为 project、service、environment、version、sql、config；除 project 外指定 projectId，sql/config 还要 versionId。ID 自动生成；新增版本未填 name 时默认北京时间年月日加序号。版本可以通过 serviceIds 登记涉及的项目服务，可先留空；该范围独立于实际发布选择。修改只提交需要变化的字段；遇到修订号冲突，重新读取并核对，不能用旧数组覆盖新资料。

环境可以没有主机，也允许独立新增尚未关联服务的主机。每个服务的主机关系保存在该环境 `bindings[].serverIds`，主机资料放 `servers`，允许复用；页面连线与此关系一致。旧版未关联的主机保留待用户分配。新主机需唯一 id、name、host、port、authentication；仅 environment 认证可省略 username，实际读取应用启动进程的 SSH_NAME / SSH_PWD。绑定还需 serviceId、job、parameters、supportsBranch、branchParameter、branches、defaultBranch；只有支持分支的任务才传分支。数组更新前先保留已有内容，保持用户手动设定的项目服务顺序。

连接密码不通过资料工具读写。删除需用户授权、`confirmed=true` 和最新 revision；有引用或固定的资料不能删除。

用 `record_update` 单独切换版本状态，可选草稿、就绪、已发布、已归档。编辑版本资源前先设置 status=草稿，再读取最新 revision 提交资源变更。关联版本的部署全部构建成功后，工作台会自动标记为已发布。

## 使用流程

用户指定主机并要求普通 SSH 登录时，根据项目环境中保存的认证方式操作。账号密码已保存时，调用 `copy_host_password`，传入 projectId、environmentId 和 serverId。用返回的 `ssh.command` 和 `ssh.args` 启动本机 SSH 进程，将 `ssh.env` 合并到该进程的环境变量，保留终端输入输出。OpenSSH 在密码请求时从剪贴板取用对应凭据。每次连接按需重新复制，凭证有效期为两分钟。密码在 SSH 回调内使用。

用户要求访问主机时，从项目环境查找已开启 `tmuxEnabled` 的主机。将 projectId、environmentId、serverId 传给 `tmux_open`。若返回 waiting_password，把同一个 sessionId 传给 `tmux_fill_password`，由工作台提交主机配置的密码。返回 ready 后，用 `tmux_send` 输入命令、`tmux_read` 读取结果。用户可在本机可见窗口操作同一远端 shell。遇到 sudo 等后续密码提示，等用户在终端输入后继续。会话结束后重新打开。

用户要求上传文件时，在 ready 会话中用 `sftp_upload` 传 sessionId、本机绝对路径 localPath 和服务器目标文件路径 remotePath。目标已存在时，按用户的覆盖授权传 overwrite。收到 uploading 时用同一工具提交 sessionId 和 uploadId 查询，收到 complete 后报告目标路径与字节数。

1. 使用 `projects_list` 找到用户指定项目，再用 `project_context` 读取服务、版本和环境。serviceIds 为版本登记的涉及范围，实际发布服务需按本次用户要求独立确认，不能自动触发或按历史记录反推。
2. 用户要求合并发布时，按指定顺序把 versionIds 传给 `version_merge`。相同 SQL 去重；同名不同 SQL 或同路径不同配置返回冲突。向用户展示选择，使用返回的冲突 key 和选项 id 构造 resolutions，不能自动猜测覆盖规则。
3. 用户要求发布时，明确目标环境、要发布的服务及分支。只有任务支持分支参数时才指定分支；不能猜测未配置的 Job 或参数。
4. 调用 `deployment_preview`，传 versionIds、resolutions 和本次选择的服务。原版本保留，发布保存来源、合并内容及主机资料快照。向用户展示具体任务、环境、分支和参数；仅在现有指令已授权此次发布时调用 `deployment_run`，否则请用户确认。独立发布可传空 versionIds。
5. 相同计划重复调用返回同一记录。提交阶段失败或结果未知时，先到 Jenkins 核对，不能另建计划自动重试。
6. 使用 `deployment_get` 等待最终结果，按服务报告成功、失败、中止或未知；需要原因时读取 `deployment_logs`。将构建结果与实际业务运行效果区分说明。

## 连接方式

先启动本地工作台，在外部 AI 客户端中配置 stdio MCP：命令为本机 Node 可执行文件，参数为项目下 `server/mcp.mjs` 的绝对路径。页面「外部 AI 接入」提供当前机器的配置示例。

默认访问 `http://127.0.0.1:4173`；自定义数据目录或端口时，MCP 进程使用相同 `RW_DATA_DIR` / `RW_PORT`。不要把本机 API Token、Jenkins Token、私钥或密码写进对话、仓库或配置示例。
