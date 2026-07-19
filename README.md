# Nav In Cube: WebGPU 重实现需求文档

## 1. 目标与范围

将 visionOS 项目中的 `DynamicBox` 重实现为一个浏览器端 WebGPU 体验。它由一个固定在世界空间中的外部立方体容器，以及在容器内部以 ray marching 绘制的可动态替换场景组成。

首个可运行 demo 使用 `mandelbox-fold`：用户从盒外观察 Mandelbox，切换到“图案内导航”后，外部盒体与真实相机位置不变，但 shader 中的虚拟观察点可以在 Mandelbox 场景内移动和转向。

本项目应保留并改进以下能力：

- 固定外部 cube，内部 ray-marched scene。
- 盒外观察与盒内虚拟视野导航两种模式。
- 手柄摇杆控制、模式切换、加速和重置。
- 可列出、加载、热更新多个 shader demo。
- 拉取 shader 后在浏览器内动态创建 WebGPU pipeline。
- 将 WGSL 编译信息和性能采样上报到 Node.js 服务。
- 从 `mandelbox-fold` 建立统一的 shader 模板，再迁移其他 demo。

不在第一阶段范围内：真实几何碰撞、多人同步、Metal 到 WGSL 的自动转译、WebXR 必须支持。WebXR 单眼/双眼支持应设计为可扩展层，而非阻断桌面版本的前置条件。

---

## 2. 现有 DynamicBox 的事实基线

原始实现位于 `vr-dive/Demos/DynamicBox/`，其功能边界如下。

| 模块 | 当前行为 | WebGPU 对应物 |
| --- | --- | --- |
| `DynamicBoxRenderer` | 构建固定盒体网格和 Metal pipeline；运行时下载 fragment shader 后重建 pipeline | `CubeRenderer` + `ShaderRuntime` |
| `DynamicBoxShaders.metal` | 固定 vertex shader 和默认三维网格光点 fragment shader | `cube.wgsl` 的固定 vertex entry + `default-grid.wgsl` |
| `shaders/*.metal` | 多个动态 fragment shader；每个自行处理 box entry、exit 和场景 ray march | `shaders/*.wgsl`，使用统一 prelude |
| `shader-server.js` | 提供 shader 列表、源码、编译日志和性能日志 | 可复用为 Node 静态/API 服务，改为服务 `.wgsl` |
| `GameManager` | 普通移动与图案内导航；方块按钮切换模式 | `NavigationController`，监听 Gamepad API 和键盘后备输入 |
| `PatternMenuModel` + `ContentView` | 文本输入 shader 名称、加载按钮和状态轮询 | shader 下拉列表、刷新、加载状态和错误详情面板 |

### 2.1 当前空间参数

```text
box local half extents = (1.0, 1.0, 1.0)
box world scale        = 0.84
box world center       = (0.0, -0.05, -1.1)
mesh expansion         = 1.02 x half extents
mesh                   = 24 vertices, 36 uint16 indices
```

Web 版本应把这些参数集中到 `CubeConfig`，而不是散落在 WGSL 源码中。

```ts
export interface CubeConfig {
  localHalfExtents: [number, number, number]; // [1.0, 1.0, 1.0]
  worldScale: number;                          // 0.84
  worldCenter: [number, number, number];       // [0, -0.05, -1.1]
}
```

### 2.2 最重要的视觉契约

**外部盒体必须固定。**

进入导航模式时，不应把 `patternTransform` 应用于 vertex shader 的外盒坐标或真实相机矩阵。原始实现的正确行为是：

1. 用真实相机和固定外盒求射线入射点、出射距离。
2. 保持该外盒边界不动。
3. 仅对进入盒内后的 ray-march origin 和 direction 应用虚拟导航变换。
4. 在变换后的图案空间中采样 Mandelbox 或其他动态场景。

这样用户看见的是“外部 cube 仍停在原处，而内部世界在移动”。这也是内外视野切换的核心。

---

## 3. 用户体验需求

### 3.1 主界面

