# 028 A2001 workspace 可信绑定后继规划

## 范围与冻结输入

依据 A2001 已签发合同、028 原 spec/plan/tasks/checklist、#372 及 [Owner 后继裁决](https://github.com/pyxm1618/xiaoshuyin/pull/322#issuecomment-7538118645)。在 Main `7f283ee8c6c98dccb3f0e89d6b79e2a12f648b43` 准入。历史执行调查已结束。继承 Registry 的固定路线和原 Foundation。授权仅涉及签发的非个人合成数据；本工作不向供应商发送请求，不开启派发，不依赖 029 或 031 合并。

## 计划

- 新增唯一生产路径 `apps/server/api/src/ai/a2001-workspace-binding.ts`，登记 028 的 EXACT Ownership。现有 028 授权仅覆盖三条纯 Registry 路径；环境读取需要留在 Registry 之外。共享 Fastify 配置及 Embedding/Reranker 各有既有职责。沿用服务端 `process.env` 注入机制，不引入依赖或配置平台。保持所有既有启动契约，按需解析。
- 031 的可信组合层可调用 `resolveA2001WorkspaceBinding()` 读取只读 workspace 绑定和进程内不透明引用。入口仅从受控服务端配置读取，使用当前时间调用 Registry 的唯一静态命名值导入 `resolveTaskModelRoute`，严格绑定 `bounded_decision / a2001_reply_intent / SYNTHETIC / bailian / cn-beijing / deepseek-v4.1-flash-1017` 和 `sha256:603267baa58ced225304cf6fb7a3da37dfe586d0c88113d4b3e3e2c9c28ea8e9`。按固定 metadata 返回拒绝原因。没有外部请求、任意读者、调用方配置、时间、路由、endpoint、凭据或 fetcher 参数。
- 运行配置由可信配置所有者注入 `A2001_WORKSPACE_BINDING`（单条严格 JSON）和 `DASHSCOPE_API_KEY`（既有受控注入）。记录具备授权 ID、配置版本、来源版本、凭据版本、工作空间、规范 endpoint、路线元组、起止绝对时间及撤销标记。授权区间为左闭右开且在 Registry 窗口内。以固定 HTTPS 主机模板和固定路径重建完整 endpoint，要求逐字节相等。受控 JSON 中另存凭据的校验摘要，凭据责任方随授权绑定原子配置，只在内存复核。摘要、实际凭据、受保护配置内容均不进入结果、日志、Git 或评审证据。公开的授权回执只含非秘密配置身份。
- `resolveA2001WorkspaceCredential(binding)` 仅供 031 固定发送边界使用。同进程验证 opaque 引用来自解析入口，重新核对当前配置身份、全部冻结字段、适用时钟、撤销、Registry 结果和凭据实际值的校验摘要。拒绝伪造与跨配置版本引用。符合时由固定边界内部持有凭据并负责当次外发与费用授权。环境输入及授权记录由部署配置所有者控制，业务调用方没有注入入口。未签发配置保持空，不能用评测授权替代。
- 生产差异只有上述新模块。实现 PR 包含 schema v2 change-binding、专用离线用例 `tests/ai/a2001-workspace-binding.test.ts`，及 Registry 边界测试对该模块唯一静态命名值导入的有限例外。031 产品 wiring 和出站、029 S2、SDK/lockfile、Authority、原四件套均在本次范围之外。先以专用离线用例证明接口契约。031 实际消费时复核跨域入口和派发许可。

## 验收清单与任务

- [ ] T28-W1 [REQ:A2001, T2806] [VERIFY:registry-boundary] 固定一个生产路径及唯一值导入。用边界测试反证私有导入、别名、混入符号、动态加载及业务入口读取凭据。
- [ ] T28-W2 [REQ:A2001] [VERIFY:a2001-workspace-binding-offline] 受控离线夹具覆盖准确绑定、配置缺失/格式无效、错 workspace/endpoint/provider/region/revision/route/purpose/dataClass、起始前/到期瞬间、撤销、假引用、配置版本变化及只换密钥的拒绝；验证输出及错误无秘密并断言零 fetch。
- [ ] T28-W3 [REQ:A2001] [VERIFY:change-governance,typecheck,static,registry-regression,formal-ci,audit2] 定向 Vitest、typecheck、static guard、Spec/Change Governance，独立 Audit 2 绑定候选 Head 与正式 CI checkout/Tree。提交 Owner 合并准备并向 #380 登记路径、签名、失败语义和脱敏证据。
- [ ] T28-W4 [REQ:A2001] [VERIFY:owner-config-record] 将本机候选作为新配置版本单独报 Owner 决定，待凭据责任方确认具体凭据版本并受控注入。审批配置适用性与每次外发/费用是独立门禁。

## 准入

Mode B PR-1 仅包含本规划及生产路径 EXACT Ownership。由 Planning AI 2 核对冻结输入、范围、反例与风险，记录有限 Audit 1 和精确 blobs；通过正式 CI 后由 Owner 合并。实际开发在 Main 准入生效和 Owner 对冻结范围明确授权后开始。未合并的准入记录没有产品路径授权。
