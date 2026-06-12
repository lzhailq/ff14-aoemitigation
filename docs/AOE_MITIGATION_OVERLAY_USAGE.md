# AOE 减伤悬浮窗操作说明书

这份说明用于本地启动项目，并通过 ACT 的 OverlayPlugin 悬浮窗，在打本时查看“下一次 AOE / 分摊需要开的团队减伤”。

## 一、启动本地项目

1. 打开 PowerShell。
2. 进入项目目录：

```powershell
cd "C:\Users\刘志昊\Documents\New project\ff14-overlay-vue"
```

3. 启动开发服务器：

```powershell
.\node_modules\.bin\vp.CMD dev --host 127.0.0.1 --port 3000
```

4. 看到类似下面的地址后，不要关闭这个 PowerShell 窗口：

```text
http://127.0.0.1:3000/ff14-overlay-vue/
```

## 二、常用页面地址

减伤规划器：

```text
http://127.0.0.1:3000/ff14-overlay-vue/#/mitigationGenerator
```

时间轴设置页：

```text
http://127.0.0.1:3000/ff14-overlay-vue/#/timelineSettings
```

ACT 悬浮窗使用的聚焦时间轴：

```text
http://127.0.0.1:3000/ff14-overlay-vue/#/timeline?mode=focus
```

聚焦时间轴使用独立的 ACT 广播频道，可以和参考项目的普通时间轴悬浮窗同时开启。减伤规划器里的“发送团队减伤到 ACT”只会更新这个聚焦时间轴，不会覆盖参考项目的普通时间轴。

普通列表时间轴：

```text
http://127.0.0.1:3000/ff14-overlay-vue/#/timeline
```

## 三、在 ACT 添加悬浮窗

1. 打开 ACT。
2. 进入 `OverlayPlugin` 插件页面。
3. 点击新建悬浮窗。
4. 类型选择“数据统计”或类似的自定义数据悬浮窗。
5. URL 填入：

```text
http://127.0.0.1:3000/ff14-overlay-vue/#/timeline?mode=focus
```

6. 保存并启用悬浮窗。
7. 把悬浮窗拉到合适大小。建议先试 `420 x 90` 或更宽，后续可按个人 UI 位置调整。

## 四、推荐使用流程

### 第一次准备减伤轴

1. 在浏览器打开减伤规划器：

```text
http://127.0.0.1:3000/ff14-overlay-vue/#/mitigationGenerator
```

2. 导入数据，可以选择：
   - 导入 ACT 日志。
   - 导入 FFLogs。
   - 使用已有模板。

3. 确认机制行：
   - AOE 行应标为 `AOE`。
   - 分摊行应标为 `分摊`。
   - 死刑行可以保留为 `死刑`，但当前聚焦团队减伤轴主要显示 AOE / 分摊。

4. 确认队伍职业列和需要展示的减伤技能。
5. 在表格里给 AOE / 分摊行安排团队减伤。
6. 需要语音提醒时，保持顶部 `TTS` 为开启。
7. 点击“导出”里的“发送团队减伤到 ACT”。

### 打本时查看

1. 保持本地项目服务器开启。
2. 保持 ACT 中 `/timeline?mode=focus` 悬浮窗启用。
3. 进入副本后，悬浮窗会根据当前副本和已发送的减伤轴显示下一条团队减伤提醒。
4. 倒计时或战斗开始后，时间轴会自动推进。

## 五、OverlayPlugin WebSocket 设置

如果要从浏览器里的减伤规划器一键“发送团队减伤到 ACT”，需要开启 OverlayPlugin 的 WebSocket Server。

常用设置：

```text
地址：127.0.0.1
端口：10501
```

如果页面提示缺少 `OVERLAY_WS`，按提示刷新连接即可。刷新后再点一次“发送团队减伤到 ACT”。

## 六、常用 URL 参数

聚焦模式，只显示下一条重点提醒：

```text
mode=focus
```

等价写法：

```text
focus=1
```

缩放：

```text
scale=1.2
```

透明度：

```text
opacity=0.9
```

示例：

```text
http://127.0.0.1:3000/ff14-overlay-vue/#/timeline?mode=focus&scale=1.1&opacity=0.95
```

## 七、常见问题

### 悬浮窗显示“ACT 未连接”

确认这个页面是作为 ACT 的数据统计悬浮窗打开的。普通浏览器打开时没有 ACT 数据源，可能无法正常显示实时信息。

### 点“发送团队减伤到 ACT”没有反应

检查三件事：

1. ACT 已启动。
2. OverlayPlugin 的 WebSocket Server 已开启。
3. ACT 中已经添加并启用了本地项目的 `/timeline?mode=focus` 悬浮窗。

### 同时使用参考项目时间轴和本项目聚焦时间轴

可以同时开启：

```text
http://127.0.0.1:3000/ff14-overlay-vue/#/timeline?mode=focus
https://souma.diemoe.net/ff14-overlay-vue/#/timeline
```

本项目的减伤规划器只会推送到本地聚焦时间轴。参考项目的 `timelineSettings` 只会同步参考项目普通时间轴，不会覆盖本地聚焦时间轴。

### 进入副本后没有自动匹配减伤轴

检查减伤轴的地图 ID 是否正确。减伤规划器导出的团队减伤轴会带当前 Sheet 的副本信息；如果 Sheet 没有地图信息，时间轴可能会变成通用或无法正确匹配。

### 多个减伤方案同时存在

悬浮窗会在战前显示方案选择。选择一次后会记住当前副本 / 职业 / 阶段对应的方案。

### 文字或图标挤在一起

优先把 ACT 悬浮窗横向拉宽。当前聚焦模式支持自动换行，拉宽后会显示得更清楚。

## 八、建议的日常使用顺序

1. 启动本地项目。
2. 打开 ACT 和 FF14。
3. 确认 ACT 里聚焦时间轴悬浮窗启用。
4. 需要改轴时，打开减伤规划器调整。
5. 调整完成后点“发送团队减伤到 ACT”。
6. 开始打本，悬浮窗看下一条 AOE / 分摊的减伤提醒。
