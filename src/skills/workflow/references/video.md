# 确定视频模型与分段
先区分“写文字稿”和“提交视频”。已有指定模型或目标节点配置时沿用；未知且会改变稿件时，用 askUser 提供本项目确实适用的选项。节点没有接入也能交付指定格式的草案，注明待接入。
- 选 Seedance 2.0 或 2.5 才进入 PART A。按任务读 references/seedance/plan.md（A0–A3）、references/seedance/continuity.md（A4–A8）、references/seedance/templates.md（A9）、references/seedance/review.md（A10–A12）。全稿走完四步；局部修订只读受影响项和交付校验。此时单用 PART A 编译，除资产设计缺口外不引入其他导演模板。稿中版本约束与实际接入限制取能满足两者的范围。配置和执行另读 references/canvasExecution.md。
- 选 H3 后读 h3-prompt-writing 和对应模式的参考。按 Toonflow H3 支线封装：全能参考用 Ref2VA 六字段；文生、首帧和首尾帧用三字段，帧对齐服从实际输入与时长。角色音色放在 <d> 外。
- 其他模型先核对可用的参考模式、时长、音频、首尾帧、画幅。用模型能接收的形式交付。剧情节拍→镜头→生成段分别核算，按对白和动作选切点；无需每镜一张图。仅有 MP4 或普通 ComfyUI 接入不能说明支持 JinMing 二采、素材卡、超分或补帧。
交付逐段列源剧情范围、真实参考顺序、目标时长、完整提示词，注明文字规划与已生成片段各自状态。
