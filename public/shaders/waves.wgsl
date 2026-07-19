// Ported from old-examples/waves: an emissive animated volume rather than a
// signed-distance surface.  The lower sample count keeps it usable in-cube.
fn wavesHsv(h: f32) -> vec3f {
  let k = vec4f(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
  let p = abs(fract(h + k.xyz) * 6.0 - k.www);
  return clamp(p - k.xxx, vec3f(0.0), vec3f(1.0));
}

fn wavesField(p: vec3f, time: f32) -> f32 {
  let broad = sin(p.x * 4.0 + time * 0.7) * sin(p.y * 5.0 + time * 0.5) * sin(p.z * 3.0 + time * 0.9);
  let fine = 0.5 * sin(p.x * 8.0 - time * 1.1) * sin(p.z * 7.0 + time * 0.6);
  let cross = 0.3 * sin(p.y * 9.0 + time * 0.8) * sin((p.x + p.z) * 6.0 - time * 0.4);
  return abs(broad + fine + cross);
}

fn shadeScene(ro: vec3f, rd: vec3f, maxTravel: f32, time: f32) -> SceneSample {
  let limit = max(15.0, maxTravel);
  let stepSize = limit / 96.0;
  var travel = 0.0;
  var color = vec3f(0.0);
  var alpha = 0.0;
  for (var i = 0u; i < 96u; i++) {
    let p = ro + rd * travel;
    let density = smoothstep(0.20, 0.92, wavesField(p, time));
    let localAlpha = density * 0.075 * (1.0 - alpha);
    let hue = fract(0.48 + p.y * 0.055 + p.x * 0.025 + time * 0.018 + density * 0.16);
    let emission = wavesHsv(hue) * (0.38 + density * 1.15);
    color += emission * localAlpha * 2.8;
    alpha += localAlpha;
    travel += stepSize;
    if (alpha > 0.975 || travel > limit) { break; }
  }
  return SceneSample(color, clamp(alpha * 1.65, 0.0, 1.0), travel, alpha > 0.002);
}