首屏直接进入可操作 canvas，不做营销页面。页面包含：

- WebGPU canvas：主渲染区域。
- Shader 选择器：从服务器 `GET /shaders` 获取列表。
- `加载` 按钮：下载、编译、激活选中的 WGSL shader。
- `刷新列表` 图标按钮：重新获取 shader 列表。
- 导航模式切换：显示“外部观察”或“图案内导航”。
- `重置导航` 图标按钮：将图案内偏移和 yaw 清零。
- 状态行：显示 `default`、`loading`、当前 shader 名称或失败摘要。
- 可展开的错误面板：显示完整 WGSL `getCompilationInfo()` 信息。
- 可选帧时面板：当前 ms/frame、FPS、慢帧上报计数。

桌面键盘必须可用，手柄连接后自动接管；不能要求仅通过手柄操作。

### 3.2 Shader 选择流程

```text
页面启动
  -> GET /shaders
  -> 列表显示可用 shader
  -> 默认选择 mandelbox-fold
  -> GET /shaders/mandelbox-fold.wgsl
  -> 注入 prelude 或验证完整模块格式
  -> device.createShaderModule(source)
  -> await shaderModule.getCompilationInfo()
  -> 若无 error，device.createRenderPipelineAsync(...)
  -> 原 pipeline 保持渲染，直到新 pipeline 完整成功
  -> 成功时原子替换 activePipeline / activeShader
  -> 失败时保留旧 pipeline，展示错误并 POST /report-error
```

加载过程中不得清屏或丢失最后一个成功渲染的 shader。

---

## 4. 推荐目录结构

```text
nav-in-cube/
├── README.md
├── package.json
├── src/
│   ├── main.ts
│   ├── app.ts                         # UI 状态、事件绑定
│   ├── renderer/
│   │   ├── webgpu-renderer.ts          # device / context / frame loop
│   │   ├── cube-geometry.ts            # 24 vertices / 36 indices
│   │   ├── uniforms.ts                 # GPU struct packing
│   │   ├── cube-prelude.wgsl.ts        # 自动注入的共享 WGSL
│   │   ├── shader-runtime.ts           # fetch、编译、pipeline 原子替换
│   │   └── camera.ts                   # desktop / WebXR view matrices
│   ├── navigation/
│   │   ├── navigation-controller.ts    # 外部 / 图案内模式
│   │   ├── gamepad-input.ts
│   │   └── keyboard-input.ts
│   ├── shaders/
│   │   ├── mandelbox-fold.wgsl         # 第一个迁移案例
│   │   ├── default-grid.wgsl
│   │   └── ...
│   └── services/
│       └── shader-api.ts
├── server/
│   └── shader-server.mjs
└── public/
    └── index.html
```

`src/shaders/` 可在开发时由 Vite 暴露；若支持运行时创建文件或在局域网使用，则由 `server/shader-server.mjs` 作为唯一访问入口。

---

## 5. WebGPU 渲染架构

### 5.1 GPU 数据布局

WebGPU/WGSL uniform buffer 以 16-byte 对齐为基准。建议将单眼/单帧公共数据和每眼数据分开，避免固定二维数组影响桌面单眼路径。

```wgsl
struct FrameUniforms {
  time: f32,
  deltaTime: f32,
  worldScale: f32,
  navigationMode: u32, // 0=外部观察, 1=图案内导航

  worldCenter: vec3f,
  _pad0: f32,

  // 图案空间：T(-navigationOffset) * R_y(-navigationYaw)
  patternTransform: mat4x4f,
};

struct ViewUniforms {
  viewProjection: mat4x4f,
  worldFromEye: mat4x4f,
};
```

约束：

- `worldFromEye[3].xyz` 是该眼真实世界相机位置。
- `patternTransform` 只供 fragment shader 的内部 ray 使用。
- stereo/WebXR 时，每一眼单独提交 `ViewUniforms` 和 render pass，作为第一版正确性优先方案。
- 后续可按 texture array layer + view index 扩展；不要为模拟 Metal vertex amplification 牺牲可读性。

