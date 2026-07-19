import './style.css';
import shaderSources from 'virtual:shader-sources';

type Vec3 = [number, number, number];
type Mode = 'external' | 'pattern';
type Navigation = { mode: Mode; externalPosition: Vec3; externalYaw: number; externalPitch: number; patternPosition: Vec3; patternYaw: number; patternPitch: number };
type Parameters = { iterations: number; steps: number; fractalScale: number; fov: number; renderScale: number };

const cube = { halfExtents: [1, 1, 1] as Vec3, scale: 0.84, center: [0, -0.05, -1.1] as Vec3, yaw: 0 };
const navigation: Navigation = { mode: 'external', externalPosition: [0, 0, 3.3], externalYaw: 0, externalPitch: 0, patternPosition: [0, 0, 0], patternYaw: 0, patternPitch: 0 };
const parameters: Parameters = { iterations: 12, steps: 88, fractalScale: 1.72, fov: 58, renderScale: 0.72 };
const keyboard = new Set<string>();
const previousButtons = new Map<number, boolean>();
let queuedToggles = 0;

const canvas = document.querySelector<HTMLCanvasElement>('#gpu-canvas')!;
const controlRail = document.querySelector<HTMLElement>('.control-rail')!;
const railToggle = document.querySelector<HTMLButtonElement>('#rail-toggle')!;
const modeReadout = document.querySelector<HTMLElement>('#mode-readout')!;
const frameReadout = document.querySelector<HTMLElement>('#frame-readout')!;
const modeToggle = document.querySelector<HTMLButtonElement>('#mode-toggle')!;
const resetNavigation = document.querySelector<HTMLButtonElement>('#reset-nav')!;
const apiStatus = document.querySelector<HTMLElement>('#api-status')!;
const gpuName = document.querySelector<HTMLElement>('#gpu-name')!;
const unsupported = document.querySelector<HTMLElement>('#unsupported')!;
const shaderPrevious = document.querySelector<HTMLButtonElement>('#shader-previous')!;
const shaderCurrent = document.querySelector<HTMLOutputElement>('#shader-current')!;
const shaderNext = document.querySelector<HTMLButtonElement>('#shader-next')!;
const shaderMenuToggle = document.querySelector<HTMLButtonElement>('#shader-menu-toggle')!;
const shaderMenu = document.querySelector<HTMLElement>('#shader-menu')!;
const shaderStatus = document.querySelector<HTMLElement>('#shader-status')!;
const shaderErrors = document.querySelector<HTMLElement>('#shader-errors')!;
const runtimeLog = document.querySelector<HTMLElement>('#runtime-log')!;
const copyDiagnostics = document.querySelector<HTMLButtonElement>('#copy-diagnostics')!;

