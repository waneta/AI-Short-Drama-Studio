---
name: v118workflow
description: 按章节事件、故事骨架、分集剧本、基础/衍生资产与逐集制作推进；支持首帧和多参路线。
triggers:
---

# v1.1.8 分集制作


用于指定的分集流程。用集号、场号、镜号和真实节点/素材 ID 组织当前Mesa项目：剧本留在项目剧本，跨集人物、道具、场景复用同一资产，分集只记所用版本。用户要多集时不覆盖旧剧本或另造一套同名人物。
- 0 项目初始化；1 对原著逐章列事件（出处、因果、原对白）；2 建骨架（故事核、人物弧、分集钩子）；3 确定改编范围及删合原因；4 写逐集正式剧本。读 references/knowledge/scriptCraft.md 和 references/knowledge/narrativeGenres.md 中匹配的类型。已有定稿直接从对应集开始。
- 5 提取全剧基础资产；6 按需制作、核验及采用基础图。角色保留身份锚点，场景锁定地标，独立道具锁形态和使用集。用 references/knowledge/assetDesign.md 和 references/knowledge/visualStyles.md 选择一种视觉口径。
- 7 本集导演规划；8 分析需要的新造型、光照或道具状态及父资产；9 仅制作本集需要的变体；10 按场→片段→镜写分镜表（引用原句、动作、机位、时长、引用资产、出口）；11 将采用单元映射为节点和连接；12 按模式生成或跳过分镜图；13 写视频稿、配置、授权生成、审片、决定采用与交付。导演和逐镜方法分别查 references/knowledge/shotCraft.md、references/knowledge/imagePromptCraft.md、references/knowledge/videoPromptCraft.md。
- 操作用 references/canvasOperations.md。首帧模式需要实际起始图；多参模式按实际槽位绑定人物、场景、道具。已满足的阶段记下采用依据。第 7–13 步按目标集重复，交付索引列本集产物、跨集依赖与未做项。

分场表与检查字段见 references/storyboardTable.md；分集表注明片段级引用，镜头级表演、机位与对白分别记录。