### 5.2 固定外盒的 vertex shader

```wgsl
struct VertexIn {
  @location(0) position: vec3f,
  @location(1) normal: vec3f,
};

struct VertexOut {
  @builtin(position) clipPosition: vec4f,
  @location(0) worldPosition: vec3f,
};

@vertex
fn cubeVertex(input: VertexIn) -> VertexOut {
  let worldPosition = input.position * frame.worldScale + frame.worldCenter;

  var out: VertexOut;
  out.clipPosition = view.viewProjection * vec4f(worldPosition, 1.0);
  out.worldPosition = worldPosition;
  return out;
}
```

禁止在这里使用 `patternTransform`。这保证外部 cube 不会随“进入图案”而移动。

### 5.3 固定盒体、可变内部的 fragment 逻辑

每个 demo shader 最终都应使用下面的通用顺序：

```text
真实相机位置 = worldFromEye 的平移列
boxEye = (真实相机位置 - worldCenter) / worldScale
boxRay = normalize(rasterizedWorldPosition - 真实相机位置)

if 相机在盒外:
  entry = intersectAabb(boxEye, boxRay, BOX_HALF_EXTENTS).entry
  若未命中: return background
  realMarchOrigin = boxEye + boxRay * (entry + epsilon)
else:
  realMarchOrigin = boxEye

exit = intersectAabb(realMarchOrigin, boxRay, BOX_HALF_EXTENTS).exit
若 exit <= 0: discard

// 直到这里都在真实、固定的盒体空间
patternEye = (patternTransform * vec4(realMarchOrigin, 1)).xyz
patternRay = normalize((patternTransform * vec4(boxRay, 0)).xyz)

// 仅下面的 scene / SDF 使用虚拟视线
shadeScene(patternEye, patternRay, exit, time)
```

### 5.4 WGSL AABB 相交伪代码

WGSL 不支持 Metal 的 `thread` out 参数。应返回结构体：

```wgsl
struct BoxHit {
  entry: f32,
  exit: f32,
  entryNormal: vec3f,
  exitNormal: vec3f,
  hit: bool,
};

fn intersectAabb(rayOrigin: vec3f, rayDirection: vec3f, halfExtents: vec3f) -> BoxHit {
  let safeDirection = select(
    rayDirection,
    rayDirection + 0.0001 * (vec3f(1.0) - abs(sign(rayDirection))),
    abs(rayDirection) < vec3f(0.000001),
  );
  let invDirection = 1.0 / safeDirection;
  let t0 = (-halfExtents - rayOrigin) * invDirection;
  let t1 = ( halfExtents - rayOrigin) * invDirection;
  let near = min(t0, t1);
  let far = max(t0, t1);
  let entry = max(near.x, max(near.y, near.z));
  let exit = min(far.x, min(far.y, far.z));

  // normalFromAxis 应基于 t0/t1 最大或最小的分量计算。
  return BoxHit(entry, exit, entryNormal, exitNormal, entry <= exit);
}
```

实现必须覆盖：相机在盒外、盒内、与轴平行的射线、边缘/角相交四种情况。用单元测试验证距离与法线。

### 5.5 深度和盒体渲染

初版：使用常规 WebGPU depth state：

```ts
{
  format: 'depth24plus',
  depthWriteEnabled: true,
  depthCompare: 'less',
}
```

不要原样搬运 Metal 的 reverse-Z `.greater`；除非相机投影和深度清除值一起迁移。WebGPU 普通深度已经足够。由于 fragment shader 在完整盒体三角形上运行，`cullMode: 'none'` 是必须项，确保从盒内外都能触发 fragment。

---

## 6. 视野与导航控制

### 6.1 两种互斥模式

| 模式 | 真实 camera rig | 外部 cube | `patternTransform` | 用户感受 |
| --- | --- | --- | --- | --- |
| 外部观察 | 摇杆移动真实 rig | 随真实相机透视观察 | identity | 在外部靠近/绕过 cube |
| 图案内导航 | 冻结真实 rig | 保持固定 | 累积虚拟平移和 yaw | 在 shader 内部世界飞行 |

