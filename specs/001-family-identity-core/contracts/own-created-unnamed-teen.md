# U03：重新进入后辨认本人曾创建、本人尚未填写称呼的 14–17 岁成员
仅同一受权账号/本人，目的是恢复明确填写的一项称呼。现有 roster、原 named read、热会话写、未满14/已绑定/他人信息不变。不是识别孩子本人或同意证明。
- 在原本人观察姓名入口新增严格显式 view=OWN_CREATED_UNNAMED（默认仍仅有名的本人观察）。只从自己成功的 FAMILY_MANAGEMENT / MEMBER_CREATE 201 原命令回执选候选，不扫描整家庭名单、不依据家庭人数或年龄猜测；同事务原SCOPE/时效、FAMILY_READ、成年、家庭建立者、成员关系及 targetOK/未绑定/年龄14–17/监护条件逐项重核。须为本账号/本人创建、同family/target、原snapshot未含DISPLAY_NAME，本人的姓名来源项当前确无记录。缺证返回中性不可用，不回填旧凭证。只投影有限候选的原创建时间、原年龄段、本人辨认所需的opaque ref/personId，不露幂等键、整回执或其他人的内容。
- 本人主动手选具体创建记录（即使仅一条也不预选）；若不能凭日期等现证辨认就不录。新原PATCH明确mode OWN_CREATED_UNNAMED_MEMBER_NAME_V1仅本人GUARDIAN_OBSERVATION/DISPLAY_NAME，核exact ref/target、same currentFamily/authorization/epoch/subject、普通RLS下原创建归属、原MEMBER_UPDATE/target资格。profile lock内重核自己未填，同源并发已有值不覆盖；不从他人记录缺失推定全家未命名，不读/改他人slot。正常原204、审计与幂等成功回放/异体冲突并保持现权，之后仅依本人真实新增记录回读或更正。若现有普通角色无充分既有凭据，保留不开放；不开grant/RLS/GUC。
- 双端契约同源；隔离真实HTTP：两个不同本人创建的未命名记录，退登重登手选非最后一项，写回后只回读本人来源；不能辨认的人不写、跨人跨家/旧会话/并发填入拒绝；原warm/named/低龄/无真实来源始终如旧。真实微信设备另验。
