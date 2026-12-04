---
name: h3-prompt-writing
description: 按 Toonflow H3 适配规则编译基础三字段或全能参考六字段，绑定实际输入并保留对白、画内文字与说话人。
triggers: H3,Ref2VA,FL2VA
---

# MiniMax H3 提示词

先确认节点实际输入角色。相同的一张图片可以作首帧，也可以只锁身份。沿用剧本、参考顺序、时长和用户的声音方案。以下字段是发给 H3 的纯文本，各字段名独占一行并以冒号结尾。

- 文生、首帧、尾帧或首尾帧用三个字段，顺序为 integrated_multimodal_description、overall_soundscape、non_diegetic_music。纯文本没有对齐首行。首帧为 `For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.` 尾帧与首尾帧按实际末镜编号和两位小数的成片时长写对齐行。首行后空一行。只有节点有相应输入槽才能提交该模式。详见 references/base-en.txt。
- 人物、道具、场景、构图或声音作为参考时用 Ref2VA。字段顺序为 subject_definitions、summary、retention_analysis、detailed_description、overall_soundscape、non_diegetic_music，无首尾帧对齐行。以实际输入定义 <Subject N>、<Picture N>、<Audio N>，说明各自用途；summary 先写任务类型，例如 [reference generation]。保留度用 fully_preserved、partially_preserved、attribute_transfer、weak_reference；声音按 fully_copy、partially_copy、reference、weak_reference。不要虚构缺失的素材。详见 references/ref-en.txt。
- 正文写英文，画内文字用双引号保留原文。首镜 [Shot 1] 不加时间码；实际切镜才写 [Shot 2] At 00:03.000, the camera cuts to …，时间递增且在本段之内。单镜内的动作发展用连续叙述。画幅走请求参数。
- 实际发声顺序从 (S1) 编号，身份、音色、语速与说话方式写在标签外。只在 <d>[Chinese] 台词原文</d> 内放语言标签和原词。画外声用 says in an off-screen voiceover，随后说明可见人物闭口。无对白、后期配音时，画面保留自然动作，环境声单列。配乐取用户约定，没有则写 N/A。