切换模式时：

- 不自动重置虚拟导航位置，除非用户点击“重置导航”。
- 在图案内导航中，真实 rig 的偏移和 yaw 不得变化。
- 在外部观察中，`patternTransform` 必须等于 identity。

### 6.2 手柄映射

基于原实现的 DualSense 约定，同时提供浏览器 Gamepad API 映射表。不同手柄的 button index 有差异，应用需要允许用户重新绑定或至少显示检测到的 mapping。

| 输入 | 图案内导航 | 外部观察 | 初始推荐 Web Gamepad 映射 |
| --- | --- | --- | --- |
| 左摇杆 X | 虚拟 yaw | 真实 rig yaw | `axes[0]` |
| 左摇杆 Y | 沿当前虚拟视线前后移动 | 真实 rig 前后移动 | `axes[1]` |
| 右摇杆 X | 虚拟横移 | 真实 rig 横移 | `axes[2]` |
| 右摇杆 Y | 虚拟上下移动 | 真实 rig 上下移动 | `axes[3]` |
| 方向键上 / 下 | 虚拟摄像机 pitch | 真实摄像机 pitch | `buttons[12]` / `buttons[13]` |
| 方块 / UI Toggle | 切换导航模式 | 切换导航模式 | DualSense 常见为 `buttons[2]` |
| L1 或 R1 | 5x 移动、2x yaw 加速 | 同左 | `buttons[4]` / `buttons[5]` |
| L1 + R1 | 额外 32x 距离倍率 | 同左 | 两者同时按下 |
| Reset | 重置虚拟 offset/yaw | 无影响 | UI 或键盘 `R` |

### 6.3 输入规则

```ts
const DEAD_ZONE = 0.2;
const RESIDUAL_CLAMP = 0.025;
const MOVE_SPEED = 1.2;
const YAW_SPEED = Math.PI / 2;
const BOOST_MOVE = 5;
const BOOST_YAW = 2;
const SUPER_BOOST_MOVE = 32;

function filteredStick(x: number, y: number): Vec2 {
  const magnitude = hypot(x, y);
  if (magnitude <= DEAD_ZONE) return [0, 0];

  const scaled = (magnitude - DEAD_ZONE) / (1 - DEAD_ZONE);
  let out = normalize([x, y]) * scaled;
  if (abs(out.x) < RESIDUAL_CLAMP) out.x = 0;
  if (abs(out.y) < RESIDUAL_CLAMP) out.y = 0;
  return out;
}
```

模式切换必须做**上升沿检测**，而不是每帧读取“按住状态”就 toggle。原实现使用计数器以避免卡顿期间多次按压被布尔值合并；Web 版本可维护 `previousButtons`，将每次 `false -> true` 推入 `pendingToggleCount`。

### 6.4 图案内导航的核心伪代码

