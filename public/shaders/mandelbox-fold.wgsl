// Keep the original Mandelbox scale.  The cube only clips the image, not the
// virtual scene that rays are allowed to explore.
const MANDELBOX_VOLUME_SCALE: f32 = 4.0;
const MANDELBOX_SCALE: f32 = -1.72;
const MAX_RAY_STEPS: u32 = 128u;
const MAX_RAY_TRAVEL: f32 = 48.0;
const HIT_EPSILON: f32 = 0.003;
const MIN_MARCH_STEP: f32 = 0.0025;

struct DistanceEstimate { distance: f32, trap: vec3f };

fn mandelboxDE(point: vec3f) -> DistanceEstimate {
  var z = point;
  var derivative = 1.0;
  var trap = vec3f(1e6);

  for (var i = 0u; i < 12u; i++) {
    z = clamp(z, vec3f(-1.0), vec3f(1.0)) * 2.0 - z;
    let radiusSquared = dot(z, z);
    let sphereScale = clamp(1.0 / max(radiusSquared, 0.25), 1.0, 4.0);
    z *= sphereScale;
    derivative *= sphereScale;
    trap = min(trap, abs(z));
    z = z * MANDELBOX_SCALE + point;
    derivative = derivative * abs(MANDELBOX_SCALE) + 1.0;
  }

  return DistanceEstimate(length(z) / max(abs(derivative), 0.00001), trap);
}

fn mapScene(point: vec3f) -> DistanceEstimate {
  let estimate = mandelboxDE(point / MANDELBOX_VOLUME_SCALE);
  return DistanceEstimate(estimate.distance * MANDELBOX_VOLUME_SCALE, estimate.trap);
}

fn normalAt(point: vec3f, travel: f32) -> vec3f {
  // A distance-aware derivative avoids noisy normals on distant tiny folds.
  let epsilon = max(0.0025, travel * 0.00035);
  let ex = vec3f(epsilon, 0.0, 0.0);
  let ey = vec3f(0.0, epsilon, 0.0);
  let ez = vec3f(0.0, 0.0, epsilon);
  return normalize(vec3f(
    mapScene(point + ex).distance - mapScene(point - ex).distance,
    mapScene(point + ey).distance - mapScene(point - ey).distance,
    mapScene(point + ez).distance - mapScene(point - ez).distance,
  ));
}

// HSLuv keeps equal lightness steps perceptually meaningful while constraining
// chroma to the sRGB gamut.  It is more useful than ordinary HSL here because
// the hues stay equally bright instead of cyan/yellow dominating the picture.
fn hsluvBound(lightness: f32, m1: f32, m2: f32, m3: f32, t: f32) -> vec2f {
  let sub1 = pow((lightness + 16.0) / 116.0, 3.0);
  let sub2 = select(lightness / 903.2963, sub1, sub1 > 0.00885645);
  let top1 = (284517.0 * m1 - 94839.0 * m3) * sub2;
  let top2 = (838422.0 * m3 + 769860.0 * m2 + 731718.0 * m1) * lightness * sub2 - 769860.0 * t * lightness;
  let bottom = (632260.0 * m3 - 126452.0 * m2) * sub2 + 126452.0 * t;
  return vec2f(top1 / bottom, top2 / bottom);
}

fn hsluvLineLength(hue: f32, bound: vec2f) -> f32 {
  let denominator = sin(hue) - bound.x * cos(hue);
  let length = bound.y / denominator;
  return select(1e6, length, length > 0.0);
}

fn hsluvMaxChroma(lightness: f32, hueDegrees: f32) -> f32 {
  if (lightness < 0.0001 || lightness > 99.9999) { return 0.0; }
  let hue = radians(hueDegrees);
  let b0 = hsluvBound(lightness, 3.2409699, -1.5373832, -0.4986108, 0.0);
  let b1 = hsluvBound(lightness, 3.2409699, -1.5373832, -0.4986108, 1.0);
  let b2 = hsluvBound(lightness, -0.9692436, 1.8759675, 0.0415551, 0.0);
  let b3 = hsluvBound(lightness, -0.9692436, 1.8759675, 0.0415551, 1.0);
  let b4 = hsluvBound(lightness, 0.0556301, -0.2039770, 1.0569715, 0.0);
  let b5 = hsluvBound(lightness, 0.0556301, -0.2039770, 1.0569715, 1.0);
  return min(min(min(hsluvLineLength(hue, b0), hsluvLineLength(hue, b1)), min(hsluvLineLength(hue, b2), hsluvLineLength(hue, b3))), min(hsluvLineLength(hue, b4), hsluvLineLength(hue, b5)));
}

