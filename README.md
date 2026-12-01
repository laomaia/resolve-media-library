# 素材库 · DaVinci Resolve 插件

在达芬奇里浏览本地素材文件夹，按住卡片直接拖到时间轴。

![界面预览](docs/preview.png)

---

## 功能

| | |
|---|---|
| **四类素材** | 音效 / BGM / 图片 / 视频，顶部标签横向切换 |
| **拖拽到时间轴** | 按住卡片拖到任意轨道、任意时间点 |
| **BGM 标签** | 情绪 + 风格双维度，自动识别 + 手动修正 |
| **试听** | 点 ▶ 播放，绿色音柱标识当前播放 |
| **按需下载** | 坚果云 WebDAV 直连，未下载的点一下才拉 |
| **零依赖** | WebDAV 客户端用 Node 内置模块实现，无需 npm install |

---

## 安装

**需要 DaVinci Resolve Studio**（免费版没有「流程整合」菜单）

### 方法一：自动

1. 下载 [最新 Release](../../releases/latest)
2. 解压，**右键 `install.bat` → 以管理员身份运行**
3. 重启 DaVinci Resolve

### 方法二：手动

1. 打开 `C:\ProgramData\Blackmagic Design\DaVinci Resolve\Support\Workflow Integration Plugins`
2. 把 `com.dsh.mediaimport` 整个文件夹复制进去
3. 确认 `manifest.xml` 就在这一层
4. 完全退出达芬奇后重启

### 打开

菜单：**工作区 → 流程整合 → 素材库**

---

## 首次使用

打开后弹设置，选「本地文件夹」→ 选素材目录 → 保存。

插件自动扫描并分类。

---

## 分类规则

| 类型 | 判断方式 |
|---|---|
| **音效** | 音频格式，且文件名/目录不含 BGM 关键词 |
| **BGM** | 音频格式，且文件名/目录含 `bgm` `music` `背景音乐` `配乐` 等 |
| **图片** | 38 种格式：png jpg gif webp heic svg dpx exr psd jxl … |
| **视频** | mp4 mov mxf braw r3d 等 |

---

## BGM 标签

**情绪**：热血 温暖 紧张 忧伤 欢快 悬疑 恢弘 轻松 浪漫 励志

**风格**：电影感 搞笑 电子 钢琴 弦乐 民谣 预告片 日常vlog 爵士 中国风

### 自动识别

从文件名和目录名匹配关键词：

| 文件名 | 标签 |
|---|---|
| `bgm_funny_01.mp3` | 搞笑 |
| `cinematic_epic_main.mp3` | 电影感 + 热血 |
| `warm_piano_theme.mp3` | 温暖 + 钢琴 |
| `搞笑合集/track01.mp3` | 搞笑 |

纯编号命名（`BGM-001.mp3`）不会自动打标，**右键卡片手动设置**。

### 存储

标签写在素材旁的 `.meta.json`：

```
音乐/bgm_happy.mp3
音乐/bgm_happy.mp3.meta.json    ← {"tags":["欢快","轻快"],"manual":true}
```

跟着文件走，网盘同步不冲突。手动标签优先级高于自动识别。

---

## 坚果云模式

素材在坚果云上时切到「坚果云」标签：

| 字段 | 填什么 |
|---|---|
| WebDAV 地址 | `https://dav.jianguoyun.com/dav/` |
| 账号 | 坚果云登录邮箱 |
| 应用密码 | 网页版 → 账户信息 → 安全选项 → 第三方应用管理 |

**路径要带「我的坚果云」前缀**，如 `我的坚果云/素材库`。填错时自动尝试纠正。

---

## 关于窗口

达芬奇的所有插件都只能开独立窗口，这是 Blackmagic 的限制。

顶栏「置顶」按钮让面板始终浮在达芬奇上方，拖拽时不用切换。位置和大小会被记住。

---

## 开发

### 项目结构

```
plugin/com.dsh.mediaimport/
├── manifest.xml      插件注册信息
├── main.js           主进程：窗口、IPC、拖拽、下载调度
├── preload.js        安全白名单
├── index.html        面板界面
├── css/styles.css    样式
├── js/renderer.js    界面逻辑
├── webdav.js         WebDAV 客户端（纯 Node）
├── library.js        索引与缓存
├── localsource.js    本地文件夹扫描
├── mediatype.js      四类格式识别
├── tags.js           标签体系与自动识别
├── tagstore.js       .meta.json 读写
├── config.js         配置（密码 DPAPI 加密）
└── dragicon.js       拖拽图标生成
```

### 测试

```bash
node test/mediatype.test.js   # 类型识别
node test/tags.test.js        # 标签系统
node test/core.test.js        # WebDAV 解析
node test/integration.test.js # 端到端（模拟 WebDAV 服务器）
```

### 界面调试

浏览器打开 `test/preview.html`，用真实样式和逻辑，数据来自 mock：

- `?type=bgm` 切到 BGM
- `?view=settings` 打开设置
- `?playing=1` 模拟播放状态

> 达芬奇自带的 Electron 是定制构建，脱离 Resolve 无法启动，所以界面调试走预览页。

### 技术要点

- **零第三方依赖**：WebDAV 用 `http`/`https` 内置模块实现
- **拖拽**：`dragstart` 里 `preventDefault`，通过 `ipcRenderer.send` 通知主进程调用 `webContents.startDrag`。必须用 `send` 而非 `invoke`，异步往返会让手势失效
- **密码加密**：Electron `safeStorage`（Windows 下是 DPAPI，绑定当前用户）
- **下载原子性**：先写 `.part`，校验字节数后改名
- **安全模型**：渲染进程 `sandbox` + `contextIsolation`，无 Node 权限

---

## 许可

MIT
