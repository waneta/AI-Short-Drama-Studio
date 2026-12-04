# 常用操作与成功判据

| 任务 | 动作 | 回读 |
| --- | --- | --- |
| 改角色/道具/场景/分镜图片模型 | getCanvasNodes + getNodeTools；按返回动作 update_node，或 canvas_edit 的 setImageModel，传 nodeIds、imageProfileName 或 imageModel | 各节点 image 字段，无新增生成任务 |
| 改分镜/自由视频模型 | setVideoModel 传 nodeIds 和 videoProfileName 或内置 videoModel；时长须在节点支持范围 | video、duration、引用是否兼容 |
| 改提示词 | nodeTools 的 set_node_prompt 传 text；首尾帧等以实际 schema 指定 frame | prompt 或 framePrompts；复核目标与参考顺序 |
| 由图片接视频 | prepareVideos 指定真实图片节点和支持的 duration，可 arrange；检查是否复用下游 | 新旧目标 ID、连线、解析后的 references 和空闲状态 |
| 搭结构 | addNode 使用实际支持的类型，connectNodes 按源/目标及双方真实 handle；有空闲节点可直接复用 | getCanvasEdges 和目标输入 |
| 删除节点 | 先查询实际范围；deleteNodes 传 nodeIds，删除节点及对应角色/道具/场景/分镜数据，保留素材文件。删除某分镜的视图会同时移除该镜的其他视图；不删剧本、固定分组、导出和正在运行的节点 | 回读节点和连线；不能把超时当作用户拒绝；用户主动拒绝后停止修改，仍可查询 |
| 排列已有节点 | moveNodes 或 arrangeCanvas 限定目标；fitCanvas 定位 | 回读 position，检查范围外节点 |
| 执行 | 查 getNodeTools，在授权内调用返回的生成动作，或按实际业务 ID 调用项目生成工具 | 状态、真实 output、错误或待回读项 |

例：把画布上已选的人物与场景改成同一已配置图片接入，先按选区取两个真 ID，确认二者支持图片模型，批量设置再分别回读。单改模型到此结束。不要把自由节点的 addNode 当成人物业务记录创建；从剧本提炼角色/场景须走剧本节点返回的提炼动作。