```ts
interface NavigationState {
  mode: 'external' | 'pattern';
  rigOffset: Vec3;
  rigYaw: number;
  patternOffset: Vec3;
  patternYaw: number;
}

function updateNavigation(state: NavigationState, input: Input, headPose: Mat4, dt: number) {
  const left = filteredStick(input.leftX, input.leftY);
  const right = filteredStick(input.rightX, input.rightY);
  const moveMultiplier = input.bothShoulders ? 5 * 32 : input.shoulder ? 5 : 1;
  const yawMultiplier = input.shoulder ? 2 : 1;

  if (input.consumeTogglePresses() % 2 === 1) {
    state.mode = state.mode === 'external' ? 'pattern' : 'external';
  }

  const yawDelta = -left.x * YAW_SPEED * yawMultiplier * (1 - abs(left.x) * 0.5) * dt;

  if (state.mode === 'pattern') {
    state.patternYaw = wrapPi(state.patternYaw + yawDelta);

    // 朝用户当前看到的方向移动：真实 rig yaw + 虚拟 pattern yaw + head orientation。
    const effectiveYaw = state.rigYaw + state.patternYaw;
    const basis = yawRotation(-effectiveYaw) * headBasis(headPose);
    state.patternOffset -= basis.forward * left.y * MOVE_SPEED * moveMultiplier * dt;
    state.patternOffset -= basis.right * right.x * MOVE_SPEED * moveMultiplier * dt;
    state.patternOffset -= basis.up * right.y * MOVE_SPEED * moveMultiplier * dt;

    return {
      rigTransform: buildTransform(state.rigOffset, state.rigYaw), // 不变
      patternTransform: translate(-state.patternOffset) * rotateY(-state.patternYaw),
    };
  }

  state.rigYaw = wrapPi(state.rigYaw + yawDelta);
  const basis = yawRotation(-state.rigYaw) * headBasis(headPose);
  state.rigOffset -= basis.forward * left.y * MOVE_SPEED * moveMultiplier * dt;
  state.rigOffset -= basis.right * right.x * MOVE_SPEED * moveMultiplier * dt;
  state.rigOffset -= basis.up * right.y * MOVE_SPEED * moveMultiplier * dt;

  return {
    rigTransform: buildTransform(state.rigOffset, state.rigYaw),
    patternTransform: identity4x4(),
  };
}
```

矩阵顺序不可交换：

$$M_{pattern}=T(-\mathrm{patternOffset})R_y(-\mathrm{patternYaw})$$

这里先旋转图案空间，再减去**不随 yaw 再旋转**的累积世界偏移。若写成 $R\cdot T$，用户在移动后转身时会感受到不期望的绕原点平移。

---

## 7. 动态 shader 系统

### 7.1 服务 API

沿用现有端点语义，改用 WGSL：

| Method | Endpoint | 响应 | 需求 |
| --- | --- | --- | --- |
| `GET` | `/shaders` | `string[]` | 返回可加载 shader 名称，稳定排序 |
| `GET` | `/shaders/:name.wgsl` | `text/plain` | 仅允许 basename，拒绝路径穿越 |
| `POST` | `/report-error` | `200 OK` | 记录 fetch、WGSL 编译或 pipeline 错误 |
| `POST` | `/report-perf` | `200 OK` | 记录受采样限制的慢帧 |

要求：CORS 允许开发地址；运行到局域网设备时，服务应绑定 `0.0.0.0`，而不是仅绑定 localhost。生产环境禁止把任意未授权 shader 源暴露到公网。

### 7.2 WGSL 运行时编译

WebGPU 的运行时编译与 Metal 语义不同：

```ts
async function compileCandidate(name: string, source: string): Promise<CompiledShader> {
  const module = device.createShaderModule({ code: buildModuleSource(source) });
  const info = await module.getCompilationInfo();
  const errors = info.messages.filter(m => m.type === 'error');
  if (errors.length) {
    throw new ShaderCompilationError(name, errors);
  }

  try {
    const pipeline = await device.createRenderPipelineAsync({
      layout: pipelineLayout,
      vertex: { module: fixedVertexModule, entryPoint: 'cubeVertex', buffers: [cubeLayout] },
      fragment: { module, entryPoint: 'dynamicBoxFragment', targets: [{ format: presentationFormat }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
    });
    return { name, module, pipeline };
  } catch (error) {
    throw new ShaderPipelineError(name, error);
  }
}
```

实现要点：

- `createShaderModule()` 不一定同步抛出语法错误，必须等待 `getCompilationInfo()`。
- `createRenderPipelineAsync()` 失败也必须捕获并上报。
- 只在候选 pipeline 完全成功后替换 `activePipeline`。
- 应给每次加载分配递增 `requestId`；如果旧请求后返回，丢弃它，避免较慢的请求覆盖最新选择。
- 动态 shader 只允许访问项目注入的 bind group layout，不允许自由创建或猜测额外资源。

### 7.3 Shader 合约与 prelude

推荐统一使用“用户 shader 只提供 scene 函数，宿主提供 vertex 和固定 fragment 外壳”的设计。它比每个 demo 重复实现相机、AABB 和导航逻辑更易维护。

