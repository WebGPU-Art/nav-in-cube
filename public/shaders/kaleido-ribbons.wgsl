fn ribbonsFoldPolar(p: vec2f, sectors: f32) -> vec2f {
  let sector = 6.2831853 / sectors;
  var angle = atan2(p.y, p.x) + sector * 0.5;
  angle = angle - floor(angle / sector) * sector;
  angle = abs(angle - sector * 0.5);
  return vec2f(cos(angle), sin(angle)) * length(p);
}

fn ribbonsMap(p: vec3f, time: f32) -> f32 {
  let q = ribbonsFoldPolar(p.xz, 12.0);
  let radial = length(q);
  var best = 1000.0;
  for (var layer = 0u; layer < 3u; layer++) {
    let layerOffset = (f32(layer) - 1.0) * 0.42;
    let phase = time * 0.34 + f32(layer) * 1.9;
    let ribbonY = sin(radial * 3.2 - phase) * 0.20 + cos(q.x * 4.3 + phase) * 0.12 + layerOffset;
    let tube = length(vec2f(p.y - ribbonY, radial - (0.67 + 0.10 * sin(p.y * 3.0 + phase)))) - 0.040;
    let depth = abs(q.y) - (0.075 + 0.035 * sin(radial * 5.0 + phase));
    best = min(best, max(tube, depth));
  }
  let core = length(vec2f(radial - 0.24, p.y)) - 0.055;
  return min(best, core);
}

fn ribbonsNormal(p: vec3f, time: f32) -> vec3f {
  let e = 0.0018;
  return normalize(vec3f(
    ribbonsMap(p + vec3f(e, 0.0, 0.0), time) - ribbonsMap(p - vec3f(e, 0.0, 0.0), time),
    ribbonsMap(p + vec3f(0.0, e, 0.0), time) - ribbonsMap(p - vec3f(0.0, e, 0.0), time),
    ribbonsMap(p + vec3f(0.0, 0.0, e), time) - ribbonsMap(p - vec3f(0.0, 0.0, e), time),
  ));
}

fn ribbonsPalette(t: f32) -> vec3f {
  return vec3f(0.46) + vec3f(0.48, 0.38, 0.58) * cos(6.2831853 * (vec3f(1.0, 0.72, 0.48) * t + vec3f(0.02, 0.17, 0.33)));
}

fn shadeScene(ro: vec3f, rd: vec3f, maxTravel: f32, time: f32) -> SceneSample {
  var travel = 0.0;
  let limit = max(18.0, maxTravel);
  for (var i = 0u; i < 72u; i++) {
    let p = ro + rd * travel;
    let d = ribbonsMap(p, time);
    if (d < 0.0023) {
      let n = ribbonsNormal(p, time);
      let diffuse = max(dot(n, normalize(vec3f(-0.42, 0.78, 0.54))), 0.0);
      let rim = pow(1.0 - max(dot(-rd, n), 0.0), 3.0);
      let color = ribbonsPalette(length(p.xz) * 0.38 + p.y * 0.17 + time * 0.035) * (0.28 + diffuse * 1.10) + vec3f(0.45, 0.82, 1.0) * rim * 0.65;
      return SceneSample(color * exp(-travel * 0.045), 1.0, travel, true);
    }
    travel += max(d * 0.78, 0.003);
    if (travel > limit) { break; }
  }
  return SceneSample(vec3f(0.0), 0.0, travel, false);
}
