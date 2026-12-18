# R6 双桌面验收清单

目标为一台独立 Linux headless Orca Server，两个原生桌面客户端分别运行 Linux 和 Windows。两端都选择同一个远程 Runtime，项目、协调者、Worker、会话、准入计数与路由策略均归该服务。客户端保存各自的配对信息、视图和筛选。两台机器上的本地环境 ID 不必相同。只比较显示名不足以确认同一台服务器。

## 结论和限制

- 两端共用服务端策略。各设备能分别暂存自己的草案。普通配对且声明了所需能力的设备可以发起暂存，能力声明不能证明桌面、人或管理员身份。无远端应用接口。受信 Linux 本机审批工具只认目标主机、文件版本和有效期，导出件不绑定 Runtime 实例或运行模式。审批前重新核对该服务的配置，不能把重启当作撤销。读回 YAML 不证明热生效或已启动 Worker 换了模型。
- 两端可并行订阅同一组有权查看的已有 Native Chat，前提是服务器支持对应协议，且项目和会话对两端都可见。测试覆盖两个读者、两个会话、一个进行中的替身提交。没有证明两个真实模型并行运行、任意终端镜像、同时写入、焦点同步或所有历史自动显示。检查各端隐藏其他设备工作区的设置和 Bot 筛选。
- 配对入口 [桌面对话框](https://github.com/stablyai/orca/blob/7be0654dd0e6124431fa662c3a118b8ba1efef11/src/renderer/src/components/settings/runtime-environments/pairing/runtime-add-server-dialog.tsx#L52-L70) → [主进程验证与保存](https://github.com/stablyai/orca/blob/7be0654dd0e6124431fa662c3a118b8ba1efef11/src/main/ipc/runtime-environments/pairing/runtime-environment-pairing-verification.ts#L44-L129) → [按能力交换票据](https://github.com/stablyai/orca/blob/7be0654dd0e6124431fa662c3a118b8ba1efef11/src/shared/remote-runtime/pairing/remote-pairing-ticket-exchange.ts#L18-L60)。旧主机或交换失败有兼容逻辑，不能假设所有链接都已自动失效。
- [恢复已有对话](https://github.com/stablyai/orca/blob/7be0654dd0e6124431fa662c3a118b8ba1efef11/src/renderer/src/lib/agent-session/open/structured-session-restore.ts#L78-L128) → [宿主解析](https://github.com/stablyai/orca/blob/7be0654dd0e6124431fa662c3a118b8ba1efef11/src/main/runtime/rpc/methods/structured-sessions/conversation/structured-agent-session-reveal.ts#L56-L144) → [按连接订阅](https://github.com/stablyai/orca/blob/7be0654dd0e6124431fa662c3a118b8ba1efef11/src/main/runtime/rpc/methods/structured-sessions/subscriptions/structured-agent-session-subscribe-method.ts#L24-L70)。另见[工作区可见性](https://github.com/stablyai/orca/blob/7be0654dd0e6124431fa662c3a118b8ba1efef11/src/renderer/src/components/sidebar/worktree-list/listing/use-host-visible-scope.ts#L61-L106)。
- 本地补丁中的 Settings → Orchestration 共用 OrchestrationPane、WorkerRoutes 和 WorkerRouteCatalog。通过所选环境读取 settings.workerRoutes。发现目录时需同宿主有效工作区。能力不明、掉线、切换宿主时不能退回客户端目录。没有新增 Linux 专用后端或放宽原生委派证明门槛。

## 隔离回归

在应用累计补丁的独立检出根目录执行，前提为锁定依赖就绪。实测环境为 Linux、Node 24.24.0、pnpm 12.18.0。

```bash
export ORCA_BACKGROUND_LAUNCH=1
node_modules/.bin/vitest run --config config/vitest.config.ts --maxWorkers=2 \
  src/main/runtime/rpc/methods/structured-sessions/subscriptions/paired-desktop-readers.test.ts \
  src/main/runtime/orchestration/policy/route-storage.test.ts \
  src/renderer/src/components/settings/orchestration/WorkerRoutes.test.tsx \
  src/main/ipc/runtime-environments/connections/runtime-environment-verified-runtime.test.ts \
  src/renderer/src/components/settings/host-scope/use-host-setting.test.tsx \
  src/renderer/src/components/sidebar/worktree-list/listing/visible-worktrees.test.ts \
  src/renderer/src/lib/agent-session/open/paired-server-open.test.ts \
  src/main/runtime/rpc/methods/structured-sessions/subscriptions/structured-agent-session-status-stream.test.ts \
  src/renderer/src/lib/agent-session/open/structured-session-open-races.test.ts \
  src/main/ipc/runtime-environments/pairing/paired-desktop-profiles.test.ts
for t in node cli tc.web; do
  node config/scripts/typecheck/project-execution/run-typecheck-projects-in-parallel.mjs --project=config/tsconfig.$t.json || exit 1
done
```

1. paired-desktop-profiles 使用两套临时环境存储、同一测试公钥和两张测试票据。执行主进程校验、交换和读回，网络请求为替身，没有进行真实加密握手。
2. paired-desktop-readers 使用真实 RPC 分发、结构化会话宿主及测试存储。模拟两组已配对上下文，分别订阅两个既有会话。一个读者断开后另一个仍能收到更新，重连获得新快照，执行代次和唯一一次测试派单不变。桌面打开既有工作区和会话的测试另用模拟 RPC，未串成端到端连接。
3. WorkerRoutes 在 happy-dom 模拟两个独立窗口和远程请求，检查重连使用新配对版本、另一端手动读回。route-storage 用临时路径和测试所有者检查同版本的两个草案，一个本地应用后另一份冲突，两端读取同一新版本。没有真实特权写入。

## 双机实测待办

以下各项须在另行授权的隔离实验环境留证。每项记录脱敏版本、服务身份、工作区与会话标识、时间和结果。不要保存访问链接、令牌、原始配对输出或凭据。

- [ ] 使用与候选版本匹配的独立服务、两个干净的桌面 profile、一个服务端测试仓库和可控测试 provider。仅使用预先批准的私有连接。回环地址只供同机检查，不能作为异机地址。禁止借用现有服务或改动网络权限。
- [ ] 分别生成两张桌面配对链接。在 Linux 和 Windows 的 Add server 中各使用一张，确认宿主公钥、当前 Runtime 和仓库一致，设备身份独立。交换不支持或连接失败要记录，不能复用另一端的设备凭据。
- [ ] A 在服务端工作区打开两个可识别的测试对话。B 后加入，从既有工作区列表打开同一会话并核对 ID 和历史。交换 A/B 角色复测。检查两端均可见两个授权会话，且查看不会新增任务、派单或占用配额。
- [ ] 断开 B，再让测试任务产生可识别更新，A 保持订阅。B 重连后从原会话读回，检查无重复执行。另测服务重启后重新核对宿主和 Run，不能以客户端重连替代服务重启。
- [ ] 两端在 Settings → Orchestration 选择相同服务器，核对路由版本、角色和目录工作区。在 B 离线、选错主机或能力未知时检查拒绝与无本机回退。两端分别增删改、预览、确认暂存，不能远端直接应用。
- [ ] 由获授权的测试管理员在隔离 Linux 本机核对主机、模式、有效期、差异与摘要，只应用 A 的草案。B 重连后读回相同版本并确认旧草案冲突，A 也手动读回。验证非目标文件未变。按策略加载方式决定是否需受控重启，在新任务中独立核对实际生效情况。未能证明原生禁用时仍应拒绝 disabledRequired。
