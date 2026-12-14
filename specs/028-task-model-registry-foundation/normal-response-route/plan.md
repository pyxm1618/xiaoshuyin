# Implementation Plan — 028 普通回复任务精确匹配

## Technical Context

以 spec.md 的 FR-NR-01–04、AS-NR-01–03 为限。依据 V1-C24/C27/C28、技术设计 §§14A、15、18–20、32.13、40 和普通低风险回合预算表。沿用 028 同步纯比较，沿用已冻结的 ModelRoute 摘要和 RouteRefusal。无新依赖、环境变量、数据库、公开类型或运行接口。

## Project Structure and ownership

登记的三项 EXACT 位于 apps/server/api/src/ai/task-model-registry/。本次生产写集仅 resolve.ts，内部导出普通回复专用比较函数供直接测试。contracts.ts 只复用原严格结构读取、预算和路由规范化，index.ts 只回归公开主路由及 fallback，禁止添加导出或改变生产快照。维持原通用比较函数对已有调用者的语义。测试仅 tests/ai/task-model-registry.test.ts，按实际变化同步 scripts/g1-case-inventory.json 和独立变更绑定。边界测试只运行，不降级。

## Design

1. 严格读取隔离测试提供的上游任务事实、请求、合成证据快照及独立的任务评测绑定。任务事实与评测必须独立给出，禁止从待验请求生成证明。拒绝缺项、额外字段、访问器、非有限时间、来源混用、未知风险和缺少上游判定。仅接受已标明普通低风险的 generate_response / consultation_normal。所有输入均无正文、密钥及个人资料。
2. 只接受显式 SYNTHETIC 快照及同类用途、externalProcessing=false、唯一候选主路由、空备选和 NONE。使用原 validateRouteRequest、readRegistrySnapshot、comparePrimaryRoute，以同一次规范化结果贯穿核对。保留原证据时效、范围、字段、地域、能力、条款、计价和上下文约束。拒绝任何 A2001 资格借用。不得改写历史 TASK_EVAL scope 或路由摘要以腾出字段。
3. 在既有完整证据检查之上，将独立合成评测的唯一 TASK_EVAL 引用、版本、路由摘要、任务名、角色、任务持有人版本、Prompt 版本、策略版本和允许用途与规范化路由、可信任务声明和本次请求逐项精确比较。独立绑定也须当前有效、未撤回、合成来源、时间处于生效区间。旧 passed 标志单独无效。只核合成事实间的一致性，绝不把自报字段当作实际签名认证或真实评测。
4. 任务约束和路由均不得超过全链两次前台调用和一次安全重试上限。沿用更严的时间、费用和 Token 限额，禁止给回复重置额度。核对静态上限不代替运行方的累计计量、重试合法性和释放检查。结果仅 MATCH 或已有 REFUSED，禁止返回 ELIGIBLE，禁止实际模型调用。

## Verification

见 tasks.md。若需要公共候选、真实用途、其他生产路径或修改现有路由版本，停止该增量并回到对应准入。保留现有 029–033 消费边界。