const diagnosticLines: string[] = [];
function diagnostic(level: 'INFO' | 'WARN' | 'ERROR', phase: string, message: string, data?: unknown): void {
  const stamp = new Date().toISOString();
  const suffix = data === undefined ? '' : ` ${typeof data === 'string' ? data : JSON.stringify(data)}`;
  const line = `[${stamp}] [${level}] [${phase}] ${message}${suffix}`;
  diagnosticLines.push(line);
  if (diagnosticLines.length > 180) diagnosticLines.shift();
  runtimeLog.textContent = diagnosticLines.join('\n');
  if (level === 'ERROR') console.error(line); else if (level === 'WARN') console.warn(line); else console.info(line);
}
function errorText(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}${error.stack ? `\n${error.stack}` : ''}`;
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const gpuError = error as { name?: string; message?: string };
    return `${gpuError.name ?? 'GPUError'}: ${gpuError.message ?? String(error)}`;
  }
  return String(error);
}
function diagnosticsText(): string { return diagnosticLines.join('\n'); }

const cubeVertex = /* wgsl */ `
struct FrameUniforms { time: f32, deltaTime: f32, worldScale: f32, cubeYaw: f32, worldCenter: vec3f, _pad0: f32, patternTransform: mat4x4f };
struct ViewUniforms { viewProjection: mat4x4f, worldFromEye: mat4x4f };
@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> view: ViewUniforms;
struct VertexIn { @location(0) position: vec3f, @location(1) normal: vec3f };
struct VertexOut { @builtin(position) clipPosition: vec4f, @location(0) worldPosition: vec3f, @location(1) cubePosition: vec3f };
fn rotateY(point: vec3f, angle: f32) -> vec3f { let s = sin(angle); let c = cos(angle); return vec3f(c * point.x + s * point.z, point.y, -s * point.x + c * point.z); }
@vertex fn cubeVertex(input: VertexIn) -> VertexOut {
  var out: VertexOut;
  out.cubePosition = input.position;
  out.worldPosition = rotateY(input.position, frame.cubeYaw) * frame.worldScale + frame.worldCenter;
  out.clipPosition = view.viewProjection * vec4f(out.worldPosition, 1.0);
  return out;
}`;

const prelude = /* wgsl */ `
struct FrameUniforms { time: f32, deltaTime: f32, worldScale: f32, cubeYaw: f32, worldCenter: vec3f, _pad0: f32, patternTransform: mat4x4f };
struct ViewUniforms { viewProjection: mat4x4f, worldFromEye: mat4x4f };
@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> view: ViewUniforms;
struct VertexOut { @builtin(position) clipPosition: vec4f, @location(0) worldPosition: vec3f, @location(1) cubePosition: vec3f };
struct BoxHit { entry: f32, exit: f32, entryNormal: vec3f, exitNormal: vec3f, hit: bool };
struct SceneSample { color: vec3f, opacity: f32, depth: f32, hit: bool };
fn intersectAabb(ro: vec3f, rd: vec3f, h: vec3f) -> BoxHit {
  let safe = select(rd, sign(rd) * 0.0001 + vec3f(0.0001), abs(rd) < vec3f(0.000001));
  let inv = 1.0 / safe; let a = (-h - ro) * inv; let b = (h - ro) * inv;
  let n = min(a, b); let f = max(a, b); let en = max(n.x, max(n.y, n.z)); let ex = min(f.x, min(f.y, f.z));
  let enterNormal = select(select(select(vec3f(0, 0, 0), vec3f(-sign(rd.x), 0, 0), n.x >= n.y && n.x >= n.z), vec3f(0, -sign(rd.y), 0), n.y > n.x && n.y >= n.z), vec3f(0, 0, -sign(rd.z)), n.z > n.x && n.z > n.y);
  let exitNormal = select(select(select(vec3f(0, 0, 0), vec3f(sign(rd.x), 0, 0), f.x <= f.y && f.x <= f.z), vec3f(0, sign(rd.y), 0), f.y < f.x && f.y <= f.z), vec3f(0, 0, sign(rd.z)), f.z < f.x && f.z < f.y);
  return BoxHit(en, ex, enterNormal, exitNormal, en <= ex);
}
fn background(rd: vec3f) -> vec3f { let h = pow(max(0.0, 1.0 - abs(rd.y)), 2.0); return mix(vec3f(0.006, 0.009, 0.017), vec3f(0.025, 0.055, 0.075), h * 0.32); }
fn rotateY(point: vec3f, angle: f32) -> vec3f { let s = sin(angle); let c = cos(angle); return vec3f(c * point.x + s * point.z, point.y, -s * point.x + c * point.z); }
// Compatibility scene library for the migrated DynamicBox catalog. Individual
// WGSL files select a stable variant while the host continues to own box entry,
// virtual navigation and camera reconstruction.
fn catalogHsv(hsv: vec3f) -> vec3f { let k=vec4f(1.0,2.0/3.0,1.0/3.0,3.0); let p=abs(fract(hsv.xxx+k.xyz)*6.0-k.www); return hsv.z*mix(k.xxx,clamp(p-k.xxx,vec3f(0.0),vec3f(1.0)),hsv.y); }
fn catalogMap(point: vec3f, time: f32, variant: f32) -> f32 {
  let scale = 1.55 + fract(variant * 0.173) * 1.85;
  let rotated = rotateY(point * scale, variant * 0.71);
  let folded = vec2f(abs(rotated.x + rotated.y), abs(rotated.y - rotated.x)) * 0.70710678;
  let p = vec3f(folded, rotated.z);
  let waves = sin(p.x * 2.2 + time * (0.14 + fract(variant) * 0.03)) * cos(p.y * 2.0 - time * 0.11) + sin(p.z * 2.4);
  let gyroid = abs(waves) * 0.18 - (0.072 + fract(variant * 0.37) * 0.035);
  let cell = length(fract(p * (1.4 + fract(variant * 0.23)) + 0.5) - 0.5) - (0.19 + fract(variant * 0.11) * 0.10);
  let ring = length(vec2f(length(p.xz) - (0.50 + fract(variant * 0.19) * 0.28), p.y)) - 0.075;
  let selector = fract(variant * 0.6180339);
  return mix(mix(gyroid, cell, smoothstep(0.20, 0.48, selector)), ring, smoothstep(0.62, 0.90, selector));
}
fn catalogNormal(point: vec3f, time: f32, variant: f32) -> vec3f {
  let e = 0.0025;
  return normalize(vec3f(catalogMap(point + vec3f(e,0,0),time,variant)-catalogMap(point-vec3f(e,0,0),time,variant), catalogMap(point+vec3f(0,e,0),time,variant)-catalogMap(point-vec3f(0,e,0),time,variant), catalogMap(point+vec3f(0,0,e),time,variant)-catalogMap(point-vec3f(0,0,e),time,variant)));
}
fn catalogScene(ro: vec3f, rd: vec3f, boxExit: f32, time: f32, variant: f32) -> SceneSample {
  var travel = 0.0;
  let limit = max(12.0, boxExit);
  for (var i=0u; i<64u; i++) {
    let point = ro + rd * travel;
    let distance = catalogMap(point, time, variant);
    if (abs(distance) < 0.0025) {
      let normal = catalogNormal(point,time,variant);
      let key = max(dot(normal,normalize(vec3f(-0.45,0.84,0.35))),0.0);
      let rim = pow(1.0-max(dot(-rd,normal),0.0),3.0);
      let hue = fract(variant*0.071 + dot(point,vec3f(0.13,0.21,0.17))*0.16 + key*0.12);
      var color = catalogHsv(vec3f(hue,0.68,0.70+key*0.55))*(0.42+key*0.78);
      color += vec3f(0.25,0.72,1.0)*rim*0.34;
      color *= exp(-travel*0.055);
      return SceneSample(color,1.0,travel,true);
    }
    travel += max(abs(distance)*0.72,0.008);
    if (travel > limit) { break; }
  }
  return SceneSample(vec3f(0.008,0.014,0.025),0.0,travel,false);
}
@fragment fn dynamicBoxFragment(input: VertexOut) -> @location(0) vec4f {
  let camWorld = view.worldFromEye[3].xyz;
  let worldRay = normalize(input.worldPosition - camWorld);
  let boxEye = rotateY((camWorld - frame.worldCenter) / frame.worldScale, -frame.cubeYaw);
  let boxRay = normalize(input.cubePosition - boxEye);
  let halfExtents = vec3f(1.0);
  let inside = all(abs(boxEye) < halfExtents - vec3f(0.001));
  let hit = intersectAabb(boxEye, boxRay, halfExtents);
  if (!inside && (!hit.hit || hit.exit < 0.0)) { return vec4f(background(worldRay), 1.0); }
  let entry = select(max(hit.entry, 0.0) + 0.001, 0.0, inside);
  let realOrigin = boxEye + boxRay * entry;
  let exitHit = intersectAabb(realOrigin, boxRay, halfExtents);
  if (!exitHit.hit || exitHit.exit <= 0.0) { discard; }
  let patternEye = (frame.patternTransform * vec4f(realOrigin, 1.0)).xyz;
  let patternRay = normalize((frame.patternTransform * vec4f(boxRay, 0.0)).xyz);
  let sample = shadeScene(patternEye, patternRay, exitHit.exit, frame.time);
  let edgeVector = abs(realOrigin) / halfExtents;
  let edge = max(edgeVector.x, max(edgeVector.y, edgeVector.z));
  let edgeFade = 1.0 - smoothstep(0.93, 1.0, edge) * 0.18;
  return vec4f(mix(background(worldRay), sample.color, sample.opacity) * edgeFade, 1.0);
}`;

function createCubeGeometry(): { vertices: Float32Array; indices: Uint16Array } {
  const [hx, hy, hz] = cube.halfExtents.map(value => value * 1.02);
  type Face = { normal: Vec3; corners: [Vec3, Vec3, Vec3, Vec3] };
  const faces: Face[] = [
    { normal: [-1, 0, 0], corners: [[-hx, -hy, -hz], [-hx, -hy, hz], [-hx, hy, hz], [-hx, hy, -hz]] },
    { normal: [ 1, 0, 0], corners: [[ hx, -hy, hz], [ hx, -hy, -hz], [ hx, hy, -hz], [ hx, hy, hz]] },
    { normal: [0, -1, 0], corners: [[-hx, -hy, hz], [-hx, -hy, -hz], [ hx, -hy, -hz], [ hx, -hy, hz]] },
    { normal: [0,  1, 0], corners: [[-hx, hy, -hz], [-hx, hy, hz], [ hx, hy, hz], [ hx, hy, -hz]] },
    { normal: [0, 0, -1], corners: [[ hx, -hy, -hz], [-hx, -hy, -hz], [-hx, hy, -hz], [ hx, hy, -hz]] },
    { normal: [0, 0,  1], corners: [[-hx, -hy, hz], [ hx, -hy, hz], [ hx, hy, hz], [-hx, hy, hz]] },
  ];
  const vertices: number[] = []; const indices: number[] = [];
  for (const { normal, corners } of faces) {
    const base = vertices.length / 6;
    for (const position of corners) vertices.push(...position, ...normal);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return { vertices: new Float32Array(vertices), indices: new Uint16Array(indices) };
}

function identity(): number[] { return [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]; }
function perspective(fov: number, aspect: number, near = 0.01, far = 100): number[] { const f = 1 / Math.tan(fov * Math.PI / 360); return [f/aspect,0,0,0, 0,f,0,0, 0,0,far/(near-far),-1, 0,0,(near*far)/(near-far),0]; }
function transform(position: Vec3, yaw: number, pitch = 0): number[] { const c = Math.cos(yaw), s = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch); return [c,0,-s,0, s*sp,cp,c*sp,0, s*cp,-sp,c*cp,0, position[0],position[1],position[2],1]; }
// Inverse of transform(position, yaw): this must rotate about the eye position,
// not about world origin. Keeping these signs paired prevents a distant-pivot feel.
function viewTransform(position: Vec3, yaw: number, pitch = 0): number[] { const c = Math.cos(yaw), s = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch); return [c,s*sp,s*cp,0, 0,cp,-sp,0, -s,c*sp,c*cp,0, -c*position[0]+s*position[2],-s*sp*position[0]-cp*position[1]-c*sp*position[2],-s*cp*position[0]+sp*position[1]-c*cp*position[2],1]; }
function mul(a: number[], b: number[]): number[] { const out = new Array(16).fill(0); for (let col=0;col<4;col++) for (let row=0;row<4;row++) for (let k=0;k<4;k++) out[col*4+row] += a[k*4+row]*b[col*4+k]; return out; }
// Pattern space is the inverse virtual-camera transform: T(-offset) · R(-yaw).
// Do not rotate the translation column, otherwise strafing after a turn moves the scene around a distant origin.
function patternTransform(): number[] { const c=Math.cos(-navigation.patternYaw), s=Math.sin(-navigation.patternYaw), cp=Math.cos(-navigation.patternPitch), sp=Math.sin(-navigation.patternPitch), p=navigation.patternPosition; const yawInverse=[c,0,-s,0, 0,1,0,0, s,0,c,0, 0,0,0,1]; const pitchInverse=[1,0,0,0, 0,cp,sp,0, 0,-sp,cp,0, 0,0,0,1]; const result=mul(pitchInverse,yawInverse); result[12]=-p[0];result[13]=-p[1];result[14]=-p[2];return result; }
function filtered(value: number): number { const m=Math.abs(value); if(m<=0.2) return 0; const v=Math.sign(value)*(m-0.2)/0.8; return Math.abs(v)<0.025?0:v; }
function activePad(): Gamepad | undefined { return [...navigator.getGamepads()].find((p): p is Gamepad => p !== null); }
function toggleNavigation(): void { navigation.mode = navigation.mode === 'external' ? 'pattern' : 'external'; modeReadout.textContent = navigation.mode === 'pattern' ? '图案内导航' : '外部观察'; modeToggle.textContent = navigation.mode === 'pattern' ? '退出图案' : '进入图案'; }
function resetPatternNavigation(): void { navigation.patternPosition=[0,0,0]; navigation.patternYaw=0; navigation.patternPitch=0; }
function updateNavigation(dt: number): void {
  let forward=0, yaw=0, strafe=0, vertical=0, pitch=0; let boost=false, superBoost=false; const pad=activePad();
  if (pad) { yaw=filtered(pad.axes[0]??0); forward=filtered(pad.axes[1]??0); strafe=filtered(pad.axes[2]??0); vertical=filtered(pad.axes[3]??0); pitch=Number(!!pad.buttons[12]?.pressed)-Number(!!pad.buttons[13]?.pressed); const l=!!pad.buttons[4]?.pressed,r=!!pad.buttons[5]?.pressed; boost=l||r; superBoost=l&&r; const pressed=!!pad.buttons[2]?.pressed; if(pressed&&!previousButtons.get(pad.index)) queuedToggles++; previousButtons.set(pad.index,pressed); }
  forward += Number(keyboard.has('KeyS'))-Number(keyboard.has('KeyW')); strafe += Number(keyboard.has('KeyD'))-Number(keyboard.has('KeyA')); vertical += Number(keyboard.has('KeyQ'))-Number(keyboard.has('KeyE')); yaw += Number(keyboard.has('ArrowRight'))-Number(keyboard.has('ArrowLeft')); boost ||= keyboard.has('ShiftLeft')||keyboard.has('ShiftRight');
  if (queuedToggles%2===1) toggleNavigation(); queuedToggles=0;
  const state = navigation.mode==='pattern' ? {position:navigation.patternPosition,yaw:navigation.patternYaw,pitch:navigation.patternPitch} : {position:navigation.externalPosition,yaw:navigation.externalYaw,pitch:navigation.externalPitch};
  const yawSpeed=Math.PI/2*(boost?2:1); const yawDelta=-yaw*yawSpeed*(1-Math.abs(yaw)*0.5)*dt;
  // The pattern shader applies R(-patternYaw) around cube-local origin (the cube center).
  // Accumulate the virtual yaw in the opposite sign so stick-left turns the view left.
  state.yaw += navigation.mode === 'pattern' ? -yawDelta : yawDelta;
  state.pitch=Math.max(-Math.PI*0.39,Math.min(Math.PI*0.39,state.pitch+pitch*Math.PI/2*(boost?2:1)*dt));
  const speed=1.2*(boost?5:1)*(superBoost?32:1), c=Math.cos(state.yaw), s=Math.sin(state.yaw), cp=Math.cos(state.pitch), sp=Math.sin(state.pitch);
  if (navigation.mode === 'pattern') {
    // The shader uses T(-offset) · R(-patternYaw). Therefore the stored offset
    // must move opposite the virtual camera, in the same rotated basis as the ray.
    state.position=[
      state.position[0] + (forward*s*cp - strafe*c)*speed*dt,
      state.position[1] + (vertical + forward*sp)*speed*dt,
      state.position[2] + (-forward*c*cp - strafe*s)*speed*dt,
    ];
  } else {
    // Real rig movement follows the screen-center forward/right basis.
    state.position=[
      state.position[0] + (strafe*c+forward*s*cp)*speed*dt,
      state.position[1] + (-vertical-forward*sp)*speed*dt,
      state.position[2] + (forward*c*cp-strafe*s)*speed*dt,
    ];
  }
  if(navigation.mode==='pattern'){navigation.patternPosition=state.position;navigation.patternYaw=state.yaw;navigation.patternPitch=state.pitch;}else{navigation.externalPosition=state.position;navigation.externalYaw=state.yaw;navigation.externalPitch=state.pitch;}
}
function setRange(id: string, update: (n:number)=>void, format:(n:number)=>string): void { const input=document.querySelector<HTMLInputElement>(`#${id}`)!; const output=document.querySelector<HTMLOutputElement>(`#${id}-value`)!; const apply=()=>{const n=Number(input.value);update(n);output.value=format(n);}; input.addEventListener('input',apply);apply(); }
function bindUi(): void { setRange('iterations',n=>parameters.iterations=n,n=>`${n}`); setRange('steps',n=>parameters.steps=n,n=>`${n}`); setRange('fractal-scale',n=>parameters.fractalScale=n,n=>n.toFixed(2)); setRange('fov',n=>parameters.fov=n,n=>`${n}°`); document.querySelector<HTMLSelectElement>('#quality')!.addEventListener('change',e=>parameters.renderScale=Number((e.currentTarget as HTMLSelectElement).value)); railToggle.addEventListener('click',()=>{const collapsed=controlRail.classList.toggle('is-collapsed');const label=collapsed?'展开控制':'收起控制';railToggle.setAttribute('aria-label',label);railToggle.title=label;railToggle.setAttribute('aria-expanded',String(!collapsed));}); modeToggle.addEventListener('click',toggleNavigation); resetNavigation.addEventListener('click',resetPatternNavigation); copyDiagnostics.addEventListener('click',()=>{void navigator.clipboard?.writeText(diagnosticsText()).then(()=>diagnostic('INFO','diagnostics','诊断日志已复制')).catch(error=>diagnostic('WARN','diagnostics','复制诊断日志失败',errorText(error)));}); window.addEventListener('keydown',e=>{if(e.code==='Space'&&!e.repeat){e.preventDefault();queuedToggles++;} keyboard.add(e.code);}); window.addEventListener('keyup',e=>keyboard.delete(e.code)); window.addEventListener('blur',()=>keyboard.clear()); }

