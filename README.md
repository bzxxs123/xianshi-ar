# 现世召唤 · WebAR (`xianshi-ar`)

纯浏览器运行的二次元角色 **WebAR 现世召唤** 应用——无需安装 App 或额外插件，打开手机浏览器即可将 MMD (`.pmx`) / `.vrm` / `.glb` 角色召唤到现实桌面或虚拟背景中，支持自由摆拍、实景空间 AR、舞蹈与音频同步、生命感交互以及 1080P 60fps 创作录屏。

- **在线体验**：https://xianshi-ar.pages.dev

---

## 效果演示

<table>
  <tr>
    <td align="center" width="50%">
      <a href="./docs/media/demo-furina.mp4">
        <img src="./docs/media/demo-preview.webp" alt="现世召唤 虚拟背景录舞演示" width="300" />
      </a>
      <br />
      <sub><b>虚拟背景实录舞蹈动图</b> · <a href="./docs/media/demo-furina.mp4">点击查看完整 1080P 原视频（含音乐）</a></sub>
    </td>
    <td align="center" width="50%">
      <img src="./docs/media/shot-home.png" alt="现世召唤主界面" width="300" />
      <br />
      <sub><b>主界面与星盘罗盘</b>（2K 原画 · 摆拍 / 实景 AR 一键切换）</sub>
    </td>
  </tr>
</table>

### 界面与功能一览

<table>
  <tr>
    <td align="center" width="25%">
      <img src="./docs/media/shot-dance.jpg" alt="虚拟背景实拍效果" width="210" />
      <br />
      <sub>虚拟背景 · 实时舞蹈与投影</sub>
    </td>
    <td align="center" width="25%">
      <img src="./docs/media/shot-plaza.png" alt="角色召唤广场" width="210" />
      <br />
      <sub>角色广场 · 双人同框与分享</sub>
    </td>
    <td align="center" width="25%">
      <img src="./docs/media/shot-tune.png" alt="真实光影与画质调节" width="210" />
      <br />
      <sub>三档画质 · 风格 / 遮挡 / 仪式</sub>
    </td>
    <td align="center" width="25%">
      <img src="./docs/media/shot-import.png" alt="本地模型导入与模之屋指引" width="210" />
      <br />
      <sub>本地导入 · 模之屋一键指引</sub>
    </td>
  </tr>
</table>

---

## 核心特性

- **多格式本地导入与永久保存**
  - 原生解析 MMD `.pmx`（含 `.pmx.gz` Gzip 预压缩与内置 2K 贴图管线）、`.vrm`、`.glb`、`.vmd` 舞蹈及配套音乐；
  - 支持直接拖拽/导入模之屋（PlayBox）下载的 `.zip` 压缩包（自动识别 GBK / Shift-JIS 中文日文文件名、合并表情/口型 VMD、剔除镜头 VMD、多音轨切换），并通过 IndexedDB 持久化至本机；
  - 内置模之屋下载与导入引导，支持 URL 参数直达（`?model=...` / `?char=...`）。
- **AR 真实感与渲染风格**
  - 动态双脚接触阴影 + 3×3 实景环境光方向/色温探针；
  - 4 种渲染风格：**原画风 / 环境融合 / 手办风 / 电影风**；
  - 4 档实体比例预设（手办 25cm / 桌宠 50cm / 迷你 1m / 等身 1.6m）；
  - 分级现实前景遮挡：实时手部前景遮挡 + 桌面/杯子/键盘软边缘涂抹遮挡 + WebXR 深度遮挡。
- **角色生命感与陪伴模式**
  - 身体锚定空间、眼睛先跟随随后自然转头、绕到背后偶尔回头张望、靠近抬头、快速凑近触发惊讶、久未操作自主伸懒腰/理头发/张望；
  - 支持「陪伴模式」点击桌面走动、摸头/轻戳反馈与物理裙摆/头发模拟。
- **召唤仪式感**
  - 6 种召唤特效（星光降临 / 花瓣飘落 / 魔法阵 / 空间传送门 / 像素重构 / 无特效），支持长按蓄力召唤与落地打招呼。
- **智能实景 AR**
  - 摆拍（默认）与实景 AR 一键切换：原生 WebXR / 浏览器无纸 SLAM（AlvaAR 桌面召唤）、扫卡 6DoF（MindAR）、方位锁定（陀螺仪）；
  - 扫描期实时特征点可视化、三格追踪质量指示、暗光提示与丢失恢复引导。
- **创作拍摄工具与高清性能优化**
  - 9:16 / 16:9 / 1:1 / 全屏画幅、九宫格构图、摆拍虚拟运镜、自定义虚拟背景图、双人同框与双人共舞、**一键录舞**（3 秒倒数 → 音画同步起舞 → 舞毕自动停止）；
  - 1080P 60fps 高码率 MP4（H.264 High / VP9 优先 + 逐帧精确同步），拍照与录屏默认纯净无水印；
  - 三档清晰度/性能控制（流畅省电 / 均衡高清 / 超清原画最高 3.0× 视网膜 / SSAA 超采样）与单帧超清拍照增强。

---

## 本地运行

```bash
npm install
npm run dev
```

> 手机在局域网测试实景相机与陀螺仪需使用 HTTPS：
> ```bash
> npm run dev:https
> ```

生产构建：

```bash
npm run build
```

---

## 关于模型与动作素材

为尊重第三方版权，**本 GitHub 仓库仅包含项目源码、开源 WebAR 运行时以及演示截图/视频，不包含任何第三方二次元角色模型、贴图、舞蹈动作或音乐原文件**。

本地运行后，你可以通过以下两种方式加载角色与动作：
1. **浏览器直接导入（推荐）**：启动后会自动弹出导入窗口，直接拖入或选择你本地的 `.zip`（如模之屋下载包）、`.pmx`、`.vrm`、`.glb` 及 `.vmd` + `.mp3/.wav` 即可体验；
2. **批量构建内置目录**：参考 [`scripts/prepare-models.py`](./scripts/prepare-models.py) 将自己的模型与贴图转换为 2K WebP + `.pmx.gz` 并输出到 `public/models/`。

---

## 技术栈

- **3D 渲染与骨骼**：Three.js (`three`) + `@pixiv/three-vrm` + 自研 PMX/VMD 解析与 MMD IK/Grant/Spring 物理求解器
- **WebAR 追踪**：WebXR Hit-Test / Depth Sensing、AlvaAR（WASM 单目 SLAM）、MindAR（图像 6DoF）、DeviceOrientation
- **工程构建与部署**：TypeScript + Vite + Cloudflare Pages

---

## License

本项目源码采用 [MIT License](./LICENSE) 开源。  
演示中出现及用户自行导入的第三方角色模型、动作与音频素材版权归原作者与相关游戏/动画版权方所有，仅用于非商用个人学习与效果展示。
