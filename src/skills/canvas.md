---
name: canvas
description: 查找选区、读取节点能力、设置角色/道具/场景/视频模型、创建连线与局部排版。
triggers:
---

# Mesa画布操作


1. 先定位用户指的对象。用 getCanvas 或 findCanvasNodes 按选区、名称、类型查询，从返回项拿 nodeId；重名且会改错节点时才 askUser。getCanvasNodes 读配置、端口、参考顺序、输出与状态，getCanvasEdges 读实际依赖，getNodeTools 读该节点的动作。
2. LLM API 直接调用查询名；结构编辑用 canvas_edit(operation,args)，单节点用 nodeTools(nodeId,operation,args)。Codex 在 juliu_action.action 里传Mesa动作，查询用 tool=canvas_query。使用运行时给出的参数。project_action 用于已注册项目制作动作，Codex 可直接用对应动作名。
3. 按 references/operations.md 完成所选改动。返回真实节点与连接后再规划下一步。只有用户要求结构整理时才改变布局。保留现有项目画布，沿用项目的剧本、资产、分镜和自由节点。
4. 修改后回读配置/引用；生成还要核对新输出。用户只问为什么失败时先读 error 与上游状态。不要通过创建同名节点掩盖失败。
