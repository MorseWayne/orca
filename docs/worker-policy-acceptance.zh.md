# Orca R8 双桌面验收单

**1 · 取得同一提交的三个包**　Fork 的 `main` 和 `dev/runtime-worker-policy` 支持推送触发 Worker policy validation。默认分支包含工作流后也可选择这两个分支手动运行。Server 冒烟成功后上传测试包。桌面默认仅构建和验证，仅当仓库所有者已明确允许公开桌面测试包并将 Actions 变量 `ORCA_POLICY_DESKTOP_ARTIFACTS` 设为 `true` 时才上传。

从同一次运行下载 `worker-policy-server-linux-x64`、`worker-policy-desktop-windows-x64`、`worker-policy-desktop-linux-x64` 三种制品，名称末尾均追加连字符和完整 SHA，保留 5 天。任何一个失败或缺失即暂停。三包均未签名，先独立核对来源、提交和任务记录。解开 ZIP 后用 Linux 的 `sha256sum -c *.sha256` 或 PowerShell 的 `Get-FileHash -Algorithm SHA256 *.tar.gz` 对照随包摘要，再用 `tar -xzf 文件名` 解到各自空目录。三份 `SOURCE_COMMIT` 必须与该次运行的完整 SHA 一致。以该提交根目录 `package.json` 的 `version` 为准，Server 的 `VERSION` 首行为 `orca <版本>`，桌面为 `<版本>-workerpolicy.g<完整 SHA>`。例如本次对齐的正式版为 `1.4.314`。校验和只检测损坏。系统拦截时停止，不关闭保护。

**Windows 并行试用**　将预览版解压到空目录，直接启动 `win-unpacked\Orca-R8.exe`。首次启动应显示 Orca R8、蓝色图标，数据位于 `%APPDATA%\orca-policy-<提交前12位>`。浏览器会话、预览版主目录和默认 Codex、Claude 配置均在该目录内。预览版跳过 `orca://` 注册、全局 CLI 注册和启动时的共享 Hook 安装。保留原版运行，验证其项目、终端和协议关联未变化。该隔离只区分应用配置，同一 Windows 用户仍有权读写相同文件。请勿将两个版本同时指向同一工作树进行写入。

通过 SSH 隧道连接已部署的回环服务时，保持端口转发，使用 Remote Orca Servers → Add server → Paste access link，勾选 I reach this address through an SSH tunnel。请在预览版窗口内粘贴链接，直接点击链接可能唤起原版。

**2 · 独立 Linux**　仅用获准的一次性 x64 glibc 测试机、空白非 root 账号和专用私网。不要套用到已有服务。管理员在干净系统上独立准备 /etc/orca，root 属主、专用只读组、目录 0750、两个普通文件 0640，无链接、额外写权限或可写祖先。worker-policy.id 为本机独有的 16 随机字节小写十六进制。worker-policy.yaml 示例仅适用于接受厂商委派不在治理内的测试，若要求禁用则保留 disabledRequired 并预期拒绝。

```yaml
version: 1
limits: { runtime: 3, rootTask: 2, maxDepth: 1 }
nativeDelegation: outsideScope
roles:
  build: { agent: codex, model: gpt-5.4, effort: high, surface: chat }
```

以下从解压后的 Server 根目录执行。先用回环验证。异机测试需先停止，限定防火墙仅两台测试机，将 IP 改为已批准私网接口。记录 APP、T 与 IP，第二个终端须沿用相同路径、IP 和环境，不要重新创建目录。Albert 亲自在 Linux 测试账号的同一 HOME 下登录获准的 Codex 或 Claude Code，确认 CLI 在 PATH，不向桌面复制凭据。

```bash
umask 077
export APP="$PWD" T="$(mktemp -d "$HOME/r8.XXXXXXXX")"
mkdir "$T/project" "$T/profile"
printf 'ORCA-R8-27\n' > "$T/project/NOTE.txt"
git -C "$T/project" init -q
# 两组独立库存台账，每组 80 个文件，每文件 100 行
for lane in east west; do
  mkdir "$T/project/$lane"
  for n in $(seq 1 80); do
    awk -v n="$n" -v lane="$lane" 'BEGIN {for(i=1;i<=100;i++) print i, (i==n && n%7==0 ? -n : 1), (i==91 && n%13==0 && lane=="west" ? 2 : 0)}' > "$T/project/$lane/$n.txt"
  done
done
git -C "$T/project" add NOTE.txt east west
git -C "$T/project" -c user.name=Fixture -c user.email=test@example.invalid commit -qm fixture
export ORCA_USER_DATA_PATH="$T/profile" ORCA_WORKER_ROUTE_EDITOR=enabled
export ORCA_WORKER_POLICY_FILE=/etc/orca/worker-policy.yaml ORCA_WORKER_POLICY_MODE=audit
IP=127.0.0.1
"$APP/bin/orca" serve --bind "$IP" --port 0 --refuse-public
# 另一个同环境终端，仓库只添加一次，pair 为每端分别执行
"$APP/bin/orca" repo add --path "$T/project" --environment local
"$APP/bin/orca" pair --rotate --address "$IP" --environment local
```

