# 验收及拒绝条件（全部待实测；本件不签Pass）
- [ ] 冷登录生成真实测试会话，不人工构造actor。基线旧路由真实同角色 HTTP 404；新普通非owner/NOBYPASSRLS PG18.6 应有数据200，且 Admin建synthetic fixture与请求 app-role分离。
- [ ] 成功数据：0、1、20、21+；同版本号不同知识项、同秒同号不同versionId可辨，版本2种状态、其他生命周期/状态筛除；实际原017语义：一条候选r1登记2条来源；仅状态变为NEEDS_REVIEW使r2递增、未登记新来源，仍返回2；r3真实新快照1条则返回1；未来revision、其他version及更旧snapshot不得混入或累加；真实从未登记才0，查询/依赖故障或可证真实证据不一致必须原故障而不是0。全部页面独立刷新实时授权，末游标=实际末条，严格无重、无存在性探针。多值/非法游标、额外query均422。
- [ ] 另一合法GLOBAL专业Staff按同权限可看，但无GLOBAL、仅不同能力、仅CASE、FamilyManager/Guardian、错账号/人员、未生效/到期/已撤/已禁用、epoch失效、空/失效token均不得见任何列表；不存在外部指定actor/assignment字段入口。工作人员自己创建的候选仍是普通行政可见，无自评或可审批含义。
- [ ] 真PG阻塞/授权生命周期：撤权先取得既有AUTH锁→读取后拒绝；读取先获锁→撤权不得越过该读线性化点；任何长等待后会话/授权在决定前到期→拒绝；每次下一页必须重新授权。区分401/403、获准空200、DB错误500。不得用管理账号直查/初始middleware检查代替。
- [ ] 特殊字符及合成敏感哨兵放入 knowledge_key, content, source_ref/version/locator/metadata, author identity 等；断言SQL投影和全响应键树白名单、分页/异常/缓存无泄漏。报告 API 固定 NOT_ASSESSED; qualification/provider 未配置也可合法查看行政元信息，任何专业审批/发布行为未发生。来源计数不是已审出处，不拿hash作source。
- [ ] 智能对照不变性：对照清单前后现有专业items/versions/sources、review/approval evidence、相关授权/幂等/业务audit无写入。隔离真HTTP测授权并不代表生产有合资格审核人、来源可发布、已交互使用。
- [ ] 稳定source+manifest与准确SHA取回；定向域、现有C3与017回归、OpenAPI等价/G1、fresh独立审核；正式发布须另循真实integration基线及门禁，非本planning PASS。
