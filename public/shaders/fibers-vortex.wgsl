fn vortexFiberMask(flow: f32, halfWidth: f32) -> vec2f {
  let triangle = abs(fract(flow + 0.5) - 0.5);
  let aa = halfWidth * 0.42;
  let body = 1.0 - smoothstep(halfWidth - aa, halfWidth + aa, triangle);
  let core = 1.0 - smoothstep(0.0, halfWidth * 0.42, triangle);
  return vec2f(body, core);
}

fn vortexFlow(theta: f32, y: f32, time: f32, phase: f32) -> f32 {
  return (theta + 0.5 * sin(y * 1.4 + phase + time * 0.15)) * 3.0 + y * 1.6 + phase + time * 0.25;
}

fn shadeScene(ro: vec3f, rd: vec3f, maxTravel: f32, time: f32) -> SceneSample {
  let limit = max(16.0, maxTravel);
  let baseStep = limit / 88.0;
  var travel = 0.0;
  var color = vec3f(0.0);
  var alpha = 0.0;
  for (var i = 0u; i < 88u; i++) {
    let p = ro + rd * travel;
    let radius = length(p.xz);
    let theta = atan2(p.z, p.x);
    var density = 0.0;
    var tint = vec3f(0.0);
    for (var shell = 0u; shell < 3u; shell++) {
      let shellF = f32(shell);
      let phase = shellF * 2.0943951;
      let shellRadius = 0.30 + shellF * 0.18 + 0.038 * sin(p.y * 2.2 + phase + time * 0.20);
      let shellMask = 1.0 - smoothstep(0.010, 0.042, abs(radius - shellRadius));
      let fiber = vortexFiberMask(vortexFlow(theta, p.y, time, phase), 0.017);
      let amount = shellMask * fiber.x;
      density += amount;
      let hue = fract(0.49 + shellF * 0.16 + p.y * 0.045 + time * 0.015);
      let localTint = mix(vec3f(0.10, 0.34, 0.95), vec3f(0.28, 1.0, 0.65), hue);
      tint += localTint * amount * (0.45 + fiber.y * 1.3);
    }
    let localAlpha = clamp(density * 0.12 * (1.0 - alpha), 0.0, 0.18);
    color += tint * localAlpha * 3.1;
    alpha += localAlpha;
    travel += baseStep * mix(1.0, 0.58, clamp(density, 0.0, 1.0));
    if (alpha > 0.975 || travel > limit) { break; }
  }
  return SceneSample(color, clamp(alpha * 1.55, 0.0, 1.0), travel, alpha > 0.002);
}