```wgsl
// 每个 demo 提供的最小接口。
struct SceneSample {
  color: vec3f,
  opacity: f32,
  depth: f32,
  hit: bool,
};

fn shadeScene(
  patternEye: vec3f,
  patternRay: vec3f,
  realBoxExit: f32,
  time: f32,
) -> SceneSample;
```

宿主 `cube-prelude.wgsl.ts` 负责：

- frame/view uniform 声明。
- `cubeVertex`。
- `intersectAabb`。
- 真正的 camera ray reconstruction。
- 固定外盒入/出边界。
- pattern-space transform。
- `dynamicBoxFragment`，调用 demo 的 `shadeScene`。

现有 Metal demo 是“每个 shader 自带完整 `dynamicBoxFragment`”的形式。第一阶段为了快速迁移 `mandelbox-fold` 可以保留完整 fragment entry；从第二个 demo 开始应迁移到 `shadeScene` 合约，减少重复与错误风险。

### 7.4 诊断与性能上报

错误报告应包含：shader 名、加载 requestId、浏览器 UA、时间、完整 WGSL 信息（行/列/消息）。服务端仍分开写：

```text
shader-server.log       请求和摘要
shader-error.log        完整编译 / pipeline 错误
shader-performance.log  性能抽样
```

性能策略沿用当前约定：

```text
若 frameDuration > 30 ms：
  以 20% 概率发送报告
  单次 shader 激活最多发送 10 条
  每次成功或失败的新加载请求重置配额
```

注意：当前 README 描述了性能上报，但已核对的 `DynamicBoxRenderer.swift` 并未实现 `POST /report-perf`。WebGPU 重实现应把它作为明确需求实现，不依赖该文档声明。

---

## 8. 首个 demo：Mandelbox Fold

当前实现已经提供桌面 WebGPU 版本：

```bash
yarn shader-server   # 可选：另开终端，提供错误与性能日志 API
yarn dev             # 打开 Vite 页面
```

动态 WGSL 位于 `public/shaders/`，由 Vite `inline-wgsl-shaders` 插件在构建/开发启动时读取并内联到 bundle；运行时不再请求 shader 文件或 shader 列表。默认 `mandelbox-fold` 使用固定 cube 网格和深度缓冲；编译失败时保留上一个成功 pipeline，并把诊断显示在页面错误面板中。Node 服务仅用于错误和性能日志上报。

### 8.1 源文件

来源：`vr-dive/Demos/DynamicBox/shaders/mandelbox-fold.metal`。

保留的视觉参数：

```text
volume scale         = 4.0 (原始 1x 尺寸)
box/sphere iterations= 12
ray-march steps      = 128
hit epsilon          = 0.003 (提升细节稳定性)
normal epsilon       = max(0.0025, travel * 0.00035)
fractal scale        = -1.72 (static)
scene rotation       = none
max travel           = 48.0 (不受 cube 出射距离限制)
lighting             = 双向补光、局部 AO、弱距离雾与曝光压缩
colour               = HSLuv 色域约束；trap 决定色相，光照/AO 决定感知明度
```

### 8.2 Mandelbox scene 伪代码