fn hsluvToRgb(hue: f32, saturation: f32, lightness: f32) -> vec3f {
  let chroma = hsluvMaxChroma(lightness, hue) * saturation / 100.0;
  let hueRadians = radians(hue);
  let u = cos(hueRadians) * chroma;
  let v = sin(hueRadians) * chroma;
  let y = select(lightness / 903.2963, pow((lightness + 16.0) / 116.0, 3.0), lightness > 8.0);
  let a = (52.0 * lightness / (u + 13.0 * lightness * 0.19783001) - 1.0) / 3.0;
  let b = -5.0 * y;
  let c = -1.0 / 3.0;
  let d = y * (39.0 * lightness / (v + 13.0 * lightness * 0.46831999) - 5.0);
  let x = (d - b) / (a - c);
  let z = x * a + b;
  return max(vec3f(0.0), vec3f(
    3.2409699 * x - 1.5373832 * y - 0.4986108 * z,
    -0.9692436 * x + 1.8759675 * y + 0.0415551 * z,
    0.0556301 * x - 0.2039770 * y + 1.0569715 * z,
  ));
}

fn shadeScene(ro: vec3f, rd: vec3f, maxTravel: f32, _time: f32) -> SceneSample {
  var travel = 0.0;
  var color = vec3f(0.0);
  var hit = false;
  // `maxTravel` is the distance to the cube's rasterized exit surface.  It
  // must not cap the virtual Mandelbox: navigation can place its folds much
  // farther away while they are still viewed through that surface.
  let sceneTravelLimit = max(MAX_RAY_TRAVEL, maxTravel);

  for (var i = 0u; i < MAX_RAY_STEPS; i++) {
    let point = ro + rd * travel;
    let estimate = mapScene(point);
    let distance = estimate.distance;

    if (distance < HIT_EPSILON) {
      let normal = normalAt(point, travel);
      let keyLight = max(dot(normal, normalize(vec3f(-0.42, 0.84, 0.36))), 0.0);
      let fillLight = max(dot(normal, normalize(vec3f(0.68, 0.32, -0.54))), 0.0);
      let rim = pow(1.0 - max(dot(-rd, normal), 0.0), 3.0);
      let attractor = dot(estimate.trap, vec3f(0.55, 0.83, 1.17));
      let closestFold = min(estimate.trap.x, min(estimate.trap.y, estimate.trap.z));
      // A one-sample ambient-occlusion estimate makes enclosed folds remain
      // dark, while exposed surfaces retain high HSLuv lightness.
      let openness = smoothstep(0.003, 0.040, mapScene(point + normal * 0.04).distance);
      let hue = mix(68.0, 205.0, fract(attractor * 0.57 + closestFold * 1.31));
      let saturation = 72.0 + 22.0 * smoothstep(0.0, 0.42, closestFold);
      // A generous ambient term keeps the dense Mandelbox readable even when
      // navigating far away from the key light.
      let illumination = 0.34 + keyLight * 0.70 + fillLight * 0.30;
      let lightness = clamp(28.0 + 64.0 * illumination * mix(0.48, 1.0, openness), 24.0, 96.0);
      color = hsluvToRgb(hue, saturation, lightness);
      color += vec3f(0.22, 0.72, 1.00) * rim * (0.14 + 0.26 * openness);
      // Far folds recede gently while remaining visible inside the cube.
      color *= exp(-travel * 0.018);
      color = vec3f(1.0) - exp(-color * 2.35);
      color = pow(color, vec3f(0.70));
      hit = true;
      break;
    }

    travel += max(distance * 0.82, MIN_MARCH_STEP);
    if (travel > sceneTravelLimit) { break; }
  }

  return SceneSample(color, select(0.0, 1.0, hit), travel, hit);
}