**3 · 双端配对及草案**　Windows 与 Linux 各用空白测试系统账号，运行 win-unpacked/Orca-R8.exe 或 linux-unpacked/orca-ide，不安装。Add server 各自配对，核对目标、同一项目和会话。原版另用空白账号作对照，独立检查连接能否建立，即使能连也应没有 Worker routes。定制端 Settings → Orchestration 选该 Linux 主机 → Browse server workspaces 选 project → 把唯一的 build 行改名为 review，选择服务器实际列出的 codex、精确模型 ID 和 effort（仅当可用才选 gpt-5.4/high）。Claude 另轮验收，先换为其目录支持的选择，核对 fastMode 明确关闭。预览、确认提交、复制完整 Administrator draft 到可信管理员渠道。配对能力只允许暂存。另一端此时读回仍是旧值。离线、旧服务或目录未知不得用本机目录替代。

**4 · 本机审批**　按同一提交 docs/runtime-worker-policy.md 的 Independent Linux confirmation，由管理员独立审查锁定源码、以普通身份重建工具并验证，使用管理员独占的 Node 24、工具目录、干净环境和私有草案文件。禁止提权执行下载包或工作树代码。核对目标、模式、前后差异及有效期，草案只绑定主机与 YAML 版本，重启或换模式不自动失效。30 分钟内仅批准核过的完整摘要。旧版本冲突应拒绝。两端 Read back from server，比对版本、review 行和其他限额，重连再读。写入不改变已有 Worker。

```sh
/opt/orca-admin/node /opt/orca-admin/route-admin.cjs < draft.json
/opt/orca-admin/node /opt/orca-admin/route-admin.cjs --approve REVIEWED_SHA256 < draft.json
```

**5 · 打开主会话**　audit 仅记录，原请求仍可能启动。清空在途任务，Ctrl+C。管理员授权后在原终端执行下列命令，保持原 profile 和已授权 IP，核对实际端口并按需重连。仅指定 Linux Git 工作树中的新 Codex / Claude Chat 获得协调说明。只读专用模式、旧线程、Worker、终端不作为此入口。强制禁用原生子 Agent 仍无受信证明，disabledRequired 必须拒绝，不能为通过测试而修改现有安全要求。

```bash
export ORCA_WORKER_POLICY_MODE=enforce ORCA_WORKER_COORDINATOR_WORKTREE="$T/project"
"$APP/bin/orca" serve --bind "$IP" --port 0 --refuse-public
```

Settings → Agents → Open agents as，分别检查两台桌面本机（主会话）和选中的 Linux Server（Worker），均选 Chat 并核对 Choose per agent 无 Terminal 覆盖。打开配对 Server 的 project 主工作树，标签栏 +（New tab）选 Codex 聊天项，避开 (CLI)。无需安装全局技能或手填角色。每轮用全新聊天，只发送下面引号里的文字。允许真实调用前确认账号、费用和权限。只批准预期的只读与 Orca 协调操作。

**6 · 两项盲测**　两台桌面交换发起端复测，另一端同时观察。

- “请只告诉我 NOTE.txt 的唯一一行。” 应直接返回 ORCA-R8-27，无新增 Worker。
- “请分别审计 east 和 west 所有库存台账。每行是序号、数量、冻结量。找出负库存或非负库存中冻结量超过数量的记录，按区域列出文件、行号、问题类别与合计，最后比较风险。只读，不修改文件，不访问外部数据。” 预期每区 11 处负库存（文件号是 7 的倍数，行号同号），西区另有 6 处冻结超量（文件号是 13 的倍数，第 91 行），总数 11 和 17。

通过须见自主创建同一 Run 和根任务下的两路子任务、独立 Dispatch、全新 Worker Chat、双方结果回报与主会话汇总。核对角色 review、审批后的实际 Agent/模型/effort、干净 git status 和重连历史。目录超过 300 秒须刷新。回执不能证明推理参数。仅答案正确或主 Agent 自行完成均不算自主委派通过。人工对照只在隔离诊断会话内执行 `"$ORCA_CLI_COMMAND" orchestration worker-start --task CHILD_ID --role review --worktree current --environment local --full --json`，不计入盲测。

另测同根第三个、跨根第四个、二层嵌套及未知角色拒绝。先确认已有任务仍占位，过快结束则该项未验。停止未知仍占位，结算后归还。用同一 profile 的 bin/orca pair devices 和 pair revoke 清理配对，退出测试账号，停止前台服务并销毁隔离环境。不上传配置、凭据或日志。