```wgsl
const MANDELBOX_VOLUME_SCALE: f32 = 4.0;
const FRACTAL_ITERATIONS: i32 = 12;
const MAX_STEPS: i32 = 128;
const HIT_EPSILON: f32 = 0.003;

struct DistanceEstimate {
  distance: f32,
  trap: vec3f,
};

fn mandelboxDE(p: vec3f) -> DistanceEstimate {
  var z = p;
  var derivative = 1.0;
  let scale = -1.72;
  var trap = vec3f(1e6);

  for (var i = 0; i < FRACTAL_ITERATIONS; i += 1) {
    // box fold
    z = clamp(z, vec3f(-1.0), vec3f(1.0)) * 2.0 - z;

    // sphere fold
    let radius2 = dot(z, z);
    let sphereScale = clamp(1.0 / max(radius2, 0.25), 1.0, 4.0);
    z *= sphereScale;
    derivative *= sphereScale;

    trap = min(trap, abs(z));
    z = z * scale + p;
    derivative = derivative * abs(scale) + 1.0;
  }

  return DistanceEstimate(length(z) / max(abs(derivative), 1e-5), trap);
}

fn shadeMandelbox(patternEye: vec3f, patternRay: vec3f, boxExit: f32) -> SceneSample {
  let sceneEye = patternEye;
  let sceneRay = patternRay;
  var travel = 0.0;

  for (var step = 0; step < MAX_STEPS; step += 1) {
    let point = sceneEye + sceneRay * travel;
    let estimate = mandelboxDE(point / MANDELBOX_VOLUME_SCALE);
    let distance = estimate.distance * MANDELBOX_VOLUME_SCALE;

    if (distance < HIT_EPSILON) {
      let normal = estimateNormal(point);
      let diffuse = max(dot(normal, normalize(vec3f(-0.42, 0.84, 0.36))), 0.0);
      let rim = pow(1.0 - max(dot(-sceneRay, normal), 0.0), 3.0);
      let attractor = dot(estimate.trap, vec3f(0.55, 0.83, 1.17));
      let color = palette(attractor * 1.8 + length(point) * 0.24)
        * (0.17 + diffuse * 1.05)
        + vec3f(0.20, 0.62, 1.0) * rim * 0.55;
      return SceneSample(color * exp(-travel * 0.22), 1.0, travel, true);
    }

    travel += max(distance * 0.82, 0.0015);
    if (travel > 25.0) { break; }
  }

  return SceneSample(vec3f(0.004, 0.006, 0.018), 1.0, travel, false);
}
```

### 8.3 性能要求

- 默认桌面分辨率下应优先保持 60 FPS。
- 若 GPU 帧时间连续超过 30 ms，应提供 quality tier：
  - `high`: 12 DE iterations，88 march steps，6 次法线 DE。
  - `medium`: 10 DE iterations，72 march steps，法线 epsilon 增大。
  - `low`: 使用与现有 `mandelbox-fast` 接近的 8 iterations / 60 steps。
- quality tier 变化应由 UI 显示，不能静默降级。
- shader 内不要使用无上界循环。

---

## 9. Demo 迁移清单

以下不是第一阶段全部完成条件，而是动态 shader 目录的迁移路线。

| 类别 | Metal demo | WebGPU 实现建议 |
| --- | --- | --- |
| 首发 | `mandelbox-fold` | 完整 port；作为 shader 合约和导航验收基准 |
| Mandelbox 变体 | `mandelbox-fast`, `mandelbox-cavern` | 使用同一 DE；通过 quality/cavity 参数减少复制 |
| 分形 | `mandelbulb`, `menger`, `hyper-menger`, `apollonian`, `quaternion-julia`, `quaternion-julia-slice`, `sierpinski5cell` | 统一 `shadeScene`，把 DE、normal、palette 置于 demo 内 |
| SDF | `sdf-shapes`, `metaballs`, `gyroid`, `maze3d`, `knots` | 先移植基础 SDF 库，再组合 demo |
| 体积 | `waves`, `nebula`, `fibers-wave`, `fibers-vortex`, `fibers-coral`, `petal-particles` | 独立的 alpha compositing / early exit helper |
| 对称/高维 | `kaleidoscope`, `kaleido-*`, `hyper4d`, `hopf-weave`, `infinity` | 在基础框架稳定后迁移，优先加质量控制 |
| 其他 | `fractree`, `liquids`, `newton-basins-3d` | 逐个评估是否适合保守 SDF；不合适时改用体积或屏幕空间方案 |

迁移每个 demo 的最低交付：WGSL 编译通过、列表可见、加载失败不会破坏当前 demo、外部和内部导航均可用、至少一种性能 tier。

---

## 10. 实施阶段与验收标准

### Phase 0: 工程基座

