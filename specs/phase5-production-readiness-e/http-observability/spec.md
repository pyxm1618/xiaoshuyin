# Phase 5 E · 普通 HTTP 指标（H01，新增冻结）
**状态：供独立 Audit 1；不是实现、生产许可或验收结果。** 增量相对路径 `specs/phase5-production-readiness-e/http-observability/`。保留原目录四份冻结。需求责任 E，部署责任与运营人员数据访问权不在本增量。

## 为什么要做
以 [真实基线 6b809a76](https://github.com/pyxm1618/xiaoshuyin/commit/6b809a76127e654f7ba21cb7c04f135f661f058c)（tree 05458d950bffd3c3827e0516d52791583348caeb）核读：[技术设计 §31A，L4198–4234](https://github.com/pyxm1618/xiaoshuyin/blob/6b809a76127e654f7ba21cb7c04f135f661f058c/Docs/V1技术设计.md#L4198-L4234) 将 Fastify 请求量、p50/p95/p99 和错误率交给 OTel→TCOP，与 Phoenix/AI 独立；[总体架构](https://github.com/pyxm1618/xiaoshuyin/blob/6b809a76127e654f7ba21cb7c04f135f661f058c/Docs/总体技术架构.md#L1109-L1112) 同向。E 根 spec L13、L30、L84 / 原 T005 已有的是容器和存活检查，不是指标。普通使用者和现有 Staff 均不因此获查看权限。

## 合同
- **E-HTTP-01 真采样。** 每个实际结束、有最终 HTTP 状态的入站请求仅记一次，含校验拒绝、404 和服务器错误；以单调时钟测自入站至已结束响应的秒数。未发出完整响应、断连/长连接未结束不冒充完成请求；错误率指完整响应中 5xx/全部，4xx 单列而不混入服务端错误。本功能不是全网络故障率。
- **E-HTTP-02 统计。** OTel 标准显式桶 `http.server.request.duration`（s）。请求量来自 count、错误量来自 5xx 组，同窗同范围可加；p50/p95/p99 是合桶后由秩得到的区间/有界估计，绝非精确实体时长，不平均多个 p95。零分母时率和分位均无样本；溢出桶只公开下界。只发布经许可的有限 method、真实已登记低基数路由模板和合法最终 HTTP 状态；按标准必需的 `url.scheme` 仅从可信的实际连接得出固定 `http` 或 `https`（不使用原 URL、Host、Forwarded、X-Forwarded-Proto 或任何可伪造请求头）。在本合同已完成响应的范围内，仅 5xx 设 `error.type` 为实际最终 5xx 状态码的十进制字符串（如 `500`），其他响应不设该属性；不读取真实异常的名称、消息或堆栈。真实未匹配路由不携带 http.route，消费端以固定 UNMATCHED 归类，未知方法固定 _OTHER；禁止原 URL/path/query、真实 ID、请求/响应正文、令牌、用户/家庭/案、IP、堆栈、trace/span/exemplars、密钥、设备/主机信息或账单。
- **E-HTTP-03 时效。** 单个受控服务实例，可靠完整窗口才可说“0”；无源、不可达、错误/部分拒收、过期、重启/不连续、歧义或丢数据不能当零。由真实接收的标准数据点和被观测时间判断，不以应用声明/健康检查/导出调度成功充数。本轮不统计多副本，不做面板或新增可查询服务。
- **E-HTTP-04 业务隔离。** 默认关闭，无监控配置、坏配置、断网、接收器迟缓/拒绝不阻业务，无请求内网络/同步落盘，无无限缓存/重试；限时清理，不影响原 /healthz、鉴权/状态码、启动失败语义和 10s 停机保护。验证仅 loopback 的合成数据，远端生产接入、云证书/账单及告警另行；不采 Worker、队列、DB、AI 或通知状态。禁止新增 Staff/public API、角色/DB/前端或开放任何 /metrics 路由。
