fn apollonianRotateXY(p: vec3f, angle: f32) -> vec3f {
  let c = cos(angle); let s = sin(angle);
  return vec3f(c * p.x - s * p.y, s * p.x + c * p.y, p.z);
}

fn apollonianRotateXZ(p: vec3f, angle: f32) -> vec3f {
  let c = cos(angle); let s = sin(angle);
  return vec3f(c * p.x - s * p.z, p.y, s * p.x + c * p.z);
}

fn apollonianDE(p: vec3f) -> f32 {
  var q = p;
  var scale = 1.0;
  for (var i = 0u; i < 10u; i++) {
    q = -vec3f(1.0) + 2.0 * fract(q * 0.5 + vec3f(0.5));
    let radiusSquared = max(dot(q, q), 0.000001);
    let fold = max(1.0 / radiusSquared, 1.0);
    q *= fold;
    scale *= fold;
  }
  return length(q) / scale - 0.020;
}

fn apollonianNormal(p: vec3f) -> vec3f {
  let e = 0.002;
  return normalize(vec3f(
    apollonianDE(p + vec3f(e, 0.0, 0.0)) - apollonianDE(p - vec3f(e, 0.0, 0.0)),
    apollonianDE(p + vec3f(0.0, e, 0.0)) - apollonianDE(p - vec3f(0.0, e, 0.0)),
    apollonianDE(p + vec3f(0.0, 0.0, e)) - apollonianDE(p - vec3f(0.0, 0.0, e)),
  ));
}

fn apollonianPalette(t: f32) -> vec3f {
  return vec3f(0.50) + vec3f(0.50) * cos(6.2831853 * (vec3f(1.0, 0.70, 0.40) * t + vec3f(0.0, 0.15, 0.20)));
}

fn shadeScene(ro: vec3f, rd: vec3f, maxTravel: f32, time: f32) -> SceneSample {
  let origin = apollonianRotateXY(apollonianRotateXZ(ro, time * 0.06), time * 0.04);
  let direction = normalize(apollonianRotateXY(apollonianRotateXZ(rd, time * 0.06), time * 0.04));
  var travel = 0.0;
  let limit = max(20.0, maxTravel);
  for (var i = 0u; i < 80u; i++) {
    let p = origin + direction * travel;
    let d = apollonianDE(p);
    if (d < 0.0018) {
      let n = apollonianNormal(p);
      let diffuse = max(dot(n, normalize(vec3f(-0.45, 0.72, 0.52))), 0.0);
      let rim = pow(1.0 - max(dot(-direction, n), 0.0), 2.8);
      let color = apollonianPalette(length(p) * 0.31 + dot(n, vec3f(0.12, 0.20, 0.32))) * (0.20 + diffuse * 1.22) + vec3f(0.42, 0.86, 1.0) * rim * 0.48;
      return SceneSample(color * exp(-travel * 0.045), 1.0, travel, true);
    }
    travel += max(d * 0.80, 0.0018);
    if (travel > limit) { break; }
  }
  return SceneSample(vec3f(0.0), 0.0, travel, false);
}
