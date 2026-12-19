# 独立 Linux Orca Server 测试包

仅用于 x86_64 Linux、glibc 2.28 及以上。建议先用 Ubuntu 24.04。上游另有 arm64 目标，本工作流未构建。不要用于 Alpine/musl、glibc 2.17 或桌面安装。包内含固定 Node、orcad、终端宿主、守护进程、CLI、mobile-web 及策略支持。没有 Electron、桌面 Web 客户端、浏览器面板或语音听写。无需另装 Node。没有内置服务身份或供应商账号。

## 取得与核对

在已启用 Actions 的开发 Fork，推送到 `dev/runtime-worker-policy` 会触发 Worker policy validation。只有该分支能运行本工作流的任务。手动按钮还要求默认分支已经包含工作流。Linux Server 任务和两项桌面验证独立。仅 Server 打包和启动、配对、终端冒烟全部成功才上传，保留 5 天。选择对应提交的 `worker-policy-server-linux-x64-<完整 SHA>`，下载并解压 Actions 外层 ZIP。核对代码来源、运行记录和摘要，随包校验和只检测内容损坏，不能代替来源认证。

## 非特权试用

在空白测试机或授权的独立测试环境中用普通账号执行。不要复用现有 Orca 的用户目录、服务、SSH 工作区、凭据或端口。以下 Bash 命令从 ZIP 的解压目录运行。将 expected 改为该次构建的完整 Git SHA。保留 testdir 路径供停机和回滚。

```bash
set -eu
umask 077
expected=REPLACE_WITH_FULL_GIT_SHA
test "$(id -u)" != 0
test "$(uname -sm)" = 'Linux x86_64'
getconf GNU_LIBC_VERSION
sha256sum -c orca-server-linux-x64.tar.gz.sha256
testdir=$(mktemp -d "$HOME/orca-test.XXXXXXXX")
echo "$testdir"
mkdir "$testdir"/{app,home,profile,project,tmp}
tar --no-same-owner -xzf orca-server-linux-x64.tar.gz -C "$testdir/app" --strip-components=1
test "$(cat "$testdir/app/SOURCE_COMMIT")" = "$expected"
cat "$testdir/app/VERSION"
cd "$testdir/project"
orca_test() {
  env -i HOME="$testdir/home" TMPDIR="$testdir/tmp" PATH=/usr/bin:/bin \
    SHELL=/bin/bash LANG=C.UTF-8 ORCA_USER_DATA_PATH="$testdir/profile" \
    ORCA_BACKGROUND_LAUNCH=1 ORCA_WORKER_POLICY_MODE=audit \
    ORCA_WORKER_POLICY_FILE="$testdir/app/policy/worker-policy.example.yaml" \
    "$testdir/app/bin/orca" "$@"
}
orca_test --version
orca_test serve --bind 127.0.0.1 --port 0 --refuse-public
```

`bin/orca` 指向 Linux 原生 `bin/orca-ide`。以上前台运行仅监听回环，选择临时端口。核对 ready 和实际绑定地址，保密配对链接和日志。回环地址不能直接供异机桌面使用。若另有已批准的专用私网和访问控制，先停机，再将 bind 改成测试机该接口的具体私网 IP，保留 refuse-public，不使用通配地址。两端 Add server 各用独立的测试配对链接。不可对外公开端口。

示例 YAML 只供审计，数值和模型不代表该机支持。默认不指定模式时策略关闭。两个桌面端共享所选 Linux Runtime 的策略。测试 profile 不会自动开启路由编辑。管理工具 `policy/route-admin.cjs` 仅作独立审阅，未安装、未运行，禁止以 root 执行下载的测试包。管理身份、固定路径、重启和能力限制见 `policy/runtime-worker-policy.md`。不要把配对成功视为 Worker 准入或真实模型验收。

## 停止和回滚

前台按 Ctrl+C，确认本次 PID 和监听端点已消失。若未退出，仅排查指向本次 app 和 profile 的进程，不要全局终止 Orca。保留测试目录作诊断或按需单独移除。重试旧构建时使用旧包和它自己的独立 profile，不用新数据库覆盖旧目录。本流程不安装系统服务，不注册 PATH，不启用监督更新。

## 在干净 Linux 检出复现

需要仓库指定的 Node、pnpm，Rust stable、C/C++ 构建工具、Python、GNU tar 和常规 Linux 工具。用普通用户在本次提交的检出根目录运行。失败时停止，不跳过验证上传。CI 复用上游安装及 mobile-web 复合动作。

```bash
set -eu
export ORCA_BACKGROUND_LAUNCH=1 ORCA_ORCAD_STANDALONE_BUN=0
pnpm install --frozen-lockfile --ignore-scripts
pnpm rebuild bun
pnpm run build:packages
(cd mobile && pnpm install --frozen-lockfile)
pnpm run build:mobile-web
rustup target add x86_64-unknown-linux-musl
pnpm build:orcad-template --targets linux-x64-glibc
bash config/scripts/orcad-distribution/server-artifact/worker-policy-server.sh pack
bash config/scripts/orcad-distribution/server-artifact/worker-policy-server.sh smoke
```

Rust 的 musl 目标供上游终端组件构建使用，整包仍要求 glibc。冒烟会在临时目录解包，通过 `bin/orca serve --recipe-json` 在回环地址启动，第二个 profile 查询状态，添加临时文件夹并创建终端。测试结束清理临时服务和目录。若提示 EPERM，检查测试环境是否允许 Unix socket 和回环监听，不能把未启动的包当成已验收。