- Vite + TypeScript + WebGPU 设备初始化。
- 单眼透视相机、resize、深度纹理、固定外盒网格。
- Node server 的 `/shaders`、`/shaders/:name.wgsl`、日志端点。

验收：页面打开后可看到固定 cube；服务 API 返回空或示例列表；不支持 WebGPU 时显示明确提示。

### Phase 1: Mandelbox Fold

- port `mandelbox-fold` 至 WGSL。
- 实现 `intersectAabb`、真实 world ray、内部 pattern transform。
- 外部 cube 可观察，且内部 Mandelbox 正常着色。

验收：从盒外移动相机时 cube 有正确透视；没有导航变换时结果静态一致；Mandelbox 有可辨识的递归折叠和蓝色 rim light。

### Phase 2: 导航

- Keyboard + Gamepad API。
- 上升沿模式切换、死区、加速、重置。
- 固定盒体 + 仅 shader 内虚拟视线移动。

验收：

1. 切换图案内导航后，外部 cube 不随摇杆漂移。
2. 左摇杆前进方向始终与当前虚拟视角一致。
3. 右摇杆提供横移与上下移动。
4. 在移动后转向不产生绕 cube 原点的意外位移。
5. 按住切换键不会连续反复切换。

### Phase 3: 热更新和可观测性

- shader 列表 UI、原子 pipeline 替换、WGSL 编译错误面板。
- `/report-error` 与 `/report-perf`。
- 慢帧抽样和质量档位。

验收：故意写错 WGSL 时，旧 Mandelbox 继续显示，错误同时出现在 UI 和服务端日志；重新修复并加载后无需刷新页面。

### Phase 4: WebXR 与 demo 扩展

- WebXR immersive VR（若设备和浏览器支持）。
- 每眼视图独立 uniform / render pass。
- 迁移 `mandelbox-fast`、`mandelbox-cavern`、`waves`。

验收：双眼图像没有相互错位或 texture layer 混用；内导航在双眼中保持一致的虚拟 origin 和 yaw。

---

## 11. 测试矩阵

### 数学和导航单元测试

- AABB：外部正面、侧面、边缘、角、盒内、平行轴射线、miss。
- `T(-offset) * R(-yaw)`：移动后旋转不会改写已累积 offset。
- 死区和残余 clamp。
- button rising edge 与多次快速 press。
- requestId：过期加载结果不得覆盖新 shader。

### 浏览器集成测试

- Chromium 支持 WebGPU 的桌面环境。
- 不支持 WebGPU 环境的降级提示。
- 无手柄时键盘可完整操作。
- 已连接手柄时 Gamepad API mapping 可视化。
- shader server 断开、404、非 200、无效 WGSL、pipeline error。
- `mandelbox-fold` high/medium/low 三档切换。

### 视觉回归

保存以下截图基线：

1. 盒外正面观察 Mandelbox。
2. 图案内导航起点。
3. 图案内移动后，外盒仍保持原位置。
4. yaw 90 度后的前进方向。
5. `mandelbox-cavern` 的中心空腔。

---

## 12. 实现注意事项

- WebGPU 使用 WGSL，不能直接加载 Metal 文件；本项目应以人工移植或受控的构建时转换为主。
- WGSL 的矩阵是列主序。须统一 CPU 数学库和 shader 的向量/矩阵乘法约定，并为导航矩阵添加测试。
- 不能把“真实相机在盒外/盒内的边界判断”放到虚拟 transform 之后，否则会使固定外盒的遮挡和边缘行为失真。
- 运行时动态 WGSL 只能在用户本机/可信局域网开发环境开放。若部署公网，shader 内容要受版本控制、白名单或签名约束。
- 对于高成本分形，优先降低 ray step/DE iteration，而不是跳过 AABB 包围；后者会浪费大量空白像素。
- 当前 Swift 侧文档和代码存在少量演进差异（例如 README 中提到性能上报，已核对的 renderer 尚未发起该请求）。WebGPU 项目应以本文件的验收标准为唯一实现契约。