async function main(): Promise<void> {
  bindUi(); unsupported.hidden=true;
  diagnostic('INFO','startup','开始 WebGPU 初始化', { href: location.href, userAgent: navigator.userAgent, platform: navigator.platform, language: navigator.language, dpr: devicePixelRatio, viewport: `${innerWidth}x${innerHeight}` });
  diagnostic('INFO','startup','浏览器 API 检测', { navigatorGpu: Boolean(navigator.gpu), webgpuContext: Boolean(canvas.getContext('webgpu')), secureContext: window.isSecureContext });
  if(!navigator.gpu){unsupported.hidden=false;apiStatus.classList.add('error');shaderStatus.textContent='WebGPU API 不可用';diagnostic('ERROR','adapter','navigator.gpu 不存在。可能原因：浏览器版本过旧、WebGPU 被策略禁用、当前页面不是安全上下文，或运行在不支持 GPU 的远程环境。');return;}
  diagnostic('INFO','adapter','调用 navigator.gpu.requestAdapter()');
  const adapter=await navigator.gpu.requestAdapter();
  if(!adapter){diagnostic('ERROR','adapter','requestAdapter() 返回 null。请检查 chrome://gpu、GPU 黑名单、远程桌面状态和浏览器启动参数。');throw new Error('WebGPU adapter 获取失败：requestAdapter() 返回 null。');}
  diagnostic('INFO','adapter','adapter 获取成功', { info: adapter.info, features: [...adapter.features], limits: { maxTextureDimension2D: adapter.limits.maxTextureDimension2D, maxUniformBufferBindingSize: adapter.limits.maxUniformBufferBindingSize } });
  diagnostic('INFO','device','调用 adapter.requestDevice()');
  const device=await adapter.requestDevice();
  diagnostic('INFO','device','GPUDevice 创建成功', { features: [...device.features] });
  device.addEventListener('uncapturederror', event => diagnostic('ERROR','device','WebGPU uncapturederror', errorText(event.error)));
  void device.lost.then(info => diagnostic('ERROR','device-lost',`GPUDevice lost: ${info.message}`, { reason: info.reason }));
  const context=canvas.getContext('webgpu') as GPUCanvasContext;
  if(!context){diagnostic('ERROR','context','canvas.getContext("webgpu") 返回 null');throw new Error('无法创建 WebGPU canvas context。');}
  const format=navigator.gpu.getPreferredCanvasFormat(); diagnostic('INFO','context','配置 WebGPU canvas', { format, canvasCss: `${canvas.clientWidth}x${canvas.clientHeight}` });
  context.configure({device,format,alphaMode:'opaque'});
  gpuName.textContent=adapter.info?.description||adapter.info?.vendor||'WebGPU ready';
  const geometry=createCubeGeometry(); diagnostic('INFO','geometry','创建固定 cube geometry', { vertexBytes: geometry.vertices.byteLength, indexBytes: geometry.indices.byteLength, indexCount: geometry.indices.length }); const vb=device.createBuffer({size:geometry.vertices.byteLength,usage:GPUBufferUsage.VERTEX|GPUBufferUsage.COPY_DST}); device.queue.writeBuffer(vb,0,geometry.vertices as unknown as GPUAllowSharedBufferSource); const ib=device.createBuffer({size:geometry.indices.byteLength,usage:GPUBufferUsage.INDEX|GPUBufferUsage.COPY_DST}); device.queue.writeBuffer(ib,0,geometry.indices as unknown as GPUAllowSharedBufferSource);
  const frameBuffer=device.createBuffer({size:96,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST}); const viewBuffer=device.createBuffer({size:128,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST}); const layout=device.createBindGroupLayout({entries:[{binding:0,visibility:GPUShaderStage.VERTEX|GPUShaderStage.FRAGMENT,buffer:{}},{binding:1,visibility:GPUShaderStage.VERTEX|GPUShaderStage.FRAGMENT,buffer:{}}]}); const bindGroup=device.createBindGroup({layout,entries:[{binding:0,resource:{buffer:frameBuffer}},{binding:1,resource:{buffer:viewBuffer}}]}); const pipelineLayout=device.createPipelineLayout({bindGroupLayouts:[layout]}); const vertexModule=device.createShaderModule({code:cubeVertex});
  let activePipeline: GPURenderPipeline; let activeName='default-grid'; let requestId=0; let perfReports=0;
  const report=async(path:string,body:string)=>{try{await fetch(path,{method:'POST',headers:{'Content-Type':'text/plain'},body});}catch{ /* API is optional in static hosting. */ }};
  const shaderNames = Object.keys(shaderSources).sort();
  let selectedShaderIndex=Math.max(0,shaderNames.indexOf('mandelbox-fold'));
  let shaderNavigationLocked=false;
  function setShaderNavigationLocked(locked:boolean):void{shaderNavigationLocked=locked;shaderPrevious.disabled=locked||shaderNames.length<2;shaderNext.disabled=locked||shaderNames.length<2;shaderMenuToggle.disabled=locked;shaderMenu.querySelectorAll<HTMLButtonElement>('button').forEach(button=>button.disabled=locked);}
  function renderShaderNavigator():void{const current=shaderNames[selectedShaderIndex];shaderCurrent.value=current;shaderCurrent.textContent=current;shaderCurrent.title=`${current} · ${selectedShaderIndex+1}/${shaderNames.length}`;shaderMenu.replaceChildren(...shaderNames.map((name,index)=>{const item=document.createElement('button');item.type='button';item.role='option';item.className=`shader-menu-item${index===selectedShaderIndex?' is-selected':''}`;item.textContent=name;item.setAttribute('aria-selected',String(index===selectedShaderIndex));item.disabled=shaderNavigationLocked;item.addEventListener('click',()=>activateShader(index));return item;}));setShaderNavigationLocked(shaderNavigationLocked);}
  function setShaderMenu(open:boolean):void{shaderMenu.hidden=!open;shaderMenuToggle.setAttribute('aria-expanded',String(open));shaderMenuToggle.setAttribute('aria-label',open?'收起全部 shader':'展开全部 shader');shaderMenuToggle.title=open?'收起全部 shader':'展开全部 shader';}
  function activateShader(index:number):void{selectedShaderIndex=(index+shaderNames.length)%shaderNames.length;renderShaderNavigator();setShaderMenu(false);void loadShader(shaderNames[selectedShaderIndex]);}
  diagnostic('INFO','shader-inline','Vite 已内联 WGSL shader', { count: shaderNames.length, names: shaderNames, bytes: Object.fromEntries(shaderNames.map(name => [name, shaderSources[name].length])) });
  renderShaderNavigator();
  shaderPrevious.addEventListener('click',()=>activateShader(selectedShaderIndex-1));shaderNext.addEventListener('click',()=>activateShader(selectedShaderIndex+1));shaderMenuToggle.addEventListener('click',()=>setShaderMenu(shaderMenu.hidden));
  async function loadShader(name:string):Promise<void>{ const id=++requestId; shaderStatus.textContent=`加载 ${name}…`; setShaderNavigationLocked(true); diagnostic('INFO','shader',`开始编译内联 shader ${name}`,{requestId:id}); try{const started=performance.now();const source=shaderSources[name]; if(source===undefined) throw new Error(`内联 shader 不存在：${name}`); diagnostic('INFO','shader-source','读取内联 shader 源码完成',{name,bytes:source.length,lines:source.split('\n').length}); const module=device.createShaderModule({code:prelude+'\n'+source}); diagnostic('INFO','shader-compile','等待 getCompilationInfo()', {name,requestId:id}); const info=await module.getCompilationInfo(); diagnostic(info.messages.some(m=>m.type==='error')?'ERROR':'INFO','shader-compile',`WGSL 编译信息 ${info.messages.length} 条`,info.messages.map(m=>({type:m.type,line:m.lineNum,column:m.linePos,message:m.message}))); const errors=info.messages.filter(m=>m.type==='error'); if(errors.length) throw new Error(errors.map(m=>`${m.lineNum}:${m.linePos} ${m.message}`).join('\n')); diagnostic('INFO','pipeline','开始 createRenderPipelineAsync()', {name,requestId:id,format}); const candidate=await device.createRenderPipelineAsync({layout:pipelineLayout,vertex:{module:vertexModule,entryPoint:'cubeVertex',buffers:[{arrayStride:24,attributes:[{shaderLocation:0,offset:0,format:'float32x3'},{shaderLocation:1,offset:12,format:'float32x3'}]}]},fragment:{module,entryPoint:'dynamicBoxFragment',targets:[{format}]},primitive:{topology:'triangle-list',cullMode:'none'},depthStencil:{format:'depth24plus',depthWriteEnabled:true,depthCompare:'less'}}); if(id!==requestId){diagnostic('WARN','pipeline','丢弃过期 shader 请求',{name,requestId:id,currentRequestId:requestId});return;} activePipeline=candidate;activeName=name;shaderErrors.textContent='';shaderStatus.textContent=name;perfReports=0;diagnostic('INFO','pipeline',`shader ${name} 已原子激活`,{requestId:id,totalMs:Math.round(performance.now()-started)});}catch(error){const detail=errorText(error); diagnostic('ERROR','shader',`shader ${name} 编译/pipeline 失败`,{requestId:id,detail}); if(id===requestId){shaderStatus.textContent=`失败：${name}`;shaderErrors.textContent=detail;} await report('/report-error',`shader=${name}\nrequestId=${id}\n${detail}\n\n${diagnosticsText()}`);}finally{if(id===requestId)setShaderNavigationLocked(false);} }
  await loadShader(shaderNames[selectedShaderIndex]);
  apiStatus.classList.add('ready'); diagnostic('INFO','startup','WebGPU 初始化与 shader 激活完成',{activeShader:activeName}); let last=performance.now(), smooth=16.7; let lastCanvasSize='';
  let depth=device.createTexture({size:[1,1],format:'depth24plus',usage:GPUTextureUsage.RENDER_ATTACHMENT}); let depthView=depth.createView();
  function render(now:number):void{const dt=Math.min((now-last)/1000,0.05);last=now;smooth=smooth*0.9+dt*1000*0.1;frameReadout.textContent=`${Math.round(1000/smooth)} fps`;updateNavigation(dt);const w=Math.max(1,Math.floor(canvas.clientWidth*devicePixelRatio*parameters.renderScale)),h=Math.max(1,Math.floor(canvas.clientHeight*devicePixelRatio*parameters.renderScale));if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;depth.destroy();depth=device.createTexture({size:[w,h],format:'depth24plus',usage:GPUTextureUsage.RENDER_ATTACHMENT});depthView=depth.createView();const size=`${w}x${h}`;if(size!==lastCanvasSize){lastCanvasSize=size;diagnostic('INFO','render','重建 canvas/depth texture',{size,renderScale:parameters.renderScale,dpr:devicePixelRatio});}} const camera=transform(navigation.externalPosition,navigation.externalYaw,navigation.externalPitch); const vp=mul(perspective(parameters.fov,w/h),viewTransform(navigation.externalPosition,navigation.externalYaw,navigation.externalPitch)); const frame=new Float32Array(24); frame.set([now/1000,dt,cube.scale,cube.yaw,...cube.center,0,...patternTransform()]); device.queue.writeBuffer(frameBuffer,0,frame);device.queue.writeBuffer(viewBuffer,0,new Float32Array([...vp,...camera])); if(!activePipeline){requestAnimationFrame(render);return;} const encoder=device.createCommandEncoder();const pass=encoder.beginRenderPass({colorAttachments:[{view:context.getCurrentTexture().createView(),loadOp:'clear',storeOp:'store',clearValue:{r:0.005,g:0.008,b:0.014,a:1}}],depthStencilAttachment:{view:depthView,depthLoadOp:'clear',depthClearValue:1,depthStoreOp:'store'}});pass.setPipeline(activePipeline);pass.setBindGroup(0,bindGroup);pass.setVertexBuffer(0,vb);pass.setIndexBuffer(ib,'uint16');pass.drawIndexed(geometry.indices.length);pass.end();device.queue.submit([encoder.finish()]);if(dt>0.03&&Math.random()<0.2&&perfReports<10){perfReports++;diagnostic('WARN','performance',`慢帧 ${(dt*1000).toFixed(2)} ms`,{shader:activeName,fps:(1/dt).toFixed(1),sample:`${perfReports}/10`});void report('/report-perf',`shader=${activeName} ms=${(dt*1000).toFixed(2)} fps=${(1/dt).toFixed(1)} sample=${perfReports}/10`);}requestAnimationFrame(render);}
  requestAnimationFrame(render);
}
main().catch(error=>{const detail=errorText(error);diagnostic('ERROR','startup','WebGPU 启动失败',detail);void fetch('/report-error',{method:'POST',headers:{'Content-Type':'text/plain'},body:`phase=startup\n${detail}\n\n${diagnosticsText()}`}).catch(()=>{});apiStatus.classList.add('error');unsupported.hidden=true;shaderStatus.textContent='启动失败';shaderErrors.textContent=detail;});
